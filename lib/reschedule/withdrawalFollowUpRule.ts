/**
 * Withdrawal Subflow, after the learner is off the class (user request, 2027-01-02: "send the class
 * cancellation email with all details"): the invoices, the grant and the claim that go with the enrolment are
 * cancelled as for every cancellation, and the learner gets ONE email with the enrolment ID, each invoice
 * number, the SkillsFuture Credit claim ID, the refund they asked for, other dates and the course link. The
 * website asks for it with `tmsEmailsLearner` and then does not send its own short confirmation.
 * Pure: no database, no network. Applied by ./withdrawalFollowUp.ts.
 */
import { courseLinkHtml, datesHtml } from '../enrolment/learnerCancellationRule';
import type { CancelStep } from '../enrolment/enrolmentCancellationRule';
import { escapeHtml } from '../orderIntake/orderIntakeRule';
import type { StorefrontSchedule } from './rescheduleTargetRule';

/** What the follow-up needs, kept on the request's row so a restart of the app loses nothing. No NRIC here. */
export interface WithdrawalFollowUp {
  runUuid: string;
  enrollmentIds: string[];
  enrolmentRef: string | null;
  /** What the TPGateway cancel answered (lib/ssg/mutateEnrolmentForLearner.ts). */
  tpgStatus: string;
  classCancelled: boolean;
}

export const FOLLOW_UP_MAX_TRIES = 5;
/** A try that has not finished by then was cut off (a deploy), and is made again. */
export const FOLLOW_UP_RETRY_MINUTES = 15;
export const FOLLOW_UP_EVERY_MS = 5 * 60_000;

const text = (v: unknown): string => String(v ?? '').trim();
/** An amount the learner typed: "$429", "SGD 429.00", "429". */
export const typedAmount = (v: unknown): number => Number(text(v).replace(/[^0-9.]/g, '')) || 0;

/** The {REFUND_DETAILS} part: what the learner gave on the form, and what happens next. Nothing is promised. */
export function refundHtml(form: { orderRef: string | null; netAmountPaid: string | null; sfcClaimed: string | null; refundAmount: string | null }): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;text-align:left;vertical-align:top;';
  const refund = typedAmount(form.refundAmount) > 0;
  const rows = [
    ['Order or invoice number', form.orderRef], ['Nett amount paid', form.netAmountPaid],
    ['SkillsFuture Credit claimed', typedAmount(form.sfcClaimed) > 0 ? form.sfcClaimed : null],
    ['Refund requested', refund ? form.refundAmount : 'None'],
  ].filter(([, v]) => text(v)).map(([k, v]) => `<tr><td style="${cell}background:#f9fafb;">${k}</td><td style="${cell}">${escapeHtml(text(v))}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:14px;margin:8px 0;"><tbody>${rows}</tbody></table>`
    + (refund ? '<p>Our Finance team will check your payment and reply to you about the refund within 7 working days.</p>' : '');
}

/** The claim sentence, only when a claim was really cancelled. */
export const claimNoteHtml = (steps: CancelStep[]): string => (steps.some((s) => s.key === 'sfc' && s.result === 'done' && s.ref)
  ? '<p>Your SkillsFuture Credit claim is cancelled, so you do not need to cancel it yourself. If you join another class, please submit a new claim: a cancelled claim cannot be used again.</p>' : '');

/** For a withdrawal with no Withdrawal Form: nothing is promised, and no amount is stated. */
export const paymentNoteHtml = (steps: CancelStep[]): string => (steps.some((s) => s.key === 'invoice' && s.result !== 'none' && s.ref)
  ? '<p>Our Finance team will check any payment you made for this class and contact you about it.</p>'
  : '<p>If you have paid any fee for this class, our Finance team will contact you about it.</p>');

/** Other dates and the course link. Unlike the apology email, this one is never held back when there are none. */
export function otherDatesHtml(dates: StorefrontSchedule[], link: string | null): string {
  if (!link) return '';
  return `<p>We are sorry you could not join us this time, and we would love to have you in class. Please do take the course again on a date that suits you.</p>`
    + `<p><strong>Other dates</strong></p>${dates.length ? datesHtml(dates) : ''}${courseLinkHtml(link)}`;
}
