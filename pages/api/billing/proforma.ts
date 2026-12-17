import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { generateProformaForEnrollment } from '../../../lib/services/proformaInvoiceService';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/billing/proforma { enrollment_id } → remake the proforma of one enrolment (Finance →
 * ProForma Invoice → Regenerate). The Proforma Invoice Subflow builds it in the TMS (lib/proforma); the
 * enrolment's old link is cleared first so the generator does not skip it, and gets the new link.
 * Replaces the old Google Doc template download (2026-12-18), which no screen used and which failed for
 * Regenerate because it wanted the learner's details in the request.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const enrollmentId = String(req.body?.enrollment_id || '').trim();
  if (!UUID_RE.test(enrollmentId)) return res.status(400).json({ error: 'enrollment_id is required' });
  try {
    await pool.query('UPDATE enrollment SET pro_forma_url = NULL WHERE id = $1', [enrollmentId]);
    const out = await generateProformaForEnrollment(enrollmentId);
    if (out.status === 'generated') {
      return res.status(200).json({ success: true, invoiceNumber: out.invoiceNumber, url: out.driveUrl });
    }
    return res.status(out.status === 'skipped' ? 409 : 500).json({
      success: false, error: out.status === 'skipped' ? `Not made: ${out.reason}` : out.error,
    });
  } catch (err: any) {
    console.error('[billing/proforma] Error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to make the proforma' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
