import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { qboReadInvoice, qboDeleteInvoice } from '../../../lib/services/qboInvoiceService';
import { daInvoiceBelongsTo } from '../../../lib/quickbooks/invoiceOwnership';
import { realApplicationId } from '../../../lib/daApplicationId';

/**
 * POST /api/admin/da-remove-invoice
 *
 * Detach the invoices the staff member ticked from Direct Application rows so a
 * correct one can be raised, WITHOUT cancelling anything. The enrolment, the SSG
 * grant, the calendar entry and the application status are all left as they are.
 *
 * Body:
 *   applicationIds  row ids (uuid), at most MAX_ROWS_PER_CALL
 *   invoices        any of 'main' | 'grant' | 'sfc'; default ['main']
 *   dryRun          default TRUE. A preview: nothing is deleted or unlinked, and
 *                   the response says what would happen. Pass false to act.
 *
 * Rules per invoice, in order:
 *   1. No invoice attached            -> nothing to do
 *   2. Not in QuickBooks any more     -> clear the dead link
 *   3. Main: belongs to another learner -> UNLINK ONLY, never delete
 *      Grant / SFC: its number is not the one stored on the row -> kept, no change
 *   4. Paid or part-paid              -> UNLINK ONLY, never delete
 *   5. Ours and unpaid                -> delete from QuickBooks, then unlink
 *
 * A deleted or unlinked invoice's stored id and number are cleared, so the next
 * Generate Invoice mints a new one instead of reusing the old (the grant and SFC
 * builders reuse a stored id). The main invoice also clears `invoice_jobs`, which
 * would otherwise feed the old number back in.
 *
 * Nothing here deletes an invoice that belongs to someone else or that has a
 * payment against it: those are only unlinked, or kept.
 */

/**
 * Rows per call. Each row makes QuickBooks calls in sequence, so an uncapped
 * selection would hold the request open for minutes and hit the proxy timeout.
 */
const MAX_ROWS_PER_CALL = 25;

/** How long to wait for the per-enrolment invoice lock before giving up on a row. */
const LOCK_WAIT_MS = 3_000;

type Kind = 'main' | 'grant' | 'sfc';
const KINDS: Kind[] = ['main', 'grant', 'sfc'];

type Outcome =
  | 'none'
  | 'gone'
  | 'unlinked_foreign'
  | 'unlinked_paid'
  | 'kept_mismatch'
  | 'would_delete'
  | 'deleted'
  | 'failed';

interface ActionResult {
  kind: Kind;
  docNumber: string | null;
  outcome: Outcome;
  success: boolean;
  /** True when a QuickBooks document was left untouched on purpose. */
  invoiceKept: boolean;
  message: string;
}

interface RowLike {
  id: string;
  application_id: string | null;
  trainee_name: string | null;
  trainee_id: string | null;
  course_run_id: string | null;
  enrolment_id: string | null;
  invoice_id: string | null;
  invoice_doc_number: string | null;
  invoice_drive_web_view_link: string | null;
  grant_invoice_id: string | null;
  grant_invoice_doc_number: string | null;
  sfc_invoice_id: string | null;
  sfc_invoice_doc_number: string | null;
}

/** Clear the main invoice columns and the invoice_jobs cache. Status and enrolment are untouched. */
async function unlinkMain(rowId: string, enrolmentId: string | null | undefined): Promise<void> {
  await pool.query(
    `UPDATE da_application
        SET invoice_id = NULL,
            invoice_doc_number = NULL,
            invoice_no = NULL,
            invoice_drive_file_id = NULL,
            invoice_drive_web_view_link = NULL,
            updated_at = NOW()
      WHERE id = $1::uuid`,
    [rowId]
  );
  await clearInvoiceJob(enrolmentId);
}

