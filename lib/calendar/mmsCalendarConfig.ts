import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FeedTarget } from './mmsRegistrationFeed';
export interface MmsCalendarConfig {
  baseUrl: string; apiKey: string; target: FeedTarget; since: string; calendarId: string;
  physicalVenue: string; legacyWritersRetired: boolean; notify: boolean;
  mailerSpreadsheetId?: string; mailerSheetName?: string;
  venueOverrides?: Record<string,string>;
  alertRecipients?: string[];
}
export async function mmsCalendarConfig(): Promise<MmsCalendarConfig | null> {
  if (process.env.MMS_REGISTRATION_CALENDAR_ENABLED !== 'true') return null;
  const file = process.env.MMS_CALENDAR_CONFIG_FILE || path.join(process.cwd(), 'config/mms-calendar.private.json');
  let value: MmsCalendarConfig, url: URL;
  try { value = JSON.parse(await readFile(file, 'utf8')) as MmsCalendarConfig; url = new URL(value.baseUrl); }
  catch { throw new Error('mms_calendar_config_unavailable'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || typeof value.apiKey !== 'string' || !value.apiKey || typeof value.calendarId !== 'string' || !value.calendarId || !value.target || value.target.countryCode !== 'SG'
    || !/^[a-z0-9_-]{1,64}$/.test(value.target.providerId) || !/^[a-z0-9_-]{1,100}$/.test(value.target.siteKey)
    || !Number.isSafeInteger(value.target.storeId) || value.target.storeId < 1 || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value.since)
    || !Number.isFinite(Date.parse(value.since.replace(' ', 'T') + 'Z')) || typeof value.physicalVenue !== 'string'
    || typeof value.legacyWritersRetired !== 'boolean' || typeof value.notify !== 'boolean'
    || value.alertRecipients && (!Array.isArray(value.alertRecipients) || value.alertRecipients.length>20
      || value.alertRecipients.some(email=>typeof email!=='string' || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)))) throw new Error('invalid_mms_calendar_config');
  return value;
}
