/**
 * Proforma Invoice Subflow (user rule, 2026-12-18: "Modify the Proforma Invoice workflow to make it simpler
 * and integrate to the SWDA and IBF Personal form and save a copy to the Proforma History of the Learner
 * account").
 *
 * One proforma, built in the TMS: no Google Doc template and no Google Drive round trip. The amounts come
 * from the course record (fee before GST, the course's own net fee after the baseline and the Mid-Career
 * Enhanced Subsidy funding, its GST rate) and the learner's residency and age; the PDF is drawn by
 * ./proformaPdf.ts, stored in `proforma_invoice` (./proformaStore.ts) and opened by a signed link.
 * Every proforma is listed on the learner's Billing History (the "Proforma History").
 *
 * The SWDA Personal Form and the IBF Personal Form ask "Will you use SkillsFuture Credit?" (default No).
 * Yes: the form makes the proforma, links the course on MySkillsFuture for the claim, takes the Claim ID,
 * checks it with SSG (GET /skillsFutureCredits/claims/{claimId}, lib/ssg/sfcClaimLookup.ts) and records it
 * with the enrolment. No: straight to the Submit page.
 *
 * Pure: no database, so the form, the API and the tests share it.
 */

export const DEFAULT_PROFORMA_GST_RATE = 0.09;

/** The note on both Personal forms, beside the SkillsFuture Credit question (user rule, 2026-12-18). */
export const SFC_REMARK =
  'Make sure you have enough SkillsFuture Credit balance before you choose Yes. '
  + 'This course is not eligible for the $4,000 SkillsFuture Credit (Mid-Career) top-up: '
  + 'only your other SkillsFuture Credit balance can be used.';

/** The course on MySkillsFuture, where the learner submits the SkillsFuture Credit claim with Singpass. */
export function mySkillsFutureCourseUrl(courseCode: string | null | undefined): string {
  const code = String(courseCode ?? '').trim().toUpperCase();
  return code
    ? `https://www.myskillsfuture.gov.sg/content/portal/en/training-exchange/course-directory/course-detail.html?courseReferenceNumber=${encodeURIComponent(code)}`
    : 'https://www.myskillsfuture.gov.sg/content/portal/en/individual/skillsfuture-credit.html';
}