/** Clear the grant invoice columns (id, number and Drive copy). */
async function unlinkGrant(rowId: string): Promise<void> {
  await pool.query(
    `UPDATE da_application
        SET grant_invoice_id = NULL,
            grant_invoice_doc_number = NULL,
            grant_invoice_drive_file_id = NULL,
            grant_invoice_drive_web_view_link = NULL,
            updated_at = NOW()
      WHERE id = $1::uuid`,
    [rowId]
  );
}

/** Clear the SFC invoice columns (id, number and Drive copy). */
async function unlinkSfc(rowId: string): Promise<void> {
  await pool.query(
    `UPDATE da_application
        SET sfc_invoice_id = NULL,
            sfc_invoice_doc_number = NULL,
            sfc_invoice_drive_file_id = NULL,
            sfc_invoice_drive_web_view_link = NULL,
            updated_at = NOW()
      WHERE id = $1::uuid`,
    [rowId]
  );
}

/**
 * Drop the cached invoice identity for this enrolment so the next run mints a fresh
 * number. Best effort: a failure here must not undo the unlink.
 */
async function clearInvoiceJob(enrolmentId: string | null | undefined): Promise<void> {
  const ref = String(enrolmentId || '').trim();
  if (!ref) return;
  try {
    await pool.query(
      `UPDATE public.invoice_jobs
          SET status = 'failed',
              qbo_invoice_id = NULL,
              qbo_doc_number = NULL,
              invoice_no = NULL,
              drive_file_id = NULL,
              drive_web_view_link = NULL,
              last_error = 'Invoice detached by an admin; a new one will be minted.',
              updated_at = now()
        WHERE LOWER(TRIM(COALESCE(enrolment_id::text, ''))) = LOWER(TRIM($1::text))`,
      [ref]
    );
  } catch (err) {
    console.warn(
      `[da-remove-invoice] Could not clear invoice_jobs for ${ref}: ${err instanceof Error ? err.message : err}`
    );
  }
}

/**
 * Run `fn` holding the same advisory lock createDirectApplicationInvoice takes, so a
 * removal cannot interleave with a generation for the same learner. Returns `null`
 * when the lock could not be taken (reported as "busy").
 */
