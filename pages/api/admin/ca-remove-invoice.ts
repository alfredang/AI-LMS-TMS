import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureCompanyApplicationsTable } from '../../../lib/companyApplicationsTable';
import { qboReadInvoice, qboDeleteInvoice } from '../../../lib/services/qboInvoiceService';
import { caInvoiceBelongsTo } from '../../../lib/quickbooks/invoiceOwnership';

/**
 * POST /api/admin/ca-remove-invoice
 *
 * Detach the invoices the staff member ticked from Company Application rows so a
 * correct one can be raised, WITHOUT cancelling anything. The SSG enrolment, the
 * grant claim, the calendar entry and the row itself are left as they are.
 *
 * Body:
 *   selections   [{ applicationId, invoices: ['main' | 'grant'] }] — each row's own ticks
 *   dryRun       default TRUE. A preview: nothing is deleted or unlinked. Pass false to act.
 *   (legacy)     applicationIds + invoices, one list shared by every row
 *
 * A COMPANY INVOICE IS SHARED. One main invoice covers every learner from the same
 * employer on the same course run, and one grant invoice covers every learner on
 * the same grant document. So a document is only deleted when every learner on it
 * was selected. Otherwise the chosen learners are unlinked and the document stays.
 *
 * Rules, per invoice (main or grant), in order:
 *   1. No invoice attached                 -> nothing to do
 *   2. Not in QuickBooks any more          -> clear the dead link
 *   3. Main: belongs to a different group  -> UNLINK ONLY
 *      Grant: its number is not the one stored on the row -> KEPT, no change
 *   4. Paid or part-paid                   -> UNLINK ONLY
 *   5. Other learners still on it          -> UNLINK ONLY
 *   6. Ours, unpaid, every learner chosen  -> delete from QuickBooks, then unlink
 *
 * Unlinking clears the stored id, number and Drive copy, so the next Generate
 * Invoice mints a fresh one (the builders reuse a stored id). The main unlink also
 * clears `invoice_sent_at`, so the replacement is emailed.
 */

/** Rows per call. Each invoice costs QuickBooks calls in sequence, so keep it bounded. */
const MAX_ROWS_PER_CALL = 50;

/** How long to wait for the group's invoice lock before reporting "busy". */
const LOCK_WAIT_MS = 3_000;

/** Wall-clock budget for the whole request; the rest is reached on the next click. */
const TIME_BUDGET_MS = 40_000;

type Kind = 'main' | 'grant';
const KINDS: Kind[] = ['main', 'grant'];

type Outcome =
  | 'none'
  | 'gone'
  | 'unlinked_foreign'
  | 'unlinked_paid'
  | 'unlinked_shared'
  | 'kept_mismatch'
  | 'would_delete'
  | 'deleted'
  | 'busy'
  | 'failed';

interface GroupResult {
  kind: Kind;
  invoiceId: string;
  docNumber: string | null;
  employer: string | null;
  learnerNames: string[];
  success: boolean;
  outcome: Outcome;
  message: string;
  /** True when a QuickBooks document was left in place on purpose. */
  invoiceKept: boolean;
  /** How many learner rows were detached (or would be, in a preview). */
  rowsUnlinked: number;
}

/** Clear the main-invoice columns. The row, enrolment, grant claim and calendar entry are untouched. */
async function unlinkMainRows(rowIds: string[]): Promise<number> {
  if (rowIds.length === 0) return 0;
  const res = await pool.query(
    `UPDATE public.company_application
        SET invoice_id = NULL,
            invoice_doc_number = NULL,
            invoice_drive_file_id = NULL,
            invoice_drive_web_view_link = NULL,
            invoice_sent_at = NULL,
            invoice_sent_to = NULL,
            replace_group_invoice = false,
            updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [rowIds]
  );
  return res.rowCount ?? 0;
}

/** Clear the grant-invoice columns (id, number and Drive copy). */
async function unlinkGrantRows(rowIds: string[]): Promise<number> {
  if (rowIds.length === 0) return 0;
  const res = await pool.query(
    `UPDATE public.company_application
        SET grant_invoice_id = NULL,
            grant_invoice_doc_number = NULL,
            grant_invoice_drive_file_id = NULL,
            grant_invoice_drive_web_view_link = NULL,
            updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [rowIds]
  );
  return res.rowCount ?? 0;
}

