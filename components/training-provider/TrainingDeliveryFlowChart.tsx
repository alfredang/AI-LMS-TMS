import React, { useEffect, useMemo, useState } from 'react';

/**
 * SOP → Training → Lesson Delivery and Assessment: one animated flow chart, from the trainer's
 * class assignment to the assessment records (user request, 2026-12-16; it replaces the two
 * step lists "Lesson Delivery Workflow" and "Assessment Workflow"). Since 2026-12-17 it follows the
 * trainer's class routine: both attendances every session, quiz per topic, CF and TRAQOM, the
 * assessment, ASR, the roster ticks before Competent. Change it with the process.
 */
type Who = 'Trainer' | 'Learner' | 'Developer' | 'Admin' | 'TMS' | 'Google Drive';
/** The No branch of a decision diamond: what happens instead, and whether staff are alerted (escalate). */
interface FlowBranch { title: string; lines: string[]; escalate?: boolean }
interface FlowNode {
  id: string; kind: 'start' | 'step' | 'check' | 'store' | 'end' | 'decision'; who: Who; title: string; lines: string[];
  /** Decision only: the No branch, drawn beside the diamond; Yes carries on down the flow. */
  no?: FlowBranch;
  /** A box that stands for another workflow (a subflow call, or the flow that called this one): clicking opens it. */
  opens?: { id: string; label: string };
}
export interface FlowPhase { id: string; title: string; hint: string; nodes: FlowNode[] }

/** Lesson Delivery and Assessment, Certificate Subflow: a failed job is escalated, Cc the Operations team (user rule, 2026-12-17; SOP_STOPPED_TEAM_CC). */
export const DELIVERY_JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'Workflow Stopped Alert to the admin, Cc the Operations team (Company Setting → Teams), once a day for the same cause',
  'Sent while the workflow status check (sop_flow_status_check) is on in Scheduler',
  'The job runs again on its next slot',
] };

