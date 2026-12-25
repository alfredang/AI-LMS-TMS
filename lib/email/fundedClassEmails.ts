/**
 * Sends the funded (TGS) class emails: the Final Class Confirmation (7 days ahead)
 * and the Welcome to TIA TMS email (3 days ahead), one message per CONFIRMED class,
 * learners in Bcc; and the trainers' Class Confirmation (7 days ahead, after pushing
 * the class's trainers to TPGateway when TPG lacks them) and Welcome to TIA TMS email
 * (3 days ahead), one message per trainer assigned to the class on the TMS.
 * Rule and addressing: ./fundedClassEmailRule.ts.
 *
 * Jobs auto_send_funded_class_confirmation / auto_send_funded_class_welcome (daily
 * 10 AM SGT, tenant opt-in). While one is on, the per-learner job it replaces leaves
 * funded classes to it (fundedClassEmailTakeover), so no learner gets both.
 */
import crypto from 'crypto';
import { classEmailHours } from './classEmailHoursRule';
import { loadTenantClassHours } from './classEmailHours';
import { formatClassVenue, getTenantDefaultClassVenue } from '../class/classVenue';
import { isTenantVenue } from '../class/classVenueRule';
import { google } from 'googleapis';
import pool from '../db';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { renderConfirmationEmail } from './confirmationEmailTemplate';
import { withTrainerClassRoutine } from './trainerClassRoutine';
import { withTrainerConfirmationDuties } from './trainerConfirmationDuties';
import { mobileAppLinks, refreshMobileAppLinks } from '../mobileAppLinks';
import { coursewareDates, renderCoursewareEmail } from '../learner/coursewareEmailTemplate';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { pushTrainerToTpgForRun } from '../ssg/pushTrainerToTpgForRun';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import {
  FUNDED_CLASS_EMAIL_JOBS, type FundedClassEmailJob, type FundedClassEmailKind,
  bccBatches, buildClassEmail, classEmailFromOffset, classHasTrainerSql, classLearnerEmailsSql, classTrainerEmailsSql, classGetsEmailSql, confirmationWindow, CONFIRMATION_OF_WELCOME, WELCOME_OF_CONFIRMATION,
  fundedCourseSql, isEmailAddress, lateTrainerCatchUpDue, welcomeStillUseful, isTrainerEmailKind, needsTpgTrainerSync, parseAddressList, toGmailRaw,
} from './fundedClassEmailRule';
import { runStopRequested } from '../sop/workflowStop';

export interface FundedClassEmailClass {
  courseRunId: string;
  title: string;
  startDate: string;
  confirmed: boolean;
  learners: number;
  /** Trainer emails: the trainers assigned to the class on the TMS. */
  trainers?: number;
  /** Trainer emails: TPGateway's trainer for the class when it is not assigned on the TMS (reported, not emailed). */
  tpgOnlyTrainer?: string;
  /** trainer_confirmation: the push of the class's trainers to TPGateway before the email. */
  tpg?: { status: string; message?: string };
  newRecipients: number;
  sent: number;
  subject?: string;
  status: 'sent' | 'nothing_new' | 'not_confirmed' | 'error' | 'dry_run' | 'preview';
  error?: string;
}

export interface FundedClassEmailSummary {
  runId: string;
  kind: FundedClassEmailKind;
  dryRun: boolean;
  daysAhead: number;
  to: string[];
  cc: string[];
  classes: FundedClassEmailClass[];
  totalSent: number;
  errors: number;
  /** A welcome run: the confirmations sent first to late joiners (user rule, 2026-12-25). Its errors count in `errors`. */
  lateConfirmations?: Pick<FundedClassEmailSummary, 'classes' | 'totalSent' | 'errors'>;
}

