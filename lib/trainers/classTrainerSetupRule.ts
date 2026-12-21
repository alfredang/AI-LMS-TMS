/**
 * Rule (user rule, 2026-12-14): when a class is Confirmed and a trainer is assigned to it on
 * the TMS, the trainer is set up on the class without anyone doing it by hand:
 *
 *   1. account   the trainer's TMS account is on the class (created when the email has none,
 *                Trainer role given, and linked on course_run_trainer / assigned_trainer_id), so
 *                the class shows in My Classes and on the Trainer Calendar in the portal, and their
 *                Trainer Check In on the attendance QR matches them;
 *   2. calendar  the trainer is a guest on every Google Calendar event of the class, with a
 *                Google invitation to accept (confirmTrainerOnCalendar);
 *   3. cohost    the trainer is a co-host of the class's Google Meet, so they can admit
 *                learners, manage the meeting and start the recording. The app's Google account
 *                stays the room's owner (it owns the calendar events); co-host is the host role
 *                Google lets the owner give.
 *
 * A replaced trainer stops being co-host (user rule, 2026-12-22): once a trainer the TMS made
 * co-host is no longer on the class, the new trainer is made co-host first and the old one is
 * then taken off the room (formerCohostsSql below). Only co-hosts the TMS set up itself are
 * removed, never one added by hand in Google Meet.
 *
 * Applied by lib/trainers/classTrainerSetup.ts: right after a trainer is assigned
 * (assignTrainerToRun, trainer invitation accept) and by the hourly job
 * `setup_class_trainers`, which also covers a trainer put on a class by any other path
 * (a course's default trainer is invited like every trainer since 2026-12-17). Pure module: no DB, no Google import.
 */
import { meetCode } from '../calendar/meetLinkRule';
import { MEET_SCOPE_MISSING_MESSAGE } from '../calendar/meetRecordingRule';

export const CLASS_TRAINER_SETUP_TASK_ID = 'setup_class_trainers';

