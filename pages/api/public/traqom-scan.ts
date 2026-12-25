import type { NextApiRequest, NextApiResponse } from 'next';
import { limited } from '../../../lib/android/auth';
import { getAuthedUser } from '../../../lib/auth/requireRole';
import pool from '../../../lib/db';
import { getTraqomRun, recordTraqomScan, TRAQOM_SURVEY_URL } from '../../../lib/traqom/scan';
import { readTraqomTicket } from '../../../lib/traqom/scanTicket';
import { findRosterPerson, findRosterPersonByName, loadRoster, type RosterPerson } from '../../../lib/attendance/checkin';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * PUBLIC: the /traqom/[runId] page behind the class's TRAQOM QR code (lib/traqom/scan.ts).
 * The link carries the class's unguessable UUID.
 *
 * GET  ?run=            → the class shown on the page and the survey URL
 * POST { run, k?, email?, name?, checkins? } → tick TQ for the learner, then the page redirects to the
 *                         survey. The learner is found by the signed ticket `k` in the link the
 *                         phone app opens (lib/traqom/scanTicket.ts), else by their LMS session on
 *                         the phone (Bearer token, sent by lib/clientAuthFetch; the account, else
 *                         its other emails and name on the class roster), else by the email
 *                         typed or saved, else by the digital-attendance check-ins this phone made
 *                         (`checkins`: the email/phone pairs pages/checkin/[token].tsx remembers),
 *                         matched to the class roster like Course Feedback (findRosterPerson),
 *                         else by a name (typed or from the check-in) that fits exactly one learner.
 *
 * Only ever sets TQ on (never off), never returns anything about other learners, and is rate
 * limited per IP (generous: the class shares the venue Wi-Fi) and per email.
 */
function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

/** The check-in details the phone sends: at most 5 learner email/phone pairs, cleaned. */
function readCheckins(raw: unknown): Array<{ email: string | null; phone: string | null }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 5).flatMap((x: any) => {
    const e = typeof x?.email === 'string' ? x.email.trim() : '';
    const p = typeof x?.phone === 'string' ? x.phone.replace(/[^\d+]/g, '').slice(0, 20) : '';
    const okEmail = e && EMAIL_RE.test(e) && e.length <= 254 ? e : null;
    const okPhone = p.replace(/\D/g, '').length >= 8 ? p : null;
    return okEmail || okPhone ? [{ email: okEmail, phone: okPhone }] : [];
  });
}

/** The signed-in account's own emails and name, to find a learner enrolled under another account. */
async function accountIdentity(userId: string): Promise<{ emails: string[]; name: string }> {
  const r = await pool.query(
    `SELECT full_name, email, secondary_email, COALESCE(additional_emails, '{}') AS more FROM app_user WHERE id = $1`,
    [userId]
  );
  const row = r.rows[0];
  const emails = [row?.email, row?.secondary_email, ...(row?.more || [])]
    .map((e: unknown) => String(e || '').trim().toLowerCase())
    .filter(Boolean);
  return { emails: Array.from(new Set(emails)), name: String(row?.full_name || '').trim() };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const runUuid = String((req.method === 'GET' ? req.query.run : req.body?.run) || '').trim();
  if (!UUID_RE.test(runUuid)) {
    return res.status(400).json({ success: false, error: 'This TRAQOM link is not valid.', surveyUrl: TRAQOM_SURVEY_URL });
  }

  try {
    const run = await getTraqomRun(runUuid);
    if (!run) return res.status(404).json({ success: false, error: 'This TRAQOM link is not valid.', surveyUrl: TRAQOM_SURVEY_URL });

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, surveyUrl: TRAQOM_SURVEY_URL, course: run });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    if (await limited(`traqom-ip:${clientIp(req)}`, 120, 15)) {
      return res.status(429).json({ success: false, error: 'Too many attempts. Please wait a few minutes.', surveyUrl: TRAQOM_SURVEY_URL });
    }

    const authed = await getAuthedUser(req);
    const userId = authed && !authed.isService ? authed.id : null;
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const email = rawEmail && EMAIL_RE.test(rawEmail) && rawEmail.length <= 254 ? rawEmail : '';
    if (rawEmail && !email) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.', surveyUrl: TRAQOM_SURVEY_URL });
    }
    if (email && (await limited(`traqom-email:${email.toLowerCase()}`, 20, 15))) {
      return res.status(429).json({ success: false, error: 'Too many attempts. Please wait a few minutes.', surveyUrl: TRAQOM_SURVEY_URL });
    }

    const checkins = readCheckins(req.body?.checkins);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';

    const ticketUser = readTraqomTicket(req.body?.k, runUuid);
    let matched = 0;
    if (ticketUser) matched = await recordTraqomScan(runUuid, { userId: ticketUser });
    if (!matched && userId) matched = await recordTraqomScan(runUuid, { userId });
    if (!matched && email) matched = await recordTraqomScan(runUuid, { email });
    // The roster also knows the learner by their SSG enrolment email and their phone, so a typed
    // email that is not the enrolment's, or the phone's own check-in, still finds them.
    // A click on a computer has no phone check-in to fall back on: the account's own emails and name do.
    const account = !matched && userId ? await accountIdentity(userId) : { emails: [], name: '' };
    const tries = [
      ...account.emails.map(e => ({ email: e, phone: null })),
      ...(email ? [{ email, phone: null }] : []),
      ...checkins,
    ];
    const names = [account.name, name].filter(Boolean);
    if (!matched && (tries.length || names.length)) {
      const roster = await loadRoster(runUuid, run.courseRunId);
      const tick = async (person: RosterPerson | null) => {
        if (!person) return 0;
        let n = 0;
        if (person.userId) n = await recordTraqomScan(runUuid, { userId: person.userId });
        if (!n && person.email) n = await recordTraqomScan(runUuid, { email: person.email });
        return n;
      };
      for (const who of tries) {
        matched = await tick(findRosterPerson(roster, who));
        if (matched) break;
      }
      // Last: the name, when it fits exactly one learner on the class ("Beng Nah Seah" = SEAH BENG NAH).
      for (const n of names) {
        if (matched) break;
        matched = await tick(findRosterPersonByName(roster, n));
      }
    }

    return res.status(200).json({ success: true, recorded: matched > 0, surveyUrl: TRAQOM_SURVEY_URL });
  } catch (error) {
    console.error('[traqom-scan] failed', error);
    // Never keep the learner from the survey because the tick failed.
    return res.status(500).json({ success: false, error: 'Could not record the scan.', surveyUrl: TRAQOM_SURVEY_URL });
  }
}