const PHASES: FlowPhase[] = [
  { id: 'prepare', title: 'Before the class', hint: 'Class preparation', nodes: [
    { id: 'd-assign', kind: 'start', who: 'Trainer', title: 'Trainer receives the class', lines: [
      'After accepting the trainer invitation, or being assigned by hand, the class is under My Classes',
      'The class card shows the course title, dates, class type (Physical / Virtual / Hybrid) and the Google Meet link',
    ] },
    { id: 'd-courseware', kind: 'step', who: 'Trainer', title: 'Open the courseware and resources', lines: [
      'View Class opens the class page: Courseware Link, Lesson Plan, Learner Guide, Facilitator Guide, Trainer Slides and Assessment materials',
      'All resources are linked from Google Drive',
    ] },
    { id: 'd-guide', kind: 'check', who: 'Trainer', title: 'Review the Lesson Delivery Guide and the Assessment Guide', lines: [
      'Learning objectives, teaching methodology, time per topic and facilitation tips',
      'Assessment criteria, marking rubrics and submission requirements',
    ] },
    { id: 'a-setup', kind: 'step', who: 'Admin', title: 'Assessments set up and published for the class', lines: [
      'The course developer sets up each assessment; Admin or the developer publishes them for the course run, so the trainer sees them',
    ] },
  ] },
  // Every session, the assessment session included (user request, 2026-12-17).
  { id: 'delivery', title: 'Lesson delivery: every session', hint: 'Morning and afternoon, every day', nodes: [
    { id: 'd-attendance', kind: 'step', who: 'Trainer', title: 'Ask learners to take both attendances', lines: [
      'SSG e-attendance: the trainer shows the SSG QR on E-Attendance and every learner signs in with Singpass',
      'Manual attendance: the trainer shows the Manual Attendance QR beside it',
      'Virtual or Hybrid class: share the E-Attendance screen on Google Meet so online learners can scan',
    ] },
    { id: 'd-checkin', kind: 'step', who: 'Learner', title: 'Scan the QR, sign and check in', lines: [
      'The class information is filled in automatically',
      'First check-in: the learner enters name, email and contact number, which are saved on the phone',
      'Later sessions: nothing to fill in again, only the digital signature and Check In',
    ] },
    { id: 'd-trainer-checkin', kind: 'step', who: 'Trainer', title: 'Trainer checks in and signs', lines: [
      'The trainer takes their own SSG e-attendance as Trainer',
      'Trainer Check In on the Manual Attendance QR, signed on the phone',
    ] },
    { id: 'd-match', kind: 'decision', who: 'Trainer', title: 'E-attendance = manual attendance = SSG enrolment?', lines: [], no: {
      escalate: true, title: 'Follow up before the session ends', lines: [
        'Every learner must take the SSG e-attendance; the trainer asks each learner who has not',
        'The number on SSG e-attendance must match the manual attendance and the SSG enrolment figure',
        'Still not matching (a learner not on the SSG enrolment, or SSG e-attendance not working): the trainer tells the Operations team',
      ] } },
    { id: 'd-sync', kind: 'decision', who: 'TMS', title: 'SSG e-attendance copied to the TMS?', lines: [
    ], no: { ...DELIVERY_JOB_FAILED, lines: [
      'Every hour during the class, and at 6 PM, the TMS copies each session\'s SSG e-attendance and ticks the learner present',
      ...DELIVERY_JOB_FAILED.lines,
    ] } },
    { id: 'd-merge', kind: 'step', who: 'TMS', title: 'Duplicate accounts are merged', lines: [
      'A check-in with a different email can create a second account for one learner',
      'The TMS merges accounts of the same person in the class into one (Auto Merge on the grading roster; hourly job)',
    ] },
    { id: 'd-quiz', kind: 'step', who: 'Trainer', title: 'Quiz at the end of each topic', lines: [
      'The trainer asks learners to do the topic quiz from its QR code',
      'The trainer shows the leaderboard to the class',
      'Completed subtopics are marked in the learning unit tracker, so a multi-day course resumes from the right place',
    ] },
  ] },
  { id: 'assessment', title: 'Assessment', hint: 'The assessment session', nodes: [
    { id: 'a-attendance', kind: 'step', who: 'Trainer', title: 'Take both attendances for the assessment', lines: [
      'SSG e-attendance and manual attendance, as in every session; the trainer checks in and signs too',
    ] },
    { id: 'a-feedback', kind: 'step', who: 'Learner', title: 'Course Feedback and TRAQOM', lines: [
      'Before the assessment the trainer asks every learner to do the Course Feedback (CF) and the TRAQOM survey (TQ)',
    ] },
    { id: 'a-brief', kind: 'check', who: 'Trainer', title: 'Brief the learners on the assessment', lines: [
      'Only 3 formats are accepted for the assessment paper: PDF, Word (DOCX) and Pages',
      'Other files (JPG, MP3, MP4 …) can be uploaded as evidence, but the TMS ignores them: they are not signed and not counted',
    ] },
    { id: 'a-conduct', kind: 'step', who: 'Learner', title: 'Do and submit the assessment', lines: [
      'Learners submit the Written Assessment (WA) and the Practical Performance (PP) on the TMS',
      'The files are saved in the learner\'s folder of the class on Google Drive',
    ] },
    { id: 'a-asr', kind: 'step', who: 'Learner', title: 'Sign the Assessment Summary Record', lines: [
      'After submitting, the trainer asks each learner to sign the ASR',
      'The trainer countersigns as assessor',
    ] },
    { id: 'a-merge', kind: 'step', who: 'TMS', title: 'Duplicate accounts are merged for the assessment', lines: [
      'Submissions, Course Feedback and the ASR of one learner end up on one account, so the ticks show on one row',
    ] },
  ] },
  { id: 'grading', title: 'Assessment grading', hint: 'Trainer, on Assessment Grading', nodes: [
    { id: 'a-ticks', kind: 'decision', who: 'Trainer', title: 'Every box ticked? WA, PP, CF, TQ, AS, ASR', lines: [], no: {
      title: 'Do not grade Competent yet', lines: [
        'WA / PP: the learner submits the missing paper',
        'CF / TQ: the learner does the Course Feedback or TRAQOM',
        'AS: the trainer signs the assessment papers as assessor',
        'ASR: the learner signs and the trainer countersigns',
      ] } },
    { id: 'a-grade', kind: 'step', who: 'Trainer', title: 'Grade the learner Competent', lines: [
      'Only when all the boxes are ticked; otherwise the learner stays Not Yet Competent',
    ] },
    { id: 'a-record', kind: 'store', who: 'Google Drive', title: 'Results and assessment records saved', lines: [
      'The grade is saved on the TMS; trainer and admin both see it',
      'Papers stay in the class folder under Assessment Records; signed ASRs in its Assessment Summary Records folder',
      '7 PM on the last day: the signed ASRs are emailed to the trainer as one PDF',
    ] },
    { id: 'a-signature', kind: 'decision', who: 'TMS', title: 'Manual attendance signed by learner and trainer?', lines: [], no: {
      title: 'Signature taken from the ASR', lines: [
        'A present learner who forgot to sign: the TMS places their signature from the signed ASR on the attendance sheet',
        'A session the trainer forgot to sign: the trainer\'s ASR signature is used',
        'A check-in signature is never replaced',
      ] } },
    { id: 'a-sheet', kind: 'store', who: 'Google Drive', title: 'Signed attendance sheet', lines: [
      'The attendance sheet on Google Drive is updated every hour; the trainer can download it from E-Attendance',
    ] },
    { id: 'a-jobs', kind: 'decision', who: 'TMS', title: 'Attendance sheets and ASR email done?', lines: [], no: DELIVERY_JOB_FAILED },
  ] },
  // The main flow calls the Certificate Subflow (user request, 2026-12-17).
  { id: 'certificate', title: 'Certificate', hint: 'Every day at 6:30 PM', nodes: [
    { id: 'c-subflow', kind: 'end', who: 'TMS', title: 'Call the Certificate Subflow', opens: { id: 'certificate', label: 'Open the Certificate Subflow' }, lines: [
      'Every day at 6:30 PM: each learner graded Competent who met the attendance minimum gets the Certificate of Achievement',
      'One email per learner, To that learner alone, Cc the Operations team',
      'If the certificate job fails: Workflow Stopped Alert to the admin, Cc the Operations team',
    ] },
  ] },
];

