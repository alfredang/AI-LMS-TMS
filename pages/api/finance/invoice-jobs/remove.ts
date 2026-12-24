import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@/lib/db';
import { qboReadInvoice, qboFindInvoiceByDocNumber, qboDeleteInvoice } from '@/lib/services/qboInvoiceService';
import { deleteBlocker } from '@/lib/services/cancelInvoiceSafety';
import { getInvoiceJobByEnrolmentId, courseRunIdForEnrolment } from '@/lib/services/invoiceJobs';

/**
 * POST /api/finance/invoice-jobs/remove
 * Body: { selections: [{ enrolmentId: string, invoices: ('main' | 'grant')[] }], dryRun?: boolean }
 *   (or legacy { enrolmentIds, invoices } applying the same ticks to every enrolment)
 *
 * Removes a non-direct (Consolidated Finance) learner's main tax invoice and/or grant (GRN) invoice
 * from QuickBooks, then clears the job so Generate Invoice makes new ones.
 *
 * dryRun defaults to TRUE: nothing is deleted until the caller sends dryRun: false.
 * An invoice is deleted only when deleteBlocker (lib/services/cancelInvoiceSafety.ts) allows it:
 * unpaid, the expected DocNumber, the course run cited (main), SSG/WSG as customer (grant), and not
 * a group invoice. Anything else is kept and reported. The Drive copies are unlinked, never deleted.
 */

type Kind = 'main' | 'grant';
type Outcome =
  | 'none'
  | 'would_delete'
  | 'deleted'
  | 'gone'
  | 'kept_blocked'
  | 'kept_shared'
  | 'busy'
  | 'failed';

interface ActionResult {
  enrolmentId: string;
  kind: Kind;
  docNumber: string | null;
  outcome: Outcome;
  success: boolean;
  message: string;
}

const MAX_ENROLMENTS = 10;
const LOCK_WAIT_MS = 5_000;

function clean(v: unknown): string {
  return String(v ?? '').trim();
}

function isMissingInvoice(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('610') || msg.toLowerCase().includes('not found');
}

async function readMainOrNull(invoiceId: string) {
  try {
    return await qboReadInvoice(undefined, invoiceId);
  } catch (err) {
    if (isMissingInvoice(err)) return null;
    throw err;
  }
}

async function findGrantOrNull(docNumber: string) {
  try {
    return await qboFindInvoiceByDocNumber(undefined, docNumber);
  } catch (err) {
    if (isMissingInvoice(err)) return null;
    throw err;
  }
}

async function clearMain(jobId: string): Promise<void> {
  await pool.query(
    `UPDATE public.invoice_jobs
     SET qbo_invoice_id = NULL, qbo_doc_number = NULL, invoice_no = NULL,
         drive_file_id = NULL, drive_web_view_link = NULL,
         invoice_sent_at = NULL, invoice_sent_to = NULL, updated_at = now()
     WHERE id = $1`,
    [jobId]
  );
}

async function clearGrant(jobId: string): Promise<void> {
  await pool.query(
    `UPDATE public.invoice_jobs
     SET grn_doc_number = NULL, grn_drive_file_id = NULL, grn_drive_web_view_link = NULL, updated_at = now()
     WHERE id = $1`,
    [jobId]
  );
}

