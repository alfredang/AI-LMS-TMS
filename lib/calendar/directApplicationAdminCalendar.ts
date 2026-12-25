import pool from '../db';
import { applicationCalendar } from './applicationCalendar';
import { syncToAdminCalendar } from './adminCalendarSync';
import { ADMIN_CALENDAR_GAP_HELP, adminCalendarState } from './adminCalendarStateRule';

/**
 * Direct Applications on the TMS Admin Calendar first, Google Calendar second (rule:
 * adminCalendarStateRule.ts). A confirmed application shows its class on the Admin Calendar as soon as
 * the class is in the TMS; a class the TMS has never had is imported from TPGateway first.
 */
export interface DirectApplicationRow {
  id: string;
  trainee_email: string | null;
  course_run_id: string | null;
  enrolment_id: string | null;
  calendar_added: boolean | null;
}

export async function syncDirectApplicationsToAdminCalendar(rows: DirectApplicationRow[]): Promise<Array<{ id: string; success: boolean; error?: string }>> {
  const learners = rows.map((r) => ({ run: String(r.course_run_id || '').trim(), enrolmentRef: r.enrolment_id }));
  let runs = await syncToAdminCalendar(learners);
  const missing = [...new Set(learners.map((l) => l.run).filter((run) => run && !runs.has(run)))];
  const importError = new Map<string, string>();
  if (missing.length) {
    const { ensureDaClassInTms } = await import('../directApplicationClass');
    for (const run of missing) {
      const cls = await ensureDaClassInTms(run);
      if (cls.status === 'failed') importError.set(run, cls.reason);
    }
    runs = await syncToAdminCalendar(learners);
  }
  return rows.map((r) => {
    const key = String(r.course_run_id || '').trim();
    const run = runs.get(key);
    const state = adminCalendarState({ shown: run?.shown === true, removed: !run, courseCode: run?.courseCode, enrolled: !!String(r.enrolment_id || '').trim() });
    return { id: r.id, success: state.onCalendar, ...(state.gap ? { error: importError.get(key) || ADMIN_CALENDAR_GAP_HELP[state.gap] } : {}) };
  });
}

/**
 * The learners go on their class's own Google Calendar event, one after another in the background, and
 * `da_application.calendar_added` records that Google has them (the DA flow's alerts read it). A miss
 * is repaired and reported by the scheduled Direct Application run, which checks every upcoming class.
 */
export function followDirectApplicationsOnGoogleSoon(rows: DirectApplicationRow[]): void {
  const waiting = rows.filter((r) => r.calendar_added !== true && r.trainee_email && r.course_run_id);
  void (async () => {
    for (const row of waiting) {
      try {
        const done = await applicationCalendar('da', String(row.trainee_email), String(row.course_run_id), 'add');
        if (done.changed) await pool.query('UPDATE da_application SET calendar_added = true, updated_at = NOW() WHERE id = $1', [row.id]);
      } catch (error) {
        console.warn('[da-admin-calendar] Google Calendar not updated for application', row.id, error instanceof Error ? error.message : error);
      }
    }
  })();
}
