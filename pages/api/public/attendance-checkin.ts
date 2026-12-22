import type { NextApiRequest, NextApiResponse } from 'next';
import { limited } from '../../../lib/android/auth';
import pool from '../../../lib/db';
import { getAuthedUser } from '../../../lib/auth/requireRole';
import { CHECKIN_TOKEN_RE, loadCheckinContext, lookupByPhone, publicCheckIn, trainerCheckIn, type CheckinContext } from '../../../lib/attendance/checkin';
import { decodeSignature, listRunTrainers } from '../../../lib/attendance/signatures';
import { CHECKIN_HOURS_TEXT } from '../../../lib/attendance/sessionLabel';
import { readTrainerTicket } from '../../../lib/attendance/trainerTicket';
import { getWhatsappGroupLink } from '../../../lib/class/whatsappGroup';
import { makeTraqomTicket } from '../../../lib/traqom/scanTicket';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVALID = 'This check-in link is not valid.';

/**
 * PUBLIC: the /checkin/[token] page a learner reaches by scanning the trainer's Take Attendance
 * QR code (E-Attendance page). Two kinds of token, both random:
 *  - a session token (session tabs → Take Attendance): marks that session only;
 *  - a class token (top card → Manual Attendance QR): marks the session open right now
 *    (AM 8am–12pm, PM 12pm–6pm on a class day), else the form says no session is open.
 *
 * GET  ?t=                                          → the class and session shown on the form and,
 *      when the browser is signed in to the TMS (Bearer token), `me`: that person's own name and
 *      email, so the form opens filled in (Trainer Check In for the class's trainer, the learners'
 *      form for a learner-only account). Nothing about anyone else.
 * POST { t, action: 'lookup', phone }               → { found, name, email (masked) } — this class only
 * POST { t, action: 'checkin', role, name, email, phone, signature }
 *      role 'learner' (default): mark the learner present (registering them on the class on their
 *                                first check-in) and save their finger signature for the session;
 *      role 'trainer': the class's assigned trainer (by email) signs the session as trainer.
 *      signature: PNG data URL from the form's signature pad (required).
 *      A learner's successful check-in also returns `whatsappGroupLink` (the class WhatsApp group
 *      the trainer set on the class page, lib/class/whatsappGroup.ts, shown with its QR code), but
 *      only on a check-in into the class's first session; other sessions do not show it, and nor
 *      does a class with no group set.
 *
 * Returns nothing about anyone else on the class beyond the masked lookup. Rate limited per IP
 * (generous: a class shares the venue Wi-Fi).
 */
const STAFF_ROLES = ['admin', 'trainingProvider', 'finance', 'payroll', 'trainer', 'developer'];

/** The signed-in viewer of the form (their own details only), or null. */
async function viewerOf(req: NextApiRequest, ctx: CheckinContext) {
  // The Trainer Check In QR's ticket (?k=): the trainer's phone, not signed in to the TMS.
  const ticketUser = readTrainerTicket(req.query.k, ctx.runUuid);
  if (ticketUser) {
    const t = (await listRunTrainers(ctx.runUuid).catch(() => [])).find(x => x.userId === ticketUser);
    if (t?.email) return { role: 'trainer' as const, name: t.name, email: t.email };
  }
  const user = await getAuthedUser(req);
  if (!user || user.isService) return null;
  const r = await pool.query(
    `SELECT au.full_name, LOWER(TRIM(au.email)) AS email, LOWER(TRIM(au.secondary_email)) AS email2,
            COALESCE(au.additional_emails, '{}') AS more, lp.tel
       FROM app_user au LEFT JOIN learner_profile lp ON lp.user_id = au.id
      WHERE au.id = $1`,
    [user.id]
  ).catch(() => null);
  const u = r?.rows[0];
  if (!u) return null;
  const emails = new Set([u.email, u.email2, ...(u.more as string[]).map(x => String(x).trim().toLowerCase())].filter(Boolean));
  const trainers = await listRunTrainers(ctx.runUuid).catch(() => []);
  const t = trainers.find(x => x.userId === user.id || emails.has(x.email));
  if (t) return { role: 'trainer' as const, name: t.name || String(u.full_name || ''), email: t.email };
  // A staff account that is not this class's trainer is not filled in as a learner.
  if (STAFF_ROLES.some(x => user.roles.has(x)) || !u.email) return null;
  return { role: 'learner' as const, name: String(u.full_name || ''), email: u.email as string, phone: String(u.tel || '') };
}