const ALIAS_RE = /^[a-z_][a-z0-9_]*$/i;
function checkAlias(alias: string): void {
  if (!ALIAS_RE.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

/**
 * SQL: the class needs its trainers set up: Confirmed, not deleted, and not ended (SGT), so a
 * trainer assigned on the day still gets the invitation and the Meet.
 */
export function classTrainerSetupDueSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.class_status = 'Confirmed'
    AND COALESCE(${alias}.is_deleted, false) = false
    AND COALESCE(${alias}.end_date, ${alias}.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date)`;
}

/**
 * SQL returning (email, name, user_id) for every trainer ASSIGNED to class $1 (course_run uuid)
 * on the TMS: the course_run_trainer rows and the assigned_trainer_* scalars. A trainer who is
 * only on TPGateway (tpg_assigned_trainer_*) is not set up, as with the trainer emails.
 */
export function assignedTrainersSql(): string {
  return `
    WITH raw AS (
      SELECT LOWER(TRIM(COALESCE(NULLIF(TRIM(t.trainer_email), ''), au.email))) AS email,
             COALESCE(NULLIF(TRIM(au.full_name), ''), t.trainer_name) AS name, t.trainer_id AS user_id
        FROM course_run_trainer t LEFT JOIN app_user au ON au.id = t.trainer_id
       WHERE t.course_run_id = $1
      UNION ALL
      SELECT LOWER(TRIM(COALESCE(NULLIF(TRIM(cr.assigned_trainer_email), ''), au.email))),
             COALESCE(NULLIF(TRIM(au.full_name), ''), cr.assigned_trainer_name), cr.assigned_trainer_id
        FROM course_run cr LEFT JOIN app_user au ON au.id = cr.assigned_trainer_id
       WHERE cr.id = $1
    )
    SELECT email, MAX(NULLIF(TRIM(name), '')) AS name, (ARRAY_AGG(user_id) FILTER (WHERE user_id IS NOT NULL))[1] AS user_id
      FROM raw
     WHERE email ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
     GROUP BY email
     ORDER BY email`;
}

// ── Meet co-host ─────────────────────────────────────────────────────────────

export type CohostStatus =
  /** The trainer was already a co-host of the room. */
  | 'cohost'
  /** The trainer has been made a co-host. */
  | 'added'
  /** Not a co-host yet; a dry run or a non-production process did not change it. */
  | 'would_add'
  /** The trainer was replaced or taken off the class, and is no longer a co-host. */
  | 'removed'
  /** The class has no Google Meet room (nothing to host). */
  | 'no_meet'
  /** Neither Google credential has the Meet scopes (MEET_SCOPE_MISSING_MESSAGE). */
  | 'scope_missing'
  /** The Meet REST API is off on the Cloud project, or Google does not offer co-host management to it. */
  | 'api_unavailable'
  /** The app's Google account does not own the room. */
  | 'not_owner'
  /** Meet does not know the room (expired or mistyped code). */
  | 'not_found'
  | 'error';

export interface CohostResult {
  status: CohostStatus;
  meetLink: string | null;
  message?: string;
}

/** True when the trainer ends up a co-host. */
export const cohostOk = (s: CohostStatus | null | undefined): boolean => s === 'cohost' || s === 'added';

/** True when the trainer holds the COHOST role among a Meet space's members (`spaces.members.list`). */
export function isCohostMember(members: unknown, email: string): boolean {
  const want = email.trim().toLowerCase();
  const list = (members as { members?: Array<{ email?: string; role?: string }> } | null)?.members || [];
  return list.some(m => (m?.email || '').trim().toLowerCase() === want && m?.role === 'COHOST');
}

/**
 * The Meet member holding the COHOST role for this email (`spaces/<id>/members/<id>`), or null
 * when they are not a co-host. This is the name `spaces.members.delete` takes.
 */
export function cohostMemberName(members: unknown, email: string): string | null {
  const want = email.trim().toLowerCase();
  const list = (members as { members?: Array<{ name?: string; email?: string; role?: string }> } | null)?.members || [];
  return list.find(m => (m?.email || '').trim().toLowerCase() === want && m?.role === 'COHOST')?.name || null;
}

/**
 * SQL listing the co-hosts to take off: (run_uuid, course_run_id, email, meet_code) for every
 * trainer the TMS made co-host (class_trainer_setup) of a class that has not ended (SGT), or of
 * class $1 (uuid, NULL = all), who is no longer a trainer of it. Kept as co-host:
 *   - the same person under another account or email: same account, one of its other emails, or
 *     the same full name of two words or more;
 *   - a trainer of another class that has not ended and uses the same Meet room (a class moved
 *     to another run);
 *   - anyone, while the class has a trainer with neither an email nor an account on record: that
 *     trainer cannot be told apart from the recorded one.
 */
export function formerCohostsSql(): string {
  const notEnded = (a: string) => `COALESCE(${a}.end_date, ${a}.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date`;
  const nameOf = (x: string) => `regexp_replace(LOWER(BTRIM(COALESCE(${x}, ''))), '\\s+', ' ', 'g')`;
  return `
    WITH former AS (
      SELECT cr.id AS run_uuid, cr.course_run_id, cr.start_date, LOWER(TRIM(s.trainer_email)) AS email,
             s.user_id, s.cohost_meet_code AS meet_code, ${nameOf('su.full_name')} AS name
        FROM class_trainer_setup s
        JOIN course_run cr ON cr.id = s.course_run_uuid
        LEFT JOIN app_user su ON su.id = s.user_id
       WHERE ($1::uuid IS NULL OR cr.id = $1::uuid)
         AND s.cohost_status IN ('added', 'cohost') AND s.cohost_meet_code IS NOT NULL
         AND ${notEnded('cr')}
    ), rooms AS (
      SELECT f.run_uuid AS for_run, f.email AS for_email, r.id AS run_id
        FROM (SELECT DISTINCT run_uuid, email, meet_code FROM former) f
        JOIN course_run r ON r.id = f.run_uuid
          OR (${notEnded('r')} AND COALESCE(r.is_deleted, false) = false
              AND POSITION(f.meet_code IN LOWER(COALESCE(r.virtual_meeting_link, ''))) > 0)
    ), assigned AS (
      SELECT rooms.for_run, rooms.for_email, rooms.run_id, t.trainer_id, t.trainer_email AS email, t.trainer_name AS name
        FROM rooms JOIN course_run_trainer t ON t.course_run_id = rooms.run_id
      UNION ALL
      SELECT rooms.for_run, rooms.for_email, rooms.run_id, r.assigned_trainer_id, r.assigned_trainer_email, r.assigned_trainer_name
        FROM rooms JOIN course_run r ON r.id = rooms.run_id
       WHERE r.assigned_trainer_id IS NOT NULL OR NULLIF(TRIM(r.assigned_trainer_email), '') IS NOT NULL
          OR NULLIF(TRIM(r.assigned_trainer_name), '') IS NOT NULL
    )
    SELECT f.run_uuid, f.course_run_id, f.email, f.meet_code
      FROM former f
     WHERE NOT EXISTS (
       SELECT 1 FROM assigned a LEFT JOIN app_user au ON au.id = a.trainer_id
        WHERE a.for_run = f.run_uuid AND a.for_email = f.email
          AND ( LOWER(TRIM(COALESCE(a.email, ''))) = f.email
             OR a.trainer_id = f.user_id
             OR LOWER(TRIM(COALESCE(au.email, ''))) = f.email
             OR LOWER(TRIM(COALESCE(au.secondary_email, ''))) = f.email
             OR f.email = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(au.additional_emails, '{}'::text[])) x)
             OR (f.name LIKE '% %' AND f.name IN (${nameOf('au.full_name')}, ${nameOf('a.name')}))
             OR (a.run_id = f.run_uuid AND a.trainer_id IS NULL AND NULLIF(TRIM(a.email), '') IS NULL)))
     ORDER BY f.start_date, f.course_run_id, f.email`;
}

/** Maps a failed Meet API response (co-host calls) to the reason staff can act on. */
export function classifyCohostError(httpStatus: number, body: unknown): { status: CohostStatus; message: string } {
  const err = (body as { error?: { message?: string; status?: string; details?: Array<{ reason?: string }> } } | null)?.error;
  const reasons = (err?.details || []).map(d => d?.reason || '');
  const text = err?.message || `Google Meet API returned HTTP ${httpStatus}`;
  if (reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient authentication scopes/i.test(text)) {
    return {
      status: 'scope_missing',
      message: MEET_SCOPE_MISSING_MESSAGE,
    };
  }
  if (reasons.includes('SERVICE_DISABLED') || /has not been used in project|is disabled/i.test(text)) {
    return { status: 'api_unavailable', message: 'The Google Meet REST API is not enabled on the Google Cloud project of the Google Client ID.' };
  }
  if (httpStatus === 404 && /space/i.test(text) && !/method|url|path/i.test(text)) {
    return { status: 'not_found', message: 'Google Meet does not know this room.' };
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return { status: 'api_unavailable', message: `Google Meet does not offer co-host management to this project (${text}).` };
  }
  if (httpStatus === 403) {
    return { status: 'not_owner', message: `Only the room's owner can add a co-host, and the app's Google account does not own this room (${text}).` };
  }
  return { status: 'error', message: text };
}

/** True when Meet refused a co-host because host management (moderation) is off on the room. */
export function needsModeration(httpStatus: number, body: unknown): boolean {
  const err = (body as { error?: { message?: string; status?: string } } | null)?.error;
  return (httpStatus === 400 || httpStatus === 412) && /moderation|host management/i.test(err?.message || '');
}

// ── What to (re)do ───────────────────────────────────────────────────────────

/** What is recorded for one trainer on one class (table class_trainer_setup). */
export interface TrainerSetupState {
  calendar_status?: string | null;
  cohost_status?: string | null;
  cohost_meet_code?: string | null;
}

/**
 * The steps still to run for a trainer on a class: the calendar until it succeeded once, and
 * the co-host until the trainer is a co-host of the class's CURRENT room (a new room needs it
 * again). The account step is always checked; it is a cheap lookup.
 */
export function setupStepsDue(state: TrainerSetupState | null | undefined, meetLink: string | null | undefined): {
  calendar: boolean;
  cohost: boolean;
  meetCode: string | null;
} {
  const code = meetCode(meetLink);
  return {
    calendar: state?.calendar_status !== 'ok',
    cohost: !!code && !(cohostOk(state?.cohost_status as CohostStatus) && state?.cohost_meet_code === code),
    meetCode: code,
  };
}
