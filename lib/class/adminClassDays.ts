import { bookingStatuses } from './bookingClassStatus';
import { adminClassDisplay, provisionalReason, storefrontDayRows } from './adminClassDisplay';
import { listStorefrontClasses } from '../storefrontClass/storefrontClassStore';
import { google } from 'googleapis';
import pool from '@lib/db';
import { getGoogleCredentials } from '../google-auth/googleAuth';
import { normalizeTrainerName, splitTrainerList } from '@/lib/trainerInvitations';
import { mergeTaggedTrainers, type TaggedTrainer } from '@/lib/trainers/taggedTrainers';
import { collectRunTaggedTrainers } from '@/lib/trainers/collectRunTrainers';
import { adminCalendarClassShownSql, calendarLearnerCountSql, classEndedSql } from '@/lib/calendar/myCalendarRule';
import { ensureClassMembershipTables } from '@/lib/enrolment/classMembershipTables';
import { ensureCalendarIndexesSoon } from '@/lib/calendar/calendarIndexes';
import { ensureColumns, queryWithoutJit } from '@/lib/dbSchemaGuard';
import { createTtlCache } from '@/lib/cache/ttlCache';
import { calendarBookingKeys, loadStorefrontCalendarBookings, matchScheduledStorefrontBookings, provisionalStorefrontBookings } from '@/lib/calendar/provisionalStorefrontBookings';
import { tentativeCalendarBookings, type TentativeClassBooking } from '@/lib/class/tentativeClassBooking';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CalendarEvent {
  runStart?: string;
  storedStatus?: string;
  courseRunUuid: string;
  courseRunId: string;
  courseTitle: string;
  courseCode: string;
  classStatus: 'Pending' | 'Confirmed' | 'Cancelled' | string;
  classType: string;
  sessionDate: string;   // YYYY-MM-DD (formatted for UI)
  startTime: string;
  endTime: string;
  dayNumber: number;
  sessionNumbers: string[]; // e.g. ["3","4"] — session_numbers covered by this date
  // All unique session dates for this course run (YYYY-MM-DD, ascending).
  // Rendered in the expanded row so the admin sees the full schedule at a glance
  // with the current row's date highlighted.
  allSessionDates: string[];
  numLearners: number;
  calendarLearners?: number; // learners for the calendar chip (calendarLearnerCountSql)
  /** The class has a learner (runHasLearnersSql) and, once ended, is Cancelled or really ran
   *  (attendance taken): adminCalendarClassShownSql. The Admin Calendar hides it otherwise. */
  hasLearners: boolean;
  /** The class has ended (SGT): the Admin Calendar shows a past class only Confirmed or Cancelled. */
  classEnded?: boolean;
  tpgTrainerName: string;
  tpgTrainerEmail: string;
  // Preferred local trainer name for the collapsed row header. If TPG trainer
  // matches one of the multiple local trainers, this is that match so the
  // TPG/Local visual comparison lines up. Otherwise it's the first local.
  localTrainerName: string;
  localTrainerEmail: string;
  // All locally assigned trainers for the expanded row detail view.
  localTrainers: Array<{ name: string; email: string }>;
  nextAvailableTrainer: string;
  nextAvailableTrainerEmail: string;
  latestInvitationStatus: string;
  // A trainer has accepted or is assigned (local, legacy or TPG) — same rule as
  // upcoming-classes' 'accepted' outcome. The UI then shows no next trainer and no invite.
  trainerAccepted: boolean;
  approvedTrainers: string[]; // course.trainers_list split — populates Next Trainer dropdown
  acceptedTrainers: string[]; // trainers who ACCEPTED their invite (legacy; superseded by taggedTrainers)
  taggedTrainers: TaggedTrainer[]; // merged LMS + accepted + TPG trainers with tags (calendar model)
  noSessions?: boolean; // true = run has NO scheduled sessions (rendered as an all-day block on its start date)
  provisionalBookingCount?: number;
  provisionalBookingContacts?: { name: string; email: string }[];
  tentativeBookings?: TentativeClassBooking[];
  endDate?: string;
  invitationPaused: boolean;
  invitationRepliesBlocked: boolean;
  trainerInvitations: Record<string, Array<{ status: string; sent_at: string; responded_at: string | null }>>;
}

// ── Helpers ───────────────────────────────────────────────────────────────────



// course_session.start_date / end_date are stored as compact YYYYMMDD text
// (e.g. "20260322"). Convert UI date (YYYY-MM-DD) → DB format (YYYYMMDD) for
// lexicographic range comparison, which is correct for zero-padded dates.
const isoToCompact = (iso: string): string => iso.replace(/-/g, '');

// YYYYMMDD → YYYY-MM-DD for return payload
const compactToIso = (compact: string): string => {
  if (!compact || compact.length !== 8) return compact || '';
  return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
};

