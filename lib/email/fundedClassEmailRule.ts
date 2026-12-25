/**
 * Funded (TGS) class emails: one email per class, learners in Bcc (user rule, 2026-12-13).
 *
 * For a WSQ class with a TGS course code, the TMS sends two emails to the class:
 *   - the Final Class Confirmation, 7 days before the class starts
 *     (template final_course_confirmation_*), and
 *   - the Welcome to TIA TMS email, 3 days before the class starts
 *     (template courseware_attendance_*), and
 *   - the trainers' Class Confirmation, 7 days before the class starts
 *     (template trainer_confirmation_*): the full course and class details; the
 *     class's trainers are pushed to SSG/TPGateway first when TPG does not have them,
 *   - the trainers' Welcome to TIA TMS email, 3 days before the class starts
 *     (template trainer_welcome_*).
 *   Trainer emails go one message per trainer ASSIGNED to the class on the TMS
 *   (course_run_trainer / assigned_trainer_id), To that trainer, Cc the template's
 *   CC list; a trainer only on TPGateway is reported, not emailed (user rule, 2026-12-13).
 * The days ahead are each job's scheduler_config.days_in_advance (Scheduler).
 * The trainer emails go only to a CONFIRMED class: status Confirmed, at least one learner
 * (public.course_run_has_learners) and a trainer assigned. The learner emails go to every
 * class with a learner that is not Cancelled, trainer or not (learnerEmailClassSql, 2026-12-18). It is one message per
 * class, From the tenant's sending account (training_provider.email_user), To the
 * template's To address (else the tenant's support email), Cc the template's CC
 * list, with every learner in Bcc. A learner who joins after the class email went
 * out gets it on the next run, in a message that Bccs only the new learners.
 *
 * The learners are every class member (classMemberSql), the class's SSG
 * enrolments and its self-registration requests. A Google Calendar guest is never
 * made a learner: Google Calendar is one way (lib/calendar/oneWayCalendarRule.ts).
 *
 * Pure module (no DB import): unit-tested in tests/funded-class-emails.test.ts.
 */
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { classMemberSql } from '../enrolment/classMembership';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';

export type FundedClassEmailKind = 'confirmation' | 'welcome' | 'trainer_confirmation' | 'trainer_welcome';

export interface FundedClassEmailJob {
  kind: FundedClassEmailKind;
  /** scheduler_config id */
  taskId: string;
  /** training_provider column prefix: <prefix>_email_subject / _body / _cc / _to */
  templatePrefix: string;
  /** Sent this many days before the class starts (a window: a later-confirmed class still gets it). */
  daysAhead: number;
  /** The per-learner job that used to send this email to funded classes; it leaves them to this job when this job is on. */
  replacesTaskIds: string[];
  label: string;
}

export const FUNDED_CLASS_EMAIL_JOBS: Record<FundedClassEmailKind, FundedClassEmailJob> = {
  confirmation: {
    kind: 'confirmation',
    taskId: 'auto_send_funded_class_confirmation',
    templatePrefix: 'final_course_confirmation',
    daysAhead: 7,
    replacesTaskIds: ['auto_send_course_confirmation', 'auto_send_class_confirmation'],
    label: 'Final Class Confirmation',
  },
  welcome: {
    kind: 'welcome',
    taskId: 'auto_send_funded_class_welcome',
    templatePrefix: 'courseware_attendance',
    daysAhead: 3,
    replacesTaskIds: ['auto_send_courseware_attendance'],
    label: 'Welcome to TIA TMS',
  },
  trainer_confirmation: {
    kind: 'trainer_confirmation',
    taskId: 'auto_send_funded_class_trainer_confirmation',
    templatePrefix: 'trainer_confirmation',
    daysAhead: 7,
    replacesTaskIds: [],
    label: 'Trainer Class Confirmation',
  },
  trainer_welcome: {
    kind: 'trainer_welcome',
    taskId: 'auto_send_funded_class_trainer_welcome',
    templatePrefix: 'trainer_welcome',
    daysAhead: 3,
    replacesTaskIds: [],
    label: 'Trainer Welcome to TIA TMS',
  },
};

