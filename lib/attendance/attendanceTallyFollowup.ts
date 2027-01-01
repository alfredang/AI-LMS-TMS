import pool from '@/lib/db';
import { RUN_COURSE_CODE_SQL } from '@/lib/courseCode';
import { classTrainerEmailsSql } from '@/lib/email/fundedClassEmailRule';
import { loadOrderEmailTemplates } from '@/lib/orderIntake/orderIntakeSettings';
import { courseDatesLabel, htmlRowTable, renderOrderEmail, splitAddresses } from '@/lib/orderIntake/orderIntakeRule';
import { loadStaffTeams } from '@/lib/staffTeams/staffTeams';
import { createSsgSyncClients, syncRunSsgAttendance } from '@/lib/ssg/syncRunSsgAttendance';
import { loadTrainingProviderEmailConfig, sendGmail } from '@/lib/trainerInvitationSender';
import { getTrainingPartnerIdentifiers } from '@/lib/trainingPartnerIdentifiers';
import { sgtTodayYmd } from './ssgTickRule';
import {
  attendanceTallyKey, attendanceTallyRecipients, sessionStartedBy, untalliedSessions, type SessionTally,
} from './attendanceTallyRule';
import { runStopRequested } from '../sop/workflowStop';

/**
 * The 11 AM attendance tally follow-up (rule: lib/attendance/attendanceTallyRule.ts). Reads SSG's
 * e-attendance for every funded class in session today (the same sync the hourly job runs, so it also
 * copies the SSG ticks), compares it with the SSG enrolment and the manual attendance of each session
 * that has started, and emails the trainer, Cc the Operations team, when they do not match.
 * dryRun sends nothing; previewTo sends to that address only; courseRunId limits it to one class.
 */
export interface AttendanceTallyClassResult {
  courseRunId: string;
  courseTitle: string;
  sessions: SessionTally[];
  result: string;
  to: string[];
  cc: string[];
}
export interface AttendanceTallySummary { dryRun: boolean; classes: AttendanceTallyClassResult[]; emailed: number }

function sgtNowHhmm(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(11, 16);
}

