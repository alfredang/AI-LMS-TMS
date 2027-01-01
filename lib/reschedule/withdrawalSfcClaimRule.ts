/**
 * Withdrawal Subflow: the learner's SkillsFuture Credit claim (user rule 2026-12-21: "For the
 * Withdrawal, also check if the learner has any SkillsFuture claim with the claim ID, if yes, need
 * to cancel the SkillsFuture claim for the learner. If SFC is canceled, also inform the learner").
 * Pure: no database, no network. Applied by ./withdrawalSfcClaim.ts.
 *
 * A learner taken off a class is checked for a SkillsFuture Credit claim ID on the TMS, in the three
 * places one is kept: the SWDA / IBF Personal Form (enrolment_detail_request.sfc_claim_id), a Direct
 * Application and a Company Application (skillsfuture_credit_claim_id). Each claim is read from SSG
 * first and cancelled only when SSG says it is this learner's, for this class's course and still
 * open; then the learner is emailed, once per claim. Cancelling cannot be undone, so anything
 * unclear is left for Finance and said in What happened. An Enhanced SFEC claim is the company's
 * and SSG has no API for it: it is never cancelled here.
 */
import { CancelClaimsCode } from '../ssg/constants';

/** SSG's reason for a withdrawn learner: 55 "I was not enrolled for the course". */
export const WITHDRAWAL_SFC_CANCEL_CODE: string = CancelClaimsCode.NOT_ENROLLED;

/** The code sent to SSG: the tenant's (env SFC_WITHDRAWAL_CANCEL_CODE) when it is one of SSG's, else 55. */
export function withdrawalSfcCancelCode(configured?: string | null): string {
  const value = String(configured ?? '').trim();
  return (Object.values(CancelClaimsCode) as string[]).includes(value) ? value : WITHDRAWAL_SFC_CANCEL_CODE;
}

/** Kill switch: WITHDRAWAL_SFC_CANCEL=false leaves every claim for Finance. On unless switched off. */
export function withdrawalSfcCancelEnabled(configured?: string | null): boolean {
  return !['false', '0', 'off', 'no'].includes(String(configured ?? '').trim().toLowerCase());
}

export type SfcClaimSource = 'personal_form' | 'direct_application' | 'company_application';

/** A claim ID as one of the three tables holds it, with the NRIC that table has for the learner. */
export interface SfcClaimCandidate { claimId: string | null; nric: string | null; source: SfcClaimSource }
export interface LearnerSfcClaim { claimId: string; nric: string | null; source: SfcClaimSource }

/** An Enhanced SFEC claim ID (SFEC-YYYY-NNNNNNN) shares the company application's claim column. */
export function isSfecClaimId(claimId: unknown): boolean {
  return /^SFEC\b/i.test(String(claimId ?? '').trim());
}

/**
 * The learner's SkillsFuture Credit claims, each once (the same claim ID can sit on the form and on
 * the application); a copy with an NRIC is kept over one without. Enhanced SFEC claims are set aside.
 */
export function learnerSfcClaims(candidates: SfcClaimCandidate[], fallbackNric?: string | null): { claims: LearnerSfcClaim[]; sfec: string[] } {
  const claims = new Map<string, LearnerSfcClaim>();
  const sfec: string[] = [];
  const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
  for (const c of candidates) {
    const claimId = String(c.claimId ?? '').trim();
    if (!claimId) continue;
    const key = claimId.toUpperCase();
    if (isSfecClaimId(claimId)) { if (!sfec.includes(key)) sfec.push(key); continue; }
    const nric = clean(c.nric) || clean(fallbackNric) || null;
    const held = claims.get(key);
    if (!held || (!held.nric && nric)) claims.set(key, { claimId, nric, source: held?.source ?? c.source });
  }
  return { claims: [...claims.values()], sfec };
}

/** What SSG's View Claim Details said (lib/ssg/sfcClaimLookup.ts). */
export type SfcClaimFact =
  | { kind: 'found'; status: string; courseCode: string | null }
  | { kind: 'not_found' }
  | { kind: 'unavailable'; reason: string };

export type SfcCancelStatus = 'cancelled' | 'already_cancelled' | 'not_found' | 'not_cancelled';
export interface SfcClaimOutcome { claimId: string; status: SfcCancelStatus; message: string }

/** A claim SSG no longer holds open: nothing to cancel. */
export const CLOSED_CLAIM_STATUSES = ['cancelled', 'rejected', 'lapsed', 'withdrawn', 'refunded'];
/** A claim SSG has paid out: it is refunded on TPGateway by Finance, not cancelled. */
export const PAID_CLAIM_STATUSES = ['paid', 'disbursed', 'completed'];

