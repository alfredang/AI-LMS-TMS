/**
 * The enrolment result of a website order (user rules, 2026-12-17): once every learner of the order
 * is enrolled or refused on TPGateway, the result goes To the Finance team, Cc the Operations team
 * (template order_enrolment_result), and a refused learner puts the order at Needs attention, whose
 * alert escalates to the Scheduler Escalation Recipients (To danny@, Cc angch@ on Tertiary: data,
 * never code), as a Direct Application does. Pure: no database.
 */

export type LearnerEnrolOutcome = 'enrolled' | 'failed' | 'waiting';
export interface OrderLearnerResult { name: string; nric: string; outcome: LearnerEnrolOutcome; enrolmentId: string | null; error: string | null }

/** A company application row → its outcome. Waiting covers documents not yet verified and enrolment in progress. */
export function companyLearnerOutcome(row: { enrolment_id?: string | null; auto_enrol_status?: string | null }): LearnerEnrolOutcome {
  if (String(row.enrolment_id || '').trim()) return 'enrolled';
  return row.auto_enrol_status === 'failed' ? 'failed' : 'waiting';
}
/** A Personal SWDA form request → its outcome. */
export function personalLearnerOutcome(row: { status?: string | null; enrolment_ref?: string | null }): LearnerEnrolOutcome {
  if (row.status === 'enrolled' || String(row.enrolment_ref || '').trim()) return 'enrolled';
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
      + `<td style="${cell}">${esc(l.error || '-')}</td></tr>`;
  }).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><tr>`
    + ['#', 'Learner', 'NRIC / FIN', 'Result', 'Enrolment ID', 'Reason'].map((h) => `<th style="${cell}background:#f3f4f6;text-align:left;">${h}</th>`).join('')
    + `</tr>${rows}</table>`;
}
