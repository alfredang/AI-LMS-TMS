/**
 * Who was emailed, for what, and when: the steps the Execution tab shows for the Trainer Assignment
 * workflow (user request, 2027-01-01: "The execution logs must show email send to which trainers at what
 * date and time"). One step per email: invitation or reminder, the trainer and their group, the time it
 * was sent, their address, and the answer with its own time. Pure: no database.
 */
import type { ExecutionStep, StepFact } from '../sop/workflowExecutionRule';
import { INVITATION_STAGE_LABEL, type InvitationStage } from './invitationStageRule';

export interface InvitationEmail {
  name: string;
  email?: string | null;
  status: string;
  stage?: string | null;
  sent: string;
  answered?: string | null;
  reminders?: number | null;
  reminded?: string | null;
}
/** One 'reminder_sent' row of auto_send_trainer_invitation_log. */
export interface ReminderEmail { name?: string | null; email?: string | null; at: string }

/** "28 Dec 2026, 10:00" in Singapore time. */
export const sgtMoment = (v: string | Date): string => new Date(v).toLocaleString('en-GB', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

const ANSWER: Record<string, string> = {
  accepted: 'Accepted', declined: 'Declined', expired: 'No answer in time: the links expired', superseded: 'Replaced by another invitation',
  resent: 'Sent again later', cancelled: 'Withdrawn', reset: 'Reset by staff', blocked: 'Answered after the class was taken',
  closed: 'Link closed: another trainer accepted first', pending: 'Waiting for an answer',
};

/** Every invitation and reminder email of one class, oldest first. */
export function trainerEmailLog(invitations: InvitationEmail[], logged: ReminderEmail[]): Array<StepFact & { at: string }> {
  const time = (v: string) => new Date(v).getTime();
  const steps: Array<StepFact & { at: string }> = [];
  const add = (name: string, at: string, detail: string) => steps.push({ name, at, done: at, detail });
  const used = new Set<ReminderEmail>();
  for (const i of invitations) {
    const group = INVITATION_STAGE_LABEL[i.stage as InvitationStage];
    const answer = `${ANSWER[i.status] || i.status}${i.answered ? `, ${sgtMoment(i.answered)}` : ''}`;
    add(`Invitation emailed to ${i.name}${group ? ` (${group})` : ''}`, i.sent, [i.email, answer].filter(Boolean).join('\n'));
  }
  for (const i of invitations) {
    const mine = logged.filter((r) => !used.has(r) && time(r.at) >= time(i.sent)
      && (r.email && i.email ? r.email.toLowerCase() === i.email.toLowerCase() : r.name === i.name)
      // A reminder belongs to the trainer's latest invitation before it.
      && !invitations.some((o) => o !== i && o.name === i.name && time(o.sent) > time(i.sent) && time(o.sent) <= time(r.at)));
    mine.forEach((r) => used.add(r));
    const at = mine.map((r) => r.at);
    // The row keeps its last reminder; the log keeps each one. A reminder with no log row is still shown.
    if (i.reminded && !at.some((t) => Math.abs(time(t) - time(i.reminded!)) < 5 * 60_000)) at.push(i.reminded);
    at.sort((a, b) => time(a) - time(b)).forEach((t, n) => add(`Reminder ${n + 1} emailed to ${i.name}`, t, i.email || ''));
  }
  return steps.sort((a, b) => time(a.at) - time(b.at));
}

/** The line under the class on the Execution tab. */
export function trainerEmailSummary(log: Array<{ name: string; at: string }>): string {
  const last = log[log.length - 1];
  return last ? `${log.length} email${log.length === 1 ? '' : 's'} to trainers, last: ${last.name.replace(/ emailed to /, ' to ')}, ${sgtMoment(last.at)}` : '';
}

/** One email of a Scheduler job's run (Monday check, daily reminders), sent or failed. */
export function jobEmailStep(kind: 'Invitation' | 'Reminder', r: {
  trainerName?: string | null; trainerEmail?: string | null; courseRunId?: string | null; courseTitle?: string | null;
}, at: Date, error?: string): ExecutionStep {
  return {
    name: error ? `${kind} to ${r.trainerName || 'a trainer'} not sent` : `${kind} emailed to ${r.trainerName}`,
    status: error ? 'failed' : 'completed', at: at.toISOString(),
    detail: [r.trainerEmail, [r.courseRunId && `Run ${r.courseRunId}`, r.courseTitle].filter(Boolean).join(' · '), error].filter(Boolean).join('\n'),
  };
}

/** What one pass of the sender did for a class: a step per trainer emailed, or why nobody was. */
export function invitationSteps(r: {
  status: string; trainerName?: string | null; trainerEmail?: string | null; invited?: string[]; courseRunId?: string | null; courseTitle?: string | null; message?: string | null;
}, at: Date): ExecutionStep[] {
  if (r.status === 'sent') {
    const names = r.invited?.length ? r.invited : [r.trainerName || ''];
    const emails = String(r.trainerEmail || '').split(',').map((x) => x.trim());
    return names.map((trainerName, i) => jobEmailStep('Invitation', { ...r, trainerName, trainerEmail: names.length === 1 ? r.trainerEmail : emails[i] }, at));
  }
  if (r.status === 'error') return [jobEmailStep('Invitation', r, at, r.message || 'Not sent')];
  return [{ name: `Run ${r.courseRunId || ''}: nobody invited`.replace('Run :', 'Class:'), status: 'skipped', at: at.toISOString(), detail: [r.courseTitle, r.message || r.status].filter(Boolean).join('\n') }];
}

/** An invitation nobody answered in time. */
export const expiredStep = (r: { trainer_name: string | null; trainer_email: string | null; external_run_id: string | null }, at: Date): ExecutionStep => ({
  name: `Invitation to ${r.trainer_name || r.trainer_email} expired: no answer in time`, status: 'completed', at: at.toISOString(),
  detail: [r.trainer_email, r.external_run_id && `Run ${r.external_run_id}`].filter(Boolean).join('\n'),
});