export async function runAttendanceTallyFollowup(
  options: { dryRun?: boolean; previewTo?: string; courseRunId?: string } = {},
): Promise<AttendanceTallySummary> {
  const dryRun = options.dryRun !== false;
  const today = sgtTodayYmd();
  const nowHhmm = sgtNowHhmm();
  const summary: AttendanceTallySummary = { dryRun, classes: [], emailed: 0 };

  // Funded classes, not Cancelled or deleted, with a session today.
  const { rows: runs } = await pool.query(`
    SELECT cr.id, cr.course_run_id, cr.digital_attendance_id, c.title AS course_title,
           ${RUN_COURSE_CODE_SQL} AS course_code,
           cr.start_date::text AS start_date, cr.end_date::text AS end_date,
           (SELECT COUNT(DISTINCT COALESCE(NULLIF(upper(btrim(se.trainee_nric)), ''), se.enrolment_id, se.id::text))::int
              FROM ssg_enrolments se
             WHERE se.course_run_id = cr.course_run_id AND se.enrolment_status = 'Confirmed') AS enrolled
      FROM course_run cr
      JOIN course c ON c.id = cr.course_id
     WHERE COALESCE(NULLIF(c.new_course_code, ''), c.course_code) LIKE 'TGS-%'
       AND COALESCE(cr.class_status::text, '') NOT ILIKE 'cancelled'
       AND cr.is_deleted IS NOT TRUE
       AND cr.course_run_id IS NOT NULL
       AND ($2::text IS NULL OR cr.course_run_id = $2 OR cr.id::text = $2)
       AND EXISTS (SELECT 1 FROM course_session cs
                    WHERE cs.course_run_id = cr.id AND cs.deleted IS NOT TRUE
                      AND regexp_replace(cs.start_date, '\\D', '', 'g') LIKE $1 || '%')
  `, [today, options.courseRunId || null]);
  if (!runs.length) return summary;

  const clients = await createSsgSyncClients('app1');
  const template = (await loadOrderEmailTemplates()).attendance_tally_followup;
  const teams = options.previewTo ? {} : await loadStaffTeams().catch(() => ({} as Awaited<ReturnType<typeof loadStaffTeams>>));
  const operations = ((teams as any).operations || []).map((m: { email: string }) => m.email);
  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  const tp = dryRun ? null : await loadTrainingProviderEmailConfig().catch(() => null);
  if (!dryRun) {
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
  }

  for (const run of runs) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    const entry: AttendanceTallyClassResult = { courseRunId: run.course_run_id, courseTitle: run.course_title, sessions: [], result: 'tallies', to: [], cc: [] };
    summary.classes.push(entry);

    // SSG's own e-attendance, read now (also copies it into Manual Attendance, as the hourly job does).
    const sync = await syncRunSsgAttendance({
      uuid: run.id, ssgRunId: run.course_run_id, courseCode: run.course_code,
      digitalAttendanceId: run.digital_attendance_id, inProgress: true,
    }, clients, { pauseMs: 500, todayYmd: today }).catch((e) => ({ errors: [e instanceof Error ? e.message : String(e)], ssgPresentBySession: {} as Record<string, string[]> }));
    if (sync.errors.length) { entry.result = `skipped: SSG e-attendance not read (${sync.errors[0]})`; continue; }

    const { rows: sessions } = await pool.query(`
      SELECT cs.id, cs.start_time, cs.end_time,
             (SELECT COUNT(DISTINCT COALESCE(NULLIF(upper(btrim(ca.nric)), ''), ca.user_id::text))::int
                FROM course_attendance ca
               WHERE ca.session_id = cs.id AND ca.is_present AND ca.marked_via IN ('checkin', 'trainer')
                 AND ca.user_id IS DISTINCT FROM cr.assigned_trainer_id
                 AND NOT EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = cr.id AND t.trainer_id = ca.user_id)
             ) AS manual
        FROM course_session cs
        JOIN course_run cr ON cr.id = cs.course_run_id
       WHERE cs.course_run_id = $1 AND cs.deleted IS NOT TRUE
         AND regexp_replace(cs.start_date, '\\D', '', 'g') LIKE $2 || '%'
       ORDER BY cs.start_time`, [run.id, today]);
    entry.sessions = sessions
      .filter((s) => sessionStartedBy(s.start_time, nowHhmm))
      .map((s) => ({
        label: [s.start_time, s.end_time].filter(Boolean).join(' to ') || 'Today',
        enrolled: Number(run.enrolled) || 0,
        eAttendance: (sync.ssgPresentBySession[s.id] || []).length,
        manual: Number(s.manual) || 0,
      }));
    if (!entry.sessions.length) { entry.result = 'no session has started yet'; continue; }
    if (!untalliedSessions(entry.sessions).length) continue;

    const { rows: trainers } = await pool.query(classTrainerEmailsSql(), [run.id]);
    const recipients = options.previewTo
      ? { to: [options.previewTo.trim().toLowerCase()], cc: [] }
      : attendanceTallyRecipients(trainers.map((t) => t.email), splitAddresses(template.cc).valid, operations);
    entry.to = recipients.to;
    entry.cc = recipients.cc;
    entry.result = dryRun ? 'dry run: would email' : entry.result;

    const mail = renderOrderEmail(template, {
      TRAINER_NAME: trainers.map((t) => t.name).filter(Boolean).join(', ') || 'Trainer',
      COURSE_TITLE: run.course_title,
      COURSE_CODE: run.course_code,
      COURSE_RUN_ID: run.course_run_id,
      COURSE_DATES: courseDatesLabel(run.start_date, run.end_date),
      ITEMS: htmlRowTable(['Session', 'SSG enrolment', 'SSG e-attendance', 'Manual attendance'],
        entry.sessions.map((s) => [s.label, s.enrolled, s.eAttendance, s.manual])),
      SITE_LINK: site,
      COMPANY_NAME: company?.name || company?.companyShortname || '',
    });
    if (dryRun) continue;
    if (!options.previewTo) {
      const already = await pool.query(
        `SELECT 1 FROM da_escalation_log WHERE issue_key = $1 AND sent_on = (NOW() AT TIME ZONE 'Asia/Singapore')::date`,
        [attendanceTallyKey(run.id)]);
      if (already.rowCount) { entry.result = 'already sent today'; continue; }
    }
    if (!recipients.to.length) { entry.result = 'skipped: no trainer and no Operations team member'; continue; }
    if (!tp) { entry.result = 'skipped: Gmail not configured'; continue; }
    try {
      await sendGmail(tp, recipients.to.join(', '), mail.subject, mail.html, recipients.cc);
      summary.emailed++;
      entry.result = 'emailed';
      if (!options.previewTo) {
        await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
          VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [attendanceTallyKey(run.id)]);
      }
    } catch (e) {
      entry.result = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return summary;
}
