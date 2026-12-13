import { withAuth } from '@lib/auth/withAuth';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { parseAddressList } from '../../../lib/email/fundedClassEmailRule';
import { ConfirmationTemplateError, validateConfirmationTemplate } from '../../../lib/email/confirmationEmailTemplate';
import { NextApiRequest, NextApiResponse } from 'next';

/**
 * Trainer Welcome to TIA TMS email template (job auto_send_funded_class_trainer_welcome,
 * lib/email/fundedClassEmails.ts): sent to each trainer of a confirmed funded class, To the
 * trainer, Cc this template's CC list. Rendered by lib/email/confirmationEmailTemplate.ts.
 */
async function ensureColumns() {
  for (const col of ['subject', 'body', 'cc']) {
    await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS trainer_welcome_email_${col} TEXT`);
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  await cors(req, res);

  if (req.method === 'GET') {
    try {
      await ensureColumns();
      const row = (await pool.query('SELECT trainer_welcome_email_subject, trainer_welcome_email_body, trainer_welcome_email_cc FROM training_provider ORDER BY created_at ASC NULLS LAST LIMIT 1')).rows[0] || {};
      return res.status(200).json({
        success: true,
        data: {
          trainerWelcomeEmailSubject: row.trainer_welcome_email_subject || '',
          trainerWelcomeEmailBody: row.trainer_welcome_email_body || '',
          trainerWelcomeEmailCc: row.trainer_welcome_email_cc || '',
        },
      });
    } catch (error) {
      console.error('Error fetching trainer welcome email template:', error);
      return res.status(500).json({ success: false, error: 'Failed to fetch trainer welcome email template' });
    }
  }

  if (req.method === 'PUT') {
    try {
      const { trainerWelcomeEmailSubject, trainerWelcomeEmailBody, trainerWelcomeEmailCc } = req.body ?? {};
      if (typeof trainerWelcomeEmailSubject !== 'string' || typeof trainerWelcomeEmailBody !== 'string') {
        return res.status(400).json({ success: false, error: 'trainerWelcomeEmailSubject and trainerWelcomeEmailBody must be strings' });
      }
      if (trainerWelcomeEmailCc != null && typeof trainerWelcomeEmailCc !== 'string') {
        return res.status(400).json({ success: false, error: 'trainerWelcomeEmailCc must be a string' });
      }
      const bad = parseAddressList(trainerWelcomeEmailCc).invalid;
      if (bad.length) return res.status(400).json({ success: false, error: `Not an email address: ${bad.join(', ')}` });
      try { validateConfirmationTemplate(trainerWelcomeEmailSubject, trainerWelcomeEmailBody); } catch (e) {
        if (e instanceof ConfirmationTemplateError) return res.status(400).json({ success: false, error: e.message });
        throw e;
      }
      await ensureColumns();
      await pool.query(
        'UPDATE training_provider SET trainer_welcome_email_subject = $1, trainer_welcome_email_body = $2, trainer_welcome_email_cc = $3',
        [trainerWelcomeEmailSubject, trainerWelcomeEmailBody, trainerWelcomeEmailCc || ''],
      );
      return res.status(200).json({ success: true, message: 'Trainer welcome email template updated successfully' });
    } catch (error) {
      console.error('Error updating trainer welcome email template:', error);
      return res.status(500).json({ success: false, error: 'Failed to update trainer welcome email template' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