async function withEnrolmentInvoiceLock<T>(
  enrolmentId: string | null | undefined,
  fn: () => Promise<T>
): Promise<T | null> {
  const ref = String(enrolmentId || '').trim().toLowerCase();
  if (!ref || !/^enr-/i.test(ref)) return fn();

  const lockKey = `da-inv:${ref}`;
  const client = await pool.connect();
  let held = false;
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (Date.now() < deadline) {
      const res = await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS locked`, [lockKey]);
      if (res.rows[0]?.locked) { held = true; break; }
      await new Promise(r => setTimeout(r, 500));
    }
    if (!held) return null;
    return await fn();
  } finally {
    if (held) {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => {});
    }
    client.release();
  }
}

/** Read an invoice from QuickBooks. Returns null when it no longer exists. Throws on any other error. */
async function readInvoiceOrNull(invoiceId: string): Promise<Awaited<ReturnType<typeof qboReadInvoice>> | null> {
  try {
    return await qboReadInvoice(undefined, invoiceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const missing = msg.includes('610') || msg.toLowerCase().includes('not found');
    if (missing) return null;
    throw err;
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

/** Main tax invoice. Ownership is checked against the learner, as before. */
async function removeMain(row: RowLike, dryRun: boolean): Promise<ActionResult> {
  const base = { kind: 'main' as const };
  const invoiceId = clean(row.invoice_id);
  if (!invoiceId) {
    return { ...base, docNumber: null, outcome: 'none', success: true, invoiceKept: false, message: 'No main invoice attached.' };
  }
  // "MANUAL" records that the learner was billed outside the system. Not a QuickBooks id.
  if (invoiceId.toUpperCase() === 'MANUAL') {
    return { ...base, docNumber: row.invoice_doc_number, outcome: 'none', success: true, invoiceKept: true, message: 'Marked as billed manually, so there is no QuickBooks invoice to remove.' };
  }

  let invoice: Awaited<ReturnType<typeof qboReadInvoice>> | null;
  try {
    invoice = await readInvoiceOrNull(invoiceId);
  } catch (err) {
    return { ...base, docNumber: row.invoice_doc_number, outcome: 'failed', success: false, invoiceKept: true, message: `Could not read invoice ${invoiceId} from QuickBooks: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!invoice) {
    if (!dryRun) await unlinkMain(row.id, row.enrolment_id);
    return { ...base, docNumber: row.invoice_doc_number, outcome: 'gone', success: true, invoiceKept: false, message: 'Main invoice no longer exists in QuickBooks. The dead link was cleared.' };
  }

  const raw = invoice.raw as Record<string, unknown> | undefined;
  const docNumber = String(raw?.DocNumber ?? row.invoice_doc_number ?? '') || null;
  const ours = daInvoiceBelongsTo(raw, {
    applicationId: realApplicationId(row.application_id),
    enrolmentId: row.enrolment_id,
    traineeName: row.trainee_name,
    courseRunId: row.course_run_id,
  });

  if (!ours) {
    if (!dryRun) await unlinkMain(row.id, row.enrolment_id);
    const billedTo =
      String((raw?.CustomerRef as { name?: unknown } | undefined)?.name ?? '').trim() ||
      String((raw?.BillEmail as { Address?: unknown } | undefined)?.Address ?? '').trim();
    return {
      ...base, docNumber, outcome: 'unlinked_foreign', success: true, invoiceKept: true,
      message:
        `Main invoice ${docNumber || invoiceId} belongs to a different learner` +
        (billedTo ? ` (${billedTo})` : '') +
        '. It was left untouched in QuickBooks and only unlinked here.',
    };
  }

  if (isSettled(raw)) {
    if (!dryRun) await unlinkMain(row.id, row.enrolment_id);
    return {
      ...base, docNumber, outcome: 'unlinked_paid', success: true, invoiceKept: true,
      message: `Main invoice ${docNumber || invoiceId} has a payment against it, so it was kept in QuickBooks and only unlinked here.`,
    };
  }

  if (!invoice.syncToken) {
    return { ...base, docNumber, outcome: 'failed', success: false, invoiceKept: true, message: `QuickBooks did not return a sync token for main invoice ${docNumber || invoiceId}; nothing was changed.` };
  }

  if (dryRun) {
    return { ...base, docNumber, outcome: 'would_delete', success: true, invoiceKept: false, message: `Main invoice ${docNumber || invoiceId} would be deleted from QuickBooks and unlinked.` };
  }

  try {
    await qboDeleteInvoice(undefined, invoiceId, invoice.syncToken);
  } catch (err) {
    return { ...base, docNumber, outcome: 'failed', success: false, invoiceKept: true, message: `Could not delete main invoice ${docNumber || invoiceId}: ${err instanceof Error ? err.message : String(err)}` };
  }
  await unlinkMain(row.id, row.enrolment_id);
  return { ...base, docNumber, outcome: 'deleted', success: true, invoiceKept: false, message: `Main invoice ${docNumber || invoiceId} was deleted from QuickBooks and unlinked.` };
}

/**
 * Grant or SFC invoice. These belong to WSG, not the learner, so the learner-ownership
 * check does not apply. The guard is the invoice number: it must be the one stored on
 * this row, or it is kept untouched.
 */
