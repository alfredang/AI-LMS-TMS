/**
 * Google Calendar guests become learners on the TMS (user rule, 2026-12-13).
 *
 * Staff add learners as guests on a funded class's Google Calendar event. Before the
 * class emails go out, every guest who is not on the class yet is registered:
 *   - a guest whose name fits one learner already on the class (SSG enrolment, TMS
 *     enrolment, request; findRosterPersonByName) gets the guest email added to that
 *     learner's account, never a second account;
 *   - anyone else gets an account (when the email is new) and a Confirmed enrolment
 *     through enrolLearner, the same routine as self-registration.
 * Never imported: rooms, guests who declined, staff (the tenant's own email domains,
 * or an account with a staff role), the class's trainers, and a learner taken off the
 * class (enrolLearner leaves a removed/withdrawn/cancelled enrolment as it is).
 * Reads the calendar only; it never writes to it.
 *
 * OFF since 2026-12-14 (user rule: Google Calendar is one way, TMS to Google; see
 * oneWayCalendarRule.ts). It returns `skipped` unless CALENDAR_PULL_FROM_GOOGLE=true.
 */
import pool from '../db';
import { listRunAttendees } from './runAttendees';
import { enrolLearner, logEnrolmentAttempt } from '../learner/selfEnrolment';
import { loadRoster, findRosterPersonByName } from '../attendance/checkin';
import { captureLearnerDetails } from '../learner/captureLearnerDetails';
import { googleToTmsSyncAllowed } from './oneWayCalendarRule';
import { emailDomain, isEmailAddress, isStaffAddress, nameFromEmail, parseAddressList } from '../email/fundedClassEmailRule';

export interface CalendarImportResult {
  courseRunId: string;
  status: 'ok' | 'skipped';
  reason?: string;
  enrolled: Array<{ email: string; name: string; account: 'created' | 'existed' }>;
  linked: Array<{ email: string; name: string }>;
  skipped: Array<{ email: string; reason: string }>;
}

/** The tenant's own email domains and addresses: their calendar guests are staff, not learners. */
export async function loadStaffAddresses(): Promise<{ domains: Set<string>; emails: Set<string> }> {
  const tp = (await pool.query(`SELECT * FROM training_provider LIMIT 1`)).rows[0] || {};
  const emails = new Set<string>();
  for (const key of ['email_user', 'company_email', 'support_email']) {
    const v = String(tp[key] || '').trim().toLowerCase();
    if (isEmailAddress(v)) emails.add(v);
  }
  for (const key of Object.keys(tp)) {
    if (/_email_(cc|to)$/.test(key)) for (const e of parseAddressList(tp[key]).valid) emails.add(e);
  }
  const domains = new Set([...emails].map(emailDomain).filter(d => d && !PUBLIC_MAIL_DOMAINS.has(d)));
  return { domains, emails };
}

// Never treat a public mailbox domain as "staff" just because a staff address uses it.
const PUBLIC_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.com.sg', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com', 'me.com']);

export async function importCalendarLearners(
  runUuid: string,
  opts: { dryRun?: boolean; staff?: { domains: Set<string>; emails: Set<string> } } = {},
): Promise<CalendarImportResult> {
  if (!googleToTmsSyncAllowed()) {
    return { courseRunId: runUuid, status: 'skipped', reason: 'Google Calendar is one way (TMS to Google): guests are not imported', enrolled: [], linked: [], skipped: [] };
  }
  const run = (await pool.query(
    `SELECT cr.id, cr.course_id, cr.course_run_id, cr.start_date, cr.end_date, c.title
       FROM course_run cr JOIN course c ON c.id = cr.course_id WHERE cr.id = $1`,
    [runUuid],
  )).rows[0];
  const out: CalendarImportResult = { courseRunId: run?.course_run_id || runUuid, status: 'ok', enrolled: [], linked: [], skipped: [] };
  if (!run) return { ...out, status: 'skipped', reason: 'Course run not found' };

  const listing = await listRunAttendees(runUuid);
  if (listing.status !== 'ok') return { ...out, status: 'skipped', reason: listing.reason || 'Calendar unavailable' };

  const staff = opts.staff || await loadStaffAddresses();
  const guests = listing.people.filter(p => p.onGcal && !p.isLearner && !p.isTrainer && !p.isTpgTrainer);
  if (guests.length === 0) return out;

  // Accounts holding a staff role are never enrolled from the calendar.
  const staffAccounts = new Set((await pool.query(
    `SELECT DISTINCT urm.user_id::text AS id FROM user_role_map urm
      WHERE urm.user_id::text = ANY($1::text[]) AND urm.role::text <> 'Learner'`,
    [guests.map(g => g.userId).filter(Boolean)],
  )).rows.map(r => r.id));
  const roster = await loadRoster(run.id, run.course_run_id);

  for (const g of guests) {
    const email = g.email.trim().toLowerCase();
    if (!isEmailAddress(email)) { out.skipped.push({ email, reason: 'not an email address' }); continue; }
    if (isStaffAddress(email, staff.domains, staff.emails)) { out.skipped.push({ email, reason: 'staff address' }); continue; }
    if (g.userId && staffAccounts.has(g.userId)) { out.skipped.push({ email, reason: 'staff account' }); continue; }
    if (g.responseStatus === 'declined') { out.skipped.push({ email, reason: 'declined the invitation' }); continue; }

    const guestName = String(g.name || '').trim();
    const same = guestName && !guestName.includes('@') ? findRosterPersonByName(roster, guestName) : null;
    if (same?.userId) {
      out.linked.push({ email, name: same.name });
      if (!opts.dryRun) await captureLearnerDetails(same.userId, { email });
      continue;
    }
    const name = same?.name || (guestName && !guestName.includes('@') ? guestName : nameFromEmail(email));
    if (opts.dryRun) { out.enrolled.push({ email, name, account: g.userId ? 'existed' : 'created' }); continue; }
    try {
      const r = await enrolLearner({
        fullName: name, email,
        run: { id: run.id, course_id: run.course_id, course_run_id: run.course_run_id, start_date: run.start_date, end_date: run.end_date, title: run.title },
        source: 'google-calendar',
      });
      if (r.outcome === 'enrolled') {
        out.enrolled.push({ email, name, account: r.accountAction });
        if (r.userId && same?.nric) await captureLearnerDetails(r.userId, { nric: same.nric });
      } else {
        out.skipped.push({ email, reason: r.outcome.replace(/_/g, ' ') });
      }
      await logEnrolmentAttempt({ email, fullName: name, courseRunId: run.course_run_id, action: r.outcome, accountAction: r.accountAction, source: 'google-calendar' });
    } catch (e) {
      out.skipped.push({ email, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