export const money = (v: unknown): number => {
  const n = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/** tax_percent / gst_rate may be a fraction (0.09) or a percentage (9). */
export function gstRate(...candidates: unknown[]): number {
  for (const c of candidates) {
    if (c === null || c === undefined || c === '') continue;
    const raw = Number(c);
    if (Number.isFinite(raw) && raw >= 0) return raw > 1 ? raw / 100 : raw;
  }
  return DEFAULT_PROFORMA_GST_RATE;
}

export type FundingLevel = 'none' | 'baseline' | 'mces';

/** Whole years between the date of birth and a day (both YYYY-MM-DD). */
export function ageOn(dateOfBirth: string | null | undefined, day: string | null | undefined): number | null {
  const dob = String(dateOfBirth ?? '').slice(0, 10), on = String(day ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || !/^\d{4}-\d{2}-\d{2}$/.test(on)) return null;
  const [y1, m1, d1] = dob.split('-').map(Number);
  const [y2, m2, d2] = on.split('-').map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

/**
 * The funding the learner can expect: none for a foreigner (FIN, or nationality Foreigner), the Mid-Career
 * Enhanced Subsidy for a Singapore Citizen aged 40 or more on the class's start date, else the baseline
 * (Singapore Citizen or PR). The NRIC / FIN format wins over the declared nationality.
 */
export function fundingLevel(input: { nric?: string | null; nationality?: string | null; dateOfBirth?: string | null; courseStart?: string | null }): FundingLevel {
  const id = String(input.nric ?? '').trim().toUpperCase();
  const nat = String(input.nationality ?? '').trim().toLowerCase();
  if (/^[FGM]\d{7}[A-Z]$/.test(id) || nat === 'foreigner') return 'none';
  const citizen = nat === 'singapore citizen';
  const today = new Date().toISOString().slice(0, 10);
  const age = ageOn(input.dateOfBirth, input.courseStart || today);
  return citizen && age !== null && age >= 40 ? 'mces' : 'baseline';
}

export interface ProformaLine { description: string; amount: number }

export interface ProformaAmounts {
  fee: number;
  gst: number;
  gstRate: number;
  level: FundingLevel;
  grant: number;
  grantLabel: string | null;
  /** What the learner pays: fee − grant + GST. The SkillsFuture Credit claim can be up to this. */
  netFee: number;
  lines: ProformaLine[];
}

/** The share of the fee before GST each level is funded when the course has no net fee of its own. */
const FALLBACK_SHARE: Record<FundingLevel, number> = { none: 0, baseline: 0.5, mces: 0.7 };

export function grantLabel(level: FundingLevel, ibf: boolean): string | null {
  if (level === 'none') return null;
  if (ibf) return 'Less: IBF-STS funding (estimated)';
  return level === 'mces'
    ? 'Less: SkillsFuture Mid-Career Enhanced Subsidy (estimated)'
    : 'Less: SkillsFuture course fee grant (estimated)';
}

/**
 * The proforma's figures. `afterNormal` / `afterMces` are the course's own net fees (GST included) after
 * the baseline and the Mid-Career Enhanced Subsidy funding (course.after_normal_funding /
 * after_mces_funding); without them the grant is 50% / 70% of the fee before GST. A grant SSG has
 * already given (`knownGrant`, from ssg_grants) is used as it is.
 */
export function proformaAmounts(input: {
  feeExGst: unknown; taxPercent?: unknown; tenantGstRate?: unknown;
  afterNormal?: unknown; afterMces?: unknown;
  level: FundingLevel; ibf?: boolean; knownGrant?: number | null; knownGrantLabel?: string | null;
}): ProformaAmounts {
  const fee = money(input.feeExGst);
  // A course rate of 0 is an unset column, not a GST-free course: the tenant's rate (which may be 0) decides then.
  const rate = gstRate(Number(input.taxPercent) > 0 ? input.taxPercent : null, input.tenantGstRate);
  const gst = round2(fee * rate);
  let grant = 0;
  let label = grantLabel(input.level, !!input.ibf);
  if (input.knownGrant && input.knownGrant > 0) {
    grant = round2(input.knownGrant);
    label = input.knownGrantLabel ? `Less: ${input.knownGrantLabel}` : (label || 'Less: SSG grant');
  } else if (input.level !== 'none') {
    const courseNet = money(input.level === 'mces' ? input.afterMces : input.afterNormal);
    grant = courseNet > 0 && courseNet <= fee + gst
      ? round2(fee + gst - courseNet)
      : round2(fee * FALLBACK_SHARE[input.level]);
  }
  grant = Math.min(grant, fee);
  const netFee = round2(fee - grant + gst);
  const lines: ProformaLine[] = [{ description: 'Course fee (before GST)', amount: fee }];
  if (grant > 0) lines.push({ description: label || 'Less: grant', amount: -grant });
  lines.push({ description: `GST ${round2(rate * 100)}% on the course fee`, amount: gst });
  return { fee, gst, gstRate: rate, level: grant > 0 ? input.level : 'none', grant, grantLabel: grant > 0 ? label : null, netFee, lines };
}

/** PF-<yymmdd>-<6 characters of the record id>, unique per proforma. */
export function proformaNumber(id: string, on: Date = new Date()): string {
  const sg = new Date(on.getTime() + 8 * 3600 * 1000).toISOString();
  const ymd = `${sg.slice(2, 4)}${sg.slice(5, 7)}${sg.slice(8, 10)}`;
  return `PF-${ymd}-${id.replace(/[^0-9a-f]/gi, '').slice(0, 6).toUpperCase()}`;
}

// ── The SkillsFuture Credit claim ID ────────────────────────────────────────────────────

/** A MySkillsFuture claim ID: digits (10 today), letters allowed for safety, no spaces. */
export function cleanClaimId(v: unknown): string {
  return String(v ?? '').trim().replace(/\s+/g, '').toUpperCase();
}
export function claimIdFormatValid(v: unknown): boolean {
  return /^[A-Z0-9-]{6,20}$/.test(cleanClaimId(v));
}

/** Claim statuses that mean the claim will not pay the fee. */
export const DEAD_CLAIM_STATUSES = ['cancelled', 'rejected', 'lapsed', 'withdrawn', 'refunded'];

export type ClaimCheck =
  | { ok: true; verified: true; status: string; amount: number | null }
  | { ok: true; verified: false; reason: string }
  | { ok: false; error: string };

/**
 * What SSG's answer for a claim ID means for the form. `lookup` is the result of lib/ssg/sfcClaimLookup.ts:
 * found (with the claim's status, amount and course), not found (SSG does not know this claim for this
 * NRIC), or unavailable (SSG or the credentials failed: the claim is recorded unverified for Finance,
 * so an SSG outage never stops a learner).
 */
export function claimCheck(
  lookup:
    | { kind: 'found'; status: string; amount: number | null; courseCode: string | null }
    | { kind: 'not_found' }
    | { kind: 'unavailable'; reason: string },
  expected: { courseCode: string | null },
): ClaimCheck {
  if (lookup.kind === 'not_found') {
    return { ok: false, error: 'SkillsFuture has no claim with this Claim ID for your NRIC/FIN. Check the Claim ID on MySkillsFuture and enter it again.' };
  }
  if (lookup.kind === 'unavailable') return { ok: true, verified: false, reason: lookup.reason };
  const status = lookup.status.trim();
  if (DEAD_CLAIM_STATUSES.includes(status.toLowerCase())) {
    return { ok: false, error: `This claim is ${status} on MySkillsFuture, so it cannot pay the fee. Submit a new claim and enter its Claim ID.` };
  }
  const want = String(expected.courseCode ?? '').trim().toUpperCase();
  const got = String(lookup.courseCode ?? '').trim().toUpperCase();
  if (want && got && want !== got) {
    return { ok: false, error: `This claim is for course ${got}, not this course (${want}). Enter the Claim ID of your claim for this course.` };
  }
  return { ok: true, verified: true, status, amount: lookup.amount };
}
