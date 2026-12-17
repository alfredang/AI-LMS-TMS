/**
 * Enhanced SFEC (SkillsFuture Enterprise Credit) claims: the pure rule.
 *
 * An SFEC claim is made by the learner's EMPLOYER on the SkillsFuture portal, for one course run,
 * and lists one or more trainees (each by SSG enrolment ID). SSG has no API for it, so Finance
 * records the claim ID here by hand, with what the portal shows. Store: ./sfecClaims.ts.
 */

export const SFEC_SCHEME = 'Enhanced SFEC';

/** The four claim statuses of the SkillsFuture portal's Claims Overview. */
export const SFEC_CLAIM_STATUSES = ['Processing', 'Processed', 'Completed', 'Withdrawn'] as const;
export type SfecClaimStatus = (typeof SFEC_CLAIM_STATUSES)[number];

/** Suggestions only: the portal's trainee claim status is stored as typed. */
export const SFEC_TRAINEE_STATUS_SUGGESTIONS = ['Pending', 'Requested Payout', 'Paid', 'Rejected', 'Withdrawn'];

export const SFEC_CLAIM_ID_PATTERN = /^SFEC-\d{4}-\d{4,10}$/;
export const SSG_ENROLMENT_ID_PATTERN = /^ENR-\d{4}-\d{4,8}$/;

export interface SfecClaimTrainee {
  enrolmentId: string;
  traineeName: string;
  traineeNric: string;
  claimAmount: number;
  claimStatus: string;
  reason: string;
}

export interface SfecClaim {
  claimId: string;
  courseRunId: string;
  courseCode: string;
  courseTitle: string;
  courseStartDate: string | null;
  courseEndDate: string | null;
  employerName: string;
  employerUen: string;
  offsetAmount: number;
  availableForPayout: number;
  amountDisbursed: number;
  claimStatus: SfecClaimStatus;
  lapseDate: string | null;
  invoiceRef: string;
  notes: string;
  trainees: SfecClaimTrainee[];
}

export type SfecClaimResult = { ok: true; claim: SfecClaim } | { ok: false; error: string };

const text = (v: unknown, max = 300): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** A money amount: blank is 0; anything that is not a number of 0 or more is refused (null). */
export function sfecAmount(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === '') return 0;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

/** A date as YYYY-MM-DD; blank is null; an unreadable date is refused (undefined). */
export function sfecDate(v: unknown): string | null | undefined {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return undefined;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return undefined;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Check and tidy a claim as Finance typed it. The offset amount, when left blank, is the trainees' total. */
export function normaliseSfecClaim(input: any): SfecClaimResult {
  const claimId = text(input?.claimId, 40).toUpperCase();
  if (!claimId) return { ok: false, error: 'Enter the SFEC Claim ID.' };
  if (!SFEC_CLAIM_ID_PATTERN.test(claimId)) return { ok: false, error: `"${claimId}" is not an SFEC Claim ID. It looks like SFEC-2026-0000380.` };

  const claimStatus = SFEC_CLAIM_STATUSES.find((s) => s.toLowerCase() === text(input?.claimStatus).toLowerCase());
  if (!claimStatus) return { ok: false, error: `Choose a claim status: ${SFEC_CLAIM_STATUSES.join(', ')}.` };

  const rawTrainees: any[] = Array.isArray(input?.trainees) ? input.trainees : [];
  const trainees: SfecClaimTrainee[] = [];
  for (const t of rawTrainees) {
    const enrolmentId = text(t?.enrolmentId, 40).toUpperCase();
    if (!enrolmentId && !text(t?.traineeName)) continue; // an empty row
    if (!SSG_ENROLMENT_ID_PATTERN.test(enrolmentId)) return { ok: false, error: `"${enrolmentId || text(t?.traineeName)}": enter the trainee's enrolment ID. It looks like ENR-2611-095671.` };
    if (trainees.some((x) => x.enrolmentId === enrolmentId)) return { ok: false, error: `${enrolmentId} is on this claim twice.` };
    const claimAmount = sfecAmount(t?.claimAmount);
    if (claimAmount === null) return { ok: false, error: `${enrolmentId}: the trainee claim amount is not a valid amount.` };
    trainees.push({
      enrolmentId, traineeName: text(t?.traineeName, 255), traineeNric: text(t?.traineeNric, 20).toUpperCase(),
      claimAmount, claimStatus: text(t?.claimStatus, 60), reason: text(t?.reason, 500),
    });
  }
  if (!trainees.length) return { ok: false, error: 'Add at least one trainee with an enrolment ID.' };

  const amounts: Record<string, number> = {};
  for (const [key, label] of [['offsetAmount', 'SFEC offset amount'], ['availableForPayout', 'Available for payout'], ['amountDisbursed', 'Amount disbursed']] as const) {
    const n = sfecAmount(input?.[key]);
    if (n === null) return { ok: false, error: `${label} is not a valid amount.` };
    amounts[key] = n;
  }
  const offsetBlank = String(input?.offsetAmount ?? '').trim() === '';
  const offsetAmount = offsetBlank ? Math.round(trainees.reduce((s, t) => s + t.claimAmount, 0) * 100) / 100 : amounts.offsetAmount;

  const dates: Record<string, string | null> = {};
  for (const [key, label] of [['courseStartDate', 'Course start date'], ['courseEndDate', 'Course end date'], ['lapseDate', 'Lapse date']] as const) {
    const d = sfecDate(input?.[key]);
    if (d === undefined) return { ok: false, error: `${label} is not a valid date.` };
    dates[key] = d;
  }

  return {
    ok: true,
    claim: {
      claimId, claimStatus, trainees, offsetAmount,
      courseRunId: text(input?.courseRunId, 100), courseCode: text(input?.courseCode, 100).toUpperCase(), courseTitle: text(input?.courseTitle, 255),
      courseStartDate: dates.courseStartDate, courseEndDate: dates.courseEndDate, lapseDate: dates.lapseDate,
      employerName: text(input?.employerName, 255), employerUen: text(input?.employerUen, 20).toUpperCase(),
      availableForPayout: amounts.availableForPayout, amountDisbursed: amounts.amountDisbursed,
      invoiceRef: text(input?.invoiceRef, 300), notes: text(input?.notes, 2000),
    },
  };
}

/** Claims per status, for the overview tiles. */
export function sfecStatusCounts(claims: { claimStatus: string }[]): Record<SfecClaimStatus, number> {
  const counts = Object.fromEntries(SFEC_CLAIM_STATUSES.map((s) => [s, 0])) as Record<SfecClaimStatus, number>;
  for (const c of claims) if (c.claimStatus in counts) counts[c.claimStatus as SfecClaimStatus]++;
  return counts;
}
