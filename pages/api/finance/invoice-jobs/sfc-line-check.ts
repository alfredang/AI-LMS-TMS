import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@/lib/db';
import { qboFindInvoiceByDocNumber } from '@/lib/services/qboInvoiceService';
import { ensureInvoiceJobSfcColumns } from '@/lib/services/invoiceJobs';
import { classifySfcLines, type SfcKind } from '@/lib/quickbooks/sfcLineRule';

/**
 * POST /api/finance/invoice-jobs/sfc-line-check
 * Body: { enrolmentIds: string[], dryRun?: boolean }   (max 50)
 *
 * Reads each non-direct invoice from QuickBooks (read-only) and records on its job whether it carries
 * the SkillsFuture Credit line: 'line' (a negative SFC amount line), 'text_only' (SFC wording with no
 * amount line, the older form), or 'none'. Writes only invoice_jobs in our database, never QuickBooks.
 * dryRun defaults to TRUE: results are shown, nothing is saved.
 */

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const dryRun = req.body?.dryRun !== false;
  const ids: string[] = Array.isArray(req.body?.enrolmentIds)
    ? [...new Set(req.body.enrolmentIds.map((x: unknown) => String(x ?? '').trim().toLowerCase()).filter(Boolean))] as string[]
    : [];
  if (ids.length === 0) {
    return res.status(400).json({ success: false, error: 'enrolmentIds is required' });
  }
  if (ids.length > 50) {
    return res.status(400).json({ success: false, error: 'Maximum 50 enrolments per request' });
  }

  try {
    await ensureInvoiceJobSfcColumns();
    const jobs = await pool.query(
      `SELECT id::text AS id, enrolment_id, qbo_doc_number
       FROM public.invoice_jobs
       WHERE LOWER(TRIM(COALESCE(enrolment_id, ''))) = ANY($1::text[])
         AND status = 'done' AND TRIM(COALESCE(qbo_doc_number, '')) <> ''`,
      [ids]
    );

    const results: { enrolmentId: string; docNumber: string; outcome: string; kind?: SfcKind; amount?: number; message?: string }[] = [];
    for (const job of jobs.rows) {
      const docNumber = String(job.qbo_doc_number).trim();
      try {
        const inv: any = await qboFindInvoiceByDocNumber(undefined, docNumber);
        if (!inv) {
          results.push({ enrolmentId: job.enrolment_id, docNumber, outcome: 'not_found', message: 'Invoice not found in QuickBooks' });
          continue;
        }
        const { kind, amount } = classifySfcLines(inv.raw);
        if (!dryRun) {
          await pool.query(
            `UPDATE public.invoice_jobs SET sfc_line_kind = $2, sfc_line_amount = $3, sfc_line_checked_at = now() WHERE id = $1`,
            [job.id, kind, kind === 'line' ? -amount : 0]
          );
        }
        results.push({ enrolmentId: job.enrolment_id, docNumber, outcome: dryRun ? 'preview' : 'saved', kind, amount });
      } catch (err) {
        results.push({
          enrolmentId: job.enrolment_id, docNumber, outcome: 'failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return res.status(200).json({ success: results.every((r) => r.outcome !== 'failed'), dryRun, results });
  } catch (err) {
    console.error('[finance/invoice-jobs/sfc-line-check] error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Check failed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
