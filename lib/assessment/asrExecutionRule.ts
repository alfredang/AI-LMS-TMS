/**
 * Assessment Summary Records on the Execution tab of the Delivery and Assessment
 * Agentic Flow (user request, 2026-12-30: "add this step to the agentic workflow so
 * that we can keep track of the ASR generation and flag any error in the execution").
 * Two views, both pure (no database):
 *   asrClassFacts   one class: signed, signed PDFs made, emailed to the trainer
 *                   (loaded by summaryRecords in lib/sop/workflowExecutions.ts);
 *   asrJobSteps     one run of the 7 PM job: its own steps, a problem on the step it belongs to.
 * A signed record with no PDF is always a failed step with its reason, never a quiet gap.
 */
import type { ExecutionStep, StepFact } from '../sop/workflowExecutionRule';
import { HELD_ASR_PREFIX, NO_TEMPLATE_REASON, summaryTemplateUrl, type HeldClass, type TemplateProblem } from './summaryRecordTemplateRule';

/** A PDF is made in the seconds after somebody signs; for this long a missing one is still being made. */
export const ASR_MAKING_MINUTES = 15;

export interface AsrClassRow {
  template: string | null;
  /** Records with at least one signature, and how many each party signed. */
  records: number;
  learner_signed: number;
  trainer_signed: number;
  last_signed_at: unknown;
  /** Signed records with no PDF, or one older than the last signature. */
  missing: number;
  /** Learner names of those records, and the reasons kept when they could not be made. */
  missing_names: string | null;
  errors: string | null;
  last_made_at: unknown;
  /** The class's last day is over (SGT), and the 7 PM run of its last day is behind it. */
  ended: boolean;
  email_due_passed: boolean;
  /** Signed after the class's email, or after 7 PM on its last day: goes out at the next 7 PM run (lateSignedAsrSql). */
  late_email_due?: boolean;
  emailed_at: unknown;
  email_error: string | null;
}

export function asrClassFacts(r: AsrClassRow, now = new Date()): StepFact[] {
  const signed = (n: number) => `${n} of ${r.records} record${r.records === 1 ? '' : 's'}`;
  const party = (name: string, n: number, who: string): StepFact => ({
    name, done: n >= r.records || (r.ended && n > 0), skipped: r.ended && n === 0 ? `Not signed by ${who} before the class ended` : '', detail: signed(n),
  });
  const last = r.last_signed_at ? new Date(r.last_signed_at as string).getTime() : 0;
  const making = r.missing > 0 && now.getTime() - last < ASR_MAKING_MINUTES * 60_000 && !r.errors;
  const reason = r.errors || (summaryTemplateUrl(r.template) ? 'The signed PDF was not made. It is tried again at the next 7 PM run, or press Generate PDFs on the class page' : NO_TEMPLATE_REASON);
  const held = String(r.email_error || '').startsWith(HELD_ASR_PREFIX);
  return [
    party('Learners sign', r.learner_signed, 'a learner'),
    party('Trainer signs as assessor', r.trainer_signed, 'the trainer'),
    {
      name: 'Signed PDFs made and saved in the class folder', done: r.missing === 0 && (r.last_made_at || true),
      failed: r.missing > 0 && !making ? `${r.missing} of ${r.records} not made${r.missing_names ? ` (${r.missing_names})` : ''}: ${reason}` : '',
      detail: signed(r.records - r.missing),
    },
    {
      name: 'Emailed to the trainer (7 PM on the last day, or the next evening when signed later)', done: r.late_email_due ? false : r.emailed_at,
      // A held class is the failure of the step before; the email itself failed only when the send did.
      failed: !r.emailed_at && r.email_error && !held ? `Not sent: ${r.email_error}` : '',
      skipped: !r.emailed_at && !held && !r.late_email_due && r.email_due_passed && r.missing === 0 ? 'No email on record for this class: the records are in its Assessment Summary Records folder' : '',
      detail: held ? 'Sent at the next 7 PM run once the records are made'
        : r.late_email_due ? `Signed after ${r.emailed_at ? 'the email went out: an updated one is' : 'the last day\'s 7 PM run:'} sent at the next 7 PM run` : '',
    },
  ];
}

export interface AsrJobOutcome {
  classes: number;
  /** One line per class whose records could not be made, tonight's and the ones still held. */
  notMade: string[];
  madeRecords: number;
  emailed: number;
  emailErrors: string[];
  rebuilt?: { classes: number; regenerated: number; errors: string[] } | null;
  templates?: { courses?: number; problems?: TemplateProblem[]; held?: HeldClass[]; unchecked?: string[]; emailed?: boolean; error?: string } | null;
}

const step = (name: string, problems: string[], detail: string): ExecutionStep =>
  problems.length ? { name, status: 'failed', detail: problems.join('\n') } : { name, status: 'completed', detail };

export function asrJobSteps(o: AsrJobOutcome): ExecutionStep[] {
  const steps: ExecutionStep[] = [
    { name: 'Find the classes to send', status: 'completed', detail: `${o.classes} class(es) with a signed record` },
    step('Make the signed Assessment Summary Records', o.notMade, `${o.madeRecords} record(s) made`),
    step('Email them to the trainers', o.emailErrors, `${o.emailed} class(es) emailed`),
  ];
  if (o.rebuilt) steps.push(step('Make records missing in earlier classes', o.rebuilt.errors, `${o.rebuilt.regenerated} record(s) made in ${o.rebuilt.classes} class(es)`));
  if (o.templates) {
    const t = o.templates;
    steps.push(step('Check the templates of classes in the next 14 days', [
      ...(t.error ? [t.error] : []),
      ...(t.problems ?? []).map((p) => `${p.courseCode} ${p.courseTitle} (${p.classes.map((c) => `run ${c.runCode} from ${c.startDate}`).join(', ')}): ${p.reason}`),
      ...(t.unchecked ?? []).map((u) => `Not checked, Google Drive did not answer: ${u}`),
    ], `${t.courses ?? 0} course(s) checked, all can make a record`));
  }
  return steps;
}
