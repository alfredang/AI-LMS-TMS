/**
 * Who has not signed the Assessment Summary Record (ASR) yet, asked on the class's last day while
 * everybody is still there (user request, 2027-01-01: "add the daily check to the TMS").
 *
 * 2026-12-31: of 1,777 learners who attended a funded class since 1 October, 422 had a record signed by
 * both the learner and the assessor. Nobody was told on the day, and a class in which nobody signed had
 * no record at all, so it showed nowhere.
 *
 * Job `asr_signature_check`, 5 PM and 9 PM SGT: each funded class whose last day is today is checked once,
 * at the first run within 90 minutes of its last session's end (5 PM for a day class, 9 PM for an evening
 * class). When a learner who attended, or the assessor for them, has not signed, the class trainer(s) get
 * one email naming them, Cc the Operations team; a class with no trainer goes To the Operations team.
 * The TMS only reminds: a signature is the learner's and the assessor's own declaration and is never
 * placed for them.
 *
 * Pure (no database): the learners are read by ./asrSignatures.ts, the job is ./asrSignatureCheck.ts.
 */
import type { ExecutionStep } from '../sop/workflowExecutionRule';

export const ASR_SIGNATURE_TEMPLATE = 'asr_signature_reminder';
/** The class is checked this long before its last session ends. */
export const ASR_CHECK_LEAD_MINUTES = 90;
/** The day's last run takes every class still unchecked. */
export const ASR_CHECK_LAST_HOUR = 21;

/** da_escalation_log key: one reminder per class per day. */
export const asrSignatureKey = (runUuid: string) => `asr_unsigned:${runUuid}`;

const minutes = (value: unknown): number | null => {
  const m = String(value ?? '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Is a class whose last session ends at `endTime` ('HH:MM', Singapore time) checked at `nowHhmm`? No readable end time = a day class. */
export function asrCheckDue(endTime: unknown, nowHhmm: string): boolean {
  const now = minutes(nowHhmm) ?? 0;
  return now >= ASR_CHECK_LAST_HOUR * 60 || now >= (minutes(endTime) ?? 18 * 60) - ASR_CHECK_LEAD_MINUTES;
}

/** One learner who attended the class, with whether each party signed their record. */
export interface AsrLearner { name: string; learnerSigned: boolean; assessorSigned: boolean }

export const unsignedLearners = (learners: AsrLearner[]): AsrLearner[] => learners.filter((l) => !l.learnerSigned || !l.assessorSigned);

export function signedSummary(learners: AsrLearner[]): string {
  const done = learners.length - unsignedLearners(learners).length;
  return `${done} of ${learners.length} record${learners.length === 1 ? '' : 's'} signed by both the learner and the assessor`;
}

export const unsignedRows = (learners: AsrLearner[]): string[][] =>
  unsignedLearners(learners).map((l) => [l.name, l.learnerSigned ? 'Signed' : 'Not signed', l.assessorSigned ? 'Signed' : 'Not signed']);

export interface AsrCheckClass { runCode: string; courseTitle: string; learners: AsrLearner[]; result: string }

/** The run's steps on the Execution tab: the classes, who has not signed, and the reminders; a failed send is on the last step. */
export function asrCheckSteps(classes: AsrCheckClass[], emailed: number): ExecutionStep[] {
  const line = (c: AsrCheckClass) => `Run ${c.runCode} ${c.courseTitle}: `;
  const open = classes.filter((c) => unsignedLearners(c.learners).length);
  const errors = classes.filter((c) => c.result.startsWith('error') || c.result.startsWith('skipped'));
  return [
    { name: 'Find the classes on their last day', status: 'completed', detail: `${classes.length} class(es) checked in this run` },
    { name: 'Check who has signed', status: 'completed',
      detail: open.length ? open.map((c) => `${line(c)}${signedSummary(c.learners)}. Not complete: ${unsignedLearners(c.learners).map((l) => l.name).join(', ')}`).join('\n') : 'Every record is signed' },
    errors.length
      ? { name: 'Remind the trainers', status: 'failed', detail: errors.map((c) => `${line(c)}${c.result}`).join('\n') }
      : { name: 'Remind the trainers', status: open.length ? 'completed' : 'skipped', detail: open.length ? `${emailed} class(es) emailed` : 'No reminder needed' },
  ];
}