/**
 * Cancel this claim or not. Only a claim SSG shows as open, and not for another course, is
 * cancelled; every other answer is an outcome with its reason, and nothing is sent to SSG.
 */
export function sfcCancelPlan(
  claim: LearnerSfcClaim, fact: SfcClaimFact | null, courseCodes: Array<string | null | undefined>, enabled = true,
): { cancel: true } | { cancel: false; outcome: SfcClaimOutcome } {
  const stop = (status: SfcCancelStatus, message: string) => ({ cancel: false as const, outcome: { claimId: claim.claimId, status, message } });
  if (!enabled) return stop('not_cancelled', 'cancelling claims is switched off');
  if (!claim.nric) return stop('not_cancelled', 'the TMS has no NRIC for the learner');
  if (!fact || fact.kind === 'unavailable') return stop('not_cancelled', `SSG could not be read${fact?.reason ? `: ${fact.reason}` : ''}`);
  if (fact.kind === 'not_found') return stop('not_found', 'SSG has no such claim for the learner');
  const status = fact.status.trim();
  if (CLOSED_CLAIM_STATUSES.includes(status.toLowerCase())) return stop('already_cancelled', `already ${status} on SSG`);
  if (PAID_CLAIM_STATUSES.includes(status.toLowerCase())) return stop('not_cancelled', `SSG has it as ${status}: the credit is refunded on TPGateway`);
  const got = String(fact.courseCode ?? '').trim().toUpperCase();
  const ours = courseCodes.map((c) => String(c ?? '').trim().toUpperCase()).filter(Boolean);
  if (got && ours.length && !ours.includes(got)) return stop('not_cancelled', `SSG has it for course ${got}, not this class's course`);
  return { cancel: true };
}

/** The learner is told only about a claim the flow itself cancelled. */
export function sfcNoticeDue(outcome: SfcClaimOutcome): boolean {
  return outcome.status === 'cancelled';
}

/** The form's "SkillsFuture Credit claimed" answer says a claim was made (an amount above 0, or yes). */
export function formSaysSfcClaimed(answer: unknown): boolean {
  const s = String(answer ?? '').trim().toLowerCase();
  if (!s) return false;
  if (/^(yes|y|true)\b/.test(s)) return true;
  const n = Number(s.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0;
}

export interface WithdrawalSfcResult {
  outcomes: SfcClaimOutcome[];
  /** Enhanced SFEC claim IDs found for the learner: not cancelled here. */
  sfec: string[];
  /** Per cancelled claim, what happened to the learner's email ("emailed", "already emailed", "NOT emailed (…)"). */
  notices: Record<string, string>;
  /** The one withdrawal email (./withdrawalFollowUp.ts) tells the learner, so no email per claim. */
  toldByWithdrawalEmail?: boolean;
  /** The withdrawal form says SkillsFuture Credit was claimed. */
  formSaysClaimed?: boolean;
}

/** The SkillsFuture Credit part of What happened: each claim, what was done and what is left for Finance. */
export function sfcLine(result: WithdrawalSfcResult | null | undefined): string {
  if (!result) return '';
  const parts = result.outcomes.map((o) => {
    if (o.status === 'cancelled') return `SkillsFuture Credit claim ${o.claimId} cancelled on SSG; learner ${result.toldByWithdrawalEmail ? 'told in the withdrawal email' : result.notices[o.claimId] || 'NOT emailed'}.`;
    if (o.status === 'already_cancelled') return `SkillsFuture Credit claim ${o.claimId}: ${o.message}, nothing to cancel.`;
    if (o.status === 'not_found') return `SkillsFuture Credit claim ${o.claimId}: ${o.message}; Finance to check on TPGateway.`;
    return `SkillsFuture Credit claim ${o.claimId} NOT cancelled (${o.message}): Finance to cancel it on TPGateway.`;
  });
  for (const id of result.sfec) parts.push(`Enhanced SFEC claim ${id} is the company's and is not cancelled here: Finance to check.`);
  if (!parts.length) {
    parts.push(result.formSaysClaimed
      ? 'SkillsFuture Credit: the form says a claim was made, but the TMS holds no claim ID; Finance to check on TPGateway.'
      : 'SkillsFuture Credit: no claim ID on record.');
  }
  return parts.join(' ');
}

/** Table of the claims the flow cancelled or tried to: one row per claim ID, the learner emailed once. */
export const WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS withdrawal_sfc_cancel (
  claim_id TEXT PRIMARY KEY,
  course_run_id TEXT NOT NULL,
  learner_email TEXT,
  nric_masked TEXT,
  source TEXT,
  cancel_code TEXT,
  status TEXT NOT NULL,
  message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  cancelled_at TIMESTAMPTZ,
  learner_notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS withdrawal_sfc_cancel_run_idx ON withdrawal_sfc_cancel (course_run_id);
`;
