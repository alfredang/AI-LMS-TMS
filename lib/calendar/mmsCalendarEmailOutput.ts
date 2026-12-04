import pool from '../db';
import { google } from 'googleapis';
import { getGoogleCredentials } from '../google-auth/googleAuth';

/** Auxiliary sheet delivery is independent of Calendar creation. Readback reconciles
 * a lost append response before another append; a registered address is never appended twice.
 */
export async function deliverMmsCalendarEmailOutput(scope: string, spreadsheetId?: string, sheetName = 'MailerLite Emails') {
  if (!spreadsheetId) return { status: 'not_configured', delivered: 0 };
  if (!/^[A-Za-z0-9_-]{20,150}$/.test(spreadsheetId) || sheetName.length > 100) throw new Error('invalid_mms_calendar_sheet');
  const credentials = await getGoogleCredentials(pool);
  const auth = new google.auth.OAuth2(credentials.clientId, credentials.clientSecret);
  auth.setCredentials({ refresh_token: credentials.refreshToken });
  const sheets = google.sheets({ version: 'v4', auth });
  const range = `'${sheetName.replace(/'/g, "''")}'!A:A`;
  const read = async () => new Set(((await sheets.spreadsheets.values.get({ spreadsheetId,range })).data.values || [])
    .map(row => String(row[0] || '').trim().toLowerCase()));
  const rows = (await pool.query(`SELECT email,state FROM mms_calendar_email_output WHERE scope=$1 AND state<>'delivered' ORDER BY created_at,email LIMIT 100`, [scope])).rows;
  const pending = rows.map(row=>row.email as string);
  if (!pending.length) return { status:'ok', delivered:0 };
  const existing = await read();
  // Unknown prior appends are read/review only. Absence is not proof that a
  // timed-out Google request can never commit later.
  const missing = rows.filter(row=>row.state==='pending' && !existing.has(row.email)).map(row=>row.email as string);
  if (missing.length) {
    await pool.query("UPDATE mms_calendar_email_output SET state='uncertain' WHERE scope=$1 AND email=ANY($2::text[])", [scope,missing]);
    try {
      await sheets.spreadsheets.values.append({ spreadsheetId,range,valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',
        requestBody:{ values:missing.map(email=>[email]) } });
    } catch { /* A lost reply is reconciled by the read below or a later invocation. */ }
  }
  const verified = missing.length ? await read() : existing;
  const delivered = pending.filter(email=>verified.has(email));
  if (delivered.length) await pool.query("UPDATE mms_calendar_email_output SET state='delivered',delivered_at=now() WHERE scope=$1 AND email=ANY($2::text[])", [scope,delivered]);
  return { status:delivered.length===pending.length?'ok':'pending',delivered:delivered.length };
}
