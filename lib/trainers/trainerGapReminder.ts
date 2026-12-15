import pool from '../db';
import { calendarHasLearnersSql, calendarLearnerCountSql, calendarWsqCourseSql, classHasNoTrainerSql } from '../calendar/myCalendarRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { loadTrainingProviderEmailConfig, sendGmail } from '../trainerInvitationSender';
import {
  buildTrainerGapEmail, splitRecipients, TRAINER_GAP_REMINDER_DEFAULT_DAYS, TRAINER_GAP_REMINDER_TASK_ID,
  type GapClass, type TrainerClashRow,
} from './trainerGapReminderRule';

/** Daily trainer reminder: query and send. Rule: ./trainerGapReminderRule.ts. */

export interface TrainerGapReminderSummary {
  days: number;
  classesChecked: number;
  noTrainer: Array<{ runId: string; courseTitle: string; startDate: string; learners: number }>;
  clashes: TrainerClashRow[];
  to: string | null;
  cc: string[];
  email: string; // 'sent', 'dry run', 'nothing to report', or why it was skipped
  subject?: string;
}

const iso = (compact: string) => (/^\d{8}$/.test(compact) ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}` : compact);

/** Classes the Admin Calendar shows (WSQ, a learner, not Cancelled or deleted) with a day in the next `days` days. */
export async function loadTrainerGapClasses(days: number): Promise<GapClass[]> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `WITH w AS (
       SELECT (NOW() AT TIME ZONE 'Asia/Singapore')::date AS d0,
              (NOW() AT TIME ZONE 'Asia/Singapore')::date + $1::int AS d1
     )
     SELECT cr.id, cr.course_run_id::text AS run_id, c.title, ${currentCourseCodeSql('c')} AS code,
            COALESCE(cr.class_type::text, '') AS class_type,
            to_char(cr.start_date, 'YYYY-MM-DD') AS start_date, to_char(cr.end_date, 'YYYY-MM-DD') AS end_date,
            ${calendarLearnerCountSql('cr')} AS learners,
            NOT ${classHasNoTrainerSql('cr')} AS has_trainer,
            cr.assigned_trainer_id::text AS a_id, cr.assigned_trainer_name AS a_name, cr.assigned_trainer_email AS a_email,
            cr.tpg_assigned_trainer_id::text AS t_id, cr.tpg_assigned_trainer_name AS t_name, cr.tpg_assigned_trainer_email AS t_email,
            (SELECT COALESCE(json_agg(json_build_object('id', t.trainer_id::text, 'name', t.trainer_name, 'email', t.trainer_email)), '[]'::json)
               FROM course_run_trainer t WHERE t.course_run_id = cr.id) AS junction,
            (SELECT COALESCE(json_agg(json_build_object('date', x.start_date, 'start', x.st, 'end', x.et) ORDER BY x.start_date), '[]'::json)
               FROM (SELECT s.start_date,
                            MIN(LEFT(s.start_time, 5)) FILTER (WHERE s.start_time ~ '^\\d{2}:\\d{2}') AS st,
                            MAX(LEFT(s.end_time, 5)) FILTER (WHERE s.end_time ~ '^\\d{2}:\\d{2}') AS et
                       FROM course_session s, w
                      WHERE s.course_run_id = cr.id AND NOT COALESCE(s.deleted, false)
                        AND s.start_date ~ '^\\d{8}$'
                        AND s.start_date BETWEEN to_char(w.d0, 'YYYYMMDD') AND to_char(w.d1, 'YYYYMMDD')
                      GROUP BY s.start_date) x) AS days
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id, w
      WHERE COALESCE(cr.is_deleted, false) = false
        AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
        AND cr.start_date <= w.d1
        AND COALESCE(cr.end_date, cr.start_date) >= w.d0
        AND ${calendarWsqCourseSql('cr')}
        AND ${calendarHasLearnersSql('cr')}
      ORDER BY cr.start_date, cr.course_run_id`,
    [days],
  );
  const clean = (v: unknown) => String(v ?? '').trim();
  return r.rows.map((row: any): GapClass => {
    const junction: Array<{ id?: string; name?: string; email?: string }> = Array.isArray(row.junction) ? row.junction : [];
    const tms = [...junction, { id: row.a_id, name: row.a_name, email: row.a_email }];
    const tmsNames = tms.map((t) => clean(t.name)).filter(Boolean);
    // TMS trainers first; the TPGateway trainer only when the TMS has none (as the calendars show it).
    const people = tmsNames.length || tms.some((t) => clean(t.id) || clean(t.email))
      ? tms : [{ id: row.t_id, name: row.t_name, email: row.t_email }];
    const names: string[] = [];
    const keys = new Set<string>();
    for (const p of people) {
      const name = clean(p.name);
      if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
      if (clean(p.id)) keys.add(`id:${clean(p.id).toLowerCase()}`);
      if (clean(p.email)) keys.add(`email:${clean(p.email).toLowerCase()}`);
      if (name) keys.add(`name:${name.toLowerCase().replace(/\s+/g, ' ')}`);
    }
    const days = (Array.isArray(row.days) ? row.days : []).map((d: any) => ({
      date: iso(clean(d.date)), startTime: clean(d.start), endTime: clean(d.end),
    }));
    return {
      runUuid: row.id, runId: clean(row.run_id), courseTitle: clean(row.title), courseCode: clean(row.code),
      classType: clean(row.class_type), startDate: clean(row.start_date), endDate: clean(row.end_date),
      learners: Number(row.learners) || 0, trainerNames: names, trainerKeys: Array.from(keys),
      hasTrainer: row.has_trainer === true, days,
    };
  });
}

async function reminderConfig(): Promise<{ days: number; recipients: string[] }> {
  const cfg = await pool.query(
    `SELECT days_in_advance, alert_recipients FROM scheduler_config WHERE id = $1`, [TRAINER_GAP_REMINDER_TASK_ID],
  ).then((r) => r.rows[0]).catch(() => null);
  const days = Number.isInteger(cfg?.days_in_advance) && cfg.days_in_advance > 0 ? cfg.days_in_advance : TRAINER_GAP_REMINDER_DEFAULT_DAYS;
  const saved = splitRecipients(cfg?.alert_recipients);
  return { days, recipients: saved.length ? saved : splitRecipients(process.env.TRAINER_GAP_REMINDER_RECIPIENTS) };
}

export async function runTrainerGapReminder(options: { dryRun?: boolean; days?: number; previewTo?: string } = {}): Promise<TrainerGapReminderSummary> {
  const cfg = await reminderConfig();
  const days = options.days && options.days > 0 ? Math.min(options.days, 90) : cfg.days;
  const classes = await loadTrainerGapClasses(days);
  const siteUrl = process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  const mail = buildTrainerGapEmail({ classes, days, siteUrl });
  // previewTo: the email goes to that address only (no Cc), for a check before the job is turned on.
  const recipients = options.previewTo ? splitRecipients(options.previewTo) : cfg.recipients;
  const summary: TrainerGapReminderSummary = {
    days, classesChecked: classes.length,
    noTrainer: (mail?.noTrainer ?? []).map((c) => ({ runId: c.runId, courseTitle: c.courseTitle, startDate: c.startDate, learners: c.learners })),
    clashes: mail?.clashes ?? [],
    to: recipients[0] ?? null, cc: recipients.slice(1), email: 'nothing to report', subject: mail?.subject,
  };
  if (!mail) return summary;
  if (options.dryRun) { summary.email = 'dry run'; return summary; }
  if (!recipients.length) { summary.email = 'skipped: no recipients set (Scheduler → Recipients)'; return summary; }
  const tp = await loadTrainingProviderEmailConfig().catch(() => null);
  if (!tp) { summary.email = 'skipped: Gmail not configured'; return summary; }
  await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
  summary.email = 'sent';
  console.log(`📧 [trainer-gap-reminder] ${mail.subject} → ${recipients.join(', ')}`);
  return summary;
}
