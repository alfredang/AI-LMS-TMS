import { withAuth } from '@lib/auth/withAuth';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { parseAddressList } from '../../../lib/email/fundedClassEmailRule';
import { NextApiRequest, NextApiResponse } from 'next';

/**
 * Certificate (Congratulations and Certificate) email template.
 * To: when set (e.g. the support mailbox), each learner's certificate email goes To it with the
 * learner in Bcc (lib/services/certificateDelivery.ts); blank = To the learner.
 */
async function ensureColumns() {
  for (const col of ['subject', 'body', 'cc', 'to']) {
    await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS certificate_email_${col} TEXT`);
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  await cors(req, res);

  if (req.method === 'GET') {
    try {
      await ensureColumns();
      const result = await pool.query('SELECT certificate_email_subject, certificate_email_body, certificate_email_cc, certificate_email_to, support_email FROM training_provider ORDER BY created_at ASC NULLS LAST LIMIT 1');
      const row = result.rows[0] || {};
      return res.status(200).json({
        success: true,
        data: {
          certificateEmailSubject: row.certificate_email_subject ?? null,
          certificateEmailBody: row.certificate_email_body ?? null,
          certificateEmailCc: row.certificate_email_cc ?? null,
          certificateEmailTo: row.certificate_email_to || '',
          supportEmail: row.support_email || '',
        },
      });
    } catch (error) {
      console.error('Error fetching certificate email template:', error);
      return res.status(500).json({ success: false, error: 'Failed to fetch certificate email template' });
    }
  }

  if (req.method === 'PUT') {
    try {
      const { certificateEmailSubject, certificateEmailBody, certificateEmailCc, certificateEmailTo } = req.body;

      if (typeof certificateEmailSubject !== 'string' || typeof certificateEmailBody !== 'string') {
        return res.status(400).json({ success: false, error: 'certificateEmailSubject and certificateEmailBody must be strings' });
      }
      if ((certificateEmailCc != null && typeof certificateEmailCc !== 'string') || (certificateEmailTo != null && typeof certificateEmailTo !== 'string')) {
        return res.status(400).json({ success: false, error: 'certificateEmailCc and certificateEmailTo must be strings' });
      }
      const bad = [...parseAddressList(certificateEmailCc).invalid, ...parseAddressList(certificateEmailTo).invalid];
      if (bad.length) return res.status(400).json({ success: false, error: `Not an email address: ${bad.join(', ')}` });

      await ensureColumns();
      await pool.query(
        'UPDATE training_provider SET certificate_email_subject = $1, certificate_email_body = $2, certificate_email_cc = $3, certificate_email_to = COALESCE($4, certificate_email_to)',
        [certificateEmailSubject, certificateEmailBody, certificateEmailCc || '', typeof certificateEmailTo === 'string' ? certificateEmailTo.trim() : null]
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