function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const token = String((req.method === 'GET' ? req.query.t : req.body?.t) || '').trim().toLowerCase();
  if (!CHECKIN_TOKEN_RE.test(token)) return res.status(400).json({ success: false, error: INVALID });

  try {
    const ctx = await loadCheckinContext(token);
    if (!ctx) return res.status(404).json({ success: false, error: INVALID });

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        status: ctx.status,
        classWide: ctx.classWide,
        firstSession: ctx.firstSession,
        hours: CHECKIN_HOURS_TEXT,
        course: { title: ctx.title, code: ctx.courseCode, courseRunId: ctx.runCode },
        session: { label: ctx.sessionLabel, date: ctx.sessionDate },
        me: await viewerOf(req, ctx).catch(() => null),
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    if (await limited(`checkin:ip:${clientIp(req)}`, 400, 60)) {
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ success: false, error: 'Too many attempts. Please ask your trainer.' });
    }

    const action = String(req.body?.action || '');
    const phone = String(req.body?.phone || '').trim().slice(0, 40);

    if (action === 'lookup') {
      if (ctx.status === 'closed' || ctx.status === 'no_session') return res.status(200).json({ success: true, found: false });
      return res.status(200).json({ success: true, ...(await lookupByPhone(ctx, phone)) });
    }
    if (action !== 'checkin') return res.status(400).json({ success: false, error: 'Unknown action' });

    if (String(req.body?.website || '').trim() !== '') {
      return res.status(400).json({ success: false, error: 'Check-in failed. Please try again.' }); // honeypot
    }
    const name = String(req.body?.name || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 255);
    const phoneDigits = phone.replace(/\D+/g, '');
    if (phone && phoneDigits.length < 8) {
      return res.status(400).json({ success: false, error: 'Please enter a valid phone number, or leave it blank.' });
    }
    if (!email && !phoneDigits) {
      return res.status(400).json({ success: false, error: 'Please enter your name and email.' });
    }
    if (email && !EMAIL_RE.test(email)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }
    if (email && name.length < 2) {
      return res.status(400).json({ success: false, error: 'Please enter your full name.' });
    }

    const signature = decodeSignature(req.body?.signature);
    if (!signature) {
      return res.status(400).json({ success: false, error: 'Please sign in the signature box with your finger, then tap Check In.' });
    }
    if (ctx.status === 'no_session') {
      return res.status(409).json({ success: false, error: `No session is open for check-in right now (${CHECKIN_HOURS_TEXT}).` });
    }

    if (req.body?.role === 'trainer') {
      if (!EMAIL_RE.test(email)) return res.status(400).json({ success: false, error: 'Please enter the email of your trainer account.' });
      if (name.length < 2) return res.status(400).json({ success: false, error: 'Please enter your full name.' });
      const t = await trainerCheckIn(ctx, { name, email, signature });
      console.log(`[checkin] class ${ctx.runCode} ${ctx.sessionLabel}: trainer ${t.ok ? 'signed' : `REFUSED ${t.message}`}`);
      if (!t.ok) return res.status(409).json({ success: false, error: t.message });
      return res.status(200).json({ success: true, trainer: true, message: t.message, name: t.name, session: ctx.sessionLabel });
    }

    const result = await publicCheckIn(ctx, { name, email, phone, signature });
    console.log(`[checkin] class ${ctx.runCode} ${ctx.sessionLabel}: ${result.ok ? `ok${result.registered ? ' (registered)' : ''}${result.byPhone ? ' (phone)' : ''}${result.signed ? ' (signed)' : ''}` : `FAILED ${result.message}`}`);
    if (!result.ok) return res.status(409).json({ success: false, error: result.message, ...(result.code ? { code: result.code } : {}) });
    return res.status(200).json({
      success: true,
      message: result.message,
      name: result.name,
      registered: result.registered,
      already: result.already,
      email: result.email,
      byPhone: result.byPhone,
      session: ctx.sessionLabel,
      // A signed ticket naming the learner's TMS account for this class (lib/traqom/scanTicket.ts).
      // The phone keeps it, and the class's TRAQOM QR page sends it, so TQ is ticked on the account
      // they sign in to the TMS with, however they typed their email here.
      traqom: result.userId ? { run: ctx.runUuid, k: makeTraqomTicket(result.userId, ctx.runUuid) } : null,
      // The class WhatsApp group: on a check-in into the class's first session only, and only when
      // the trainer has set the group (an empty field gives null and nothing shows).
      whatsappGroupLink: ctx.firstSession
        ? await getWhatsappGroupLink(ctx.runUuid).catch(() => null)
        : null,
    });
  } catch (err: any) {
    console.error('[public attendance-checkin] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Check-in failed. Please ask your trainer.' });
  }
}
