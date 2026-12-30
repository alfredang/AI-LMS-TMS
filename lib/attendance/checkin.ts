import pool from '../db';
import { classEndedMessage, classHasEnded } from '../class/selfRegistrationRule';
import { enrolLearner } from '../learner/selfEnrolment';
import { captureLearnerDetails } from '../learner/captureLearnerDetails';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { labelSessions, pickCheckinSession, sgtNow, toIsoDate } from './sessionLabel';
import { findRunTrainerByEmail, saveSignature } from './signatures';
import { ensureMarkedViaColumn } from './markSource';
import { namesMatch } from '../feedback/feedbackMatch';

// Take Attendance QR (E-Attendance page → session tabs). One QR per session: it encodes
// /checkin/<token>, where <token> is a random value stored on that course_session row, so the
// link cannot be guessed and marks THAT session only. The public check-in form needs no login:
//  - a learner already on the class (SSG enrolment, local enrolment or enrolment request) is found
//    by email, by name, or — from their second session — by phone number alone;
//  - anyone else is registered on the class (account + Confirmed enrolment, same routine as
//    self-registration) on their first check-in and can then sign in with an email code.
// Check-in writes course_attendance — the same rows as Manual Attendance Taking — keyed by NRIC
// when we know it (so it lands on the learner's SSG row), else by _uid_<user id>.
// It never touches SSG e-attendance: learners still scan the SSG QR for that.

let ensured: Promise<void> | null = null;
export function ensureCheckinColumn(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      ALTER TABLE course_session ADD COLUMN IF NOT EXISTS checkin_token text;
      CREATE UNIQUE INDEX IF NOT EXISTS course_session_checkin_token_uidx
        ON course_session (checkin_token) WHERE checkin_token IS NOT NULL;
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

export const CHECKIN_TOKEN_RE = /^[0-9a-f]{32}$/;

/** The session's check-in token, created on first use. Null when the session does not exist. */
export async function getSessionCheckinToken(sessionId: string): Promise<{ token: string; courseRunId: string } | null> {
  await ensureCheckinColumn();
  const r = await pool.query<{ checkin_token: string; course_run_id: string }>(
    `UPDATE course_session
        SET checkin_token = COALESCE(checkin_token, replace(gen_random_uuid()::text, '-', ''))
      WHERE id = $1
      RETURNING checkin_token, course_run_id`,
    [sessionId]
  );
  const row = r.rows[0];
  return row ? { token: row.checkin_token, courseRunId: row.course_run_id } : null;
}

// Class-wide Take Attendance QR (E-Attendance page, top card): one QR for the whole class,
// /checkin/<class token>. The clock picks the session (pickCheckinSession), so the trainer can
// leave one QR on the screen or print it. A separate table keeps course_run itself untouched.
let classEnsured: Promise<void> | null = null;
function ensureClassCheckinTable(): Promise<void> {
  if (!classEnsured) {
    classEnsured = pool.query(`
      CREATE TABLE IF NOT EXISTS course_run_checkin (
        course_run_id uuid PRIMARY KEY,
        token         text NOT NULL UNIQUE,
        created_at    timestamptz NOT NULL DEFAULT now()
      );
    `).then(() => undefined).catch((err) => { classEnsured = null; throw err; });
  }
  return classEnsured;
}

/** The class's check-in token (class-wide QR), created on first use. Null when the class does not exist. */
export async function getClassCheckinToken(courseRunId: string): Promise<string | null> {
  await ensureClassCheckinTable();
  const exists = (await pool.query(`SELECT 1 FROM course_run WHERE id = $1`, [courseRunId])).rowCount;
  if (!exists) return null;
  const r = await pool.query<{ token: string }>(
    `INSERT INTO course_run_checkin (course_run_id, token)
     VALUES ($1, replace(gen_random_uuid()::text, '-', ''))
     ON CONFLICT (course_run_id) DO UPDATE SET course_run_id = EXCLUDED.course_run_id
     RETURNING token`,
    [courseRunId]
  );
  return r.rows[0]?.token || null;
}

/**
 * 'no_session': the class-wide QR was scanned when no session of the class is open
 * (outside CHECKIN_HOURS_TEXT, or a day the class does not run).
 */
export type CheckinStatus = 'open' | 'not_yet' | 'closed' | 'no_session';

export interface CheckinContext {
  /** '' when status is 'no_session'. */
  sessionId: string;
  /** The link is the class-wide QR (session picked by the clock). */
  classWide: boolean;
  runUuid: string;
  runCode: string;
  courseId: string;
  title: string;
  courseCode: string | null;
  runStart: string | null;
  runEnd: string | null;
  sessionLabel: string;
  sessionDate: string; // YYYY-MM-DD or ''
  /** The class's first session: the QR page reads "Register on TMS and Take Attendance". */
  firstSession: boolean;
  /** The session is on the class's first day (Day 1, AM or PM). */
  firstDay: boolean;
  status: CheckinStatus;
}

const addDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};