/**
 * Run `fn` holding the same advisory lock the invoice generator takes for this
 * (employer, course run), so a removal cannot interleave with a generation.
 * Returns null when the lock could not be taken ("busy").
 */
async function withGroupInvoiceLock<T>(
  employerUen: string | null,
  courseRunId: string | null,
  fn: () => Promise<T>
): Promise<T | null> {
  const lockKey = `ca-inv:${String(employerUen || '').trim()}|${String(courseRunId || '').trim()}`;
  const client = await pool.connect();
  let held = false;
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (Date.now() < deadline) {
      const res = await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS locked`, [lockKey]);
      if (res.rows[0]?.locked) { held = true; break; }
      await new Promise(r => setTimeout(r, 250));
    }
    if (!held) return null;
    return await fn();
  } finally {
    if (held) {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => { /* release drops it */ });
    }
    client.release();
  }
}

function isSettled(raw: Record<string, unknown> | undefined): boolean {
  const linked = raw?.LinkedTxn;
  const linkedTxns = Array.isArray(linked) ? linked : linked ? [linked] : [];
  const hasPayment = linkedTxns.some(
    (t) => String((t as { TxnType?: unknown } | null)?.TxnType ?? '') === 'Payment'
  );
  const total = Number(raw?.TotalAmt) || 0;
  const balance = Number(raw?.Balance) || 0;
  return hasPayment || (total > 0 && balance < total);
}

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

interface RowLike {
  id: string;
  trainee_full_name: string | null;
  employer_org_name: string | null;
  employer_uen: string | null;
  course_run_id: string | null;
  invoice_id: string | null;
  invoice_doc_number: string | null;
  grant_invoice_id: string | null;
  grant_invoice_doc_number: string | null;
}

/** Process one invoice for the learners who were chosen for it. */
async function processGroup(
  kind: Kind,
  invoiceId: string,
  rows: RowLike[],
  allRowsOnInvoice: number,
  dryRun: boolean
): Promise<GroupResult> {
  const head = rows[0];
  const storedDoc = clean(kind === 'main' ? head.invoice_doc_number : head.grant_invoice_doc_number) || null;
  const label = kind === 'main' ? 'Tax invoice' : 'Grant invoice';
  const base = {
    kind,
    invoiceId,
    docNumber: storedDoc,
    employer: head.employer_org_name ? String(head.employer_org_name) : null,
    learnerNames: rows.map(r => String(r.trainee_full_name || 'Unnamed')),
  };
  const rowIds = rows.map(r => String(r.id));
  const others = Math.max(0, allRowsOnInvoice - rows.length);
  const unlink = async () => (kind === 'main' ? unlinkMainRows(rowIds) : unlinkGrantRows(rowIds));

  const outcome = await withGroupInvoiceLock(head.employer_uen, head.course_run_id, async (): Promise<GroupResult> => {
    let invoice: Awaited<ReturnType<typeof qboReadInvoice>> | null = null;
    try {
      invoice = await qboReadInvoice(undefined, invoiceId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missing = msg.includes('610') || msg.toLowerCase().includes('not found');
      if (!missing) {
        return { ...base, success: false, outcome: 'failed', invoiceKept: true, rowsUnlinked: 0,
          message: `Could not read ${label.toLowerCase()} ${storedDoc || invoiceId} from QuickBooks: ${msg}` };
      }
      const n = dryRun ? rowIds.length : await unlink();
      return { ...base, success: true, outcome: 'gone', invoiceKept: false, rowsUnlinked: n,
        message: `${label} no longer exists in QuickBooks. The dead link was cleared.` };
    }

    const raw = invoice?.raw as Record<string, unknown> | undefined;
    const docNumber = String(raw?.DocNumber ?? storedDoc ?? '') || null;

    if (kind === 'main') {
      const ours = caInvoiceBelongsTo(raw, {
        courseRunId: head.course_run_id,
        learnerNames: rows.map(r => String(r.trainee_full_name || '')),
      });
      if (!ours) {
        const n = dryRun ? rowIds.length : await unlink();
        const billedTo =
          String((raw?.CustomerRef as { name?: unknown } | undefined)?.name ?? '').trim() ||
          String((raw?.BillEmail as { Address?: unknown } | undefined)?.Address ?? '').trim();
        return { ...base, docNumber, success: true, outcome: 'unlinked_foreign', invoiceKept: true, rowsUnlinked: n,
          message: `Tax invoice ${docNumber || invoiceId} belongs to a different group` + (billedTo ? ` (${billedTo})` : '') +
            '. It was left untouched in QuickBooks and only unlinked here.' };
      }
    } else if (!storedDoc || docNumber !== storedDoc) {
      return { ...base, docNumber, success: true, outcome: 'kept_mismatch', invoiceKept: true, rowsUnlinked: 0,
        message: `Grant invoice ${docNumber || invoiceId} is not the one stored on these learners (${storedDoc || 'no number stored'}). Kept untouched.` };
    }

    if (isSettled(raw)) {
      const n = dryRun ? rowIds.length : await unlink();
      return { ...base, docNumber, success: true, outcome: 'unlinked_paid', invoiceKept: true, rowsUnlinked: n,
        message: `${label} ${docNumber || invoiceId} has a payment against it, so it was kept in QuickBooks and only unlinked here.` };
    }

    if (others > 0) {
      const n = dryRun ? rowIds.length : await unlink();
      return { ...base, docNumber, success: true, outcome: 'unlinked_shared', invoiceKept: true, rowsUnlinked: n,
        message: `${label} ${docNumber || invoiceId} still covers ${others} other learner${others === 1 ? '' : 's'}, ` +
          'so it was kept in QuickBooks and only unlinked from the learners you selected. Select everyone on it if the document itself should go.' };
    }

    if (!invoice?.syncToken) {
      return { ...base, docNumber, success: false, outcome: 'failed', invoiceKept: true, rowsUnlinked: 0,
        message: `QuickBooks did not return a sync token for ${label.toLowerCase()} ${docNumber || invoiceId}; nothing was changed.` };
    }

    if (dryRun) {
      return { ...base, docNumber, success: true, outcome: 'would_delete', invoiceKept: false, rowsUnlinked: rowIds.length,
        message: `${label} ${docNumber || invoiceId} would be deleted from QuickBooks and unlinked from ${rowIds.length} learner${rowIds.length === 1 ? '' : 's'}.` };
    }

    try {
      await qboDeleteInvoice(undefined, invoiceId, invoice.syncToken);
    } catch (err) {
      return { ...base, docNumber, success: false, outcome: 'failed', invoiceKept: true, rowsUnlinked: 0,
        message: `Could not delete ${label.toLowerCase()} ${docNumber || invoiceId}: ${err instanceof Error ? err.message : String(err)}` };
    }
    const n = await unlink();
    return { ...base, docNumber, success: true, outcome: 'deleted', invoiceKept: false, rowsUnlinked: n,
      message: `${label} ${docNumber || invoiceId} was deleted in QuickBooks and unlinked here. Generate Invoice will raise a fresh one.` };
  });

  return outcome ?? {
    ...base, success: true, outcome: 'busy', invoiceKept: true, rowsUnlinked: 0,
    message: 'This group is being invoiced right now, so nothing was changed. Try again in a moment.',
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { applicationIds, invoices, selections, dryRun } = req.body || {};

  let plan: { id: string; kinds: Kind[] }[];
  if (Array.isArray(selections) && selections.length > 0) {
    const valid = selections.every((s: any) =>
      Array.isArray(s?.invoices) && s.invoices.every((k: unknown) => KINDS.includes(k as Kind)));
    if (!valid) {
      return res.status(400).json({ success: false, error: "each selection's invoices must be 'main' and/or 'grant'" });
    }
    plan = selections.map((s: any) => ({
      id: clean(s.applicationId),
      kinds: KINDS.filter(k => (s.invoices as unknown[]).includes(k)),
    }));
  } else {
    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      return res.status(400).json({ success: false, error: 'selections or applicationIds is required' });
    }
    const requested: unknown[] = Array.isArray(invoices) && invoices.length > 0 ? invoices : ['main'];
    if (!requested.every((k): k is Kind => KINDS.includes(k as Kind))) {
      return res.status(400).json({ success: false, error: "invoices must be 'main' and/or 'grant'" });
    }
    const kinds = KINDS.filter(k => requested.includes(k));
    plan = applicationIds.map((v: unknown) => ({ id: clean(v), kinds }));
  }

  if (plan.length > MAX_ROWS_PER_CALL) {
    return res.status(400).json({ success: false, error: `Select no more than ${MAX_ROWS_PER_CALL} learners at a time.` });
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!plan.every(p => UUID.test(p.id))) {
    return res.status(400).json({ success: false, error: 'applicationIds must all be application row ids' });
  }
  const kindsById = new Map(plan.map(p => [p.id, p.kinds]));
  // Preview unless the caller says otherwise: a removal must be asked for explicitly.
  const preview = dryRun !== false;

  try {
    await ensureCompanyApplicationsTable();

    const selected = await pool.query(
      `SELECT id, trainee_full_name, employer_org_name, employer_uen, course_run_id,
              invoice_id, invoice_doc_number, grant_invoice_id, grant_invoice_doc_number
         FROM public.company_application
        WHERE id = ANY($1::uuid[])`,
      [plan.map(p => p.id)]
    );
    const rows = selected.rows as RowLike[];

    // Group the chosen learners by the invoice they hold, per kind.
    const groups = new Map<string, { kind: Kind; invoiceId: string; rows: RowLike[] }>();
    for (const row of rows) {
      const kinds = kindsById.get(row.id) || [];
      for (const kind of kinds) {
        const invoiceId = clean(kind === 'main' ? row.invoice_id : row.grant_invoice_id);
        if (!invoiceId) continue;
        const key = `${kind}:${invoiceId}`;
        if (!groups.has(key)) groups.set(key, { kind, invoiceId, rows: [] });
        groups.get(key)!.rows.push(row);
      }
    }

    if (groups.size === 0) {
      return res.status(200).json({
        success: true,
        results: [],
        summary: { preview, wouldDelete: 0, deleted: 0, kept: 0, alreadyGone: 0, busy: 0, failed: 0 },
        message: 'None of the selected learners has the invoice you ticked.',
      });
    }

    const results: GroupResult[] = [];
    const deadline = Date.now() + TIME_BUDGET_MS;
    let stoppedEarly = false;

    for (const g of groups.values()) {
      if (Date.now() > deadline) { stoppedEarly = true; break; }
      // Every learner holding this invoice, selected or not, decides whether it is shared.
      const col = g.kind === 'main' ? 'invoice_id' : 'grant_invoice_id';
      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS n FROM public.company_application WHERE ${col} = $1`,
        [g.invoiceId]
      );
      const allOnInvoice = Number(countRes.rows[0]?.n) || 0;
      results.push(await processGroup(g.kind, g.invoiceId, g.rows, allOnInvoice, preview));
    }

    const summary = {
      preview,
      wouldDelete: results.filter(r => r.outcome === 'would_delete').length,
      deleted: results.filter(r => r.outcome === 'deleted').length,
      kept: results.filter(r => r.invoiceKept && r.success).length,
      alreadyGone: results.filter(r => r.outcome === 'gone').length,
      busy: results.filter(r => r.outcome === 'busy').length,
      failed: results.filter(r => !r.success).length,
    };

    return res.status(200).json({
      success: true,
      results,
      summary,
      stoppedEarly,
      ...(stoppedEarly ? { message: 'Stopped early to keep the request short. Select the rest and run again.' } : {}),
    });
  } catch (err) {
    console.error('[ca-remove-invoice] error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