/**
 * Agentic Workflows → Training → Certificate Subflow (user requests, 2026-12-17: "Make this a visual
 * animated subflow", "called by the Lesson Delivery main flow", "sent daily at 6:30PM", "send to
 * individual learner email and cc to the operation team"). It draws job auto_create_certificates:
 * pages/api/external/auto-create-certificates.ts and lib/services/certificateDelivery.ts.
 * Change it with the process.
 */
export const CERTIFICATE_SUBFLOW_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Daily trigger', hint: 'Every day at 6:30 PM', nodes: [
    { id: 's-start', kind: 'start', who: 'TMS', title: 'Called by Lesson Delivery and Assessment', opens: { id: 'lesson-delivery', label: 'Open Lesson Delivery and Assessment' }, lines: [
      'After the class has ended and the trainer has graded the learners',
      'Job Congratulations and Certificate Email runs every day at 6:30 PM (Scheduler); staff can also run it by hand',
    ] },
    { id: 's-class', kind: 'decision', who: 'TMS', title: 'Funded class ended in the last 30 days, not Cancelled?', lines: [], no: {
      title: 'The job leaves the class alone', lines: [
        'Only TGS classes that have ended; a Cancelled class gets no certificates',
        'A class that ended over 30 days ago: staff issue the certificate by hand (Certificate → Create Certificate)',
      ] } },
    { id: 's-attendance', kind: 'decision', who: 'TMS', title: 'Attendance taken for the class?', lines: [], no: {
      title: 'No certificates yet', lines: [
        'With no attendance on any session the class is skipped',
        'It is checked again every day for 30 days',
      ] } },
  ] },
  { id: 'learner', title: 'Each learner of the class', hint: 'One learner at a time', nodes: [
    { id: 's-competent', kind: 'decision', who: 'TMS', title: 'Graded Competent by the trainer?', lines: [], no: {
      title: 'No certificate yet', lines: [
        'Not Yet Competent, or not graded',
        'A learner graded Competent later is picked up on a later daily run, within the 30 days',
      ] } },
    { id: 's-minimum', kind: 'decision', who: 'TMS', title: 'Attendance minimum met?', lines: [], no: {
      title: 'No certificate', lines: [
        'The minimum is in Admin settings (default 60%), counted on the sessions where attendance was taken',
      ] } },
    { id: 's-new', kind: 'decision', who: 'TMS', title: 'No certificate issued yet?', lines: [], no: {
      title: 'Nothing is sent again', lines: [
        'A learner who already has a certificate is left alone; nobody gets the email twice',
      ] } },
  ] },
  { id: 'issue', title: 'Certificate and email', hint: 'One certificate, one email per learner', nodes: [
    { id: 's-create', kind: 'step', who: 'TMS', title: 'Create the Certificate of Achievement', lines: [
      'A PDF from the certificate template in Company Settings',
      'Printed with the learner\'s registered name (SSG enrolment name, else the TMS name)',
    ] },
    { id: 's-drive', kind: 'store', who: 'Google Drive', title: 'Save the certificate', lines: [
      'The PDF goes to the Certificates folder on Google Drive (Company Settings → Google Integration)',
      'Its link is saved on the learner\'s enrolment',
    ] },
    { id: 's-email', kind: 'decision', who: 'TMS', title: 'Learner has an email address?', lines: [], no: {
      title: 'Certificate saved, no email', lines: [
        'The learner still sees the certificate in the TMS',
      ] } },
    { id: 's-send', kind: 'step', who: 'Learner', title: 'Send the Congratulations and Certificate email', lines: [
      'One email per learner, To that learner\'s own registered email, with their own certificate attached; never Bcc',
      'Cc the template\'s Cc list and the Operations team (Company Setting → Teams)',
    ] },
    { id: 's-sent', kind: 'decision', who: 'TMS', title: 'Email sent?', lines: [], no: {
      escalate: true, title: 'Error in the Auto Create Certificates Log', lines: [
        'One email that fails: the certificate is kept, the job does not send it again and no alert goes out',
        'Staff resend it from Certificate → Send Certificate',
        'A job that fails altogether shows the workflow as Stopped: Workflow Stopped Alert to the admin, Cc the Operations team',
      ] } },
    { id: 's-end', kind: 'end', who: 'Learner', title: 'Learner has the certificate', lines: [
      'In the email, and to view and download in the TMS',
      'Each certificate is recorded in the Auto Create Certificates Log',
    ] },
  ] },
];