const RUN_SQL = `
  SELECT cr.id AS course_run_id, cr.course_run_id AS run_code, cr.course_id,
         cr.start_date::text AS run_start, cr.end_date::text AS run_end,
         c.title, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code
    FROM course_run cr
    JOIN course c ON c.id = cr.course_id
   WHERE cr.id = $1
     AND COALESCE(cr.is_deleted, false) = false
     AND cr.class_status IS DISTINCT FROM 'Cancelled'`;

/**
 * The session behind a check-in token, or null for an unknown/removed session or class.
 * A session token (per-session QR) marks that session; a class token (class-wide QR) marks the
 * session open right now, or comes back with status 'no_session'.
 */
export async function loadCheckinContext(token: string, now: Date = new Date()): Promise<CheckinContext | null> {
  if (!CHECKIN_TOKEN_RE.test(token)) return null;
  await ensureCheckinColumn();
  await ensureClassCheckinTable();

  let runId: string | null = null;
  let sessionId: string | null = null;
  const bySession = (await pool.query(
    `SELECT id, course_run_id FROM course_session WHERE checkin_token = $1 AND COALESCE(deleted, false) = false`,
    [token]
  )).rows[0];
  if (bySession) {
    runId = bySession.course_run_id;
    sessionId = bySession.id;
  } else {
    runId = (await pool.query(`SELECT course_run_id FROM course_run_checkin WHERE token = $1`, [token])).rows[0]?.course_run_id || null;
  }
  if (!runId) return null;
  const row = (await pool.query(RUN_SQL, [runId])).rows[0];
  if (!row) return null;

  const siblings = (await pool.query(
    `SELECT id, start_date, start_time, end_time FROM course_session
      WHERE course_run_id = $1 AND COALESCE(deleted, false) = false`,
    [runId]
  )).rows;
  const labelled = labelSessions(siblings);
  const me = sessionId ? labelled.find(s => s.id === sessionId) || null : pickCheckinSession(labelled, now);

  const base = {
    classWide: !bySession,
    runUuid: row.course_run_id,
    runCode: String(row.run_code || '').trim(),
    courseId: row.course_id,
    title: row.title,
    courseCode: row.course_code || null,
    runStart: row.run_start,
    runEnd: row.run_end,
  };
  if (!me) return { ...base, sessionId: '', sessionLabel: '', sessionDate: '', firstSession: false, firstDay: false, status: 'no_session' };

  const today = sgtNow(now).date;
  const sessionDate = me.isoDate;
  const lastDay = [toIsoDate(row.run_end), sessionDate].filter(Boolean).sort().pop() || '';
  let status: CheckinStatus = 'open';
  if (sessionDate && sessionDate > today) status = 'not_yet';
  else if (lastDay && today > addDays(lastDay, 1)) status = 'closed';

  return { ...base, sessionId: me.id, sessionLabel: me.label, sessionDate, firstSession: labelled[0]?.id === me.id, firstDay: me.dayNumber === 1, status };
}

