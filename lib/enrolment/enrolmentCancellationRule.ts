/**
 * Enrollment Cancellation Agentic Flow (user request, 2026-12-25): when staff cancel an enrolment, the
 * learner leaves the class on the Admin Calendar and then its Google Calendar event (no Google email), the
 * SkillsFuture Credit claim, the SSG grant and the QuickBooks invoices that go with the enrolment (net fee,
 * grant, SkillsFuture Credit) are cancelled, and the Finance team is emailed, Cc the Operations team, with
 * the course and class details: one email per learner, also when several are cancelled together.
 * Pure: no database, no network. Applied by ./enrolmentCancellation.ts.
 */
import { escapeHtml } from '../orderIntake/orderIntakeRule';
import type { FoundInvoice, InvoiceKind } from './enrolmentTicksRule';
import type { WithdrawalSfcResult } from '../reschedule/withdrawalSfcClaimRule';

export type CancelStepKey = 'tpg' | 'class' | 'google' | 'sfc' | 'grant' | 'invoice';
/** done: cancelled or removed. none: there was nothing to cancel. check: left for staff, with the reason. */
export type CancelStepResult = 'done' | 'none' | 'check';
export interface CancelStep { key: CancelStepKey; label: string; ref: string | null; result: CancelStepResult; detail: string }

/** An invoice the TMS holds for the enrolment, read before anything is cancelled (./enrolmentTicks.ts). */
export type RecordedInvoice = Pick<FoundInvoice, 'kind' | 'id' | 'docNumber'>;
export const CANCEL_INVOICE_LABEL: Record<InvoiceKind, string> = {
  net: 'Net fee invoice', grant: 'Grant invoice', sfc: 'SkillsFuture Credit invoice',
};
const text = (v: unknown): string => String(v ?? '').trim();

export function invoiceStep(invoice: RecordedInvoice, problem: string | null, done = 'Cancelled in QuickBooks'): CancelStep {
  return {
    key: 'invoice', label: CANCEL_INVOICE_LABEL[invoice.kind], ref: invoice.docNumber || (invoice.id ? `QuickBooks ID ${invoice.id}` : null),
    result: problem ? 'check' : 'done', detail: problem ? `Not cancelled: ${problem}` : done,
  };
}

export const noInvoiceStep = (): CancelStep => ({ key: 'invoice', label: 'QuickBooks invoices', ref: null, result: 'none', detail: 'No invoice on record' });

/** SSG cancels the grant itself when the enrolment is cancelled (it has no API to cancel a grant): its status is read back. */
export function grantSteps(grants: Array<{ id: string; status: string | null }>, readProblem: string | null): CancelStep[] {
  if (!grants.length) {
    return [readProblem
      ? { key: 'grant', label: 'SSG grant', ref: null, result: 'check', detail: `The grant could not be read from SSG: ${readProblem}` }
      : { key: 'grant', label: 'SSG grant', ref: null, result: 'none', detail: 'No grant on SSG' }];
  }
  return grants.map((g) => {
    const status = text(g.status) || 'not given';
    const closed = /cancel|reject|withdrawn|lapsed/i.test(status);
    return {
      key: 'grant', label: 'SSG grant', ref: g.id, result: closed && !readProblem ? 'done' : 'check',
      detail: readProblem ? `SSG could not be read again: ${readProblem}. Last known status: ${status}`
        : closed ? `${status} on SSG` : `SSG still shows ${status}. SSG cancels it with the enrolment: check it again on TPGateway`,
    };
  });
}

export function sfcSteps(result: WithdrawalSfcResult | null): CancelStep[] {
  const label = 'SkillsFuture Credit claim';
  const steps: CancelStep[] = (result?.outcomes || []).map((o) => ({
    key: 'sfc', label, ref: o.claimId,
    result: o.status === 'cancelled' || o.status === 'already_cancelled' ? 'done' : 'check',
    detail: o.status === 'cancelled' ? 'Cancelled on SSG' : o.status === 'already_cancelled' ? `Nothing to cancel: ${o.message}`
      : `Not cancelled: ${o.message}`,
  }));
  for (const id of result?.sfec || []) {
    steps.push({ key: 'sfc', label: 'Enhanced SFEC claim', ref: id, result: 'check', detail: 'It is the company\'s claim and is not cancelled here' });
  }
  return steps.length ? steps : [{ key: 'sfc', label, ref: null, result: 'none', detail: 'No claim ID on record' }];
}

export const stepsToCheck = (steps: CancelStep[]): CancelStep[] => steps.filter((s) => s.result === 'check');

/** What is left for a person, as the lines of the Cancel dialog. */
export const cancellationWarnings = (steps: CancelStep[]): string[] =>
  stepsToCheck(steps).map((s) => `${s.label}${s.ref ? ` ${s.ref}` : ''}: ${s.detail}.`.replace(/\.\.$/, '.'));

export function cancellationSummary(steps: CancelStep[]): string {
  const n = stepsToCheck(steps).length;
  return n ? `${n} item${n === 1 ? '' : 's'} for Finance to check` : 'everything cancelled';
}

const RESULT_LABEL: Record<CancelStepResult, string> = { done: 'Done', none: 'Nothing to cancel', check: 'To check' };
const RESULT_COLOUR: Record<CancelStepResult, string> = { done: '#047857', none: '#4b5563', check: '#b91c1c' };

/** The {ITEMS} table of the Finance email. */
export function cancellationItemsHtml(steps: CancelStep[]): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;vertical-align:top;text-align:left;';
  const head = ['Item', 'Number', 'Result', 'Detail'].map((h) => `<th style="${cell}background:#f3f4f6;">${h}</th>`).join('');
  const rows = steps.map((s) => `<tr><td style="${cell}">${escapeHtml(s.label)}</td><td style="${cell}">${escapeHtml(s.ref || '-')}</td>`
    + `<td style="${cell}color:${RESULT_COLOUR[s.result]};font-weight:bold;">${RESULT_LABEL[s.result]}</td><td style="${cell}">${escapeHtml(s.detail)}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** One row per cancelled enrolment: the Execution tab's record. No NRIC or phone number is kept here. */
export const ENROLMENT_CANCELLATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS enrolment_cancellation (
  id BIGSERIAL PRIMARY KEY,
  enrollment_id TEXT,
  course_run_uuid TEXT,
  course_run_id TEXT,
  enrolment_ref TEXT,
  learner_name TEXT,
  learner_email TEXT,
  course_title TEXT,
  source TEXT NOT NULL,
  cancelled_by TEXT,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  email_to TEXT,
  email_cc TEXT,
  email_sent_at TIMESTAMPTZ,
  email_error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS enrolment_cancellation_started_idx ON enrolment_cancellation (started_at DESC);
`;