export function fundedClassEmailJob(kind: unknown): FundedClassEmailJob | null {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(FUNDED_CLASS_EMAIL_JOBS, kind)
    ? FUNDED_CLASS_EMAIL_JOBS[kind as FundedClassEmailKind] : null;
}

/** The emails that go to the class's trainers (one per trainer) rather than to its learners. */
export function isTrainerEmailKind(kind: FundedClassEmailKind): boolean {
  return kind === 'trainer_confirmation' || kind === 'trainer_welcome';
}

/**
 * The latest a Welcome to TIA TMS email (learner or trainer) may go: 9 AM SGT on the class's
 * first day (user rule, 2026-12-18: "latest to send the Welcome to TMS is on the actual course
 * day morning 9 AM"). After that the class is under way and the email is no use.
 */
export const WELCOME_LATEST_SGT_HOUR = 9;

/** The current time in Singapore as { date: 'YYYY-MM-DD', minutes: minutes since midnight }. */
export function sgtClock(now: Date = new Date()): { date: string; minutes: number } {
  const sgt = new Date(now.getTime() + 8 * 3600 * 1000);
  return { date: sgt.toISOString().slice(0, 10), minutes: sgt.getUTCHours() * 60 + sgt.getUTCMinutes() };
}

/** A Welcome to TIA TMS email for a class starting on `startDate` (YYYY-MM-DD, SGT) may still go now. */
export function welcomeStillUseful(startDate: string, now: Date = new Date()): boolean {
  const { date, minutes } = sgtClock(now);
  const start = String(startDate || '').slice(0, 10);
  if (!start) return false;
  if (start > date) return true;
  return start === date && minutes < WELCOME_LATEST_SGT_HOUR * 60;
}

/**
 * Late trainer catch-up (user rule, 2026-12-18): when a trainer joins a class whose Welcome to
 * TIA TMS window (`daysAhead` days before the start) is already open, the trainer gets the
 * emails they have missed at once (the confirmation, then the welcome), as does a learner who has
 * missed theirs, up to 9 AM SGT on the first class day; nobody gets an email twice (user rule, 2026-12-25). 'not_late': the window has not opened (the daily jobs will send it);
 * 'too_late': the class is under way.
 */
