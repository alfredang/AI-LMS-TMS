import { google } from 'googleapis';
import pool from '../db';
import { getGoogleCredentials } from '../google-auth/googleAuth';
export { getCalendarClient, getCalendarReadClient, type CalendarClient } from './googleCalendarWriter';

export async function calendarConnection() {
  const tp = (await pool.query(
    `SELECT sync_google_calendar, google_calendar_url FROM training_provider LIMIT 1`
  )).rows[0];
  if (!tp?.sync_google_calendar) return null;

  let calendarId = 'primary';
  const calUrl = tp.google_calendar_url || '';
  if (calUrl) {
    const cidMatch = calUrl.match(/[?&]cid=([^&]+)/);
    if (cidMatch) {
      try { calendarId = Buffer.from(cidMatch[1], 'base64').toString('utf-8'); }
      catch { calendarId = cidMatch[1]; }
    } else if (calUrl.includes('@')) {
      calendarId = calUrl;
    }
  }

  const credentials = await getGoogleCredentials(pool);
  const oauth = new google.auth.OAuth2(
    credentials.clientId,
    credentials.clientSecret,
    'https://developers.google.com/oauthplayground'
  );
  oauth.setCredentials({ refresh_token: credentials.refreshToken });
  return { auth: oauth, calendarId };
}
