import { withAuth } from '@lib/auth/withAuth';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { parseAddressList } from '../../../lib/email/fundedClassEmailRule';
import { NextApiRequest, NextApiResponse } from 'next';
import { REQUEST_BODY, REQUEST_SUBJECT } from '../../../lib/email/certificateRequestTemplate';

/**
 * Certificate (Congratulations and Certificate) email template. Each learner's email goes To the
 * learner's registered email(s) with their own certificate attached, Cc this template's CC
 * (lib/services/certificateDelivery.ts).
 */
async function ensureColumns() {
  for (const col of ['subject', 'body', 'cc', 'request_subject', 'request_body']) {
    await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS certificate_email_${col} TEXT`);
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  await cors(req, res);

  if (req.method === 'GET') {
    try {
      await ensureColumns();
      const result = await pool.query('SELECT certificate_email_subject, certificate_email_body, certificate_email_cc, certificate_email_request_subject, certificate_email_request_body FROM training_provider ORDER BY created_at ASC NULLS LAST LIMIT 1');
      const row = result.rows[0] || {};
      return res.status(200).json({
        success: true,
        data: {
          certificateEmailSubject: row.certificate_email_subject ?? null,
          certificateEmailBody: row.certificate_email_body ?? null,
          certificateEmailCc: row.certificate_email_cc ?? null,
          requestSubject: row.certificate_email_request_subject || REQUEST_SUBJECT,
          requestBody: row.certificate_email_request_body || REQUEST_BODY,
        },
      });
    } catch (error) {
      console.error('Error fetching certificate email template:', error);
      return res.status(500).json({ success: false, error: 'Failed to fetch certificate email template' });
    }
  }

  if (req.method === 'PUT') {
    try {
      if (req.body?.template === 'certificate_request') {
        const { requestSubject, requestBody } = req.body;
        if (typeof requestSubject !== 'string' || !requestSubject.trim() || /[\r\n]/.test(requestSubject)
          || typeof requestBody !== 'string' || !requestBody.includes('{LEARNER_NAME}') || !requestBody.includes('{CERTIFICATE_LINKS}')) {
          return res.status(400).json({ success: false, error: 'Enter a one-line subject and include {LEARNER_NAME} and {CERTIFICATE_LINKS} in the body.' });
        }
        await ensureColumns();
        await pool.query('UPDATE training_provider SET certificate_email_request_subject=$1, certificate_email_request_body=$2',
          [requestSubject.trim(), requestBody.trim()]);
        return res.status(200).json({ success: true });
      }
      const { certificateEmailSubject, certificateEmailBody, certificateEmailCc } = req.body;

      if (typeof certificateEmailSubject !== 'string' || typeof certificateEmailBody !== 'string') {
        return res.status(400).json({ success: false, error: 'certificateEmailSubject and certificateEmailBody must be strings' });
      }
      if (certificateEmailCc != null && typeof certificateEmailCc !== 'string') {
        return res.status(400).json({ success: false, error: 'certificateEmailCc must be a string' });
      }
      const bad = parseAddressList(certificateEmailCc).invalid;
      if (bad.length) return res.status(400).json({ success: false, error: `Not an email address: ${bad.join(', ')}` });

      await ensureColumns();
      await pool.query(
        'UPDATE training_provider SET certificate_email_subject = $1, certificate_email_body = $2, certificate_email_cc = $3',
        [certificateEmailSubject, certificateEmailBody, certificateEmailCc || '']
      );

      return res.status(200).json({ success: true, message: 'Certificate email template updated successfully' });
    } catch (error) {
      console.error('Error updating certificate email template:', error);
      return res.status(500).json({ success: false, error: 'Failed to update certificate email template' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