// Strip calendar event title to bare course name for matching
function stripCalendarTitle(title: string): string {
  return (title || '')
    .replace(/\[(?:WSQ|IBF|VIRTUAL|EXTERNAL|HYBRID)\]\s*/gi, '')
    .replace(/^\*\s*/, '')
    .replace(/^Day\s+\d+\s*[-–]\s*/i, '')
    .replace(/^(?:WSQ|IBF)\s*[-–]\s*/i, '')
    .trim()
    .toLowerCase();
}

// The Google Calendar titles of a window are kept for a minute (2026-12-17): the lookup is a
// call to Google on every Admin Calendar load, it only tags the "ongoing" rows, and Google
// Calendar is written by the TMS (one way), so a minute-old list is still right.
const calendarTitlesCache = createTtlCache<Set<string>>({ ttlMs: 60 * 1000, maxEntries: 50 });

// course_run columns this route reads, added once. A plain ALTER ... ADD COLUMN IF NOT EXISTS
// on every request took an ACCESS EXCLUSIVE lock on course_run each time the Admin Calendar
// loaded; ensureColumns looks in the catalog first (lib/dbSchemaGuard.ts).
let runColumnsEnsured: Promise<void> | null = null;
function ensureRunColumns(): Promise<void> {
  if (!runColumnsEnsured) {
    runColumnsEnsured = ensureColumns(pool, 'course_run', {
      invitation_paused: 'BOOLEAN DEFAULT false',
      invitation_replies_blocked: 'BOOLEAN DEFAULT false',
    }).catch((err) => { runColumnsEnsured = null; throw err; });
  }
  return runColumnsEnsured;
}

// trainer_invitation may be missing in an older database; once seen it stays.
let invitationTableSeen = false;
async function hasTrainerInvitationTable(): Promise<boolean> {
  if (invitationTableSeen) return true;
  const found = (await pool.query(`SELECT to_regclass('public.trainer_invitation') AS t`)).rows[0]?.t;
  invitationTableSeen = !!found;
  return invitationTableSeen;
}

// Google Calendar event titles for a date range, as a Set of stripped course titles.
// Never rejects: when Google cannot be read the set is empty (all treated as unknown), and
// that failure is not cached.
async function getCalendarTitlesForMonth(monthStart: string, monthEnd: string): Promise<Set<string>> {
  try {
    return (await calendarTitlesCache.get(`${monthStart}|${monthEnd}`, () => fetchCalendarTitles(monthStart, monthEnd))).value;
  } catch (err) {
    console.error('[classes-by-date] Google Calendar fetch failed (non-fatal):', err);
    return new Set(); // graceful fallback: treat all as unknown
  }
}

async function fetchCalendarTitles(monthStart: string, monthEnd: string): Promise<Set<string>> {
  const credentials = await getGoogleCredentials(pool);
  const tpRes = await pool.query('SELECT google_calendar_url FROM training_provider LIMIT 1');
  const calUrl = tpRes.rows[0]?.google_calendar_url || '';
  let calendarId = 'primary';
  if (calUrl) {
    const cidMatch = calUrl.match(/[?&]cid=([^&]+)/);
    if (cidMatch) {
      try { calendarId = Buffer.from(cidMatch[1], 'base64').toString('utf-8'); }
      catch { calendarId = cidMatch[1]; }
    } else if (calUrl.includes('@')) {
      calendarId = calUrl;
    }
  }
  const oauth2Client = new google.auth.OAuth2(
    credentials.clientId, credentials.clientSecret,
    'https://developers.google.com/oauthplayground'
  );
  oauth2Client.setCredentials({ refresh_token: credentials.refreshToken });
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

  const eventsRes = await calendar.events.list({
    calendarId,
    timeMin: new Date(monthStart + 'T00:00:00+08:00').toISOString(),
    timeMax: new Date(monthEnd + 'T23:59:59+08:00').toISOString(),
    singleEvents: true,
    maxResults: 500,
    fields: 'items(summary)',
  });

  const titles = new Set<string>();
  for (const evt of eventsRes.data.items || []) {
    if (!/WSQ|IBF/i.test(evt.summary || '')) continue;
    titles.add(stripCalendarTitle(evt.summary || ''));
  }
  return titles;
}