const WHO_CHIP: Record<Who, string> = {
  Trainer: 'bg-info-bg text-info', Learner: 'bg-warning-bg text-warning', Developer: 'bg-surface-elevated text-on-surface-secondary',
  Admin: 'bg-surface-elevated text-on-surface-secondary', TMS: 'bg-success-bg text-success', 'Google Drive': 'bg-success-bg text-success',
};
const KIND_ICON: Record<FlowNode['kind'], string> = { start: '▶', step: '', check: '📖', store: '💾', end: '✓', decision: '' };
const STEP_MS = 1700;

const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => (
  <div className="relative mx-auto flex h-8 w-0.5 justify-center" aria-hidden={label ? undefined : true}>
    <span className={`absolute inset-0 rounded ${lit ? 'td-flow-dash' : 'td-flow-line'}`} />
    {lit && <span className="td-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
    {label && <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold text-success">{label}</span>}
  </div>
);

/** A decision: the diamond with its question, the No branch beside it (red when staff are alerted). */
const DecisionNode: React.FC<{ node: FlowNode; state: 'active' | 'done' | 'idle' }> = ({ node, state }) => (
  <div className="flex flex-col items-center gap-2 md:flex-row md:items-center md:gap-0">
    <div className="flex w-full justify-center md:w-1/2">
      <div className={`td-diamond ${state === 'active' ? 'td-diamond-active' : state === 'done' ? 'td-diamond-done' : ''}`}>
        <span className="td-diamond-text text-sm font-bold text-on-surface">
          {state === 'done' && <span className="mr-0.5 text-success">✓</span>}{node.title}
        </span>
      </div>
    </div>
    {node.no && (
      <div className="flex w-full items-center md:w-1/2">
        <span className="hidden shrink-0 items-center md:flex" aria-hidden="true">
          <span className={`h-0.5 w-6 ${node.no.escalate ? 'bg-danger' : 'td-flow-line'}`} />
          <span className="px-1 text-[11px] font-bold text-danger">No</span>
          <span className={`h-0.5 w-3 ${node.no.escalate ? 'bg-danger' : 'td-flow-line'}`} />
        </span>
        <div className={`w-full rounded-xl border-2 bg-surface px-3 py-2 ${node.no.escalate ? 'border-danger' : 'border-default'}`}>
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-bold text-on-surface"><span className="mr-1 text-danger md:hidden">No:</span>{node.no.title}</p>
            {node.no.escalate && <span className="shrink-0 rounded-full bg-danger-bg px-2 py-0.5 text-[10px] font-semibold text-danger">⚠ Escalation</span>}
          </div>
          <ul className="mt-1 space-y-0.5 text-[11px] text-on-surface-secondary">{node.no.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
        </div>
      </div>
    )}
  </div>
);

/**
 * Agentic Workflows → Admin → Class Info Agentic Workflow (formerly Class Processes; user requests 2026-12-16/17):
 * the scheduled emails of a Confirmed funded class, with a diamond for every check the code makes and an
 * escalation where staff are alerted. Rules: lib/email/fundedClassEmailRule.ts, lib/email/fundedClassEmails.ts,
 * lib/trainers/trainerGapReminderRule.ts, lib/class/emptyClassRule.ts, lib/services/certificateDelivery.ts,
 * pages/api/external/auto-send-class-evaluation.ts and auto-send-asr-to-assessor.ts. Change it with the process.
 */
const JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'The failed email is retried on the next daily run; nobody gets it twice',
  'While the workflow status check (sop_flow_status_check) is on, the admin is emailed once a day (Workflow Stopped Alert)',
] };
const AFTER_CLASS_JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'These jobs only pick up classes whose last day is today, so a class that failed is not emailed again on a later day',
  'While the workflow status check (sop_flow_status_check) is on, the admin is emailed once a day (Workflow Stopped Alert)',
] };

