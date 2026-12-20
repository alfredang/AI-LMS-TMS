/**
 * The trainer's class routine, drawn as a flow in the Trainer Welcome to TIA TMS email (user request,
 * 2026-12-17: "show the visuals on the email so the trainer understands the flow"). Course Feedback and
 * TRAQOM are mandatory for every learner (user rule, 2026-12-17).
 *
 * One source for the email: the template carries {TRAINER_CLASS_ROUTINE}, and a saved template without it
 * gets the routine before its contact line (withTrainerClassRoutine), so no live template has to be edited.
 * The SOP chart that draws the same routine is components/training-provider/TrainingDeliveryFlowChart.tsx
 * (Delivery and Assessment Agentic Flow): change both together.
 *
 * Pure and DB-free (client-safe): the template editor's preview uses it too.
 */
export const TRAINER_CLASS_ROUTINE_VARIABLE = 'TRAINER_CLASS_ROUTINE';

export interface RoutineStep { text: string; mandatory?: boolean }
export interface RoutineStage { title: string; when: string; steps: RoutineStep[] }

export const TRAINER_CLASS_ROUTINE: RoutineStage[] = [
  // User request, 2026-12-20: encourage the trainer to create a WhatsApp group for the class and add its
  // join link to the TMS (class page → WhatsApp Group, lib/class/whatsappGroup.ts). Encouraged, not mandatory.
  { title: 'Before the class starts', when: 'Before day one', steps: [
    { text: 'We encourage you to create a WhatsApp group for the class and add its join link to the TMS: WhatsApp Group on the class page. Learners then get the link and QR code to join when they check in on day one.' },
  ] },
  { title: 'Every session', when: 'Morning and afternoon, every day', steps: [
    { text: 'Take your own SWDA e-attendance as Trainer with the Singpass app.' },
    { text: 'Check in as Trainer on the TMS: Trainer Check In on the class page, or scan the attendance QR and choose Trainer.' },
    { text: 'Show the E-Attendance QR: every learner checks in on the TMS and signs digitally on their mobile phone.' },
    { text: 'Check that every learner has both attendances: SWDA e-attendance and the TMS manual attendance.' },
  ] },
  // User request, 2026-12-18: at the end of each topic the trainer asks the learners to do the quiz and shows the leaderboard.
  { title: 'End of each topic', when: 'After every topic', steps: [
    { text: 'Ask the learners to do the topic quiz: show its QR code from the class page, and they answer on their phones.' },
    { text: 'Show the leaderboard to the class: Quiz Results → Leaderboard on the class page.' },
  ] },
  { title: 'Before the assessment', when: 'Assessment session', steps: [
    { text: 'Course Feedback: every learner completes it.', mandatory: true },
    { text: 'TRAQOM survey: every learner completes it.', mandatory: true },
    { text: 'Brief the learners on the assessment.' },
  ] },
  { title: 'Assessment grading', when: 'On Assessment Grading in the TMS', steps: [
    { text: 'Make sure every learner has submitted all their assessments.' },
    { text: 'Check every learner has done the Course Feedback and TRAQOM and signed their Assessment Summary Record (ASR) digitally.' },
    { text: 'Countersign each learner\'s ASR as the trainer.' },
    { text: 'Sign the grading digitally and mark the learner Competent.' },
  ] },
];

const escapeHtml = (s: string) => s.replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Email-safe HTML: tables and inline styles only, so Gmail and Outlook draw the same flow. */
export function renderTrainerClassRoutineHtml(stages: RoutineStage[] = TRAINER_CLASS_ROUTINE): string {
  let n = 0;
  const font = 'font-family:Arial,Helvetica,sans-serif;';
  const stage = (s: RoutineStage, i: number) => {
    const rows = s.steps.map((step) => {
      n += 1;
      const badge = step.mandatory
        ? ' <span style="display:inline-block;margin-left:4px;padding:1px 6px;border-radius:8px;background:#fde8e8;color:#b42318;font-size:11px;font-weight:bold;">MANDATORY</span>'
        : '';
      return `<tr>
<td width="30" valign="top" style="padding:6px 0 6px 12px;"><span style="display:inline-block;width:22px;height:22px;line-height:22px;border-radius:11px;background:#1f5f8b;color:#ffffff;text-align:center;font-size:12px;font-weight:bold;${font}">${n}</span></td>
<td valign="top" style="padding:8px 12px 6px 8px;color:#1f2937;font-size:14px;line-height:1.4;${font}">${escapeHtml(step.text)}${badge}</td>
</tr>`;
    }).join('\n');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid #1f5f8b;border-radius:10px;border-collapse:separate;">
<tr><td colspan="2" style="background:#e8f1f8;padding:8px 12px;border-radius:8px 8px 0 0;${font}"><span style="font-size:14px;font-weight:bold;color:#1f5f8b;">${i + 1}. ${escapeHtml(s.title)}</span> <span style="font-size:12px;color:#4b5563;">&nbsp;${escapeHtml(s.when)}</span></td></tr>
${rows}
<tr><td colspan="2" style="height:6px;line-height:6px;font-size:0;">&nbsp;</td></tr>
</table>`;
  };
  const arrow = `<tr><td align="center" style="padding:4px 0;color:#1f5f8b;font-size:18px;line-height:18px;${font}">&#9660;</td></tr>`;
  const body = stages.map((s, i) => `<tr><td>${stage(s, i)}</td></tr>`).join(`\n${arrow}\n`);
  return (`<p style="margin:16px 0 6px 0;${font}"><strong>Your class routine, step by step</strong></p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;border-collapse:collapse;">
${body}
<tr><td style="padding:8px 2px 0 2px;color:#4b5563;font-size:12px;line-height:1.4;${font}">A learner is marked Competent only when every box on the grading roster is ticked: assessments submitted, Course Feedback, TRAQOM and the ASR signed by the learner and countersigned by you.</td></tr>
</table>`).replace(/\n/g, '');
}

/**
 * A Trainer Welcome body with the routine placeholder: the body as it is when it already has
 * {TRAINER_CLASS_ROUTINE}, else the placeholder goes before the help box ("Need help?" /
 * "Questions about this class"), else before the contact line ("Tel: …") or the sign-off
 * ("Best regards"), else at the end. 2026-12-18: a branded template carries Tel inside the
 * sign-off's <span>, so the routine landed after the closing card, outside the email body.
 */
export function withTrainerClassRoutine(body: string): string {
  const token = `{${TRAINER_CLASS_ROUTINE_VARIABLE}}`;
  if (!body || body.includes(token)) return body;
  const help = body.search(/Need help\?|Questions about this class/i);
  if (help >= 0) {
    const box = body.lastIndexOf('<table', help);
    if (box >= 0) return `${body.slice(0, box)}${token}\n${body.slice(box)}`;
  }
  const contact = body.search(/<p[^>]*>\s*(Tel\s*:|Best regards)/i);
  if (contact >= 0) return `${body.slice(0, contact)}${token}\n${body.slice(contact)}`;
  return `${body}\n${token}`;
}