export interface RosterPerson {
  nric: string | null;
  name: string;
  /** Every name the class knows them by: SSG enrolment, TMS account, enrolment request. */
  names: string[];
  email: string | null;
  phones: string[];
  userId: string | null;
}

const digitsOf = (v: unknown) => String(v ?? '').replace(/\D+/g, '');
const normName = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Everyone on the class: SSG enrolments, local enrolments and enrolment requests, merged per person. */
export async function loadRoster(runUuid: string, runCode: string): Promise<RosterPerson[]> {
  await ensureClassMembershipTables();
  await ensureEnrolmentDetailRequestTable();
  const rows = (await pool.query(
    `SELECT UPPER(NULLIF(TRIM(se.trainee_nric), '')) AS nric, se.trainee_name AS name,
            LOWER(NULLIF(TRIM(COALESCE(se.raw_data->'trainee'->'email'->>'full', se.raw_data->'trainee'->>'email')), '')) AS email,
            COALESCE(se.raw_data->'trainee'->'contactNumber'->>'phoneNumber',
                     se.raw_data->'trainee'->'contactNumber'->>'mobile',
                     CASE WHEN jsonb_typeof(se.raw_data->'trainee'->'contactNumber') = 'string'
                          THEN se.raw_data->'trainee'->>'contactNumber' END) AS phone,
            NULL::uuid AS user_id, 1 AS src
       FROM ssg_enrolments se
      WHERE se.course_run_id = $2 AND $2 <> ''
        AND LOWER(COALESCE(se.enrolment_status, '')) NOT IN ('cancelled', 'withdrawn', 'rejected')
     UNION ALL
     SELECT UPPER(COALESCE(NULLIF(TRIM(e.nric), ''), NULLIF(TRIM(lp.nric), ''))), au.full_name,
            LOWER(COALESCE(NULLIF(TRIM(e.email), ''), au.email)), lp.tel, e.user_id, 2
       FROM enrollment e
       JOIN app_user au ON au.id = e.user_id
       LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
      WHERE e.course_run_id = $1
        AND ${classMemberSql('e')}
     UNION ALL
     SELECT UPPER(r.nric), r.trainee_name, LOWER(r.email), r.contact_number, r.user_id, 3
       FROM enrolment_detail_request r
      WHERE r.course_run_uuid = $1 AND r.status <> 'dismissed'
      ORDER BY 6`,
    [runUuid, runCode]
  )).rows as Array<{ nric: string | null; name: string | null; email: string | null; phone: string | null; user_id: string | null }>;

  // Merge rows that share an NRIC or an email into one person.
  const people: RosterPerson[] = [];
  for (const r of rows) {
    const p = people.find(x => (r.nric && x.nric === r.nric) || (r.email && x.email === r.email));
    const phone = digitsOf(r.phone);
    if (p) {
      p.nric = p.nric || r.nric;
      p.email = p.email || r.email;
      p.userId = p.userId || r.user_id;
      p.name = p.name || String(r.name || '');
      const alt = String(r.name || '').trim();
      if (alt && !p.names.some(x => x.toLowerCase() === alt.toLowerCase())) p.names.push(alt);
      if (phone.length >= 8 && !p.phones.includes(phone)) p.phones.push(phone);
    } else {
      people.push({
        nric: r.nric, name: String(r.name || '').trim(), email: r.email, userId: r.user_id,
        names: String(r.name || '').trim() ? [String(r.name || '').trim()] : [],
        phones: phone.length >= 8 ? [phone] : [],
      });
    }
  }
  return people;
}

const phoneMatches = (a: string, b: string) =>
  a === b || (a.length >= 8 && b.length >= 8 && (a.endsWith(b) || b.endsWith(a)));

