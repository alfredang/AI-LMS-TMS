import { NextApiRequest, NextApiResponse } from 'next';
import { cors } from '../../../lib/cors';
import pool from '../../../lib/db';
import { google } from 'googleapis';
import { countAttempt } from '../../../lib/auth/attemptLimit';
import { SIGN_IN_LIMITS, cleanEmail, clientAddress, headerText } from '../../../lib/auth/attemptLimitRule';
import { TEMP_PASSWORD_HOURS, newTemporaryPassword, saveTemporaryPassword } from '../../../lib/auth/temporaryPassword';
import { refusePasswordsWhenOff } from '../../../lib/auth/signInPolicy';
import { escapeHtml } from '../../../lib/orderIntake/orderIntakeRule';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (cors(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (await refusePasswordsWhenOff(res)) return;

  const requestedEmail = cleanEmail(req.body?.email);
  if (!requestedEmail) {
    return res.status(400).json({ success: false, error: 'Valid email is required' });
  }

  // The same answer whether or not the email has an account.
  const sent = {
    success: true,
    message: 'If an account with that email exists, a temporary password has been sent.'
  };

  try {
    const address = clientAddress(req.headers, req.socket?.remoteAddress);
    if (
      (await countAttempt(`password-reset:${requestedEmail}`, SIGN_IN_LIMITS.passwordResetPerEmail)) ||
      (await countAttempt(`password-reset-ip:${address}`, SIGN_IN_LIMITS.passwordResetPerIp))
    ) {
      return res.status(429).json({
        success: false,
        error: 'Too many password reset requests. Please use the last email we sent you, or sign in with an OTP instead.'
      });
    }

    // Gmail OAuth credentials, company info and contact person
    let tpResult;
    try {
      tpResult = await pool.query(
        'SELECT email_user, company_email, contact_person_name, google_client_id, google_client_secret, google_refresh_token, company_name, company_shortname, support_email FROM training_provider LIMIT 1'
      );
    } catch (e) {
      tpResult = await pool.query(
        'SELECT email_user, company_email, contact_person_name, google_client_id, google_client_secret, google_refresh_token, company_name, company_shortname FROM training_provider LIMIT 1'
      );
    }
    const tp = tpResult.rows[0] || {};
    const { email_user, company_email, contact_person_name, google_client_id, google_client_secret, google_refresh_token } = tp;
    if (!email_user || !google_client_id || !google_client_secret || !google_refresh_token) {
      console.error('❌ Gmail OAuth not configured for forgot password emails');
      return res.status(500).json({
        success: false,
        error: 'Email not configured. Please contact your administrator.'
      });
    }
    const replyToEmail = tp.support_email || company_email || email_user;
    const senderName = headerText(contact_person_name || '').replace(/["<>]/g, '');

    // The account by any of its emails, as at sign-in.
    const user = (await pool.query(
      `SELECT id, email, full_name FROM app_user
        WHERE (LOWER(email) = $1 OR LOWER(secondary_email) = $1
               OR $1 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(additional_emails, '{}')) AS x))
          AND account_status = 'active'
        ORDER BY (LOWER(email) = $1) DESC LIMIT 1`,
      [requestedEmail]
    )).rows[0];
    if (!user) return res.status(200).json(sent);

    const tempPassword = newTemporaryPassword();

    // Try to fetch customised email template
    let dbSubject = '';
    let dbBody = '';
    try {
      const tplResult = await pool.query('SELECT password_reset_email_subject, password_reset_email_body FROM training_provider LIMIT 1');
      if (tplResult.rows.length > 0) {
        dbSubject = tplResult.rows[0].password_reset_email_subject || '';
        dbBody = tplResult.rows[0].password_reset_email_body || '';
      }
    } catch (e) {
      // columns don't exist yet, use defaults
    }

    // Send email with temporary password
    const oauth2Client = new google.auth.OAuth2(
      google_client_id,
      google_client_secret,
      'https://developers.google.com/oauthplayground'
    );
    oauth2Client.setCredentials({ refresh_token: google_refresh_token });

    const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

    const companyName = tp.company_name || 'Training Provider';
    const companyShortName = tp.company_shortname || companyName;

    const replaceVars = (text: string, safe: (v: unknown) => string) =>
      text
        .replace(/\{USER_NAME\}/g, () => safe(user.full_name || 'there'))
        .replace(/\{USER_EMAIL\}/g, () => safe(user.email))
        .replace(/\{TEMP_PASSWORD\}/g, tempPassword)
        .replace(/\{COMPANY_NAME\}/g, companyName)
        .replace(/\{COMPANY_SHORT_NAME\}/g, companyShortName);

    const defaultSubject = `${companyShortName} - Password Reset`;
    const defaultBody = `<div style="font-family: Arial, sans-serif; font-size: 14px; color: #333; line-height: 1.6; max-width: 600px;">
        <p>Hi {USER_NAME},</p>
        <p>We received a request to reset your password for the {COMPANY_NAME} AI LMS TMS.</p>
        <p>Your temporary password is:</p>
        <p style="font-size: 20px; font-weight: bold; letter-spacing: 2px; color: #1e40af; background: #eff6ff; padding: 12px 20px; border-radius: 8px; display: inline-block; margin: 8px 0;">
          {TEMP_PASSWORD}
        </p>
        <p>Please log in with this temporary password. You will be prompted to set a new password immediately.</p>
        <p>It works for ${TEMP_PASSWORD_HOURS / 24} days. If you did not ask for it, you can ignore this email: your current password still works.</p>
        <br/>
        <p>Warm regards,<br/>{COMPANY_NAME}</p>
      </div>`;

    const subject = headerText(replaceVars(dbSubject || defaultSubject, String));
    const htmlBody = replaceVars(dbBody || defaultBody, escapeHtml);

    const rawEmail = [
      `From: ${senderName ? `${senderName} <${email_user}>` : email_user}`,
      `Reply-To: ${replyToEmail}`,
      `To: ${requestedEmail}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      htmlBody,
    ].join('\r\n');

    const encodedMessage = Buffer.from(rawEmail)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: encodedMessage },
    });

    // Kept only once the email is out; the current password and sessions stay as they are
    // until somebody signs in with it.
    await saveTemporaryPassword(user.id, tempPassword);

    return res.status(200).json(sent);
  } catch (error: any) {
    console.error('❌ Forgot password error:', error?.message || error);
    return res.status(500).json({
      success: false,
      error: 'Failed to process password reset. Please try again.'
    });
  }
}
