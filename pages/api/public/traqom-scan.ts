import type { NextApiRequest, NextApiResponse } from 'next';
import { limited } from '../../../lib/android/auth';
import { getAuthedUser } from '../../../lib/auth/requireRole';
import { getTraqomRun, recordTraqomScan, TRAQOM_SURVEY_URL } from '../../../lib/traqom/scan';
import { readTraqomTicket } from '../../../lib/traqom/scanTicket';
import { findRosterPerson, loadRoster, type RosterPerson } from '../../../lib/attendance/checkin';
import { namesMatch } from '../../../lib/feedback/feedbackMatch';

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
 *                         the phone (Bearer token, sent by lib/clientAuthFetch), else by the email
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
    const tries = [...(email ? [{ email, phone: null }] : []), ...checkins];
    if (!matched && (tries.length || name)) {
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
      if (!matched && name) {
        const hits = roster.filter(p => namesMatch(p.name, name));
        if (hits.length === 1) matched = await tick(hits[0]);
      }
    }

    return res.status(200).json({ success: true, recorded: matched > 0, surveyUrl: TRAQOM_SURVEY_URL });
  } catch (error) {
    console.error('[traqom-scan] failed', error);
    // Never keep the learner from the survey because the tick failed.
    return res.status(500).json({ success: false, error: 'Could not record the scan.', surveyUrl: TRAQOM_SURVEY_URL });
  }
}