export function lateTrainerCatchUpDue(startDate: string, daysAhead: number, now: Date = new Date()): 'due' | 'not_late' | 'too_late' {
  const start = String(startDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return 'too_late';
  if (!welcomeStillUseful(start, now)) return 'too_late';
  const today = Date.parse(`${sgtClock(now).date}T00:00:00Z`);
  const days = Math.round((Date.parse(`${start}T00:00:00Z`) - today) / 86400000);
  return days > daysAhead ? 'not_late' : 'due';
}

/**
 * First day of the send window, in days from today (SGT). The confirmations are useful only
 * before the class day (tomorrow on). The welcome emails may go on the class day itself, but
 * only before 9 AM SGT (WELCOME_LATEST_SGT_HOUR); the 10 AM job therefore starts at tomorrow.
 */
export function classEmailFromOffset(kind: FundedClassEmailKind, now: Date = new Date()): number {
  if (kind === 'confirmation' || kind === 'trainer_confirmation') return 1;
  return sgtClock(now).minutes < WELCOME_LATEST_SGT_HOUR * 60 ? 0 : 1;
}

/** The confirmation that belongs with each welcome: a late joiner gets it first, then the welcome. */
export const CONFIRMATION_OF_WELCOME: Partial<Record<FundedClassEmailKind, 'confirmation' | 'trainer_confirmation'>> = {
  welcome: 'confirmation',
  trainer_welcome: 'trainer_confirmation',
};
export const WELCOME_OF_CONFIRMATION: Partial<Record<FundedClassEmailKind, 'welcome' | 'trainer_welcome'>> = {
  confirmation: 'welcome',
  trainer_confirmation: 'trainer_welcome',
};

/**
 * The confirmation's send window, in days from today (user rule, 2026-12-25: learners and trainers
 * get two emails before a class, the confirmation then the welcome, and a late joiner is caught up
 * with both, in that order). Exactly one job sends a confirmation on any day, because both jobs
 * run at 10 AM:
 *   - 'daily' (the confirmation job): from the day before the welcome window opens, up to its own days ahead;
 *   - 'late'  (the welcome run, just before the welcomes): from tomorrow to the end of the welcome window.
 * With the welcome job off, the confirmation job covers every day up to the day before the class.
 * An empty window has from > to.
 * 2026-12-25: 18 learners of run 1551176 got the welcome at 7 AM and the confirmation at 10 AM.
 */
export function confirmationWindow(o: { mode: 'daily' | 'late'; welcomeJobOn: boolean; welcomeDaysAhead: number; daysAhead: number }): { from: number; to: number } {
  if (o.mode === 'late') return { from: 1, to: o.welcomeDaysAhead };
  return { from: o.welcomeJobOn ? o.welcomeDaysAhead + 1 : 1, to: o.daysAhead };
}

/**
 * The class needs its trainers pushed to SSG/TPGateway before the trainer confirmation:
 * the last push did not succeed, or TPG's trainer is not one of the TMS-assigned trainers.
 */
export function needsTpgTrainerSync(run: { tpgSyncStatus?: string | null; tpgTrainerEmail?: string | null }, assignedEmails: string[]): boolean {
  if (assignedEmails.length === 0) return false;
  if (run.tpgSyncStatus !== 'synced') return true;
  const tpg = String(run.tpgTrainerEmail ?? '').trim().toLowerCase();
  return !tpg || !assignedEmails.map(e => e.toLowerCase()).includes(tpg);
}

/** A funded (SWDA/TGS) course code. */
export function isFundedCourseCode(code: unknown): boolean {
  return /^TGS-\S+$/i.test(String(code ?? '').trim());
}

const checkAlias = (alias: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
};

/** SQL: the course aliased `courseAlias` is funded (its current code starts TGS-). */
export function fundedCourseSql(courseAlias = 'c'): string {
  checkAlias(courseAlias);
  return `(${currentCourseCodeSql(courseAlias)} ILIKE 'TGS-%' OR ${courseAlias}.course_code ILIKE 'TGS-%')`;
}

/** SQL: the class aliased `alias` has a trainer (junction or either legacy scalar). */
export function classHasTrainerSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(EXISTS (SELECT 1 FROM course_run_trainer fct WHERE fct.course_run_id = ${alias}.id)
    OR ${alias}.assigned_trainer_id IS NOT NULL
    OR ${alias}.tpg_assigned_trainer_id IS NOT NULL)`;
}

/**
 * SQL: the class is CONFIRMED for the funded class emails: status Confirmed, at
 * least one learner, and a trainer. (The database already keeps an empty class off
 * Confirmed; the learner and trainer checks make the rule explicit here.)
 */
export function confirmedForClassEmailSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.class_status = 'Confirmed'
    AND COALESCE(${alias}.is_deleted, false) = false
    AND ${runHasLearnersSql(alias)}
    AND ${classHasTrainerSql(alias)})`;
}

/**
 * SQL: the class's LEARNERS get the Final Class Confirmation and the Welcome to TIA TMS email:
 * at least one learner, not Cancelled, not deleted. A trainer is not needed (user rule,
 * 2026-12-18: "Learners don't wait"): since 2026-12-17 a class without a confirmed trainer is
 * Pending, and its learners still need their class details and sign-in. The trainer emails
 * keep confirmedForClassEmailSql. 2026-12-18: run 1414898 (19 Dec) and five other classes the
 * next day had SSG-enrolled learners but no trainer, so no learner got the welcome.
 */