export const CLASS_PROCESS_PHASES: FlowPhase[] = [
  { id: 'confirm', title: '7 days before the class', hint: 'Daily job, 10 AM', nodes: [
    { id: 'c-ready', kind: 'start', who: 'TMS', title: 'Funded class starts in 7 days', lines: [
      'A TGS class; the days before class are the job\'s Days before class in Scheduler',
    ] },
    { id: 'c-confirmed', kind: 'decision', who: 'TMS', title: 'Class Confirmed? (learner and trainer)', lines: [], no: {
      escalate: true, title: 'No email yet: the class is not Confirmed', lines: [
        'Learners but no trainer: in the daily trainer reminder to staff, Monday to Friday 9:30 AM (with trainer clashes)',
        'No learners: the class is Cancelled on its start date (auto_cancel_empty_classes)',
        'It gets its emails on the first daily run after it is Confirmed',
      ] } },
    { id: 'c-learner', kind: 'step', who: 'Learner', title: 'Send the Class Confirmation', lines: [
      'One email per class, 7 days in advance: To the template\'s To address, Cc the template\'s Cc list, every learner in Bcc',
      'It carries the SkillsFuture Credit claim procedure; a learner who joins later gets it on the next daily run',
      'It tells learners their TIA TMS sign-in details follow in the Welcome to TIA TMS email, 3 days before the class starts',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'c-tpg', kind: 'decision', who: 'TMS', title: 'Trainer on TPGateway?', lines: [], no: {
      title: 'Push the TMS-assigned trainer to TPGateway', lines: [
        'A trainer missing from the TP Profile is submitted as New',
        'The result is in the job\'s summary; a trainer only on TPGateway is reported, not emailed',
      ] } },
    { id: 'c-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Class Confirmation', lines: [
      'One email per trainer assigned on the TMS, with the course and class details',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'c-sent', kind: 'decision', who: 'TMS', title: 'Every email sent?', lines: [], no: JOB_FAILED },
  ] },
  { id: 'welcome', title: '3 days before the class', hint: 'Daily job, 10 AM', nodes: [
    { id: 'w-confirmed', kind: 'decision', who: 'TMS', title: 'Class still Confirmed?', lines: [], no: {
      escalate: true, title: 'No email: the class is not Confirmed', lines: [
        'Learners but no trainer: in the daily trainer reminder to staff',
      ] } },
    { id: 'w-online', kind: 'decision', who: 'TMS', title: 'Virtual or Hybrid class?', lines: [], no: {
      title: 'Physical: the venue, no Meet link', lines: [
        'The email says the TMS\'s virtual link is only for the trainer to facilitate; the class is physical',
      ] } },
    { id: 'w-learner', kind: 'step', who: 'Learner', title: 'Send the Welcome to TMS email', lines: [
      'One email per class, 3 days in advance, learners in Bcc: how to sign in, courseware and attendance',
      'Virtual and Hybrid: the class\'s Google Meet link; Hybrid also the venue',
      'Encourages learners to install the TIA TMS app (App Store and Google Play)',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'w-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Welcome to TMS email', lines: [
      'One email per assigned trainer: take your own SWDA e-attendance as Trainer every session and use Trainer Check In on the attendance QR',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'w-sent', kind: 'decision', who: 'TMS', title: 'Every email sent?', lines: [], no: JOB_FAILED },
  ] },
  { id: 'class', title: 'During the class', hint: 'Every session', nodes: [
    { id: 'w-class', kind: 'check', who: 'Trainer', title: 'Class runs', lines: [
      'E-attendance every session; the trainer grades each learner Competent or Not Yet Competent',
    ] },
  ] },
  { id: 'trainer-after', title: 'Last day of the class: to the trainer', hint: 'Daily jobs, 6:30 PM and 7 PM', nodes: [
    { id: 'e-feedback', kind: 'decision', who: 'TMS', title: 'Course Feedback received?', lines: [], no: {
      title: 'No class evaluation email', lines: ['Only classes that ended today are emailed: feedback that arrives after the 6:30 PM run is not sent'] } },
    { id: 'e-eval', kind: 'step', who: 'Trainer', title: 'Send the Class Evaluation', lines: [
      '6:30 PM, classes that ended today: the learners\' Course Feedback, anonymised as Learner 1, Learner 2 …',
      'To the class trainer(s), Cc the CC Recipients of the job in Scheduler (blank = the Feedback Email CC)',
      'A class with no trainer goes To the Cc list, flagged in the subject; each response is also posted to the storefront as a review',
    ] },
    { id: 'e-asr', kind: 'decision', who: 'TMS', title: 'Signed Assessment Summary Record?', lines: [], no: {
      title: 'No ASR email for the class', lines: ['Only classes with at least one signed record are emailed'] } },
    { id: 'e-asr-mail', kind: 'step', who: 'Trainer', title: 'Send the Assessment Summary Records', lines: [
      '7 PM, classes whose last day is today: one PDF of every learner\'s signed record (COMPETENT ticked)',
      'Saved in the class\'s Assessment Summary Records folder on Google Drive',
      'To the assessor (the class trainers and whoever signed the Assessor block), Cc the CC Recipients of the job in Scheduler (blank = the company mailbox)',
    ] },
    { id: 'e-sent', kind: 'decision', who: 'TMS', title: 'Every email sent?', lines: [], no: AFTER_CLASS_JOB_FAILED },
  ] },
  { id: 'certificate', title: 'After the class: to the learner', hint: 'Daily job, 6:30 PM', nodes: [
    { id: 'z-check', kind: 'decision', who: 'TMS', title: 'Competent and attendance minimum met?', lines: [], no: {
      title: 'No certificate yet', lines: [
        'Only learners the trainer marked Competent who also met the attendance minimum (Admin settings, default 60%)',
        'Classes ended in the last 30 days are checked, so a learner graded Competent later is still covered',
      ] } },
    { id: 'z-cert', kind: 'store', who: 'TMS', title: 'Create the Certificate of Achievement', lines: [
      'Printed with the learner\'s registered name (SSG enrolment name, else the TMS name)',
    ] },
    { id: 'z-mail', kind: 'end', who: 'Learner', title: 'Send the Congratulations and Certificate email', lines: [
      'At 6:30 PM, one email per learner with their own certificate: To the learner\'s registered email, Cc the template\'s Cc list and the Operations team',
    ] },
  ] },
];

const TrainingDeliveryFlowChart: React.FC<{
  phases?: FlowPhase[]; lead?: React.ReactNode; trail?: React.ReactNode;
  /** Opens another workflow from a box that stands for one (FlowNode.opens); without it the box only stops the animation. */
  onOpenWorkflow?: (id: string) => void;
}> = ({ phases = PHASES, lead, trail, onOpenWorkflow }) => {
  const ALL = useMemo(() => phases.flatMap((p) => p.nodes), [phases]);
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (ALL.length + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, ALL.length]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
        {trail && <div className="ml-auto flex flex-wrap items-center gap-2">{trail}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">Trainer</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">Learner</span>
          <span className="rounded-full bg-success-bg px-2 py-0.5 text-success">TMS / Google Drive</span>
          <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">Admin / Developer</span>
          {phases.some((p) => p.nodes.some((n) => n.kind === 'decision')) && <>
            <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface">◆ Checkpoint</span>
            <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">⚠ Escalation</span>
          </>}
        </div>
      </div>

      <div className="card overflow-x-auto p-4 md:p-6">
        {phases.map((phase, pi) => {
          const first = ALL.indexOf(phase.nodes[0]);
          const phaseOn = active >= first && active < first + phase.nodes.length;
          return (
            <React.Fragment key={phase.id}>
              {pi > 0 && <Connector lit={active >= first} label={phases[pi - 1].nodes[phases[pi - 1].nodes.length - 1].kind === 'decision' ? 'Yes' : undefined} />}
              <section className={`mx-auto max-w-2xl rounded-2xl border-2 p-3 transition-colors duration-500 ${phaseOn ? 'border-primary' : 'border-default'}`} aria-label={phase.title}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h5 className={`text-sm font-bold ${phaseOn ? 'text-primary' : 'text-on-surface'}`}>{pi + 1}. {phase.title}</h5>
                  <span className="text-[11px] text-muted">{phase.hint}</span>
                </div>
                {phase.nodes.map((node, i) => {
                  const at = first + i;
                  const state = at === active ? 'active' : at < active ? 'done' : 'idle';
                  return (
                    <React.Fragment key={node.id}>
                      {i > 0 && <Connector lit={state !== 'idle'} label={phase.nodes[i - 1].kind === 'decision' ? 'Yes' : undefined} />}
                      <button type="button" onClick={() => { setActive(at); setPlaying(false); if (node.opens) onOpenWorkflow?.(node.opens.id); }} aria-label={node.title}
                        aria-current={state === 'active' ? 'step' : undefined} className="block w-full text-left focus:outline-none">
                        {node.kind === 'decision' ? <DecisionNode node={node} state={state} /> : <div className={`border-2 bg-surface px-4 py-3 transition-all duration-500 ${node.kind === 'start' || node.kind === 'end' ? 'rounded-3xl' : 'rounded-xl'} ${
                          state === 'active' ? 'td-flow-live border-primary' : state === 'done' ? 'border-success' : 'border-default'}`}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-on-surface">
                              {state === 'done' ? <span className="mr-1 text-success">✓</span> : KIND_ICON[node.kind] && <span className="mr-1" aria-hidden="true">{KIND_ICON[node.kind]}</span>}
                              {node.title}
                            </p>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${WHO_CHIP[node.who]}`}>{node.who}</span>
                          </div>
                          <ul className="mt-1 space-y-0.5 text-xs text-on-surface-secondary">{node.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                          {node.opens && onOpenWorkflow && <span className="mt-1 block text-xs font-semibold text-primary">{node.opens.label} →</span>}
                        </div>}
                      </button>
                    </React.Fragment>
                  );
                })}
              </section>
            </React.Fragment>
          );
        })}
      </div>

      <style jsx global>{`
        .td-flow-line { background: rgb(var(--c-border-strong)); }
        .td-flow-dash {
          background: repeating-linear-gradient(to bottom, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: tdFlowDash 0.6s linear infinite;
        }
        .td-flow-packet { top: 0; animation: tdFlowPacket 1.1s ease-in infinite; }
        .td-flow-live { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); animation: tdFlowPulse 1.6s ease-in-out infinite; }
        @keyframes tdFlowDash { to { background-position: 0 20px; } }
        @keyframes tdFlowPacket { 0% { top: 0; opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% - 0.6rem); opacity: 0.2; } }
        @keyframes tdFlowPulse { 0%, 100% { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); } 50% { box-shadow: 0 0 0 8px rgb(var(--c-primary) / 0.08); } }
        .td-diamond { position: relative; width: 15rem; height: 7.5rem; display: flex; align-items: center; justify-content: center; }
        .td-diamond::before { content: ''; position: absolute; inset: 0; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning)); }
        .td-diamond::after { content: ''; position: absolute; inset: 3px 6px; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-surface)); }
        .td-diamond-done::before { background: rgb(var(--c-success)); }
        .td-diamond-active::before { background: rgb(var(--c-primary)); }
        .td-diamond-active { filter: drop-shadow(0 0 6px rgb(var(--c-primary) / 0.35)); }
        .td-diamond-text { position: relative; z-index: 1; max-width: 9.5rem; text-align: center; line-height: 1.2; }
        @media (prefers-reduced-motion: reduce) { .td-flow-dash, .td-flow-packet, .td-flow-live { animation: none; } }
      `}</style>
    </div>
  );
};

export default TrainingDeliveryFlowChart;
