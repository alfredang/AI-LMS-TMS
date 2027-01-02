import pool from '../db';
import { confirmTrainerOnCalendar } from '../calendar/confirmTrainerOnCalendar';
import { ensureMeetCohost, removeMeetCohost, type RemoveCohostResult } from '../calendar/meetCohost';
import { meetAccessToken } from '../calendar/meetRecording';
import {
  CLASS_TRAINER_SETUP_TASK_ID, assignedTrainersSql, classTrainerSetupDueSql, cohostOk, formerCohostsSql, setupStepsDue,
  type CohostStatus, type TrainerSetupState,
} from './classTrainerSetupRule';
import { runStopRequested } from '../sop/workflowStop';
import { mergeSameClassModes } from './sameClassMerge';

/**
 * Sets a Confirmed class's assigned trainers up on it (rule: ./classTrainerSetupRule.ts):
 * TMS account on the class (portal My Classes + Trainer Calendar), guest on the class's Google
 * Calendar events with an invitation, co-host of its Google Meet. What is done is recorded
 * per trainer in `class_trainer_setup`, so the hourly job only retries what is missing.
 * A trainer who is replaced or taken off the class stops being co-host (removeFormerCohosts).
 */

export type AccountStatus = 'ok' | 'linked' | 'created' | 'would_create' | 'would_link' | 'error';

export interface TrainerSetupOutcome {
  email: string;
  name: string | null;
  account: AccountStatus;
  userId: string | null;
  calendar: string;
  cohost: CohostStatus | 'done' | 'skipped';
  message?: string;
}

export interface ClassTrainerSetupClass {
  courseRunId: string;
  /** course_run.id; absent when the class was not found. */
  runUuid?: string;
  title: string;
  startDate: string;
  status: 'done' | 'not_due' | 'no_trainer' | 'error';
  /** Late trainer catch-up emails (lateTrainerCatchUpEmails) after a trainer's first set-up on the class. */
  lateCatchUp?: string;
  trainers: TrainerSetupOutcome[];
  /** Replaced trainers taken off the class's Google Meet co-hosts. */
  formerCohosts?: FormerCohostOutcome[];
  error?: string;
}

export interface FormerCohostOutcome {
  courseRunId: string;
  email: string;
  result: RemoveCohostResult['status'];
  message?: string;
}

export interface ClassTrainerSetupSummary {
  dryRun: boolean;
  classes: ClassTrainerSetupClass[];
  accountsCreated: number;
  accountsLinked: number;
  calendarAdded: number;
  cohostsAdded: number;
  /** Rooms where the co-host could not be set, by reason (scope_missing, api_unavailable …). */
  cohostBlocked: Record<string, number>;
  /** Replaced trainers taken off a class's Google Meet co-hosts. */
  cohostsRemoved: number;
  /** Replaced trainers Google did not let us take off; tried again at the next run. */
  cohostRemovalsFailed: number;
  formerCohosts: FormerCohostOutcome[];
  errors: number;
}

