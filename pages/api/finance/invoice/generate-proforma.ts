import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../../lib/db';
import { generateProformaForEnrollment } from '../../../../lib/services/proformaInvoiceService';

export const config = {
  maxDuration: 300,
  api: { responseLimit: false },
};

/**
 * POST /api/finance/invoice/generate-proforma
 * Bulk-generates the proforma of every chosen enrolment missing a pro_forma_url, through the Proforma
 * Invoice Subflow (lib/services/proformaInvoiceService.ts → lib/proforma): built in the TMS, the signed
 * link and the proforma number saved on the enrolment. No Google Doc template, no Google Drive copy.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { courseTitle, startDate, endDate, courseRun, courseCode, name, enrollmentIds } = req.body || {};

  try {
    const conditions: string[] = ['e.pro_forma_url IS NULL'];
    const params: (string | string[])[] = [];
    let paramIndex = 1;

    if (Array.isArray(enrollmentIds) && enrollmentIds.length > 0) {
      conditions.push(`e.id = ANY($${paramIndex}::uuid[])`);
      params.push(enrollmentIds);
      paramIndex++;
    } else {
      if (courseRun && typeof courseRun === 'string' && courseRun.trim()) {
        conditions.push(`cr.course_run_id ILIKE $${paramIndex}`);
        params.push(`%${courseRun.trim()}%`);
        paramIndex++;
      }
      if (courseCode && typeof courseCode === 'string' && courseCode.trim()) {
        conditions.push(`c.course_code ILIKE $${paramIndex}`);
        params.push(`%${courseCode.trim()}%`);
        paramIndex++;
      }
      if (courseTitle && typeof courseTitle === 'string' && courseTitle.trim()) {
        conditions.push(`c.title ILIKE $${paramIndex}`);
        params.push(`%${courseTitle.trim()}%`);
        paramIndex++;
      }
      if (startDate && typeof startDate === 'string') {
        conditions.push(`cr.start_date >= $${paramIndex}::date`);
        params.push(startDate);
        paramIndex++;
      }
      if (endDate && typeof endDate === 'string') {
        conditions.push(`cr.end_date <= $${paramIndex}::date`);
        params.push(endDate);
        paramIndex++;
      }
      if (name && typeof name === 'string' && name.trim()) {
        conditions.push(`u.full_name ILIKE $${paramIndex}`);
        params.push(`%${name.trim()}%`);
        paramIndex++;
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
        e.id AS enrollment_id,
        e.enrolment_id,
        u.full_name,
        c.title AS course_title,
        c.course_code,
        c.course_fees_exclude_gst,
        cr.start_date::text
      FROM enrollment e
      JOIN app_user u ON u.id = e.user_id
      JOIN course_run cr ON cr.id = e.course_run_id
      JOIN course c ON c.id = e.course_id
      ${whereClause}
      ORDER BY e.enrolment_date DESC NULLS LAST`,
      params
    );

    const enrollments = result.rows;
    const isStream = req.query.stream === 'true';

    if (enrollments.length === 0) {
      if (isStream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        res.write(`data: ${JSON.stringify({ type: 'complete', generated: 0, errors: 0, total: 0, message: 'No enrollments need syncing.' })}\n\n`);
        (res as any).flush?.();
        res.end();
        return;
      }
      return res.status(200).json({ success: true, generated: 0, skipped: 0, errors: 0, message: 'No enrollments need syncing.' });
    }

    if (isStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Content-Encoding', 'none');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ type: 'start', total: enrollments.length })}\n\n`);
      if (typeof (res as any).flush === 'function') (res as any).flush();
    }

    let generated = 0;
    let errored = 0;

    for (const enr of enrollments) {
      const out = await generateProformaForEnrollment(enr.enrollment_id);
      if (out.status === 'error') {
        errored++;
        console.error(`[generate-proforma] Failed for ${enr.enrolment_id || enr.enrollment_id}:`, out.error);
      } else if (out.status === 'generated') {
        generated++;
      }
      if (isStream) {
        res.write(`data: ${JSON.stringify({
          type: 'progress', current: generated + errored, total: enrollments.length, generated, errors: errored, name: enr.full_name,
          ...(out.status === 'error' ? { errorDetail: out.error } : {}),
        })}\n\n`);
        (res as any).flush?.();
      }
    }

    if (isStream) {
      res.write(`data: ${JSON.stringify({ type: 'complete', generated, errors: errored, total: enrollments.length, message: `Generated ${generated} invoice(s), ${errored} error(s).` })}\n\n`);
      (res as any).flush?.();
      res.end();
      return;
    }

    return res.status(200).json({
      success: true, generated, skipped: 0, errors: errored, total: enrollments.length,
      message: `Generated ${generated} invoice(s), ${errored} error(s).`,
    });
  } catch (error: any) {
    console.error('[generate-proforma] Error:', error);
    if (req.query.stream === 'true') {
      try { res.write(`data: ${JSON.stringify({ type: 'error', message: error?.message || 'Generation failed' })}\n\n`); res.end(); } catch (_) {}
      return;
    }
    return res.status(500).json({ success: false, error: error?.message || 'Generation failed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
