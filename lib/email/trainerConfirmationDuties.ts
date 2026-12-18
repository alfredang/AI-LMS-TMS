/**
 * The trainer's responsibilities, the payout note and the mobile app badges in the Trainer Class
 * Confirmation email (template trainer_confirmation_*, 7 days before the class). User request,
 * 2026-12-18: add the mobile apps as in the learners' Class Confirmation; list what the trainer must
 * get every learner to do (e-attendance every session, assessment submissions, the ASR signed digitally
 * on the TMS, Course Feedback and TRAQOM); remind the trainer to prepare well and study the courseware in
 * advance; and say the trainer payout is held when the rating is 2 or below out of 5.
 *
 * One source for the email: the template carries {TRAINER_DUTIES}, and a saved template without it gets
 * the section before its "Questions about this class?" box, else before its contact line, else at the end
 * (withTrainerConfirmationDuties), so no live template has to be edited.
 *
 * The store links are the tenant's (lib/mobileAppLinks.ts), never code: a tenant with no app gets no
 * badges. The Trainer Welcome's step-by-step routine is lib/email/trainerClassRoutine.ts.
 *
 * Pure and DB-free (client-safe): the template editor's preview uses it too.
 */
export const TRAINER_DUTIES_VARIABLE = 'TRAINER_DUTIES';

/** The rating at or below which the trainer payout for the class is held (out of 5). */
export const PAYOUT_HOLD_RATING = 2;

export interface TrainerDuty { title: string; text: string }

export const TRAINER_DUTIES: TrainerDuty[] = [
  { title: 'Prepare well',
    text: 'Study the courseware in advance: the trainer slides, Lesson Plan, Learner Guide, Facilitator Guide, Assessment Plan and the assessment. Try the labs and activities yourself before the class, so you can deliver every topic with confidence.' },
  { title: 'E-attendance, every session',
    text: 'Get every learner to take their SWDA e-attendance with the Singpass app, and to check in on the TMS attendance QR, in every session, morning and afternoon, every day. A missed session can cost the learner their funding.' },
  { title: 'Assessment submissions',
    text: 'Get every learner to submit all their assessments on the TMS before the class ends.' },
  { title: 'Assessment Summary Record',
    text: 'Get every learner to sign their Assessment Summary Record (ASR) digitally on the TMS, then countersign it as the trainer.' },
  { title: 'Course Feedback and TRAQOM',
    text: 'Get every learner to complete the Course Feedback and the TRAQOM survey. Both are mandatory.' },
];

export interface TrainerDutiesOptions {
  /** The tenant's App Store and Google Play links (mobileAppLinks()); a missing link shows no badge. */
  mobileAppIosUrl?: string | null;
  mobileAppAndroidUrl?: string | null;
  /** The tenant's app name (mobileAppLinks().mobileAppName, e.g. "TIA TMS"); "TMS" when it has none. */
  mobileAppName?: string | null;
  /** The TMS address: the badge images are served from <siteUrl>/email/. */
  siteUrl?: string;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Only a real https store link becomes a badge. */
function storeLink(url: string | null | undefined, host: string): string {
  const v = String(url || '').trim();
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname === host ? u.toString() : '';
  } catch {
    return '';
  }
}