let ensured: Promise<void> | null = null;
export function ensureClassTrainerSetupTable(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS class_trainer_setup (
          course_run_uuid UUID NOT NULL,
          trainer_email TEXT NOT NULL,
          user_id UUID,
          account_status TEXT,
          calendar_status TEXT,
          calendar_message TEXT,
          calendar_at TIMESTAMPTZ,
          cohost_status TEXT,
          cohost_message TEXT,
          cohost_meet_code TEXT,
          cohost_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (course_run_uuid, trainer_email)
        )`);
    })().catch(e => { ensured = null; throw e; });
  }
  return ensured;
}

/**
 * The trainer's TMS account: found by email (also secondary_email and additional_emails, where
 * a merge puts the other addresses), else created as a bare account they sign in to with an
 * email OTP. Either way it gets the Trainer role and a trainer profile (course_run's
 * assigned_trainer_id references trainer_profile).
 */
export async function ensureTrainerAccount(email: string, name: string | null, opts: { dryRun?: boolean } = {}): Promise<{ userId: string | null; created: boolean }> {
  const e = email.trim().toLowerCase();
  const found = (await pool.query(
    `SELECT u.id,
            EXISTS (SELECT 1 FROM user_role_map m WHERE m.user_id = u.id AND m.role = 'Trainer') AS is_trainer,
            EXISTS (SELECT 1 FROM trainer_profile p WHERE p.user_id = u.id) AS has_profile
       FROM app_user u
      WHERE LOWER(TRIM(u.email)) = $1 OR LOWER(TRIM(COALESCE(u.secondary_email, ''))) = $1
         OR $1 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(u.additional_emails, '{}'::text[])) x)
      ORDER BY (LOWER(TRIM(u.email)) = $1) DESC, u.created_at ASC
      LIMIT 1`,
    [e],
  )).rows[0] as { id: string; is_trainer: boolean; has_profile: boolean } | undefined;
  if (opts.dryRun || (found?.is_trainer && found.has_profile)) return { userId: found?.id ?? null, created: false };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let userId = found?.id ?? null;
    let created = false;
    if (!userId) {
      const display = (name || '').trim() || e.split('@')[0];
      userId = (await client.query(
        `INSERT INTO app_user (email, full_name, created_at, updated_at) VALUES ($1, $2, NOW(), NOW()) RETURNING id`,
        [e, display],
      )).rows[0].id as string;
      created = true;
    }
    if (!found?.is_trainer) {
      await client.query(`INSERT INTO user_role_map (user_id, role) VALUES ($1, 'Trainer') ON CONFLICT DO NOTHING`, [userId]);
    }
    if (!found?.has_profile) {
      await client.query(
        `INSERT INTO trainer_profile (user_id, tel, gender, trainer_type, status)
         VALUES ($1, '', 'Prefer not to say', 'ACLP', 'Active') ON CONFLICT (user_id) DO NOTHING`,
        [userId],
      );
    }
    await client.query('COMMIT');
    return { userId, created };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Puts the account on the class: links course_run_trainer rows and the assigned_trainer_*
 * scalar that carry only this email, and adds the junction row when the trainer is only on the
 * scalar (both representations stay consistent). Returns true when anything changed.
 */
async function linkTrainerToClass(runUuid: string, email: string, userId: string, name: string | null): Promise<boolean> {
  let changed = 0;
  changed += (await pool.query(
    `UPDATE course_run_trainer t SET trainer_id = $2
      WHERE t.course_run_id = $1 AND t.trainer_id IS NULL AND LOWER(TRIM(t.trainer_email)) = $3
        AND NOT EXISTS (SELECT 1 FROM course_run_trainer x WHERE x.course_run_id = $1 AND x.trainer_id = $2)`,
    [runUuid, userId, email],
  )).rowCount || 0;
  changed += (await pool.query(
    `UPDATE course_run SET assigned_trainer_id = $2, updated_at = NOW()
      WHERE id = $1 AND assigned_trainer_id IS NULL AND LOWER(TRIM(assigned_trainer_email)) = $3`,
    [runUuid, userId, email],
  )).rowCount || 0;
  changed += (await pool.query(
    `INSERT INTO course_run_trainer (course_run_id, trainer_id, trainer_name, trainer_email)
     SELECT $1, $2, COALESCE(NULLIF(TRIM(u.full_name), ''), $4, $3), $3
       FROM app_user u
      WHERE u.id = $2
        AND NOT EXISTS (SELECT 1 FROM course_run_trainer x
                         WHERE x.course_run_id = $1 AND (x.trainer_id = $2 OR LOWER(TRIM(x.trainer_email)) = $3))`,
    [runUuid, userId, email, name],
  )).rowCount || 0;
  return changed > 0;
}

export interface SetUpClassTrainersOptions {
  dryRun?: boolean;
  /** One access token for a batch of Meet rooms. */
  meetToken?: string | null;
  /** The caller already put this trainer on the calendar with an invitation (trainer invitation accept). */
  calendarDoneFor?: string;
  /** The hourly job checks the replaced trainers of every class in one pass at its end. */
  skipFormerCohosts?: boolean;
}

/**
 * One set-up at a time, so a co-host being taken off never crosses with the same trainer being
 * put back (a removal and an assignment seconds apart, the hourly job). On globalThis because
 * the API routes and the scheduler are separate bundles in the one app process.
 */
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as { __classTrainerSetupTail?: Promise<unknown> };
  const run = (g.__classTrainerSetupTail || Promise.resolve()).then(fn, fn);
  g.__classTrainerSetupTail = run.catch(() => undefined);
  return run;
}

/**
 * Takes the trainers who are no longer on their class off its Google Meet co-hosts (user rule,
 * 2026-12-22; formerCohostsSql says who): one class, or every class that has not ended. The
 * record becomes `removed` and its calendar step is due again, so a trainer who comes back to
 * the class is set up again. A removal Google refused keeps its record and is retried hourly.
 */
export async function removeFormerCohosts(opts: { runUuid?: string; dryRun?: boolean; meetToken?: string | null } = {}): Promise<FormerCohostOutcome[]> {
  await ensureClassTrainerSetupTable();
  const rows = (await pool.query(formerCohostsSql(), [opts.runUuid || null])).rows as Array<{ run_uuid: string; course_run_id: string; email: string; meet_code: string }>;
  if (!rows.length) return [];
  const token = opts.meetToken || await meetAccessToken();
  const out: FormerCohostOutcome[] = [];
  for (const r of rows) {
    const res = await removeMeetCohost(r.meet_code, r.email, { dryRun: opts.dryRun, token });
    out.push({ courseRunId: r.course_run_id, email: r.email, result: res.status, ...(res.message ? { message: res.message } : {}) });
    if (opts.dryRun || res.status === 'would_remove') continue;
    const off = res.status !== 'failed';
    await pool.query(
      `UPDATE class_trainer_setup
          SET cohost_status = CASE WHEN $3 THEN 'removed' ELSE cohost_status END,
              calendar_status = CASE WHEN $3 THEN NULL ELSE calendar_status END,
              cohost_at = CASE WHEN $3 THEN NOW() ELSE cohost_at END,
              cohost_message = $4, updated_at = NOW()
        WHERE course_run_uuid = $1 AND LOWER(TRIM(trainer_email)) = $2`,
      [r.run_uuid, r.email, off, off ? 'No longer a trainer of this class' : `Could not be taken off as co-host: ${res.message}`],
    );
    console.log(`[classTrainerSetup] run=${r.course_run_id} former co-host ${r.email}: ${res.status}${res.message ? ` (${res.message})` : ''}`);
  }
  return out;
}

/**
 * Sets up every assigned trainer of one class (only while it is Confirmed and not ended), then
 * takes its replaced trainers off the Google Meet co-hosts, so the room is never left without one.
 */
export function setUpClassTrainers(runUuid: string, opts: SetUpClassTrainersOptions = {}): Promise<ClassTrainerSetupClass> {
  return oneAtATime(async () => {
    const out = await setUpAssignedTrainers(runUuid, opts);
    if (!out.runUuid || opts.skipFormerCohosts) return out;
    try {
      out.formerCohosts = await removeFormerCohosts({ runUuid: out.runUuid, dryRun: opts.dryRun, meetToken: opts.meetToken });
    } catch (e) {
      out.status = 'error';
      out.error = `Former co-hosts: ${e instanceof Error ? e.message : String(e)}`;
    }
    return out;
  });
}

async function setUpAssignedTrainers(runUuid: string, opts: SetUpClassTrainersOptions): Promise<ClassTrainerSetupClass> {
  await ensureClassTrainerSetupTable();
  const dryRun = !!opts.dryRun;
  const run = (await pool.query(
    `SELECT cr.id, cr.course_run_id, c.title, TO_CHAR(cr.start_date, 'DD Mon YYYY') AS start_display,
            cr.virtual_meeting_link, ${classTrainerSetupDueSql('cr')} AS due
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id::text = $1 OR cr.course_run_id = $1
      LIMIT 1`,
    [runUuid],
  )).rows[0];
  if (!run) return { courseRunId: runUuid, title: '', startDate: '', status: 'error', trainers: [], error: 'course run not found' };
  const out: ClassTrainerSetupClass = { courseRunId: run.course_run_id, runUuid: run.id, title: run.title, startDate: run.start_display, status: 'done', trainers: [] };
  if (!run.due) { out.status = 'not_due'; return out; }

  const trainers = (await pool.query(assignedTrainersSql(), [run.id])).rows as Array<{ email: string; name: string | null; user_id: string | null }>;
  if (!trainers.length) { out.status = 'no_trainer'; return out; }
  const states = new Map<string, TrainerSetupState>(
    (await pool.query(`SELECT trainer_email, calendar_status, cohost_status, cohost_meet_code FROM class_trainer_setup WHERE course_run_uuid = $1`, [run.id]))
      .rows.map(r => [r.trainer_email as string, r as TrainerSetupState]),
  );

  for (const t of trainers) {
    const o: TrainerSetupOutcome = { email: t.email, name: t.name, account: 'ok', userId: t.user_id, calendar: 'done', cohost: 'done' };
    try {
      // 1. Account on the class.
      const acct = await ensureTrainerAccount(t.email, t.name, { dryRun });
      o.userId = acct.userId;
      if (dryRun) {
        o.account = !acct.userId ? 'would_create' : t.user_id ? 'ok' : 'would_link';
      } else {
        const linked = acct.userId ? await linkTrainerToClass(run.id, t.email, acct.userId, t.name) : false;
        o.account = acct.created ? 'created' : linked ? 'linked' : 'ok';
      }

      const due = setupStepsDue(states.get(t.email), run.virtual_meeting_link);
      let calendarStatus: string | null = null;
      let calendarMessage: string | null = null;
      // 2. Google Calendar guest with an invitation.
      if (opts.calendarDoneFor && opts.calendarDoneFor.trim().toLowerCase() === t.email) {
        calendarStatus = 'ok';
        o.calendar = 'ok';
      } else if (due.calendar) {
        if (dryRun) {
          o.calendar = 'would_add';
        } else {
          const cal = await confirmTrainerOnCalendar(run.id, t.email);
          calendarStatus = cal.status === 'ok' && cal.trainerAddedTo > 0 ? 'ok' : cal.status === 'skipped' ? 'skipped' : 'not_added';
          calendarMessage = cal.reason || `${cal.trainerAddedTo}/${cal.eventsFound} event(s)`;
          o.calendar = calendarStatus;
          if (calendarStatus !== 'ok') o.message = calendarMessage;
        }
      }
      // 3. Meet co-host (read back after the calendar step, which can attach the room).
      let cohost: { status: CohostStatus; message?: string } | null = null;
      const meetLink = calendarStatus ? (await pool.query(`SELECT virtual_meeting_link FROM course_run WHERE id = $1`, [run.id])).rows[0]?.virtual_meeting_link : run.virtual_meeting_link;
      const dueNow = setupStepsDue(states.get(t.email), meetLink);
      if (!dueNow.meetCode) {
        o.cohost = 'no_meet';
      } else if (dueNow.cohost) {
        cohost = await ensureMeetCohost(meetLink, t.email, { dryRun, token: opts.meetToken });
        o.cohost = cohost.status;
        if (!cohostOk(cohost.status) && cohost.message) o.message = [o.message, cohost.message].filter(Boolean).join(' | ');
      }

      if (!dryRun) {
        await pool.query(
          `INSERT INTO class_trainer_setup (course_run_uuid, trainer_email, user_id, account_status,
                  calendar_status, calendar_message, calendar_at, cohost_status, cohost_message, cohost_meet_code, cohost_at)
           VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5::text IS NULL THEN NULL ELSE NOW() END,
                   $7, $8, $9, CASE WHEN $7::text IS NULL THEN NULL ELSE NOW() END)
           ON CONFLICT (course_run_uuid, trainer_email) DO UPDATE SET
             user_id = EXCLUDED.user_id,
             account_status = EXCLUDED.account_status,
             calendar_status = COALESCE(EXCLUDED.calendar_status, class_trainer_setup.calendar_status),
             calendar_message = COALESCE(EXCLUDED.calendar_message, class_trainer_setup.calendar_message),
             calendar_at = COALESCE(EXCLUDED.calendar_at, class_trainer_setup.calendar_at),
             cohost_status = COALESCE(EXCLUDED.cohost_status, class_trainer_setup.cohost_status),
             cohost_message = CASE WHEN EXCLUDED.cohost_status IS NULL THEN class_trainer_setup.cohost_message ELSE EXCLUDED.cohost_message END,
             cohost_meet_code = COALESCE(EXCLUDED.cohost_meet_code, class_trainer_setup.cohost_meet_code),
             cohost_at = COALESCE(EXCLUDED.cohost_at, class_trainer_setup.cohost_at),
             updated_at = NOW()`,
          [run.id, t.email, o.userId, o.account, calendarStatus, calendarMessage,
           cohost?.status ?? null, cohost?.message ?? null, cohost ? dueNow.meetCode : null],
        );
      }
    } catch (e) {
      o.account = o.account === 'ok' ? 'error' : o.account;
      o.message = e instanceof Error ? e.message : String(e);
      out.status = 'error';
    }
    out.trainers.push(o);
  }
  // Late trainer catch-up (user rule, 2026-12-18): a trainer set up on this class for the first
  // time inside the Welcome to TIA TMS window gets the Trainer Class Confirmation and Trainer
  // Welcome, and any learner who missed an email gets it (never twice), up to 9 AM SGT on the first class day (lateTrainerCatchUpEmails).
  const newTrainer = trainers.some(t => !states.has(t.email));
  if (!dryRun && newTrainer && out.status !== 'error') {
    try {
      const { lateTrainerCatchUpEmails } = await import('../email/fundedClassEmails');
      const late = await lateTrainerCatchUpEmails(run.id);
      out.lateCatchUp = late.status;
      if (late.status === 'sent' || late.status === 'error') {
        console.log(`[classTrainerSetup] late catch-up run=${run.course_run_id} ${late.status}: trainer=${late.trainerWelcome?.sent ?? 0} learners=${late.learnerWelcome?.sent ?? 0}${late.reason ? ` (${late.reason})` : ''}`);
      }
    } catch (e) {
      out.lateCatchUp = 'error';
      console.warn('[classTrainerSetup] late catch-up failed:', e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/** Hourly job `setup_class_trainers`: every Confirmed class that has not ended, or one class. */
export async function runClassTrainerSetup(opts: { dryRun?: boolean; courseRunId?: string } = {}): Promise<ClassTrainerSetupSummary> {
  await ensureClassTrainerSetupTable();
  const dryRun = !!opts.dryRun;
  const runs = opts.courseRunId
    ? [{ id: opts.courseRunId }]
    : (await pool.query(
        `SELECT cr.id FROM course_run cr
          WHERE ${classTrainerSetupDueSql('cr')}
            AND (EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = cr.id) OR cr.assigned_trainer_email IS NOT NULL OR cr.assigned_trainer_id IS NOT NULL)
          ORDER BY cr.start_date, cr.course_run_id`,
      )).rows as Array<{ id: string }>;

  const summary: ClassTrainerSetupSummary = {
    dryRun, classes: [], accountsCreated: 0, accountsLinked: 0, calendarAdded: 0, cohostsAdded: 0, cohostBlocked: {}, cohostsRemoved: 0, cohostRemovalsFailed: 0, formerCohosts: [], errors: 0,
  };
  const meetToken = runs.length ? await meetAccessToken() : null;
  for (const r of runs) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    const cls = await setUpClassTrainers(r.id, { dryRun, meetToken, skipFormerCohosts: !opts.courseRunId });
    summary.classes.push(cls);
    if (cls.status === 'error') summary.errors++;
    for (const t of cls.trainers) {
      if (t.account === 'created' || t.account === 'would_create') summary.accountsCreated++;
      if (t.account === 'linked' || t.account === 'would_link') summary.accountsLinked++;
      if (t.calendar === 'ok' || t.calendar === 'would_add') summary.calendarAdded++;
      if (t.cohost === 'added' || t.cohost === 'would_add') summary.cohostsAdded++;
      if (['scope_missing', 'api_unavailable', 'not_owner', 'not_found', 'error'].includes(t.cohost)) {
        summary.cohostBlocked[t.cohost] = (summary.cohostBlocked[t.cohost] || 0) + 1;
      }
    }
    if (cls.formerCohosts) summary.formerCohosts.push(...cls.formerCohosts);
  }
  // Replaced trainers, on every class: also one with no trainer left, which is not set up above.
  if (!opts.courseRunId && !(await runStopRequested())) {
    try {
      summary.formerCohosts = await oneAtATime(() => removeFormerCohosts({ dryRun, meetToken }));
    } catch (e) {
      summary.errors++;
      console.warn('[classTrainerSetup] former co-hosts failed:', e instanceof Error ? e.message : e);
    }
  }
  summary.cohostsRemoved = summary.formerCohosts.filter(f => f.result === 'removed' || f.result === 'would_remove').length;
  summary.cohostRemovalsFailed = summary.formerCohosts.filter(f => f.result === 'failed').length;
  return summary;
}

/**
 * Right after a trainer is assigned, replaced or taken off: sets the class's trainers up, and
 * takes a replaced one off the Google Meet co-hosts, in the background when the
 * job is on for this tenant (Scheduler → Set Up Trainers on Confirmed Classes). The hourly job
 * catches anything this misses (a class confirmed later, a Google failure).
 */
export function setUpClassTrainersSoon(runUuid: string, opts: Pick<SetUpClassTrainersOptions, 'calendarDoneFor'> = {}): void {
  (async () => {
    // Every assignment path ends here: one trainer on two runs of one class makes them Hybrid.
    await mergeSameClassModes(runUuid).catch((e) => console.warn('[sameClassMerge] failed:', e instanceof Error ? e.message : e));
    const on = (await pool.query(`SELECT enabled FROM scheduler_config WHERE id = $1`, [CLASS_TRAINER_SETUP_TASK_ID]).catch(() => ({ rows: [] })))
      .rows[0]?.enabled === true;
    if (!on) return;
    const r = await setUpClassTrainers(runUuid, opts);
    console.log(`[classTrainerSetup] run=${r.courseRunId} ${r.status}: ${r.trainers.map(t => `${t.email} account=${t.account} calendar=${t.calendar} cohost=${t.cohost}`).join('; ')}`);
  })().catch(e => console.warn('[classTrainerSetup] failed:', e instanceof Error ? e.message : e));
}