/** Legacy date view also uses the schedule query, without the Admin Calendar visibility rules. */
export async function loadClassSchedule(monthStart: string, monthEnd: string, view: 'dates' | 'calendar' | 'upcoming', bookingGuestsOnly = false) {
    const includeProvisional = view !== 'dates';
    await ensureClassMembershipTables(); // calendarLearnerCountSql reads classMemberSql's tables
    await ensureRunColumns(); // invitation_paused, invitation_replies_blocked
    ensureCalendarIndexesSoon(); // the per-class learner tests need them (lib/calendar/calendarIndexes.ts)

    const compactStart = isoToCompact(monthStart);
    const compactEnd = isoToCompact(monthEnd);

    // Only the legacy date view consumes Google title annotations for ongoing classes.
    const calendarTitlesPromise = view === 'dates' ? getCalendarTitlesForMonth(monthStart, monthEnd) : Promise.resolve(new Set<string>());

    // Detect if trainer_invitation table exists (it may not in older DBs)
    const hasInvitationTable = await hasTrainerInvitationTable();

    // Main query — dedupe by (course_run_id, session_date), compute Day N via
    // DENSE_RANK over ALL unique session dates of each run (not just the
    // filtered window), then filter rows to the window.
    // JIT off for the two large queries (queryWithoutJit): dozens of per-class sub-selects,
    // where compiling took longer than running.
    const mainResult = await queryWithoutJit(pool,
      `
      WITH all_unique_dates AS (
        SELECT
          cs.course_run_id,
          cs.start_date AS session_date,
          MIN(cs.start_time) AS earliest_start,
          MAX(cs.end_time)   AS latest_end,
          COUNT(*)           AS session_count,
          ARRAY_AGG(cs.session_number ORDER BY cs.start_time, cs.session_number)
            FILTER (WHERE cs.session_number IS NOT NULL AND cs.session_number <> '') AS session_numbers
        FROM course_session cs
        WHERE cs.deleted = false
          AND cs.start_date IS NOT NULL
          AND cs.start_date <> ''
        GROUP BY cs.course_run_id, cs.start_date
      ),
      ranked AS (
        SELECT
          aud.*,
          DENSE_RANK() OVER (
            PARTITION BY aud.course_run_id
            ORDER BY aud.session_date
          ) AS day_number
        FROM all_unique_dates aud
      )
      SELECT
        cr.id AS course_run_uuid,
        cr.course_run_id,
        c.title AS course_title,
        c.course_code,
        c.new_course_code,
        cr.start_date::text AS class_start_date,
        cr.is_deleted,
        c.trainers_list,
        cr.class_status,
        cr.class_type,
        cr.invitation_paused,
        cr.invitation_replies_blocked,
        cr.tpg_assigned_trainer_name,
        cr.tpg_assigned_trainer_email,
        cr.assigned_trainer_name AS legacy_assigned_trainer_name,
        r.session_date,
        r.earliest_start AS start_time,
        r.latest_end AS end_time,
        r.day_number,
        r.session_numbers,
        (SELECT COUNT(*) FROM enrollment e WHERE e.course_run_id = cr.id) AS num_learners,
        ${calendarLearnerCountSql('cr')} AS calendar_learners,
        ${adminCalendarClassShownSql('cr')} AS has_learners,
        ${classEndedSql('cr')} AS class_ended
      FROM ranked r
      JOIN course_run cr ON cr.id = r.course_run_id
      JOIN course c ON c.id = cr.course_id
      WHERE r.session_date >= $1 AND r.session_date ${includeProvisional ? '<' : '<='} $2
      ORDER BY r.session_date ASC, r.earliest_start ASC, cr.course_run_id ASC
      `,
      [compactStart, compactEnd]
    );

    const rows = includeProvisional ? mainResult.rows.filter(row => !row.is_deleted) : mainResult.rows;
    const courseRunIds: string[] = Array.from(new Set(rows.map((row: any) => row.course_run_uuid)));

    // All unique session dates per course run (for the expanded row schedule view).
    // Fetches every distinct course_session.start_date for each CR in the visible set.
    const allDatesMap = new Map<string, string[]>();
    if (courseRunIds.length > 0) {
      const allDatesResult = await pool.query(
        `
        SELECT course_run_id, ARRAY_AGG(DISTINCT start_date ORDER BY start_date ASC) AS dates
          FROM course_session
         WHERE course_run_id = ANY($1::uuid[])
           AND deleted = false
           AND start_date IS NOT NULL
           AND start_date <> ''
         GROUP BY course_run_id
        `,
        [courseRunIds]
      );
      for (const row of allDatesResult.rows) {
        const isoDates = (row.dates || []).map((d: string) => compactToIso(d)).filter(Boolean);
        allDatesMap.set(row.course_run_id, isoDates);
      }
    }

    // Local trainer lookup (course_run_trainer)
    const localTrainerMap = new Map<string, { names: string[]; emails: string[] }>();
    if (courseRunIds.length > 0) {
      const localTrainerResult = await pool.query(
        `
        SELECT course_run_id, trainer_name, trainer_email
        FROM course_run_trainer
        WHERE course_run_id = ANY($1::uuid[])
        ORDER BY assigned_at ASC
        `,
        [courseRunIds]
      );

      for (const row of localTrainerResult.rows) {
        const existing = localTrainerMap.get(row.course_run_id) || { names: [], emails: [] };
        existing.names.push(row.trainer_name || '');
        existing.emails.push(row.trainer_email || '');
        localTrainerMap.set(row.course_run_id, existing);
      }
    }

    // Invitation history lookup
    const invitationMap = new Map<string, any[]>();
    if (hasInvitationTable && courseRunIds.length > 0) {
      const invitationResult = await pool.query(
        `
        SELECT course_run_id, trainer_name, trainer_email, status, created_at, responded_at
        FROM trainer_invitation
        WHERE course_run_id = ANY($1::uuid[])
        ORDER BY created_at DESC
        `,
        [courseRunIds]
      );

      for (const row of invitationResult.rows) {
        const existing = invitationMap.get(row.course_run_id) || [];
        existing.push(row);
        invitationMap.set(row.course_run_id, existing);
      }
    }

    // Build email-based trainer identity map (matches upcoming-classes.ts:364-403).
    // Handles name mismatches like "Dr. Muhammed Siraj" vs "Dr. Siraj Mohammad".
    const nameToEmail = new Map<string, string>();
    const emailToNames = new Map<string, Set<string>>();
    {
      const approvedNames = new Set<string>();
      for (const row of rows) {
        for (const name of splitTrainerList(row.trainers_list)) {
          approvedNames.add(name);
        }
      }
      const localEmails = new Set<string>();
      localTrainerMap.forEach((data) => {
        for (const e of data.emails) {
          if (e) localEmails.add(e.toLowerCase().trim());
        }
      });
      if (approvedNames.size > 0 || localEmails.size > 0) {
        const result = await pool.query(
          `SELECT full_name, email FROM app_user
           WHERE email IS NOT NULL
             AND (full_name = ANY($1::text[]) OR LOWER(email) = ANY($2::text[]))`,
          [Array.from(approvedNames), Array.from(localEmails)]
        );
        for (const r of result.rows) {
          const email = (r.email || '').toLowerCase().trim();
          const name = normalizeTrainerName(r.full_name);
          if (!email) continue;
          nameToEmail.set(name, email);
          if (!emailToNames.has(email)) emailToNames.set(email, new Set());
          emailToNames.get(email)!.add(name);
        }
      }
    }

    // Track which rows we've already triggered a sticky-status write-back for,
    // so we don't UPDATE the same course_run twice when it has multiple rows
    // (multi-session multi-date).
    const statusWriteBackDone = new Set<string>();

    const events: CalendarEvent[] = rows.map((row: any): CalendarEvent => {
      const trainerPool = splitTrainerList(row.trainers_list);
      const normalizedTrainerPool = trainerPool.map((n: string) => normalizeTrainerName(n));
      const localTrainerData = localTrainerMap.get(row.course_run_uuid) || { names: [], emails: [] };
      const allLocalPairs = localTrainerData.names
        .map((name, index) => ({ name, email: localTrainerData.emails[index] || '' }));

      // Build set of ALL normalized names that belong to locally assigned trainers
      const localAssignedAllNames = new Set<string>();
      const localAssignedEmails = new Set<string>();
      for (const pair of allLocalPairs) {
        const normName = normalizeTrainerName(pair.name);
        localAssignedAllNames.add(normName);
        const email = (pair.email || '').toLowerCase().trim();
        if (email) {
          localAssignedEmails.add(email);
          const aliases = emailToNames.get(email);
          if (aliases) {
            aliases.forEach((alias) => localAssignedAllNames.add(alias));
          }
        }
        const resolvedEmail = nameToEmail.get(normName);
        if (resolvedEmail) {
          localAssignedEmails.add(resolvedEmail);
          const aliases = emailToNames.get(resolvedEmail);
          if (aliases) {
            aliases.forEach((alias) => localAssignedAllNames.add(alias));
          }
        }
      }

      const invitations = invitationMap.get(row.course_run_uuid) || [];

      // Check if an approved trainer is locally assigned
      const isLocallyAssigned = (approvedNormalized: string): boolean => {
        if (localAssignedAllNames.has(approvedNormalized)) return true;
        const approvedEmail = nameToEmail.get(approvedNormalized);
        if (approvedEmail && localAssignedEmails.has(approvedEmail)) return true;
        // Word-overlap fallback for "Dr. Siraj Mohammad" vs "Dr. Muhammed Siraj"
        const approvedWords = new Set<string>(approvedNormalized.split(/\s+/).filter((w: string) => w.length > 2));
        if (approvedWords.size > 0) {
          const localNamesArr = Array.from(localAssignedAllNames);
          for (const localName of localNamesArr) {
            const localWords = localName.split(/\s+/).filter((w: string) => w.length > 2);
            const shared = localWords.filter((w: string) => approvedWords.has(w));
            if (shared.length >= 2 || (shared.length >= 1 && (approvedWords.size <= 1 || localWords.length <= 1))) {
              return true;
            }
          }
        }
        return false;
      };

      // Build full per-trainer invitation history (all rows, sorted by date desc).
      // Keyed by normalized trainer name → array of invitation entries.
      const perTrainerInvitations: Record<string, Array<{ status: string; sent_at: string; responded_at: string | null }>> = {};
      for (const inv of invitations) {
        const norm = normalizeTrainerName(inv.trainer_name);
        if (!perTrainerInvitations[norm]) perTrainerInvitations[norm] = [];
        perTrainerInvitations[norm].push({
          status: inv.status,
          sent_at: inv.created_at,
          responded_at: inv.responded_at || null,
        });
      }

      // The picker's pre-selected trainer: whoever has an invitation out (Resend), else nobody, which
      // means "next in order": the server invites the next stage (lib/trainers/invitationStageRule.ts).
      // Never a name taken from the typed list order: that could pre-select a backup trainer, and those
      // are invited by hand only (user rule, 2026-12-29).
      const pendingInvitation = invitations.find((entry) => entry.status === 'pending');
      const nextAvailableTrainer = pendingInvitation?.trainer_name || '';
      const nextAvailableTrainerEmail = pendingInvitation?.trainer_email || '';
      const latestInvitationStatus: string = (pendingInvitation || invitations[0])?.status || '';

      // Trainers who have ACCEPTED their invitation (status === 'accepted').
      // The calendar display + "Has trainer" filter use only these — not merely
      // assigned/invited trainers. Typically a single accepted trainer per run.
      const acceptedTrainers = Array.from(new Set(
        invitations
          .filter((inv) => inv.status === 'accepted')
          .map((inv) => (inv.trainer_name || '').trim())
          .filter(Boolean)
      ));

      // Derive class status: sticky-Cancelled, else Confirmed if ANY trainer
      // signal is present (junction-table local, legacy course_run.assigned_trainer_name,
      // or tpg_assigned_trainer_name), else Pending. Mirrors upcoming-classes.ts.
      // Previously this only considered the junction table — rows with a
      // TPG-only trainer OR a legacy (pre-junction) local trainer would be
      // stomped back to Pending on every page load.
      const hasUnacceptedInvitation = (name: string) => {
        if (!name) return false;
        const norm = normalizeTrainerName(name);
        const inv = invitations.find(i => normalizeTrainerName(i.trainer_name) === norm);
        return inv ? (inv.status === 'pending' || inv.status === 'declined') : false;
      };

      const rawTpgTrainer = (row.tpg_assigned_trainer_name || '').toString().trim();
      const rawLegacyTrainer = (row.legacy_assigned_trainer_name || '').toString().trim();

      const effectiveTpgTrainer = hasUnacceptedInvitation(rawTpgTrainer) ? '' : rawTpgTrainer;
      const effectiveLegacyTrainer = hasUnacceptedInvitation(rawLegacyTrainer) ? '' : rawLegacyTrainer;

      const hasLocalTrainer = !!(allLocalPairs[0]?.name);
      const hasLegacyLocalTrainer = !!effectiveLegacyTrainer;
      const hasTpgTrainer = !!effectiveTpgTrainer;
      const hasLearners = Number(row.num_learners) > 0;
      const derivedStatus = (row.class_status === 'Cancelled' || row.class_status === 'Unconfirmed' || row.class_status === 'Confirmed')
        ? row.class_status
        : ((hasLocalTrainer || hasLegacyLocalTrainer || hasTpgTrainer) && hasLearners ? 'Confirmed' : 'Pending');

      // Persist sticky-Confirmed/Pending (never overwrites Cancelled, Unconfirmed or a manual Confirmed).
      // Dedupe writes across multi-session multi-date rows for the same course run.
      if (view !== 'upcoming' && row.class_status !== derivedStatus && !statusWriteBackDone.has(row.course_run_uuid)) {
        statusWriteBackDone.add(row.course_run_uuid);
        pool.query(
          `UPDATE course_run SET class_status = $1, updated_at = NOW()
            WHERE id = $2 AND class_status IS DISTINCT FROM 'Cancelled'`,
          [derivedStatus, row.course_run_uuid]
        ).catch((err) => {
          console.error('[classes-by-date] sticky status write-back failed for', row.course_run_uuid, err);
        });
      }

      // Pick the "collapsed row" local display — prefer the match to the TPG
      // trainer so the collapsed TPG/Local comparison lines up when multiple
      // trainers are locally assigned. Match by normalized name OR by email.
      // Fall back to the first local trainer if no match.
      const tpgName = row.tpg_assigned_trainer_name || '';
      const tpgEmail = (row.tpg_assigned_trainer_email || '').toLowerCase().trim();
      const tpgNameNorm = normalizeTrainerName(tpgName);
      let displayLocal: { name: string; email: string } = allLocalPairs[0] || { name: '', email: '' };
      if ((tpgNameNorm || tpgEmail) && allLocalPairs.length > 1) {
        const matched = allLocalPairs.find((p) => {
          const pName = normalizeTrainerName(p.name);
          const pEmail = (p.email || '').toLowerCase().trim();
          if (tpgNameNorm && pName && pName === tpgNameNorm) return true;
          if (tpgEmail && pEmail && pEmail === tpgEmail) return true;
          return false;
        });
        if (matched) displayLocal = matched;
      }

      // Tagged trainer list (LMS + accepted-invite + TPG), merged by email — the calendar model.
      const taggedTrainers = mergeTaggedTrainers({
        lms: allLocalPairs.map((p) => ({ name: p.name, email: p.email })),
        accepted: invitations.filter((i) => i.status === 'accepted').map((i) => ({ name: i.trainer_name, email: i.trainer_email })),
        tpg: (row.tpg_assigned_trainer_name || '').trim() ? [{ name: row.tpg_assigned_trainer_name, email: row.tpg_assigned_trainer_email }] : [],
      });

      return {
        courseRunUuid: row.course_run_uuid,
        courseRunId: row.course_run_id || '',
        courseTitle: row.course_title || '',
        courseCode: row.course_code || '',
        classStatus: derivedStatus, runStart: row.class_start_date, storedStatus: row.class_status || derivedStatus,
        classType: row.class_type || 'Physical',
        invitationPaused: !!row.invitation_paused,
        invitationRepliesBlocked: !!row.invitation_replies_blocked,
        sessionDate: compactToIso(row.session_date),
        startTime: row.start_time || '',
        endTime: row.end_time || '',
        dayNumber: parseInt(row.day_number, 10) || 1,
        sessionNumbers: Array.isArray(row.session_numbers)
          ? (row.session_numbers as any[]).filter((s) => s != null && s !== '').map((s) => String(s))
          : [],
        allSessionDates: allDatesMap.get(row.course_run_uuid) || [],
        numLearners: parseInt(row.num_learners || '0', 10),
        calendarLearners: Number(row.calendar_learners) || 0,
        hasLearners: row.has_learners === true,
        classEnded: row.class_ended === true,
        tpgTrainerName: row.tpg_assigned_trainer_name || '',
        tpgTrainerEmail: row.tpg_assigned_trainer_email || '',
        localTrainerName: displayLocal.name || effectiveLegacyTrainer,
        localTrainerEmail: displayLocal.email,
        localTrainers: allLocalPairs,
        nextAvailableTrainer,
        nextAvailableTrainerEmail,
        latestInvitationStatus,
        trainerAccepted: hasLocalTrainer || hasLegacyLocalTrainer || hasTpgTrainer || acceptedTrainers.length > 0,
        approvedTrainers: trainerPool,
        acceptedTrainers,
        taggedTrainers,
        trainerInvitations: perTrainerInvitations,
      };
    });

    // #64: Find course runs that are ongoing (start_date <= date <= end_date)
    // but have NO session on any date in this month window.
    // These are "ongoing but not running today" — shown in a separate section.
    const ongoingResult = await queryWithoutJit(pool,
      `
      SELECT
        cr.id AS course_run_uuid,
        cr.course_run_id,
        c.title AS course_title,
        c.course_code,
        c.new_course_code,
        cr.class_status,
        cr.class_type,
        cr.start_date::text AS start_date,
        cr.end_date::text AS end_date,
        cr.tpg_assigned_trainer_name,
        cr.tpg_assigned_trainer_email,
        cr.assigned_trainer_name AS legacy_assigned_trainer_name,
        cr.assigned_trainer_email AS legacy_assigned_trainer_email,
        (SELECT COUNT(*) FROM enrollment e WHERE e.course_run_id = cr.id) AS num_learners,
        ${calendarLearnerCountSql('cr')} AS calendar_learners,
        ${adminCalendarClassShownSql('cr')} AS has_learners,
        ${classEndedSql('cr')} AS class_ended,
        (SELECT COUNT(*) FROM course_session cs
         WHERE cs.course_run_id = cr.id AND cs.deleted = false
           AND cs.start_date IS NOT NULL AND cs.start_date <> '') AS total_sessions,
        (SELECT ARRAY_AGG(DISTINCT cs.start_date ORDER BY cs.start_date ASC)
         FROM course_session cs
         WHERE cs.course_run_id = cr.id AND cs.deleted = false
           AND cs.start_date IS NOT NULL AND cs.start_date <> '') AS session_dates
      FROM course_run cr
      JOIN course c ON c.id = cr.course_id
      WHERE cr.start_date ${includeProvisional ? '<' : '<='} $2::date
        ${includeProvisional ? 'AND cr.is_deleted IS NOT TRUE' : ''}
        AND COALESCE(cr.end_date, cr.start_date) >= $1::date
        AND cr.class_status NOT IN ('Cancelled')
        AND NOT EXISTS (
          SELECT 1 FROM course_session cs
          WHERE cs.course_run_id = cr.id
            AND cs.deleted = false
            AND cs.start_date >= $3 AND cs.start_date ${includeProvisional ? '<' : '<='} $4
        )
      ORDER BY cr.start_date ASC, c.title ASC
      `,
      [monthStart, monthEnd, compactStart, compactEnd]
    );

    // Fetch Google Calendar titles for the month to tag ongoing events
    const calendarTitles = await calendarTitlesPromise;
    const hasCalendarData = calendarTitles.size > 0;

    const ongoingEvents = ongoingResult.rows.map((row: any) => {
      const title = (row.course_title || '').trim().toLowerCase();
      // Match if any calendar event title matches this course's title
      const inCalendar = hasCalendarData ? calendarTitles.has(title) : null;
      return {
        courseRunUuid: row.course_run_uuid,
        courseRunId: row.course_run_id,
        courseTitle: row.course_title,
        courseCode: row.course_code,
        classStatus: row.class_status || 'Pending',
        classType: row.class_type || 'Physical',
        startDate: row.start_date,
        endDate: row.end_date,
        tpgTrainerName: row.tpg_assigned_trainer_name || '',
        tpgTrainerEmail: row.tpg_assigned_trainer_email || '',
        localTrainerName: row.legacy_assigned_trainer_name || '',
        localTrainerEmail: row.legacy_assigned_trainer_email || '',
        numLearners: parseInt(row.num_learners || '0', 10),
        calendarLearners: Number(row.calendar_learners) || 0,
        hasLearners: row.has_learners === true,
        classEnded: row.class_ended === true,
        totalSessions: parseInt(row.total_sessions || '0', 10),
        sessionDates: (row.session_dates || []).map((d: string) => compactToIso(d)).filter(Boolean),
        inCalendar,
      };
    });

    const scheduledIdentity = (row: any) => ({
      runUuid: row.course_run_uuid, courseCode: row.course_code, renewalCode: row.new_course_code,
      title: row.course_title || '', startDate: row.class_start_date,
    });
    const tentative = includeProvisional ? await tentativeCalendarBookings(pool, monthStart, monthEnd) : new Map();
    const tentativeWithoutSessions = ongoingResult.rows.filter(row =>
      tentative.has(row.course_run_uuid) && !row.class_ended && Number(row.total_sessions) === 0);
    const bookings = includeProvisional
      ? provisionalStorefrontBookings(
        await loadStorefrontCalendarBookings(pool, monthStart, monthEnd, true, bookingGuestsOnly), [],
      )
      : [];
    const scheduled = bookings.length ? rows.filter(row => !row.is_deleted && row.class_status !== 'Cancelled' &&
      row.course_run_id && !row.course_run_id.startsWith('STAGED-') && (row.has_learners || !row.class_ended)) : [];
    const { byRun, unmatched: provisional } = matchScheduledStorefrontBookings(
      bookings, [
        ...scheduled.map(scheduledIdentity),
        ...tentativeWithoutSessions.map(row => scheduledIdentity({ ...row, class_start_date: row.start_date })),
      ],
    );
    const provisionalKeys = new Set(provisional.flatMap(booking => [...booking.classKeys]));

    // Runs with NO LOCAL sessions but that have PEOPLE (≥1 learner or a trainer) → emit as
    // all-day "no sessions" blocks on their start date. We scope to people-bearing runs because
    // most no-local-session runs are empty stubs OR have their sessions only in SSG (not synced
    // locally). Filter invisible rows before collecting trainers for the two admin views.
    const noSessionRows = ongoingResult.rows.filter((r: any) =>
      parseInt(r.total_sessions || '0', 10) === 0 &&
      !tentative.has(r.course_run_uuid) &&
      (!includeProvisional || r.has_learners) &&
      (r.has_learners || parseInt(r.num_learners || '0', 10) > 0 || (r.tpg_assigned_trainer_name || '').trim() || (r.legacy_assigned_trainer_name || '').trim()) &&
      (!provisionalKeys.size || !calendarBookingKeys({ runUuid: r.course_run_uuid, courseCode: r.course_code,
        renewalCode: r.new_course_code, title: r.course_title || '', startDate: r.start_date }).some(key => provisionalKeys.has(key)))
    ).slice(0, includeProvisional ? undefined : 100);
    const noSessionEvents = await Promise.all([...tentativeWithoutSessions, ...noSessionRows].map(async (row: any) => {
      const tagged = await collectRunTaggedTrainers(row.course_run_uuid);
      const numLearners = parseInt(row.num_learners || '0', 10);
      const hasTrainer = tagged.length > 0;
      const derivedStatus = (row.class_status === 'Cancelled' || row.class_status === 'Unconfirmed')
        ? row.class_status
        : ((hasTrainer && numLearners > 0) ? 'Confirmed' : 'Pending');
      return {
        courseRunUuid: row.course_run_uuid, courseRunId: row.course_run_id, courseTitle: row.course_title || '', courseCode: row.course_code || '',
        storedStatus: row.class_status || derivedStatus, classStatus: derivedStatus, classType: row.class_type || 'Physical', invitationPaused: false, invitationRepliesBlocked: false,
        sessionDate: String(row.start_date || '').slice(0, 10), startTime: '', endTime: '', dayNumber: 1, sessionNumbers: [],
        endDate: tentative.has(row.course_run_uuid) ? row.end_date : undefined,
        allSessionDates: [], numLearners, calendarLearners: Number(row.calendar_learners) || 0, hasLearners: row.has_learners === true, classEnded: row.class_ended === true,
        tpgTrainerName: row.tpg_assigned_trainer_name || '', tpgTrainerEmail: row.tpg_assigned_trainer_email || '',
        localTrainerName: row.legacy_assigned_trainer_name || '', localTrainerEmail: row.legacy_assigned_trainer_email || '',
        localTrainers: [], nextAvailableTrainer: '', nextAvailableTrainerEmail: '', latestInvitationStatus: '',
        trainerAccepted: hasTrainer, approvedTrainers: [], acceptedTrainers: tagged.filter((t) => t.tags.includes('accepted')).map((t) => t.name),
        taggedTrainers: tagged, trainerInvitations: {}, noSessions: true,
      };
    }));
    events.push(...noSessionEvents);
    for (const event of events) {
      event.tentativeBookings = tentative.get(event.courseRunUuid);
      const runBookings = byRun.get(event.courseRunUuid);
      if (event.hasLearners || !runBookings) continue;
      event.provisionalBookingCount = runBookings.reduce((total, booking) => total + booking.count, 0);
      event.provisionalBookingContacts = [...new Map(runBookings.flatMap(booking => [...booking.contacts])).values()];
    }

    const courses = new Map<string, { courseType: string; supportTo?: string; renewalStatus?: string }>();
    if (provisional.length) {
      // Optional metadata gives context, never infer a rejection by SSG from a missing local run.
      const codes = [...new Set(provisional.map(b => b.courseCode))];
      const result = await pool.query(`
        SELECT DISTINCT ON (codes.code) codes.code, c.course_type AS "courseType",
          c.ssg_wsq_support_to::date::text AS "supportTo", c.renewed_status AS "renewalStatus"
        FROM course c CROSS JOIN LATERAL unnest(ARRAY[upper(trim(c.course_code)),upper(trim(c.new_course_code))]) AS codes(code)
        WHERE codes.code = ANY($1::text[])
        ORDER BY codes.code, (upper(trim(c.course_code)) = codes.code) DESC, c.id`, [codes]);
      for (const row of result.rows) courses.set(row.code, row);
    }
    const statuses = await bookingStatuses(provisional.map(booking => booking.key));
    const provisionalEvents = provisional.map(booking => {
      const [linkedRun] = booking.linkedRuns;
      const cancelledBookingRun = booking.linkedRuns.size === 1 && linkedRun?.[1]
        ? { uuid: linkedRun[0], id: linkedRun[1] } : undefined;
      return {
        booking: cancelledBookingRun ? undefined : { bookingKey: booking.key, startDate: booking.startDate },
        displayOnly: 'booking' as const, courseType: courses.get(booking.courseCode)?.courseType,
        pendingReason: provisionalReason({ ...courses.get(booking.courseCode), ambiguous: booking.ambiguous,
          linked: booking.linkedRuns.size > 0, startDate: booking.startDate }),
        courseRunUuid: booking.key, courseRunId: '', courseTitle: booking.title, courseCode: booking.courseCode,
        classStatus: cancelledBookingRun ? 'Cancelled' : statuses.get(booking.key) || 'Pending',
        sessionDate: booking.startDate, endDate: booking.endDate, startTime: '', endTime: '',
        dayNumber: 1, allSessionDates: [], numLearners: 0, hasLearners: true, noSessions: true,
        provisionalBookingCount: booking.count, provisionalBookingContacts: [...booking.contacts.values()],
        cancelledBookingRun,
      };
    });

    return { events: [...events, ...provisionalEvents], ongoingEvents };
}

/** Both endpoints use the same half-open range, booking matching and display rule.
 * Upcoming never triggers the legacy calendar write-back or Google title lookup. */
export async function loadAdminClassDays(start: string, end: string, view: 'calendar' | 'upcoming') {
  const [schedule, storefront] = await Promise.all([
    loadClassSchedule(start, end, view),
    listStorefrontClasses(start, end).catch(error => {
      console.error('[admin-class-days] storefront unavailable', error);
      return null;
    }),
  ]);
  const events = adminClassDisplay([...schedule.events, ...storefrontDayRows(storefront || [], start, end)], start, end);
  return { events, storefrontMissing: storefront === null };
}