/** The one person on the class with this phone number (null when nobody, or more than one, matches). */
function findByPhone(roster: RosterPerson[], phone: string): RosterPerson | null {
  const d = digitsOf(phone);
  if (d.length < 8) return null;
  const hits = roster.filter(p => p.phones.some(x => phoneMatches(x, d)));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The class member a phone checked in as: the email it checked in with, else a phone number
 * that fits exactly one learner. Used by the Course Feedback form, which reads the check-in
 * details this phone remembers, so the learner never has to sign in or type their name.
 */
export function findRosterPerson(roster: RosterPerson[], who: { email?: string | null; phone?: string | null }): RosterPerson | null {
  const email = String(who.email || '').trim().toLowerCase();
  if (email) {
    const hit = roster.find(p => p.email === email);
    if (hit) return hit;
  }
  return who.phone ? findByPhone(roster, who.phone) : null;
}

/**
 * The one person on the class with this name, under any name the class knows them by (SSG, TMS
 * account, enrolment request): first the same letters, else a name that fits (words in any order,
 * "Beng Nah Seah" = SEAH BENG NAH; lib/feedback/feedbackMatch.ts). Null when nobody, or more than
 * one learner, fits. A learner who types another email than their TMS account's is found this way,
 * so their check-in lands on the account they sign in to the TMS with, not a new one.
 */
export function findRosterPersonByName(roster: RosterPerson[], name: string | null | undefined): RosterPerson | null {
  const n = normName(name);
  if (n.length < 3) return null;
  const exact = roster.filter(p => p.names.some(x => normName(x) === n));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const fits = roster.filter(p => p.names.some(x => namesMatch(x, name)));
  return fits.length === 1 ? fits[0] : null;
}

export function maskEmail(email: string | null): string {
  if (!email) return '';
  const [local, domain = ''] = email.split('@');
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(3, local.length - 2)))}@${domain}`;
}

/** Phone lookup for the form: the learner's name and masked email, never the full email. */
export async function lookupByPhone(ctx: CheckinContext, phone: string): Promise<{ found: false } | { found: true; name: string; email: string }> {
  const p = findByPhone(await loadRoster(ctx.runUuid, ctx.runCode), phone);
  return p ? { found: true, name: p.name, email: maskEmail(p.email) } : { found: false };
}

export interface CheckinResult {
  ok: boolean;
  message: string;
  /** Why it was refused, for the form: IS_TRAINER = the class's trainer on the learners' form. */
  code?: 'IS_TRAINER';
  name?: string;
  registered?: boolean;
  already?: boolean;
  /** Masked: shown on the success page so the learner knows which email signs them in. */
  email?: string;
  byPhone?: boolean;
  trainer?: boolean;
  signed?: boolean;
  /** The learner's first QR check-in on this class (no earlier check-in in any of its sessions). */
  firstCheckin?: boolean;
  /** The TMS account checked in (server side only: the API turns it into a signed TRAQOM ticket). */
  userId?: string | null;
}

/**
 * The class's trainer checks in from the same QR form (Trainer option): their signature is saved
 * as the trainer signature of the session. They are never registered or marked as a learner.
 */
export async function trainerCheckIn(
  ctx: CheckinContext,
  input: { name: string; email: string; signature: Buffer }
): Promise<CheckinResult> {
  const closed = statusMessage(ctx);
  if (closed) return { ok: false, message: closed };
  const trainer = await findRunTrainerByEmail(ctx.runUuid, input.email);
  if (!trainer) {
    return { ok: false, message: 'This email is not the trainer of this class. Please use the email of your trainer account, or choose Learner.' };
  }
  const name = trainer.name || input.name;
  await saveSignature({
    courseRunId: ctx.runUuid, sessionId: ctx.sessionId, role: 'trainer', userId: trainer.userId,
    name, email: input.email, png: input.signature, via: 'checkin',
  });
  return { ok: true, message: 'You are checked in as the trainer. Your signature is saved for this session.', name, trainer: true };
}

function statusMessage(ctx: CheckinContext): string | null {
  if (ctx.status === 'no_session') return 'No session is open for check-in right now.';
  if (ctx.status === 'not_yet') return 'Check-in for this session is not open yet.';
  if (ctx.status === 'closed') return 'Check-in for this class has closed. Please speak to your trainer.';
  return null;
}

export async function publicCheckIn(
  ctx: CheckinContext,
  input: { name: string; email: string; phone: string; signature?: Buffer | null }
): Promise<CheckinResult> {
  const closed = statusMessage(ctx);
  if (closed) return { ok: false, message: closed };
  // The class's own trainer signs as the trainer, never as a learner.
  if (input.email && await findRunTrainerByEmail(ctx.runUuid, input.email)) {
    return { ok: false, code: 'IS_TRAINER', message: 'You are the trainer of this class, so you are not checked in as a learner. Choose Trainer to sign for this session.' };
  }

  const roster = await loadRoster(ctx.runUuid, ctx.runCode);
  const email = input.email.trim().toLowerCase();
  const phone = digitsOf(input.phone);
  let byPhone = false;

  let person: RosterPerson | null = null;
  if (email) {
    person = roster.find(p => p.email === email) || null;
  } else if (phone) {
    person = findByPhone(roster, phone);
    byPhone = !!person;
    if (!person) return { ok: false, message: 'We could not find you by phone number. Please enter your name and email.' };
  }
  let sureMatch = !!person; // by email or phone; a name alone is not enough to change contact details
  if (!person && input.name) {
    // Same person, different email than on the enrolment: match a name that fits one learner, so the
    // check-in goes to the account they already have instead of registering a second one.
    person = findRosterPersonByName(roster, input.name);
    sureMatch = !!person && phone.length >= 8 && person.phones.some(x => phoneMatches(x, phone));
  }

  let registered = false;
  let userId: string | null = person?.userId || null;
  let nric: string | null = person?.nric || null;
  let name = person?.name || input.name.trim();

  if (!person && classHasEnded(ctx.runEnd, ctx.runStart)) {
    // A session's QR code still works the day after the class for the learners who are on it, but it
    // registers nobody new (lib/class/selfRegistrationRule.ts).
    return { ok: false, message: `${classEndedMessage(ctx.runEnd || ctx.runStart)} If you were on this class, please use the email you registered with, or speak to your trainer.` };
  }
  if (!person) {
    sureMatch = true; // the account is the one with this email
    const result = await enrolLearner({
      fullName: name,
      email,
      run: { id: ctx.runUuid, course_id: ctx.courseId, course_run_id: ctx.runCode, start_date: ctx.runStart, end_date: ctx.runEnd, title: ctx.title },
      source: 'attendance-checkin',
    });
    if (result.outcome === 'account_inactive') return { ok: false, message: 'Your account is inactive. Please speak to your trainer.' };
    if (result.outcome === 'enrolment_withdrawn') return { ok: false, message: 'You are no longer on this class. Please speak to your trainer.' };
    registered = result.outcome === 'enrolled';
    userId = result.userId;
    const lp = (await pool.query(
      `SELECT NULLIF(TRIM(lp.nric), '') AS nric, au.full_name
         FROM app_user au LEFT JOIN learner_profile lp ON lp.user_id = au.id WHERE au.id = $1`,
      [userId]
    )).rows[0];
    nric = lp?.nric ? String(lp.nric).toUpperCase() : null;
    name = lp?.full_name || name;
  } else if (!userId && nric) {
    userId = (await pool.query(`SELECT user_id FROM learner_profile WHERE UPPER(nric) = $1 LIMIT 1`, [nric])).rows[0]?.user_id || null;
  }
  if (person && !userId && (person.email || email)) {
    // On the class (SSG enrolment or request) but with no TMS account yet: create it now, so the
    // learner can sign in and their attendance, assessment and certificate land on one account.
    const result = await enrolLearner({
      fullName: person.name || input.name.trim() || name,
      email: person.email || email,
      run: { id: ctx.runUuid, course_id: ctx.courseId, course_run_id: ctx.runCode, start_date: ctx.runStart, end_date: ctx.runEnd, title: ctx.title },
      source: 'attendance-checkin',
    });
    if (result.outcome === 'account_inactive') return { ok: false, message: 'Your account is inactive. Please speak to your trainer.' };
    if (result.outcome === 'enrolment_withdrawn') return { ok: false, message: 'You are no longer on this class. Please speak to your trainer.' };
    registered = result.outcome === 'enrolled';
    userId = result.userId;
  }

  const key = nric || (userId ? `_uid_${userId}` : null);
  if (!key) return { ok: false, message: 'Check-in failed. Please ask your trainer.' };

  await ensureMarkedViaColumn(); // the learner's own check-in is a manual mark (lib/attendance/markSource.ts)
  // Their first QR check-in on this class? (The class WhatsApp group is offered only then, on Day 1.)
  const checkedInBefore = (await pool.query(
    `SELECT 1 FROM course_attendance a
       JOIN course_session s ON s.id = a.session_id
      WHERE s.course_run_id = $1 AND a.marked_via = 'checkin'
        AND (a.nric = $2 OR ($3::uuid IS NOT NULL AND a.user_id = $3::uuid))
      LIMIT 1`,
    [ctx.runUuid, key, userId]
  )).rowCount;
  const prev = (await pool.query(
    `SELECT is_present FROM course_attendance WHERE session_id = $1 AND nric = $2`,
    [ctx.sessionId, key]
  )).rows[0];
  await pool.query(
    `INSERT INTO course_attendance (session_id, nric, user_id, is_present, reason_of_absence, marked_via, updated_at)
     VALUES ($1, $2, $3, true, NULL, 'checkin', NOW())
     ON CONFLICT (session_id, nric) DO UPDATE SET
       is_present = true, reason_of_absence = NULL, marked_via = 'checkin',
       user_id = COALESCE(EXCLUDED.user_id, course_attendance.user_id), updated_at = NOW()`,
    [ctx.sessionId, key, userId]
  );

  // Keep what the learner typed on their account (lib/learner/captureLearnerDetails.ts): their name
  // when the account has only a placeholder, an email the account does not have yet (so the next
  // lookup finds this account, not a new one), the phone when none is saved (so the next session
  // needs it alone), and the NRIC from their SSG enrolment. A learner found by name only is checked
  // in as usual, but their email and phone are left as they are; staff merge accounts from the roster.
  if (userId) {
    await captureLearnerDetails(userId, {
      name: input.name, email: sureMatch ? email : null, phone: sureMatch ? phone : null, nric,
    })
      .catch((e) => console.warn('[checkin] learner details save failed:', e?.message));
  }

  // The finger signature for this session (a later one replaces it); it prints on the attendance sheet.
  let signed = false;
  if (input.signature) {
    const sigEmail = person?.email || email || null;
    await saveSignature({
      courseRunId: ctx.runUuid, sessionId: ctx.sessionId, role: 'learner',
      key: sigEmail || key, attendanceKey: key, userId, name, email: sigEmail,
      png: input.signature, via: 'checkin',
    });
    signed = true;
  }

  const already = prev?.is_present === true;
  return {
    ok: true,
    signed,
    message: already
      ? (signed ? 'You were already checked in for this session. Your signature is saved.' : 'You are already checked in for this session.')
      : (signed ? 'You are checked in and your signature is saved. Thank you!' : 'You are checked in.'),
    name,
    registered,
    already,
    email: maskEmail(person?.email || email || null),
    byPhone,
    firstCheckin: !checkedInBefore,
    userId,
  };
}