export function learnerEmailClassSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.class_status IS DISTINCT FROM 'Cancelled'
    AND COALESCE(${alias}.is_deleted, false) = false
    AND ${runHasLearnersSql(alias)})`;
}

/** The SQL that decides whether a class gets this email now. */
export function classGetsEmailSql(kind: FundedClassEmailKind, alias = 'cr'): string {
  return isTrainerEmailKind(kind) ? confirmedForClassEmailSql(alias) : learnerEmailClassSql(alias);
}

/**
 * SQL returning (email, name) for every learner of class $1 (course_run uuid) / $2
 * (course_run_id): class members' account and enrolment emails, SSG enrolments
 * that are not cancelled/withdrawn/rejected, and self-registration requests. The
 * class's trainers are left out. Needs ensureClassMembershipTables() and
 * ensureEnrolmentDetailRequestTable() first.
 */
export function classLearnerEmailsSql(): string {
  return `
    WITH raw AS (
      SELECT LOWER(TRIM(au.email)) AS email, au.full_name AS name
        FROM enrollment e JOIN app_user au ON au.id = e.user_id
       WHERE e.course_run_id = $1 AND ${classMemberSql('e')}
      UNION ALL
      SELECT LOWER(TRIM(e.email)), au.full_name
        FROM enrollment e LEFT JOIN app_user au ON au.id = e.user_id
       WHERE e.course_run_id = $1 AND ${classMemberSql('e')}
      UNION ALL
      SELECT LOWER(TRIM(COALESCE(se.raw_data->'trainee'->'email'->>'full', se.raw_data->'trainee'->>'email'))), se.trainee_name
        FROM ssg_enrolments se
       WHERE se.course_run_id = $2 AND $2 <> ''
         AND LOWER(COALESCE(se.enrolment_status, '')) NOT IN ('cancelled', 'withdrawn', 'rejected')
      UNION ALL
      SELECT LOWER(TRIM(r.email)), r.trainee_name
        FROM enrolment_detail_request r
       WHERE r.course_run_uuid = $1 AND r.status <> 'dismissed'
    ),
    trainers AS (
      SELECT LOWER(TRIM(t.trainer_email)) AS email FROM course_run_trainer t WHERE t.course_run_id = $1
      UNION SELECT LOWER(TRIM(cr.tpg_assigned_trainer_email)) FROM course_run cr WHERE cr.id = $1
      UNION SELECT LOWER(TRIM(au.email)) FROM course_run cr JOIN app_user au ON au.id = cr.assigned_trainer_id WHERE cr.id = $1
    )
    SELECT email, MAX(NULLIF(TRIM(name), '')) AS name
      FROM raw
     WHERE email ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
       AND email NOT IN (SELECT email FROM trainers WHERE email IS NOT NULL)
     GROUP BY email
     ORDER BY email`;
}

/**
 * SQL returning (email, name) for every trainer ASSIGNED to class $1 (course_run uuid) on
 * the TMS: the course_run_trainer junction and the legacy assigned_trainer_id (writes keep
 * them in step). The TPGateway trainer (tpg_assigned_trainer_email) is not a source: a
 * trainer only on TPG is not assigned to the class here (user rule, 2026-12-13).
 */
export function classTrainerEmailsSql(): string {
  return `
    WITH raw AS (
      SELECT LOWER(TRIM(COALESCE(NULLIF(TRIM(t.trainer_email), ''), au.email))) AS email,
             COALESCE(NULLIF(TRIM(au.full_name), ''), t.trainer_name) AS name
        FROM course_run_trainer t LEFT JOIN app_user au ON au.id = t.trainer_id
       WHERE t.course_run_id = $1
      UNION ALL
      SELECT LOWER(TRIM(au.email)), au.full_name
        FROM course_run cr JOIN app_user au ON au.id = cr.assigned_trainer_id
       WHERE cr.id = $1
    )
    SELECT email, MAX(NULLIF(TRIM(name), '')) AS name
      FROM raw
     WHERE email ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
     GROUP BY email
     ORDER BY email`;
}

// ── Addresses ────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^@\s<>,;"']+@[^@\s<>,;"']+\.[^@\s<>,;"']+$/;

export function isEmailAddress(value: unknown): boolean {
  return EMAIL_RE.test(String(value ?? '').trim());
}

/** Parse a comma/semicolon/newline separated list; returns valid addresses (lowercased, unique) and the rejects. */
export function parseAddressList(value: unknown): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const part of String(value ?? '').split(/[,;\n]+/)) {
    const v = part.trim();
    if (!v) continue;
    if (!isEmailAddress(v)) { invalid.push(v); continue; }
    const lower = v.toLowerCase();
    if (!valid.includes(lower)) valid.push(lower);
  }
  return { valid, invalid };
}

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).toLowerCase();
}

/**
 * Split the class's learner emails into Bcc batches, leaving out the To/Cc
 * addresses (they already get the message) and anyone already sent to.
 */
export function bccBatches(learners: string[], opts: { exclude?: string[]; alreadySent?: Set<string>; batchSize?: number } = {}): string[][] {
  const exclude = new Set((opts.exclude || []).map(e => e.toLowerCase()));
  const size = Math.max(1, opts.batchSize ?? 50);
  const out: string[] = [];
  for (const raw of learners) {
    const e = String(raw || '').trim().toLowerCase();
    if (!isEmailAddress(e) || exclude.has(e) || opts.alreadySent?.has(e) || out.includes(e)) continue;
    out.push(e);
  }
  const batches: string[][] = [];
  for (let i = 0; i < out.length; i += size) batches.push(out.slice(i, i + size));
  return batches;
}

// ── Message ──────────────────────────────────────────────────────────────────

const noBreaks = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
const encodeWord = (v: string) => (/^[\x20-\x7E]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);

/**
 * The raw RFC 2822 message for Gmail's users.messages.send. Gmail delivers to the
 * Bcc header's addresses and removes the header from what recipients see. Every
 * header value is stripped of line breaks, so no value can add a header.
 */
export function buildClassEmail(m: {
  fromName?: string;
  fromEmail: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
}): string {
  const list = (xs?: string[]) => (xs || []).map(noBreaks).filter(isEmailAddress).join(', ');
  const fromName = noBreaks(m.fromName || '').replace(/["\\]/g, '');
  const from = fromName ? `"${encodeWord(fromName)}" <${noBreaks(m.fromEmail)}>` : noBreaks(m.fromEmail);
  const headers = [
    `From: ${from}`,
    `To: ${list(m.to)}`,
    ...(list(m.cc) ? [`Cc: ${list(m.cc)}`] : []),
    ...(list(m.bcc) ? [`Bcc: ${list(m.bcc)}`] : []),
    `Subject: ${encodeWord(noBreaks(m.subject))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(m.html, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

export function toGmailRaw(message: string): string {
  return Buffer.from(message).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ── Calendar guests ──────────────────────────────────────────────────────────

/**
 * A Google Calendar guest is imported as a learner only when it is not staff: not
 * on one of the tenant's own email domains (the sending account, company, support,
 * To and CC addresses), and not an account holding a staff role.
 */
export function isStaffAddress(email: string, staffDomains: Iterable<string>, staffEmails: Iterable<string> = []): boolean {
  const e = email.trim().toLowerCase();
  for (const s of staffEmails) if (s && s.toLowerCase() === e) return true;
  const d = emailDomain(e);
  for (const sd of staffDomains) if (sd && sd.toLowerCase() === d) return true;
  return false;
}

/** A readable name from an email when the guest has none: "jane.tan_88@x.com" → "Jane Tan". */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] || '';
  const words = local.replace(/[0-9]+/g, ' ').split(/[._\-+\s]+/).filter(Boolean);
  const name = words.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ').trim();
  return name || 'Learner';
}

/** A stored name that should give way to the name a learner types at check-in. */
export function isPlaceholderName(fullName: string | null | undefined, emails: Array<string | null | undefined>): boolean {
  const n = String(fullName ?? '').trim();
  if (!n || n.includes('@') || /^learner$/i.test(n)) return true;
  return emails.some(e => !!e && e.includes('@') && nameFromEmail(e).toLowerCase() === n.toLowerCase());
}
