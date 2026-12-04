import pool from '../db';
import { learnerMovedAwayFromRun } from './learnerRunGuard';
import { loadBasicLmsClass, ensureMmsCalendarSchema } from './basicCalendarRuntime';
import { ensureClassCalendarEvent, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { calendarWritesAllowed } from './calendarGuard';

/** DA/CA only authorize participation here; class-event creation has one implementation. */
export async function applicationCalendar(source: 'da' | 'ca' | 'native', email: string, runId: string, action: 'add' | 'remove',
  options: { throwOnError?: boolean; allowDisabled?: boolean } = {}) {
  const result = { totalSessions: 0, changed: 0 };
  if (!calendarWritesAllowed()) {
    if (options.throwOnError && !options.allowDisabled) throw new Error('Calendar removal deferred: writes disabled');
    return result;
  }
  if (!email || !runId) return result;
  try {
    const run = await loadBasicLmsClass(runId);
    if (!run) {
      if (options.throwOnError) throw new Error('Course mapping required for Calendar reconciliation');
      return result;
    }
    if (action === 'add') {
      const table = source === 'da' ? 'da_application' : 'company_application';
      if (source !== 'native') {
        const active = (await pool.query(`SELECT 1 FROM ${table} WHERE lower(trainee_email)=lower($1)
          AND course_run_id IN ($2,$3) AND ${source === 'da'
            ? "(lower(application_status)='confirm application' OR lower(application_status) LIKE 'confirmed%')"
            : "NULLIF(btrim(enrolment_id),'') IS NOT NULL AND ca_cancelled_at IS NULL AND lower(COALESCE(enrolment_status,'')) NOT IN ('cancelled','withdrawn','admin removed','rejected')"} LIMIT 1`, [email,run.lmsRunId,run.courseRunId || runId])).rowCount;
        if (!active) return result;
      }
      if (await learnerMovedAwayFromRun(run.lmsRunId!, email)) return result;
      run.attendees = [email.trim().toLowerCase()];
    } else {
      await ensureClassMembershipTables();
      const independent = (await pool.query(`SELECT 1 FROM enrollment e JOIN app_user u ON u.id=e.user_id
        WHERE e.course_run_id=$1 AND lower(u.email)=lower($2) AND ${classMemberSql('e')} LIMIT 1`, [run.lmsRunId,email])).rowCount;
      if (independent) return result;
      await ensureMmsCalendarSchema();
      const website = (await pool.query(`SELECT 1 FROM mms_calendar_receipt WHERE state='applied'
        AND result->>'lmsRunId'=$1 AND receipt->>'sourceStatus'='Received' AND lower(receipt#>>'{person,email}')=lower($2) LIMIT 1`, [run.lmsRunId,email])).rowCount;
      if (website) return result;
      run.removeAttendees = [email.trim().toLowerCase()];
    }
    const applied = await ensureClassCalendarEvent(run);
    if (options.throwOnError && (applied.errors || applied.reviews || applied.status === 'skipped' && !options.allowDisabled)) throw new Error('Calendar participation requires reconciliation');
    result.totalSessions = run.sessions.length;
    result.changed = action === 'add' ? applied.eventIds?.length || 0 : (applied as typeof applied & { attendeesRemoved?: number }).attendeesRemoved || 0;
    if (action === 'add') await syncExistingCalendarCourseInfo({ courseRunId: run.lmsRunId });
  } catch {
    if (options.throwOnError) throw new Error('Calendar participation requires reconciliation');
    console.warn('[application-calendar] Class participation requires reconciliation.');
  }
  return result;
}
