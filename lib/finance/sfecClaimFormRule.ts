/**
 * The Enhanced SFEC Claim form (user rule, 2026-12-19): after the Enhanced SFEC how-to-claim email, the
 * company sends its claim ID on /sfec-claim/<order token>, with the amount claimed for each enrolled
 * learner and, optionally, a photo or screenshot of the claim (the phone camera opens from the form).
 * The claim is then recorded as Finance records one by hand (lib/finance/sfecClaims.ts), emailed to the
 * Finance and Operations teams (template ca_sfec_claim_staff), and the invoice goes at the net fee less
 * the SFEC (lib/quickbooks/createCompanyApplicationSfecInvoice.ts). Store and side effects:
 * lib/orderIntake/sfecClaimSubmission.ts. Pure: no database.
 */
import { SFEC_CLAIM_ID_PATTERN, sfecAmount } from './sfecClaimRule';

export const SFEC_CLAIM_FORM_PATH = '/sfec-claim';
export const SFEC_SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
/** One claim cannot be more than this per learner: it is a typing slip, not a course fee. */
export const SFEC_MAX_AMOUNT_PER_LEARNER = 20_000;

export function sfecClaimFormLink(site: string, token: string): string {
  return `${site.replace(/\/+$/, '')}${SFEC_CLAIM_FORM_PATH}/${encodeURIComponent(token)}`;
}

/** The QR picture of the form (the order form QR route draws it, for a token the TMS issued). */
export function sfecClaimQrUrl(site: string, token: string): string {
  return `${site.replace(/\/+$/, '')}/api/public/order-form-qr?t=${encodeURIComponent(token)}&k=sfec`;
}

/** A photo or screenshot of the claim: a picture or a PDF. */
export function sfecScreenshotAllowed(mimeType: string, filename: string): boolean {
  const m = String(mimeType || '').toLowerCase();
  if (m.startsWith('image/') || m === 'application/pdf') return true;
  return /\.(png|jpe?g|heic|heif|webp|gif|pdf)$/i.test(String(filename || ''));
}

export interface SfecFormLearner { enrolmentId: string; name: string; nric: string }
export interface SfecFormTrainee extends SfecFormLearner { amount: number }
export type SfecClaimFormResult =
  | { ok: true; claimId: string; trainees: SfecFormTrainee[]; total: number }
  | { ok: false; error: string };

/**
 * Check the form: the claim ID reads SFEC-YYYY-NNNNNNN, at least one enrolled learner of the order has
 * an amount above 0, each amount is a valid amount no larger than SFEC_MAX_AMOUNT_PER_LEARNER, and only
 * learners of this order are claimed for.
 */
export function validateSfecClaimForm(input: any, learners: SfecFormLearner[]): SfecClaimFormResult {
  const claimId = String(input?.claimId ?? '').replace(/\s+/g, '').toUpperCase();
  if (!claimId) return { ok: false, error: 'Enter the SFEC claim ID from the SkillsFuture Enterprise Credit portal.' };
  if (!SFEC_CLAIM_ID_PATTERN.test(claimId)) return { ok: false, error: `"${claimId}" is not an Enhanced SFEC claim ID. It looks like SFEC-2026-0000380.` };
  if (!learners.length) return { ok: false, error: 'Your learners are still being enrolled. Please try again in a few minutes.' };
  const given: any[] = Array.isArray(input?.trainees) ? input.trainees : [];
  const trainees: SfecFormTrainee[] = [];
  for (const g of given) {
    const enrolmentId = String(g?.enrolmentId ?? '').trim().toUpperCase();
    const learner = learners.find((l) => l.enrolmentId.toUpperCase() === enrolmentId);
    if (!learner) return { ok: false, error: 'A learner on the form is not enrolled on this order. Please reload the form.' };
    if (trainees.some((t) => t.enrolmentId.toUpperCase() === enrolmentId)) continue;
    const raw = String(g?.amount ?? '').trim();
    if (!raw) continue;
    const amount = sfecAmount(raw);
    if (amount === null) return { ok: false, error: `${learner.name}: "${raw}" is not an amount.` };
    if (amount > SFEC_MAX_AMOUNT_PER_LEARNER) return { ok: false, error: `${learner.name}: $${amount.toFixed(2)} is more than one course fee. Check the amount.` };
    if (amount > 0) trainees.push({ ...learner, amount });
  }
  if (!trainees.length) return { ok: false, error: 'Enter the amount claimed for at least one learner.' };
  const total = Math.round(trainees.reduce((s, t) => s + t.amount, 0) * 100) / 100;
  return { ok: true, claimId, trainees, total };
}
