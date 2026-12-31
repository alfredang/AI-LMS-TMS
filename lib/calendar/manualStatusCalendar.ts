import type { CalendarClient } from './calendarClient';

export type CalendarReport = { status: string; reason?: string };

/** Only a saved cancellation removes events. Reopening always tries the original event first. */
export function manualCalendarAction(previous: string | null, status: string) {
  if (status === 'Cancelled') return 'remove';
  return previous === 'Cancelled' ? 'restore' : 'sync';
}

export function calendarStatusMessage(calendar?: CalendarReport): string | undefined {
  switch (calendar?.status) {
    case 'skipped':
    case 'review': return 'Check Google Calendar. ' + (calendar.reason || 'The update could not be verified.');
    case 'restored': return 'Google Calendar restored.' + (calendar.reason ? ' ' + calendar.reason : '');
    case 'removed': return 'Google Calendar cancellation processed.';
    case 'unchanged': return 'Google Calendar unchanged.' + (calendar.reason ? ' ' + calendar.reason : '');
    case 'synced': return 'Google Calendar synced.';
  }
}

/** A status-only patch keeps the guest list, responses, notes and conference data intact. */
export async function patchCalendarStatus({ calendar, calendarId }: CalendarClient, eventId: string,
  etag: string | null | undefined, status: string) {
  if (!etag) throw new Error('Calendar event is missing a version');
  await calendar.events.applyPatch({ calendarId, eventId, sendUpdates: 'none', requestBody: { status } },
    { headers: { 'If-Match': etag } });
  const verified = await calendar.events.get({ calendarId, eventId });
  if (verified.data.status !== status) throw new Error('Google Calendar status readback failed');
}