/** The App Store / Google Play badges, or '' when the tenant has no app. */
export function renderMobileAppBadgesHtml(o: TrainerDutiesOptions): string {
  const ios = storeLink(o.mobileAppIosUrl, 'apps.apple.com');
  const android = storeLink(o.mobileAppAndroidUrl, 'play.google.com');
  if (!ios && !android) return '';
  const base = /^https?:\/\/[^\s"'<>]+$/i.test(String(o.siteUrl || '').trim()) ? String(o.siteUrl).trim().replace(/\/+$/, '') : '';
  const badge = (href: string, img: string, w: number, alt: string, pad: string) => `<td style="padding:${pad};"><a href="${escapeHtml(href)}">${base
    ? `<img src="${base}/email/${img}" width="${w}" height="40" alt="${alt}" border="0" style="display:block;width:${w}px;height:40px;">`
    : `<span style="color:#0B4F9C;font-weight:bold;">${alt}</span>`}</a></td>`;
  const cells = [
    ios ? badge(ios, 'app-store-badge.png', 120, 'Download on the App Store', '0 10px 0 0') : '',
    android ? badge(android, 'google-play-badge.png', 134, 'Get it on Google Play', '0') : '',
  ].join('');
  const name = escapeHtml(String(o.mobileAppName || '').trim() || 'TMS');
  return `<p style="margin:18px 0 8px;">You can also use the <strong>${name}</strong> mobile app on your phone:</p>`
    + `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>${cells}</tr></table>`;
}

/** Email-safe HTML (tables and inline styles), in the template's own colours. */
export function renderTrainerDutiesHtml(o: TrainerDutiesOptions = {}, duties: TrainerDuty[] = TRAINER_DUTIES): string {
  const font = 'font-family:Arial,Helvetica,sans-serif;';
  const rows = duties.map((d, i) => `<tr>`
    + `<td width="34" valign="top" style="padding:10px 0 8px 14px;"><span style="display:inline-block;width:24px;height:24px;line-height:24px;border-radius:12px;background:#0B4F9C;color:#FFFFFF;text-align:center;font-size:12px;font-weight:bold;${font}">${i + 1}</span></td>`
    + `<td valign="top" style="padding:10px 14px 8px 8px;font-size:14px;line-height:21px;color:#1F2937;${font}"><strong>${escapeHtml(d.title)}.</strong> ${escapeHtml(d.text)}</td>`
    + `</tr>`).join('');
  return `<h2 style="margin:6px 0 6px;font-size:16px;line-height:22px;color:#0B4F9C;${font}">Your responsibilities as the trainer</h2>`
    + `<p style="margin:0 0 10px;">Every learner's SWDA funding and the class's records depend on these. Please make sure of each one:</p>`
    + `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="background:#F7F9FC;border:1px solid #E3E8EF;border-radius:8px;border-collapse:separate;">${rows}`
    + `<tr><td colspan="2" style="height:6px;line-height:6px;font-size:0;">&nbsp;</td></tr></table>`
    + `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="margin-top:14px;background:#FDECEC;border:1px solid #F5B5B5;border-radius:8px;border-collapse:separate;"><tr>`
    + `<td style="padding:12px 16px;font-size:14px;line-height:21px;color:#1F2937;${font}"><strong>Trainer rating and payout.</strong> Learners rate the class and the trainer in the Course Feedback. `
    + `If the rating for this class is <strong>${PAYOUT_HOLD_RATING} or below out of 5</strong>, we will hold the trainer payout for this class. Good preparation is the best way to a good rating.</td>`
    + `</tr></table>`
    + renderMobileAppBadgesHtml(o)
    + `<div style="height:18px;line-height:18px;font-size:0;">&nbsp;</div>`;
}

/**
 * A Trainer Class Confirmation body with the duties placeholder: the body as it is when it already has
 * {TRAINER_DUTIES}; else before the "Questions about this class?" box; else before the contact line
 * ("Tel: …") or the sign-off ("Best regards"); else at the end.
 */
export function withTrainerConfirmationDuties(body: string): string {
  const token = `{${TRAINER_DUTIES_VARIABLE}}`;
  if (!body || body.includes(token)) return body;
  const questions = body.search(/Questions about this class/i);
  if (questions >= 0) {
    const box = body.lastIndexOf('<table', questions);
    if (box >= 0) return `${body.slice(0, box)}${token}\n${body.slice(box)}`;
  }
  const contact = body.search(/<p[^>]*>\s*(Tel\s*:|Best regards)/i);
  if (contact >= 0) return `${body.slice(0, contact)}${token}\n${body.slice(contact)}`;
  return `${body}\n${token}`;
}
