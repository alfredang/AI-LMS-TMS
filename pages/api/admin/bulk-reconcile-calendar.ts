import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { calendarReasonText } from '../../../lib/calendar/applicantGuestRule';
import { ensureClassCalendarEvent } from '../../../lib/calendar/ensureClassCalendarEvent';

// The grid sends only flagged run-days that pass its current filters. Each run is
// checked again by the Calendar writer before it can create anything.
const MAX_RUNS_PER_CALL = 20;
const MAX_DATES_PER_RUN = 31;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function parseRuns(value: unknown): Map<string, Set<string>> | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_RUNS_PER_CALL) return null;
  const runs = new Map<string, Set<string>>();
  for (const run of value) {
    if (typeof run?.courseRunUuid !== 'string' || !UUID.test(run.courseRunUuid) ||
        !Array.isArray(run.dates) || !run.dates.length || run.dates.length > MAX_DATES_PER_RUN ||
        !run.dates.every(isIsoDate)) return null;
    const uuid = run.courseRunUuid.toLowerCase();
    const dates = runs.get(uuid) ?? new Set<string>();
    for (const date of run.dates) dates.add(date);
    if (dates.size > MAX_DATES_PER_RUN) return null;
    runs.set(uuid, dates);
  }
  return runs;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const runs = parseRuns(req.body?.runs);
  if (!runs) return res.status(400).json({ success: false, error: 'Supply the course run and visible missing dates for each class' });

  const results: { courseRunUuid: string; verifiedDays: number; reason?: string }[] = [];
  let verifiedDays = 0, totalEventsCreated = 0, totalAttendeesAdded = 0;
  for (const [courseRunUuid, missingDates] of runs) {
    try {
      const result = await ensureClassCalendarEvent(courseRunUuid, { missingDates });
      const verified = result.eventIds?.length ?? 0;
      const reason = verified < missingDates.size
        ? calendarReasonText(result.reason || result.reasons?.[0]) || 'Some class days changed or need Calendar review'
        : undefined;
      verifiedDays += verified;
      totalEventsCreated += result.created;
      totalAttendeesAdded += result.attendeesAdded ?? 0;
      results.push({ courseRunUuid, verifiedDays: verified, reason });
    } catch (error) {
      console.error('[bulk-reconcile-calendar]', courseRunUuid, error);
      results.push({ courseRunUuid, verifiedDays: 0, reason: 'Calendar request failed' });
    }
  }

  return res.status(200).json({ success: true, verifiedDays, totalEventsCreated, totalAttendeesAdded, results });
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