async function removeMain(enrolmentId: string, job: any, dryRun: boolean): Promise<ActionResult> {
  const base = { enrolmentId, kind: 'main' as const, docNumber: clean(job.qbo_doc_number) || null };
  const invoiceId = clean(job.qbo_invoice_id);
  if (!invoiceId) {
    return { ...base, outcome: 'none', success: true, message: 'No main invoice on this job.' };
  }

  const shared = await pool.query(
    `SELECT enrolment_id FROM public.invoice_jobs
     WHERE qbo_invoice_id = $1 AND id <> $2 AND status <> 'cancelled' LIMIT 3`,
    [invoiceId, job.id]
  );
  if (shared.rows.length) {
    return {
      ...base, outcome: 'kept_shared', success: true,
      message: `Main invoice ${base.docNumber || invoiceId} is also billed for ${shared.rows.map((r) => r.enrolment_id).join(', ')}. Kept.`,
    };
  }

  const courseRunId = await courseRunIdForEnrolment(enrolmentId).catch(() => null);
  if (!courseRunId) {
    return {
      ...base, outcome: 'kept_blocked', success: true,
      message: `Course run of ${enrolmentId} is unknown, so the main invoice cannot be confirmed as its own. Kept.`,
    };
  }

  let invoice: Awaited<ReturnType<typeof readMainOrNull>>;
  try {
    invoice = await readMainOrNull(invoiceId);
  } catch (err) {
    return {
      ...base, outcome: 'failed', success: false,
      message: `Could not read main invoice ${invoiceId} from QuickBooks: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!invoice) {
    if (!dryRun) await clearMain(job.id);
    return { ...base, outcome: 'gone', success: true, message: 'Main invoice no longer exists in QuickBooks. The dead link was cleared.' };
  }

  const docNumber = clean((invoice.raw as any)?.DocNumber) || base.docNumber;
  const blocked = deleteBlocker(invoice.raw, { docNumber: base.docNumber, courseRunId });
  if (blocked) {
    return { ...base, docNumber, outcome: 'kept_blocked', success: true, message: `Main: ${blocked}` };
  }
  if (!invoice.syncToken) {
    return { ...base, docNumber, outcome: 'failed', success: false, message: `QuickBooks returned no sync token for main invoice ${docNumber}; nothing changed.` };
  }
  if (dryRun) {
    return { ...base, docNumber, outcome: 'would_delete', success: true, message: `Main invoice ${docNumber} would be deleted from QuickBooks.` };
  }

  try {
    await qboDeleteInvoice(undefined, invoiceId, invoice.syncToken);
  } catch (err) {
    return {
      ...base, docNumber, outcome: 'failed', success: false,
      message: `Could not delete main invoice ${docNumber}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  await clearMain(job.id);
  return { ...base, docNumber, outcome: 'deleted', success: true, message: `Main invoice ${docNumber} deleted from QuickBooks.` };
}

async function removeGrant(enrolmentId: string, job: any, dryRun: boolean): Promise<ActionResult> {
  const docNumber = clean(job.grn_doc_number) || null;
  const base = { enrolmentId, kind: 'grant' as const, docNumber };
  if (!docNumber) {
    return { ...base, outcome: 'none', success: true, message: 'No grant invoice on this job.' };
  }

  let found: Awaited<ReturnType<typeof findGrantOrNull>>;
  try {
    found = await findGrantOrNull(docNumber);
  } catch (err) {
    return {
      ...base, outcome: 'failed', success: false,
      message: `Could not look up grant invoice ${docNumber} in QuickBooks: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!found) {
    if (!dryRun) await clearGrant(job.id);
    return { ...base, outcome: 'gone', success: true, message: `Grant invoice ${docNumber} no longer exists in QuickBooks. The dead link was cleared.` };
  }

  const blocked = deleteBlocker(found.raw, { docNumber, wsgCustomer: true });
  if (blocked) {
    return { ...base, outcome: 'kept_blocked', success: true, message: `Grant: ${blocked}` };
  }
  if (!found.syncToken) {
    return { ...base, outcome: 'failed', success: false, message: `QuickBooks returned no sync token for grant invoice ${docNumber}; nothing changed.` };
  }
  if (dryRun) {
    return { ...base, outcome: 'would_delete', success: true, message: `Grant invoice ${docNumber} would be deleted from QuickBooks.` };
  }

  try {
    await qboDeleteInvoice(undefined, found.id, found.syncToken);
  } catch (err) {
    return {
      ...base, outcome: 'failed', success: false,
      message: `Could not delete grant invoice ${docNumber}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  await clearGrant(job.id);
  return { ...base, outcome: 'deleted', success: true, message: `Grant invoice ${docNumber} deleted from QuickBooks.` };
}

/**
 * Runs the removals for one enrolment under an advisory lock, so Generate and Remove cannot interleave.
 * A job that is running is left alone.
 */
async function removeForEnrolment(enrolmentId: string, kinds: Kind[], dryRun: boolean): Promise<ActionResult[]> {
  const job = await getInvoiceJobByEnrolmentId(enrolmentId);
  if (!job) {
    return kinds.map((kind) => ({
      enrolmentId, kind, docNumber: null, outcome: 'none' as const, success: true, message: 'No invoice job for this enrolment.',
    }));
  }
  if (job.status === 'running') {
    return kinds.map((kind) => ({
      enrolmentId, kind, docNumber: null, outcome: 'busy' as const, success: false, message: 'Invoice job is running. Try again when it finishes.',
    }));
  }

  const lockKey = `non-da-inv:${enrolmentId.toLowerCase()}`;
  const client = await pool.connect();
  let held = false;
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (Date.now() < deadline) {
      const r = await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS locked`, [lockKey]);
      if (r.rows[0]?.locked) { held = true; break; }
      await new Promise((res) => setTimeout(res, 500));
    }
    if (!held) {
      return kinds.map((kind) => ({
        enrolmentId, kind, docNumber: null, outcome: 'busy' as const, success: false, message: 'Another invoice action is running for this learner. Try again.',
      }));
    }

    const results: ActionResult[] = [];
    // Re-read the job after taking the lock: a concurrent Generate may have changed it.
    const fresh = (await getInvoiceJobByEnrolmentId(enrolmentId)) ?? job;
    if (kinds.includes('main')) results.push(await removeMain(enrolmentId, fresh, dryRun));
    if (kinds.includes('grant')) {
      const latest = (await getInvoiceJobByEnrolmentId(enrolmentId)) ?? fresh;
      results.push(await removeGrant(enrolmentId, latest, dryRun));
    }

    // After a real removal, set the job so the runner does not pick it up, and Generate Invoice makes new ones.
    const changed = !dryRun && results.some((r) => r.outcome === 'deleted' || r.outcome === 'gone');
    if (changed) {
      const note = `Invoice removed by ${results.filter((r) => r.outcome === 'deleted' || r.outcome === 'gone').map((r) => r.kind).join(' and ')}; press Generate Invoice to make new ones.`;
      await pool.query(
        `UPDATE public.invoice_jobs SET status = 'cancelled', last_error = $2, updated_at = now() WHERE id = $1`,
        [job.id, note]
      );
    }
    return results;
  } finally {
    if (held) await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => {});
    client.release();
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const dryRun = req.body?.dryRun !== false;
  const valid: Kind[] = ['main', 'grant'];
  const pairs: { enrolmentId: string; kinds: Kind[] }[] = [];

  if (Array.isArray(req.body?.selections)) {
    for (const s of req.body.selections) {
      const enrolmentId = clean(s?.enrolmentId);
      const kinds = (Array.isArray(s?.invoices) ? s.invoices : []).filter((k: unknown): k is Kind => valid.includes(k as Kind));
      if (enrolmentId && kinds.length) pairs.push({ enrolmentId, kinds: [...new Set<Kind>(kinds)] });
    }
  } else if (Array.isArray(req.body?.enrolmentIds)) {
    const kinds = (Array.isArray(req.body?.invoices) ? req.body.invoices : []).filter((k: unknown): k is Kind => valid.includes(k as Kind));
    for (const x of req.body.enrolmentIds) {
      const enrolmentId = clean(x);
      if (enrolmentId && kinds.length) pairs.push({ enrolmentId, kinds: [...new Set<Kind>(kinds)] });
    }
  }

  if (pairs.length === 0) {
    return res.status(400).json({ success: false, error: 'Select at least one enrolment with a main or grant invoice to remove' });
  }
  if (pairs.length > MAX_ENROLMENTS) {
    return res.status(400).json({ success: false, error: `Maximum ${MAX_ENROLMENTS} enrolments per request` });
  }

  try {
    const results: ActionResult[] = [];
    for (const p of pairs) {
      results.push(...(await removeForEnrolment(p.enrolmentId, p.kinds, dryRun)));
    }
    const failed = results.filter((r) => !r.success).length;
    return res.status(200).json({ success: failed === 0, dryRun, results });
  } catch (err) {
    console.error('[finance/invoice-jobs/remove] error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Remove failed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