let ensured: Promise<void> | null = null;
export function ensureFundedClassEmailLog(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS funded_class_email_log (
          id BIGSERIAL PRIMARY KEY,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          course_run_uuid UUID,
          course_run_id TEXT,
          learner_email TEXT,
          status TEXT NOT NULL,
          message_id TEXT,
          error_message TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS funded_class_email_log_run_idx ON funded_class_email_log (task_id, course_run_uuid)`);
      for (const prefix of ['final_course_confirmation', 'courseware_attendance', 'course_confirmation', 'trainer_welcome', 'trainer_confirmation']) {
        await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS ${prefix}_email_to TEXT`);
      }
      for (const prefix of ['trainer_welcome', 'trainer_confirmation']) {
        for (const col of ['subject', 'body', 'cc']) {
          await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS ${prefix}_email_${col} TEXT`);
        }
      }
    })().catch((e) => { ensured = null; throw e; });
  }
  return ensured;
}

/** True when the funded class job for `kind` is on: the per-learner job it replaces then skips funded classes. */
export async function fundedClassEmailTakeover(replacedTaskId: string): Promise<boolean> {
  const jobs = Object.values(FUNDED_CLASS_EMAIL_JOBS).filter(j => j.replacesTaskIds.includes(replacedTaskId));
  if (jobs.length === 0) return false;
  try {
    const r = await pool.query(`SELECT 1 FROM scheduler_config WHERE id = ANY($1::text[]) AND enabled = true LIMIT 1`, [jobs.map(j => j.taskId)]);
    return (r.rowCount || 0) > 0;
  } catch { return false; }
}

/** Learner emails this class has already been sent this email at (this job, or the per-learner job before it). */
async function alreadySent(job: FundedClassEmailJob, runUuid: string, runCode: string): Promise<Set<string>> {
  const rows = (await pool.query(
    `SELECT LOWER(learner_email) AS e FROM funded_class_email_log
      WHERE task_id = $1 AND course_run_uuid = $2 AND status = 'sent' AND learner_email IS NOT NULL`,
    [job.taskId, runUuid],
  )).rows;
  if (isTrainerEmailKind(job.kind)) return new Set(rows.map((r: { e: string }) => r.e));
  const legacy = job.kind === 'confirmation'
    ? `SELECT LOWER(learner_email) AS e FROM auto_send_confirmation_log WHERE course_run_id = $1 AND status = 'sent' AND learner_email IS NOT NULL`
    : `SELECT LOWER(learner_email) AS e FROM auto_send_courseware_attendance_log WHERE course_run_id = $1 AND status = 'sent' AND learner_email IS NOT NULL`;
  const old = await pool.query(legacy, [runCode]).then(r => r.rows).catch(() => []);
  return new Set([...rows, ...old].map((r: { e: string }) => r.e));
}

/** A class email job's switch and days ahead (Scheduler). An unread switch counts as off. */
async function classEmailJobConfig(kind: FundedClassEmailKind): Promise<{ on: boolean; daysAhead: number }> {
  const job = FUNDED_CLASS_EMAIL_JOBS[kind];
  try {
    const r = (await pool.query(`SELECT enabled, days_in_advance FROM scheduler_config WHERE id = $1`, [job.taskId])).rows[0];
    const days = r?.days_in_advance;
    return { on: r?.enabled === true, daysAhead: Number.isInteger(days) && days > 0 ? days : job.daysAhead };
  } catch { return { on: false, daysAhead: job.daysAhead }; }
}

async function firstSession(runUuid: string) {
  const s = (await pool.query(
    `SELECT start_time, end_time, venue FROM course_session
      WHERE course_run_id = $1 AND deleted = false
      ORDER BY COALESCE(start_date, '9999-12-31') ASC, session_number ASC LIMIT 1`,
    [runUuid],
  )).rows[0];
  let venue = '';
  if (s?.venue) {
    try {
      const v = typeof s.venue === 'string' ? JSON.parse(s.venue) : s.venue;
      venue = v?.block ? `${v.block} ${v.street || ''} ${v.building || ''}, S${v.postalCode || ''}`.trim() : (v?.building || v?.street || '');
    } catch { /* venue stays blank */ }
  }
  return { startTime: s?.start_time || '', endTime: s?.end_time || '', venue };
}

export async function runFundedClassEmails(
  kind: FundedClassEmailKind,
  opts: {
    dryRun?: boolean; courseRunId?: string; previewTo?: string;
    /**
     * Late joiners. On a welcome: first send the confirmation to whoever has missed it (a scheduled
     * welcome run always does; a late trainer's catch-up asks for it). On a confirmation: this is that
     * step, so only classes inside the welcome window. A class named by staff alone gets exactly the email asked for.
     */
    late?: boolean;
  } = {},
): Promise<FundedClassEmailSummary> {
  const job = FUNDED_CLASS_EMAIL_JOBS[kind];
  await ensureFundedClassEmailLog();
  await ensureClassMembershipTables();
  await ensureEnrolmentDetailRequestTable();
  const runId = crypto.randomUUID();
  const preview = opts.previewTo && isEmailAddress(opts.previewTo) ? opts.previewTo.trim().toLowerCase() : null;
  const dryRun = !!opts.dryRun;

  const cfg = (await pool.query(`SELECT days_in_advance FROM scheduler_config WHERE id = $1`, [job.taskId]).catch(() => ({ rows: [] }))).rows[0];
  const daysAhead = Number.isInteger(cfg?.days_in_advance) && cfg.days_in_advance > 0 ? cfg.days_in_advance : job.daysAhead;

  const p = job.templatePrefix;
  const tpRow = (await pool.query(
    `SELECT email_user, google_client_id, google_client_secret, google_refresh_token, contact_person_name,
            company_tel, company_email, support_email,
            ${p}_email_subject AS subject, ${p}_email_body AS body, ${p}_email_cc AS cc, ${p}_email_to AS to_addr
       FROM training_provider LIMIT 1`,
  )).rows[0];
  if (!tpRow) throw new Error('No training provider configured');
  if (!tpRow.subject && !tpRow.body) throw new Error(`Email template "${p}" is not configured`);
  const tp = await getTrainingPartnerIdentifiers();
  const forTrainers = isTrainerEmailKind(kind);
  // Trainer emails go To each trainer; the learner emails To the template's To address (else the support email).
  const to = preview ? [preview] : forTrainers ? [] : parseAddressList(tpRow.to_addr || tp.supportEmail || tpRow.support_email || tpRow.company_email).valid;
  // Cc: the template's Cc list plus the Operations team (Company Setting → Teams), each address once.
  // An unreadable team store leaves the template's list, so a send never fails on it.
  const teams = preview ? {} : await loadStaffTeams().catch(() => ({}));
  const cc = preview ? [] : ccWithTeams(p, parseAddressList(tpRow.cc).valid, teams, to);
  if (to.length === 0 && !forTrainers) throw new Error(`Email template "${p}" has no To address and the company has no support email`);

  const summary: FundedClassEmailSummary = { runId, kind, dryRun, daysAhead, to, cc, classes: [], totalSent: 0, errors: 0 };
  const sending = !dryRun;
  let gmail: ReturnType<typeof google.gmail> | null = null;
  if (sending) {
    if (!tpRow.email_user || !tpRow.google_client_id || !tpRow.google_client_secret || !tpRow.google_refresh_token) {
      throw new Error('Google Integration settings incomplete: cannot send email');
    }
    const auth = new google.auth.OAuth2(tpRow.google_client_id, tpRow.google_client_secret, 'https://developers.google.com/oauthplayground');
    auth.setCredentials({ refresh_token: tpRow.google_refresh_token });
    gmail = google.gmail({ version: 'v1', auth });
  }

  // Late joiners get the confirmation first, then the welcome below (user rule, 2026-12-25). A
  // confirmation that fails is reported and never holds the welcome back.
  const missedConfirmation = CONFIRMATION_OF_WELCOME[kind];
  if (missedConfirmation && !preview && (opts.late || !opts.courseRunId) && (await classEmailJobConfig(missedConfirmation)).on) {
    try {
      const late = await runFundedClassEmails(missedConfirmation, { dryRun, courseRunId: opts.courseRunId, late: true });
      summary.lateConfirmations = { classes: late.classes, totalSent: late.totalSent, errors: late.errors };
      summary.errors += late.errors;
    } catch (e) {
      console.error(`[fundedClassEmails] late ${missedConfirmation} failed:`, e instanceof Error ? e.message : e);
      summary.lateConfirmations = { classes: [], totalSent: 0, errors: 1 };
      summary.errors++;
    }
  }

  // The confirmations are useful only before the class day; the welcome emails may still go on the day.
  // Which confirmation run covers which days: confirmationWindow (fundedClassEmailRule.ts).
  const welcomeKind = WELCOME_OF_CONFIRMATION[kind];
  const byWindow = !opts.courseRunId || (!!welcomeKind && !!opts.late);   // a class named by staff ignores the window
  let window = { from: classEmailFromOffset(kind), to: daysAhead };
  if (welcomeKind && byWindow) {
    const welcome = await classEmailJobConfig(welcomeKind);
    window = confirmationWindow({ mode: opts.late ? 'late' : 'daily', welcomeJobOn: welcome.on, welcomeDaysAhead: welcome.daysAhead, daysAhead });
  }
  const runs = (await pool.query(
    `SELECT cr.id, cr.course_run_id, c.title, c.course_code, ${currentCourseCodeSql('c')} AS display_code,
            cr.class_type, cr.virtual_meeting_link,
            cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor, cr.venue_unit, cr.venue_postal_code,
            TO_CHAR(cr.start_date, 'DD Mon YYYY') AS start_display, TO_CHAR(cr.end_date, 'DD Mon YYYY') AS end_display,
            ${classHasTrainerSql('cr')} AS has_trainer, cr.tpg_sync_status, LOWER(TRIM(cr.tpg_assigned_trainer_email)) AS tpg_trainer_email,
            EXISTS (SELECT 1 FROM course_run_calendar_event m WHERE m.course_run_id = cr.id) AS has_event
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE ${fundedCourseSql('c')}
        AND cr.class_status IS DISTINCT FROM 'Cancelled'
        AND COALESCE(cr.is_deleted, false) = false
        AND ($3::text IS NULL OR cr.course_run_id = $3 OR cr.id::text = $3)
        AND (NOT $4::boolean OR (
              cr.start_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date + $2::int
          AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + $1::int))
      ORDER BY cr.start_date, cr.course_run_id`,
    [window.to, window.from, opts.courseRunId || null, byWindow],
  )).rows;

  const tenantHours = await loadTenantClassHours();
  const tenantVenue = await getTenantDefaultClassVenue();
  for (const run of runs) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    const cls: FundedClassEmailClass = {
      courseRunId: run.course_run_id, title: run.title, startDate: run.start_display,
      confirmed: false, learners: 0, newRecipients: 0, sent: 0, status: 'not_confirmed',
    };
    try {
      // Learner emails need a learner only; trainer emails need a Confirmed class (fundedClassEmailRule.ts).
      cls.confirmed = (await pool.query(`SELECT ${classGetsEmailSql(kind, 'cr')} AS ok FROM course_run cr WHERE cr.id = $1`, [run.id])).rows[0]?.ok === true;
      if (!cls.confirmed && !preview) { summary.classes.push(cls); continue; }

      const learners = (await pool.query(classLearnerEmailsSql(), [run.id, run.course_run_id])).rows.map(r => r.email as string);
      cls.learners = learners.length;
      const sent = preview ? new Set<string>() : await alreadySent(job, run.id, run.course_run_id);
      // Never a confirmation after the welcome (e.g. a class moved to a later date after its welcome went).
      if (welcomeKind && byWindow && !preview) {
        for (const e of await alreadySent(FUNDED_CLASS_EMAIL_JOBS[welcomeKind], run.id, run.course_run_id)) sent.add(e);
      }
      const trainers = forTrainers
        ? (await pool.query(classTrainerEmailsSql(), [run.id])).rows as Array<{ email: string; name: string | null }>
        : [];
      const newTrainers = trainers.filter(t => isEmailAddress(t.email) && !sent.has(t.email));
      if (forTrainers) {
        cls.trainers = trainers.length;
        const assigned = trainers.map(t => t.email);
        if (run.tpg_trainer_email && !assigned.includes(run.tpg_trainer_email)) cls.tpgOnlyTrainer = run.tpg_trainer_email;
        // The trainer confirmation first makes TPGateway carry the class's confirmed (TMS-assigned) trainers.
        if (kind === 'trainer_confirmation' && !preview
            && needsTpgTrainerSync({ tpgSyncStatus: run.tpg_sync_status, tpgTrainerEmail: run.tpg_trainer_email }, assigned)) {
          if (dryRun) {
            cls.tpg = { status: 'would_sync', message: `TPG status ${run.tpg_sync_status || 'none'}, TPG trainer ${run.tpg_trainer_email || 'none'}` };
          } else {
            const pushed = await pushTrainerToTpgForRun(run.id);
            cls.tpg = { status: pushed.status, message: pushed.message };
            if (pushed.status === 'synced') cls.tpgOnlyTrainer = undefined;
          }
        } else if (kind === 'trainer_confirmation' && !preview && assigned.length) {
          cls.tpg = { status: 'synced', message: 'already on TPGateway' };
        }
      }
      const batches = forTrainers ? newTrainers.map(t => [t.email]) : bccBatches(learners, { exclude: [...to, ...cc], alreadySent: sent });
      cls.newRecipients = batches.reduce((n, b) => n + b.length, 0);

      // Class hours come from the tenant's setting, not the SSG session timing (classEmailHoursRule.ts).
      const firstOfClass = await firstSession(run.id);
      // The venue is the one the Admin Calendar shows (formatClassVenue): the class's own address when it is
      // held elsewhere, else the tenant's centre; never the first session's venue (user rule, 2026-12-18).
      const session = { ...firstOfClass, ...classEmailHours(tenantHours, firstOfClass), venue: formatClassVenue(run, tenantVenue) || firstOfClass.venue };
      const venueIsTenant = isTenantVenue(run, tenantVenue);
      const company = {
        companyName: tp.name || 'Training Provider', companyShortName: tp.companyShortname || tp.name || 'Training Provider',
        companyWebsite: tp.companyWebsite || '', companyEmail: tp.supportEmail || tp.companyEmail || '', companyPhone: tp.contactTel || tpRow.company_tel || '',
      };
      const classValues = {
        courseName: run.title, courseCode: run.course_code, displayCourseCode: run.display_code || run.course_code,
        courseRunCode: run.course_run_id, courseDates: `${run.start_display} - ${run.end_display}`, courseStartDate: run.start_display,
        courseStartTime: session.startTime, courseEndTime: session.endTime, courseVenue: session.venue,
        classType: run.class_type, meetLink: run.virtual_meeting_link, venueIsTenant, ...company,
      };
      // The Trainer Welcome always carries the trainer's class routine (user request, 2026-12-17).
      // The Trainer Class Confirmation always carries the trainer's responsibilities, the payout note and
      // the tenant's app badges (user request, 2026-12-18; trainerConfirmationDuties.ts).
      const trainerBody = kind === 'trainer_welcome' ? withTrainerClassRoutine(tpRow.body || '')
        : kind === 'trainer_confirmation' ? withTrainerConfirmationDuties(tpRow.body || '')
        : (tpRow.body || '');
      if (kind === 'trainer_confirmation') await refreshMobileAppLinks();
      const renderFor = (trainerName?: string | null, trainerEmail?: string | null) => renderConfirmationEmail(tpRow.subject || '', trainerBody, {
        ...classValues, trainerName: trainerName || 'Trainer', trainerEmail: trainerEmail || '', learnerCount: learners.length, siteUrl: tp.siteUrl,
        ...mobileAppLinks(),
      });
      const rendered = forTrainers
        ? renderFor(newTrainers[0]?.name || trainers[0]?.name || 'Trainer', newTrainers[0]?.email || trainers[0]?.email)
        : kind === 'confirmation'
        ? renderConfirmationEmail(tpRow.subject || '', tpRow.body || '', { studentName: 'Learner', ...classValues, learnerArrival: true })
        : renderCoursewareEmail(tpRow.subject || '', tpRow.body || '', {
            studentName: 'Learner', courseName: run.title, courseCode: run.display_code || run.course_code, courseRunCode: run.course_run_id,
            courseDates: coursewareDates(run.start_display, run.end_display), courseStartDate: run.start_display,
            courseStartTime: session.startTime, courseEndTime: session.endTime, courseVenue: session.venue,
            classType: run.class_type, meetLink: run.virtual_meeting_link, learnerArrival: true, venueIsTenant,
            attendanceId: run.course_run_id, attendanceVerified: true, siteUrl: tp.siteUrl, ...company,
          });
      cls.subject = preview ? `[PREVIEW] ${rendered.subject}` : rendered.subject;

      if (preview) {
        if (sending && gmail) {
          await gmail.users.messages.send({ userId: 'me', requestBody: { raw: toGmailRaw(buildClassEmail({
            fromName: tpRow.contact_person_name, fromEmail: tpRow.email_user, to, subject: cls.subject, html: rendered.html,
          })) } });
          cls.sent = 1;
        }
        cls.status = 'preview';
        summary.classes.push(cls);
        break; // one preview is enough
      }
      if (cls.newRecipients === 0) { cls.status = 'nothing_new'; summary.classes.push(cls); continue; }
      if (dryRun) { cls.status = 'dry_run'; summary.classes.push(cls); continue; }

      for (const bcc of batches) {
        try {
          // A trainer email goes To that trainer, personalised; a learner email Bccs the batch.
          const trainer = forTrainers ? newTrainers.find(t => t.email === bcc[0]) : undefined;
          const msg = trainer ? renderFor(trainer.name, trainer.email) : rendered;
          const res = await gmail!.users.messages.send({ userId: 'me', requestBody: { raw: toGmailRaw(buildClassEmail(trainer
            ? { fromName: tpRow.contact_person_name, fromEmail: tpRow.email_user, to: [trainer.email], cc: cc.filter(c => c !== trainer.email), subject: msg.subject, html: msg.html }
            : { fromName: tpRow.contact_person_name, fromEmail: tpRow.email_user, to, cc, bcc, subject: cls.subject || msg.subject, html: msg.html },
          )) } });
          for (const e of bcc) {
            await pool.query(
              `INSERT INTO funded_class_email_log (run_id, task_id, course_run_uuid, course_run_id, learner_email, status, message_id)
               VALUES ($1, $2, $3, $4, $5, 'sent', $6)`,
              [runId, job.taskId, run.id, run.course_run_id, e, res.data.id || null],
            );
          }
          cls.sent += bcc.length;
          summary.totalSent += bcc.length;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await pool.query(
            `INSERT INTO funded_class_email_log (run_id, task_id, course_run_uuid, course_run_id, status, error_message)
             VALUES ($1, $2, $3, $4, 'error', $5)`,
            [runId, job.taskId, run.id, run.course_run_id, msg],
          );
          cls.error = msg;
          summary.errors++;
        }
      }
      cls.status = cls.error ? 'error' : 'sent';
    } catch (e) {
      cls.status = 'error';
      cls.error = e instanceof Error ? e.message : String(e);
      summary.errors++;
    }
    summary.classes.push(cls);
  }

  if (!dryRun && !preview) {
    const line = `${summary.classes.length} class(es) in window, ${summary.classes.filter(c => c.status === 'sent').length} emailed, ${summary.totalSent} ${forTrainers ? 'trainer(s)' : 'learner(s) in Bcc'}, ${summary.errors} error(s), days_ahead=${daysAhead}`
      + (kind === 'trainer_confirmation'
        ? `, TPG push: ${summary.classes.filter(c => c.tpg && c.tpg.status === 'synced' && c.tpg.message !== 'already on TPGateway').length} synced, ${summary.classes.filter(c => c.tpg && c.tpg.status !== 'synced').length} not synced`
        : '')
      + (forTrainers ? `, TPG-only trainer (not emailed): ${summary.classes.filter(c => c.tpgOnlyTrainer).map(c => c.courseRunId).join(' ') || 'none'}` : '');
    await pool.query(
      `INSERT INTO funded_class_email_log (run_id, task_id, status, error_message) VALUES ($1, $2, 'summary', $3)`,
      [runId, job.taskId, line],
    ).catch(() => {});
  }
  return summary;
}

export interface LateTrainerCatchUpResult {
  courseRunId: string;
  status: 'sent' | 'dry_run' | 'not_late' | 'too_late' | 'not_confirmed' | 'not_funded' | 'not_found' | 'jobs_off' | 'error';
  reason?: string;
  /** A part skipped because its Scheduler job is off (or its switch could not be read). */
  skipped?: { trainerWelcome?: string; learnerWelcome?: string };
  trainerWelcome?: FundedClassEmailClass;
  learnerWelcome?: FundedClassEmailClass;
}

/**
 * Late trainer catch-up (user rule, 2026-12-18): a trainer who joins a funded class after its
 * Welcome to TIA TMS window has opened (3 days ahead, the welcome job's Days before class) gets
 * the Trainer Class Confirmation and then the Trainer Welcome at once, and so does any learner who
 * has missed theirs (a learner who has had them is not emailed again: two emails only before the
 * class, user rule, 2026-12-25), as long as it is before 9 AM SGT on the first class day (WELCOME_LATEST_SGT_HOUR). The class is confirmed by the database trigger when the trainer
 * arrives, and setUpClassTrainers (which calls this) has already put the trainer on the class,
 * its Google Calendar events and its Meet as co-host. Rule: lateTrainerCatchUpDue.
 * Each part follows its own Scheduler job: the trainer email only while
 * auto_send_funded_class_trainer_welcome is on, the learner email only while
 * auto_send_funded_class_welcome is on. A switch that cannot be read counts as off (nothing sent).
 */
export async function lateTrainerCatchUpEmails(runUuid: string, opts: { dryRun?: boolean; now?: Date } = {}): Promise<LateTrainerCatchUpResult> {
  const run = (await pool.query(
    `SELECT cr.id, cr.course_run_id, TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd,
            ${fundedCourseSql('c')} AS funded, ${classGetsEmailSql('trainer_welcome', 'cr')} AS confirmed
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id::text = $1 OR cr.course_run_id = $1 LIMIT 1`,
    [runUuid],
  )).rows[0];
  if (!run) return { courseRunId: runUuid, status: 'not_found' };
  const out: LateTrainerCatchUpResult = { courseRunId: run.course_run_id, status: 'sent' };
  if (!run.funded) return { ...out, status: 'not_funded' };
  if (!run.confirmed) return { ...out, status: 'not_confirmed' };
  const cfg = (await pool.query(`SELECT days_in_advance FROM scheduler_config WHERE id = $1`, [FUNDED_CLASS_EMAIL_JOBS.welcome.taskId]).catch(() => ({ rows: [] }))).rows[0];
  const daysAhead = Number.isInteger(cfg?.days_in_advance) && cfg.days_in_advance > 0 ? cfg.days_in_advance : FUNDED_CLASS_EMAIL_JOBS.welcome.daysAhead;
  const due = lateTrainerCatchUpDue(run.start_ymd, daysAhead, opts.now);
  if (due !== 'due') return { ...out, status: due, reason: due === 'too_late' ? 'after 9 AM SGT on the first class day' : `class starts more than ${daysAhead} day(s) ahead: the daily jobs send it` };
  // Each part runs only while its own welcome job is switched on in Scheduler (fail safe: unread = off).
  const trainerTask = FUNDED_CLASS_EMAIL_JOBS.trainer_welcome.taskId;
  const learnerTask = FUNDED_CLASS_EMAIL_JOBS.welcome.taskId;
  let jobsOn: Set<string> | null = null;
  try {
    jobsOn = new Set((await pool.query(
      `SELECT id FROM scheduler_config WHERE id = ANY($1::text[]) AND enabled = true`, [[trainerTask, learnerTask]],
    )).rows.map((r: { id: string }) => r.id));
  } catch (e) {
    console.warn('[lateTrainerCatchUp] could not read the welcome jobs\' switches; sending nothing:', e instanceof Error ? e.message : e);
  }
  const offReason = (task: string) => (jobsOn ? `Scheduler job ${task} is off` : `Scheduler job ${task} could not be read`);
  const trainerOn = !!jobsOn?.has(trainerTask);
  const learnerOn = !!jobsOn?.has(learnerTask);
  if (!trainerOn) out.skipped = { ...out.skipped, trainerWelcome: offReason(trainerTask) };
  if (!learnerOn) out.skipped = { ...out.skipped, learnerWelcome: offReason(learnerTask) };
  if (!trainerOn && !learnerOn) return { ...out, status: 'jobs_off', reason: [out.skipped?.trainerWelcome, out.skipped?.learnerWelcome].join('; ') };
  const dryRun = !!opts.dryRun;
  let errors = 0;
  if (trainerOn) {
    const t = await runFundedClassEmails('trainer_welcome', { dryRun, courseRunId: run.id, late: true });
    out.trainerWelcome = t.classes[0];
    errors += t.errors;
  }
  if (learnerOn) {
    // Only learners who have missed an email get it now; nothing is ever sent twice (user rule, 2026-12-25).
    const l = await runFundedClassEmails('welcome', { dryRun, courseRunId: run.id, late: true });
    out.learnerWelcome = l.classes[0];
    errors += l.errors;
  }
  if (dryRun) out.status = 'dry_run';
  const skippedNote = [out.skipped?.trainerWelcome, out.skipped?.learnerWelcome].filter(Boolean).join('; ');
  if (skippedNote) out.reason = `skipped: ${skippedNote}`;
  if (errors) { out.status = 'error'; out.reason = [out.trainerWelcome?.error, out.learnerWelcome?.error, skippedNote && `skipped: ${skippedNote}`].filter(Boolean).join(' | '); }
  return out;
}
