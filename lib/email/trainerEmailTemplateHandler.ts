import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../db';
import { cors } from '../cors';
import { parseAddressList } from './fundedClassEmailRule';
import { ConfirmationTemplateError, validateConfirmationTemplate } from './confirmationEmailTemplate';

/**
 * GET/PUT handler for a trainer class email template (lib/email/fundedClassEmails.ts):
 *   trainer_confirmation  Trainer Class Confirmation (job auto_send_funded_class_trainer_confirmation)
 *   trainer_welcome       Trainer Welcome to TIA TMS (job auto_send_funded_class_trainer_welcome)
 * Stored as training_provider.<prefix>_email_subject / _body / _cc; the JSON fields are
 * <field>EmailSubject / <field>EmailBody / <field>EmailCc (e.g. trainerWelcomeEmailSubject).
 * Each email goes To the trainer, Cc this template's CC list.
 */
export type TrainerTemplatePrefix = 'trainer_confirmation' | 'trainer_welcome';

const FIELDS: Record<TrainerTemplatePrefix, { field: string; label: string }> = {
  trainer_confirmation: { field: 'trainerConfirmation', label: 'Trainer class confirmation email template' },
  trainer_welcome: { field: 'trainerWelcome', label: 'Trainer welcome email template' },
};

async function ensureColumns(prefix: TrainerTemplatePrefix) {
  for (const col of ['subject', 'body', 'cc']) {
    await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS ${prefix}_email_${col} TEXT`);
  }
}

export function trainerEmailTemplateHandler(prefix: TrainerTemplatePrefix) {
  const { field, label } = FIELDS[prefix];
  const keys = { subject: `${field}EmailSubject`, body: `${field}EmailBody`, cc: `${field}EmailCc` };

  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    await cors(req, res);

    if (req.method === 'GET') {
      try {
        await ensureColumns(prefix);
        const row = (await pool.query(
          `SELECT ${prefix}_email_subject AS subject, ${prefix}_email_body AS body, ${prefix}_email_cc AS cc
             FROM training_provider ORDER BY created_at ASC NULLS LAST LIMIT 1`,
        )).rows[0] || {};
        return res.status(200).json({
          success: true,
          data: { [keys.subject]: row.subject || '', [keys.body]: row.body || '', [keys.cc]: row.cc || '' },
        });
      } catch (error) {
        console.error(`Error fetching ${label}:`, error);
        return res.status(500).json({ success: false, error: `Failed to fetch ${label.toLowerCase()}` });
      }
    }

    if (req.method === 'PUT') {
      try {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const subject = b[keys.subject];
        const body = b[keys.body];
        const cc = b[keys.cc];
        if (typeof subject !== 'string' || typeof body !== 'string') {
          return res.status(400).json({ success: false, error: `${keys.subject} and ${keys.body} must be strings` });
        }
        if (cc != null && typeof cc !== 'string') {
          return res.status(400).json({ success: false, error: `${keys.cc} must be a string` });
        }
        const bad = parseAddressList(cc).invalid;
        if (bad.length) return res.status(400).json({ success: false, error: `Not an email address: ${bad.join(', ')}` });
        try { validateConfirmationTemplate(subject, body); } catch (e) {
          if (e instanceof ConfirmationTemplateError) return res.status(400).json({ success: false, error: e.message });
          throw e;
        }
        await ensureColumns(prefix);
        await pool.query(
          `UPDATE training_provider SET ${prefix}_email_subject = $1, ${prefix}_email_body = $2, ${prefix}_email_cc = $3`,
          [subject, body, cc || ''],
        );
        return res.status(200).json({ success: true, message: `${label} updated successfully` });
      } catch (error) {
        console.error(`Error updating ${label}:`, error);
        return res.status(500).json({ success: false, error: `Failed to update ${label.toLowerCase()}` });
      }
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  };
}