async function removeGrantOrSfc(kind: 'grant' | 'sfc', row: RowLike, dryRun: boolean): Promise<ActionResult> {
  const invoiceId = clean(kind === 'grant' ? row.grant_invoice_id : row.sfc_invoice_id);
  const storedDoc = clean(kind === 'grant' ? row.grant_invoice_doc_number : row.sfc_invoice_doc_number) || null;
  const label = kind === 'grant' ? 'Grant' : 'SFC';
  const clear = () => (kind === 'grant' ? unlinkGrant(row.id) : unlinkSfc(row.id));

  if (!invoiceId) {
    return { kind, docNumber: storedDoc, outcome: 'none', success: true, invoiceKept: false, message: `No ${label} invoice attached.` };
  }
  if (invoiceId.toUpperCase() === 'MANUAL') {
    return { kind, docNumber: storedDoc, outcome: 'none', success: true, invoiceKept: true, message: `${label} invoice marked manually, so there is no QuickBooks invoice to remove.` };
  }

  let invoice: Awaited<ReturnType<typeof qboReadInvoice>> | null;
  try {
    invoice = await readInvoiceOrNull(invoiceId);
  } catch (err) {
    return { kind, docNumber: storedDoc, outcome: 'failed', success: false, invoiceKept: true, message: `Could not read ${label} invoice ${invoiceId} from QuickBooks: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!invoice) {
    if (!dryRun) await clear();
    return { kind, docNumber: storedDoc, outcome: 'gone', success: true, invoiceKept: false, message: `${label} invoice no longer exists in QuickBooks. The dead link was cleared.` };
  }

  const raw = invoice.raw as Record<string, unknown> | undefined;
  const docNumber = String(raw?.DocNumber ?? storedDoc ?? '') || null;
  if (!storedDoc || docNumber !== storedDoc) {
    return { kind, docNumber, outcome: 'kept_mismatch', success: true, invoiceKept: true, message: `${label} invoice ${docNumber || invoiceId} is not the one stored on this application (${storedDoc || 'no number stored'}). Kept untouched.` };
  }

  if (isSettled(raw)) {
    if (!dryRun) await clear();
    return { kind, docNumber, outcome: 'unlinked_paid', success: true, invoiceKept: true, message: `${label} invoice ${docNumber} has a payment against it, so it was kept in QuickBooks and only unlinked here.` };
  }

  if (!invoice.syncToken) {
    return { kind, docNumber, outcome: 'failed', success: false, invoiceKept: true, message: `QuickBooks did not return a sync token for ${label} invoice ${docNumber}; nothing was changed.` };
  }

  if (dryRun) {
    return { kind, docNumber, outcome: 'would_delete', success: true, invoiceKept: false, message: `${label} invoice ${docNumber} would be deleted from QuickBooks and unlinked.` };
  }

  try {
    await qboDeleteInvoice(undefined, invoiceId, invoice.syncToken);
  } catch (err) {
    return { kind, docNumber, outcome: 'failed', success: false, invoiceKept: true, message: `Could not delete ${label} invoice ${docNumber}: ${err instanceof Error ? err.message : String(err)}` };
  }
  await clear();
  return { kind, docNumber, outcome: 'deleted', success: true, invoiceKept: false, message: `${label} invoice ${docNumber} was deleted from QuickBooks and unlinked.` };
}

async function removeRow(row: RowLike, kinds: Kind[], dryRun: boolean): Promise<ActionResult[]> {
  const actions: ActionResult[] = [];
  for (const kind of kinds) {
    if (kind === 'main') actions.push(await removeMain(row, dryRun));
    else actions.push(await removeGrantOrSfc(kind, row, dryRun));
  }
  return actions;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const { applicationIds, invoices, selections, dryRun } = req.body || {};

  // Preferred shape: `selections`, one entry per row with that row's own invoices.
  // Legacy shape: `applicationIds` plus one `invoices` list shared by every row.
  let plan: { id: string; kinds: Kind[] }[];
  if (Array.isArray(selections) && selections.length > 0) {
    plan = selections.map((s: any) => ({
      id: String(s?.applicationId ?? '').trim(),
      kinds: Array.isArray(s?.invoices) ? (s.invoices as unknown[]).filter((k): k is Kind => KINDS.includes(k as Kind)) : [],
    }));
    if (!selections.every((s: any) => Array.isArray(s?.invoices) && s.invoices.every((k: unknown) => KINDS.includes(k as Kind)))) {
      return res.status(400).json({ success: false, error: "each selection's invoices must be any of 'main', 'grant', 'sfc'" });
    }
  } else {
    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      return res.status(400).json({ success: false, error: 'selections or applicationIds is required' });
    }
    const requested: unknown[] = Array.isArray(invoices) && invoices.length > 0 ? invoices : ['main'];
    if (!requested.every((k): k is Kind => KINDS.includes(k as Kind))) {
      return res.status(400).json({ success: false, error: "invoices must be any of 'main', 'grant', 'sfc'" });
    }
    const kinds = KINDS.filter(k => requested.includes(k));
    plan = applicationIds.map((v: unknown) => ({ id: String(v ?? '').trim(), kinds }));
  }

  if (plan.length > MAX_ROWS_PER_CALL) {
    return res.status(400).json({
      success: false,
      error:
        `Too many rows in one go (${plan.length}). ` +
        `Each row talks to QuickBooks, so remove at most ${MAX_ROWS_PER_CALL} at a time.`,
    });
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!plan.every(p => UUID.test(p.id))) {
    return res.status(400).json({ success: false, error: 'applicationIds must all be application row ids' });
  }
  if (plan.some(p => p.kinds.length === 0)) {
    return res.status(400).json({ success: false, error: 'each row needs at least one invoice to remove' });
  }
  const ids = plan.map(p => p.id);
  const kindsById = new Map(plan.map(p => [p.id, p.kinds]));
  // Preview unless the caller says otherwise: a removal must be asked for explicitly.
  const preview = dryRun !== false;

  try {
    const rowsRes = await pool.query(
      `SELECT id, application_id, trainee_name, trainee_id, course_run_id, enrolment_id,
              invoice_id, invoice_doc_number, invoice_drive_web_view_link,
              grant_invoice_id, grant_invoice_doc_number, sfc_invoice_id, sfc_invoice_doc_number
         FROM da_application
        WHERE id = ANY($1::uuid[])`,
      [ids]
    );

    const results: {
      id: string;
      applicationId: string | null;
      traineeName: string | null;
      success: boolean;
      actions: ActionResult[];
    }[] = [];

    // Sequential on purpose: each row makes QuickBooks calls, and parallel deletes invite throttling.
    for (const row of rowsRes.rows as RowLike[]) {
      try {
        const kinds = kindsById.get(row.id) || [];
        const actions = await withEnrolmentInvoiceLock(row.enrolment_id, () => removeRow(row, kinds, preview));
        results.push({
          id: row.id,
          applicationId: row.application_id,
          traineeName: row.trainee_name,
          success: actions === null ? true : actions.every(a => a.success),
          actions:
            actions ??
            kinds.map(kind => ({
              kind,
              docNumber: null,
              outcome: 'none' as Outcome,
              success: true,
              invoiceKept: true,
              message: 'An invoice is being generated for this learner right now, so nothing was changed. Try again in a moment.',
            })),
        });
      } catch (err) {
        results.push({
          id: row.id,
          applicationId: row.application_id,
          traineeName: row.trainee_name,
          success: false,
          actions: [{
            kind: kindsById.get(row.id)?.[0] ?? 'main',
            docNumber: null,
            outcome: 'failed',
            success: false,
            invoiceKept: true,
            message: err instanceof Error ? err.message : String(err),
          }],
        });
      }
    }

    const all = results.flatMap(r => r.actions);
    const summary = {
      preview,
      wouldDelete: all.filter(a => a.outcome === 'would_delete').length,
      deleted: all.filter(a => a.outcome === 'deleted').length,
      kept: all.filter(a => a.invoiceKept && a.success).length,
      alreadyGone: all.filter(a => a.outcome === 'gone').length,
      busy: all.filter(a => a.message.includes('being generated')).length,
      failed: all.filter(a => !a.success).length,
    };

    return res.status(200).json({ success: true, summary, results });
  } catch (err) {
    console.error('[da-remove-invoice]', err);
    return res
      .status(500)
      .json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'finance'] });
