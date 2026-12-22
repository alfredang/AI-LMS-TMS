/**
 * The enrolment result of a website order (user rules, 2026-12-17): once every learner of the order
 * is enrolled or refused on TPGateway, the result goes To the Finance team, Cc the Operations team
 * (template order_enrolment_result), and a refused learner puts the order at Needs attention, whose
 * alert escalates to the Scheduler Escalation Recipients (To danny@, Cc angch@ on Tertiary: data,
 * never code), as a Direct Application does. Pure: no database.
 */

export type LearnerEnrolOutcome = 'enrolled' | 'failed' | 'waiting';
export interface OrderLearnerResult {
  name: string; nric: string; outcome: LearnerEnrolOutcome; enrolmentId: string | null; error: string | null;
  /** The learner's SSG grants, as text for the email (grantSummary). Unset: not looked up. */
  grant?: string | null;
}

/** One SSG grant of an enrolment, as ssg_grants holds it. */
export interface LearnerGrant { grantId: string | null; scheme: string | null; amount: number | null; status: string | null }

export const GRANT_NOT_ISSUED = 'Not issued by SSG yet';

/**
 * SSG applies the grant by itself when the learner is enrolled, a few seconds later, and the order flow
 * now reports the result in the same pass as the enrolment. So before the result email says "Not issued
 * by SSG yet", TPGateway is asked again: up to this many reads, this far apart (user request, 2026-12-20:
 * order 100043051's email went without the two grants SSG had issued).
 */
export const GRANT_READ_TRIES = 5;
export const GRANT_READ_GAP_MS = 6_000;

/** Is another TPGateway grant read due? Only while an enrolled learner still has no grant and tries are left. */
export const grantReadAgain = (attempt: number, enrolledWithoutGrant: number): boolean =>
  enrolledWithoutGrant > 0 && attempt + 1 < GRANT_READ_TRIES;

/**
 * The grant details of one enrolled learner for the enrolment result email (user rule, 2026-12-17:
 * "the enrolment and grant info is sent to the Finance and Operation teams"): each grant's ID, scheme
 * and amount. SSG issues a grant some time after the enrolment, so an enrolment with none says so.
 */
export function grantSummary(grants: LearnerGrant[]): string {
  const live = grants.filter((g) => String(g.status || '').trim().toLowerCase() !== 'cancelled' && (g.grantId || Number(g.amount) > 0));
  if (!live.length) return GRANT_NOT_ISSUED;
  return live.map((g) => [g.grantId || 'Grant', g.scheme ? `(${g.scheme})` : '', Number(g.amount) > 0 ? `S$${Number(g.amount).toFixed(2)}` : '']
    .filter(Boolean).join(' ')).join('; ');
}

export const COMPANY_TPG_VERIFICATION_PENDING = 'pending_tpg_verification';
// Keep this usable as a PostgreSQL regex for recovering orders saved before this status existed.
export const COMPANY_TPG_UNCERTAIN_ERROR = 'timed out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|network error|returned (429|5[0-9]{2})|try again later|temporarily unavailable|service unavailable|no enrolment reference';
const uncertainCompanyError = new RegExp(COMPANY_TPG_UNCERTAIN_ERROR, 'i');

export function companyTpgOutcomeUnknown(error: unknown): boolean {
  return uncertainCompanyError.test(error instanceof Error ? error.message : String(error ?? ''));
}

/** A company application row → its outcome. An old saved timeout still needs verification. */
export function companyLearnerOutcome(row: {
  enrolment_id?: string | null; auto_enrol_status?: string | null; auto_enrol_error?: string | null;
}): LearnerEnrolOutcome {
  if (String(row.enrolment_id || '').trim()) return 'enrolled';
  if (row.auto_enrol_status === 'failed' && /^enrolment:/i.test(row.auto_enrol_error ?? '') && companyTpgOutcomeUnknown(row.auto_enrol_error)) {
    return 'waiting';
  }
  return row.auto_enrol_status === 'failed' ? 'failed' : 'waiting';
}
/**
 * A SWDA Personal form request → its outcome. Enrolled means TPGateway's enrolment ID is on record
 * (user rule, 2026-12-17: "enrolled to the TPG successfully with the enrollment ID"), as for a
 * company learner: a request marked enrolled with no ID is still waiting for it.
 */
export function personalLearnerOutcome(row: { status?: string | null; enrolment_ref?: string | null }): LearnerEnrolOutcome {
  if (String(row.enrolment_ref || '').trim()) return 'enrolled';
  return row.status === 'failed' ? 'failed' : 'waiting';
}

export interface EnrolmentResultDecision {
  /** Every learner is enrolled or refused: the result can be reported. */
  done: boolean;
  enrolled: number;
  failed: number;
  waiting: number;
  /** Changes when any learner's outcome changes; the same key is never emailed twice. */
  key: string;
  summary: string;
  /** The Needs attention reason when a learner was refused. */
  reviewReason: string | null;
}

export function enrolmentResultDecision(learners: OrderLearnerResult[]): EnrolmentResultDecision {
  const count = (o: LearnerEnrolOutcome) => learners.filter((l) => l.outcome === o).length;
  const enrolled = count('enrolled'), failed = count('failed'), waiting = count('waiting');
  const key = learners.map((l) => `${l.nric.toUpperCase()}:${l.outcome}:${l.enrolmentId || ''}`).sort().join('|');
  const summary = failed
    ? `${enrolled} of ${learners.length} enrolled, ${failed} NOT enrolled`
    : `${enrolled} of ${learners.length} learner${learners.length === 1 ? '' : 's'} enrolled`;
  const refused = learners.filter((l) => l.outcome === 'failed');
  const reviewReason = refused.length
    ? `TPGateway did not enrol ${refused.map((l) => `${l.name}${l.error ? ` (${l.error.slice(0, 160)})` : ''}`).join('; ')}. Fix the details, then Retry.`
    : null;
  return { done: learners.length > 0 && waiting === 0, enrolled, failed, waiting, key, summary, reviewReason };
}

/** The learner table of the email (inline styles, email-safe). NRIC/FIN shown as its last four. */
export function enrolmentResultItemsHtml(learners: OrderLearnerResult[]): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cell = 'padding:4px 8px;border:1px solid #e5e7eb;';
  const rows = learners.map((l, i) => {
    const colour = l.outcome === 'enrolled' ? '#166534' : l.outcome === 'failed' ? '#b91c1c' : '#9a3412';
    const label = l.outcome === 'enrolled' ? 'Enrolled' : l.outcome === 'failed' ? 'NOT enrolled' : 'Waiting';
    return `<tr><td style="${cell}">${i + 1}</td><td style="${cell}">${esc(l.name)}</td><td style="${cell}">${esc(l.nric.slice(-4).padStart(l.nric.length, '•'))}</td>`
      + `<td style="${cell}color:${colour};font-weight:bold;">${label}</td><td style="${cell}">${esc(l.enrolmentId || '-')}</td>`
      + `<td style="${cell}">${esc(l.outcome === 'enrolled' ? (l.grant || GRANT_NOT_ISSUED) : '-')}</td>`
      + `<td style="${cell}">${esc(l.error || '-')}</td></tr>`;
  }).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><tr>`
    + ['#', 'Learner', 'NRIC / FIN', 'Result', 'Enrolment ID', 'SSG grant', 'Reason'].map((h) => `<th style="${cell}background:#f3f4f6;text-align:left;">${h}</th>`).join('')
    + `</tr>${rows}</table>`;
}
