import React, { useEffect, useMemo, useState } from 'react';

/**
 * SOP → Training → Delivery and Assessment Agentic Flow: one animated flow chart, from the trainer's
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
  /**
   * Decision only: two routes in place of a No branch. The first carries on down the flow column, the
   * second runs in the right-hand column; both join again before the next box.
   */
  routes?: [FlowRoute, FlowRoute];
}
interface FlowRoute { label: string; node: FlowNode }
export interface FlowPhase { id: string; title: string; hint: string; nodes: FlowNode[] }

/** Delivery and Assessment Agentic Flow, Certificate Subflow: a failed job is escalated, Cc the Operations team (user rule, 2026-12-17; SOP_STOPPED_TEAM_CC). */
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
    { id: 's-start', kind: 'start', who: 'TMS', title: 'Called by Delivery and Assessment Agentic Flow', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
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
      'After your course: sign in to the TMS for the latest materials, consult the trainer for help, write in for a free refresher course',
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

/**
 * Layout, as on the Direct Application chart (user request, 2026-12-17): three columns from md up, the
 * flow on the left, an arrow, and the No card or the second route on the right. The flow column's centre
 * is the spine: every connector, diamond corner and route line sits on it, so nothing floats.
 */
const GRID = 'grid gap-x-3 gap-y-2 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]';

/** A vertical line in one column: dotted at rest, running dashes once the flow has reached it. */
const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => (
  <div className="relative mx-auto h-8 w-0.5" aria-hidden={label ? undefined : true}>
    <span className={`absolute inset-0 rounded ${lit ? 'td-flow-dash' : 'td-flow-line'}`} />
    {lit && <span className="td-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
    {label && <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold uppercase text-success">{label}</span>}
  </div>
);

type NodeState = 'active' | 'done' | 'idle';

const Diamond: React.FC<{ node: FlowNode; state: NodeState }> = ({ node, state }) => (
  <div className={`td-diamond ${state === 'active' ? 'td-diamond-active' : state === 'done' ? 'td-diamond-done' : ''}`}>
    <span className={`td-diamond-text font-bold text-on-surface ${node.title.length > 34 ? 'text-xs' : 'text-sm'}`}>
      {state === 'done' && <span className="mr-0.5 text-success">✓</span>}{node.title}
    </span>
  </div>
);

/**
 * A box. One that stands for another workflow (opens: a subflow it calls, or the flow that calls it) is drawn
 * as a flowchart "predefined process": double bars on both sides and a Subflow tag (user request, 2026-12-17:
 * Lesson Delivery calls the Certificate Subflow).
 */
const NodeBox: React.FC<{ node: FlowNode; state: NodeState; showOpen: boolean }> = ({ node, state, showOpen }) => (
  <div className={`relative z-[1] w-full max-w-md border-2 bg-surface py-3 text-left transition-all duration-500 rounded-xl ${node.opens ? 'td-subflow px-6' : 'px-4'} ${
    state === 'active' ? 'td-flow-live border-primary' : state === 'done' ? 'border-success' : 'border-default'}`}>
    <div className="flex items-start justify-between gap-2">
      <p className="text-sm font-bold text-on-surface">
        {state === 'done' ? <span className="mr-1 text-success">✓</span> : KIND_ICON[node.kind] && <span className="mr-1" aria-hidden="true">{KIND_ICON[node.kind]}</span>}
        {node.title}
      </p>
      <span className="flex shrink-0 gap-1">
        {node.opens && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">⇄ Subflow</span>}
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${WHO_CHIP[node.who]}`}>{node.who}</span>
      </span>
    </div>
    <ul className="mt-1 space-y-0.5 text-xs text-on-surface-secondary">{node.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
    {node.opens && showOpen && <span className="mt-1 block text-xs font-semibold text-primary">{node.opens.label} →</span>}
  </div>
);

/** The No card in the right-hand column: red when staff are alerted (escalation). */
const BranchCard: React.FC<{ branch: FlowBranch; code?: string }> = ({ branch, code }) => (
  <div className={`rounded-xl px-3 py-2 ${branch.escalate ? 'border-l-4 border-danger bg-danger-bg' : 'border border-default bg-surface-elevated'}`}>
    <div className="flex items-start justify-between gap-2">
      <p className={`text-xs font-bold ${branch.escalate ? 'text-danger' : 'text-on-surface'}`}>
        {code && <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{code}</span>}No → {branch.title}
      </p>
      {branch.escalate && <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[10px] font-semibold text-danger">⚠ Escalation</span>}
    </div>
    <ul className="mt-1 space-y-0.5 text-xs text-on-surface-secondary">{branch.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
  </div>
);

/**
 * Agentic Workflows → Admin → Class Info Agentic Flow (formerly Class Processes; user requests 2026-12-16/17):
 * the scheduled emails of a Confirmed funded class, with a diamond for every check the code makes and an
 * escalation where staff are alerted. Rules: lib/email/fundedClassEmailRule.ts, lib/email/fundedClassEmails.ts,
 * lib/trainers/trainerGapReminderRule.ts, lib/class/emptyClassRule.ts, lib/services/certificateDelivery.ts,
 * pages/api/external/auto-send-class-evaluation.ts and auto-send-asr-to-assessor.ts. Change it with the process.
 */
const JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'The failed email is retried on the next daily run; nobody gets it twice',
  'While the workflow status check (sop_flow_status_check) is on, the admin is emailed once a day (Workflow Stopped Alert)',
] };
const STOPPED_ALERT = 'While the workflow status check (sop_flow_status_check) is on, the admin is emailed once a day (Workflow Stopped Alert)';
/** Class evaluation and ASR emails: the jobs pick up only classes whose last day is today, so a failed class is not emailed again. */
const EVALUATION_NOT_SENT: FlowBranch = { escalate: true, title: 'Class Evaluation not sent: the workflow shows Stopped', lines: [
  'The job\'s run fails with the class and the error in its log (Scheduler)',
  'Only classes that ended today are emailed, so it is not sent again on a later day',
  STOPPED_ALERT,
] };
const ASR_EMAIL_NOT_SENT: FlowBranch = { escalate: true, title: 'ASR email not sent: the workflow shows Stopped', lines: [
  'The error is saved on the class\'s Assessment Summary Records and the job\'s run fails',
  'Only classes whose last day is today are emailed, so it is not sent again on a later day; the combined ASR PDF can still be downloaded from the TMS',
  STOPPED_ALERT,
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
    { id: 'w-online', kind: 'decision', who: 'TMS', title: 'Virtual or Hybrid class?', lines: [], routes: [
      { label: 'Yes', node: { id: 'w-virtual', kind: 'step', who: 'Learner', title: 'Virtual or Hybrid: the Google Meet link', lines: [
        'The email shows the class\'s Google Meet link',
        'Hybrid also shows the venue',
      ] } },
      { label: 'No', node: { id: 'w-physical', kind: 'step', who: 'Learner', title: 'Physical: the venue, no Meet link', lines: [
        'The email shows the venue and never the Meet link',
        'It says the TMS\'s virtual link is only for the trainer to facilitate the class',
      ] } },
    ] },
    { id: 'w-learner', kind: 'step', who: 'Learner', title: 'Send the Welcome to TMS email', lines: [
      'One email per class, 3 days in advance, learners in Bcc: how to sign in, courseware and attendance',
      'Encourages learners to install the TIA TMS app (App Store and Google Play)',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'w-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Welcome to TMS email', lines: [
      'One email per assigned trainer, with the class routine drawn as a step-by-step flow:',
      'Every session: take your own SWDA e-attendance as Trainer, check in as Trainer on the TMS, learners check in and sign on their phones, check every learner has both attendances',
      'Before the assessment: Course Feedback and TRAQOM (both mandatory), then the assessment briefing',
      'Grading: every assessment submitted, CF, TRAQOM and the ASR signed by the learner, the trainer countersigns, signs the grading and marks Competent',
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
    { id: 'e-eval-sent', kind: 'decision', who: 'TMS', title: 'Class Evaluation sent?', lines: [], no: EVALUATION_NOT_SENT },
    { id: 'e-asr', kind: 'decision', who: 'TMS', title: 'Signed Assessment Summary Record?', lines: [], no: {
      title: 'No ASR email for the class', lines: ['Only classes with at least one signed record are emailed'] } },
    { id: 'e-asr-mail', kind: 'step', who: 'Trainer', title: 'Send the Assessment Summary Records', lines: [
      '7 PM, classes whose last day is today: one PDF of every learner\'s signed record (COMPETENT ticked)',
      'Saved in the class\'s Assessment Summary Records folder on Google Drive',
      'To the assessor (the class trainers and whoever signed the Assessor block), Cc the CC Recipients of the job in Scheduler (blank = the company mailbox)',
    ] },
    { id: 'e-asr-sent', kind: 'decision', who: 'TMS', title: 'ASR email sent?', lines: [], no: ASR_EMAIL_NOT_SENT },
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
      'After your course: sign in to the TMS for the latest materials, consult the trainer for help, write in for a free refresher course',
    ] },
  ] },
];

const TrainingDeliveryFlowChart: React.FC<{
  phases?: FlowPhase[]; lead?: React.ReactNode; trail?: React.ReactNode;
  /** Opens another workflow from a box that stands for one (FlowNode.opens); without it the box only stops the animation. */
  onOpenWorkflow?: (id: string) => void;
}> = ({ phases = PHASES, lead, trail, onOpenWorkflow }) => {
  /** Every box in animation order: a decision's two routes follow the decision. */
  const phaseNodes = useMemo(
    () => phases.map((p) => p.nodes.flatMap((n) => (n.routes ? [n, n.routes[0].node, n.routes[1].node] : [n]))),
    [phases],
  );
  const ALL = useMemo(() => phaseNodes.flat(), [phaseNodes]);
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

  const indexOf = (n: FlowNode) => ALL.indexOf(n);
  const stateOf = (n: FlowNode): NodeState => (indexOf(n) === active ? 'active' : indexOf(n) < active ? 'done' : 'idle');
  const reached = (n: FlowNode) => indexOf(n) <= active;
  const pick = (n: FlowNode) => { setActive(indexOf(n)); setPlaying(false); if (n.opens) onOpenWorkflow?.(n.opens.id); };
  const hasBranches = phases.some((p) => p.nodes.some((n) => n.no || n.routes));
  /** Escalation checkpoints numbered E1, E2 … down the chart, as on the Direct Application chart. */
  const escalationCode = useMemo(() => {
    const codes = new Map<FlowNode, string>();
    ALL.forEach((n) => { if (n.no?.escalate) codes.set(n, `E${codes.size + 1}`); });
    return codes;
  }, [ALL]);
  /** The label under a box: a decision's Yes, or nothing. */
  const downLabel = (prev: FlowNode | undefined) => (prev?.kind === 'decision' && !prev.routes ? 'Yes' : undefined);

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
        {hasBranches && (
          <div className={`mb-3 hidden px-[14px] md:grid ${GRID}`}>
            <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Flow</p>
            <span />
            <p className="text-xs font-bold uppercase tracking-wider text-danger">
              If not: what happens instead{escalationCode.size ? ` (${escalationCode.size} escalation points)` : ''}
            </p>
          </div>
        )}
        {phases.map((phase, pi) => {
          const list = phaseNodes[pi];
          const first = indexOf(list[0]);
          const phaseOn = active >= first && active < first + list.length;
          const prevPhase = phases[pi - 1];
          return (
            <React.Fragment key={phase.id}>
              {pi > 0 && (
                <div className={`px-[14px] ${GRID}`}>
                  <Connector lit={active >= first} label={downLabel(prevPhase.nodes[prevPhase.nodes.length - 1])} />
                </div>
              )}
              <section className={`rounded-2xl border-2 p-3 transition-colors duration-500 ${phaseOn ? 'border-primary' : 'border-default'}`} aria-label={phase.title}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h5 className={`text-sm font-bold ${phaseOn ? 'text-primary' : 'text-on-surface'}`}>{pi + 1}. {phase.title}</h5>
                  <span className="text-[11px] text-muted">{phase.hint}</span>
                </div>
                {phase.nodes.map((node, i) => {
                  const state = stateOf(node);
                  const prev = phase.nodes[i - 1];
                  const split = prev?.routes;
                  return (
                    <React.Fragment key={node.id}>
                      {/* The line into this box. After a split it also brings the right-hand route back to the spine. */}
                      {i > 0 && (
                        <div className={`relative ${GRID}`}>
                          <Connector lit={state !== 'idle'} label={downLabel(prev)} />
                          {split && <>
                            <span aria-hidden="true" className={`td-join-down absolute hidden md:block ${state !== 'idle' ? 'td-flow-dash' : 'td-flow-line'}`} />
                            <span aria-hidden="true" className={`td-join-across absolute hidden md:block ${state !== 'idle' ? 'td-flow-dash-x' : 'td-flow-line-x'}`} />
                          </>}
                        </div>
                      )}

                      <div className={`relative items-center ${GRID}`}>
                        <button type="button" onClick={() => pick(node)} aria-label={node.title} aria-current={state === 'active' ? 'step' : undefined}
                          className="relative flex w-full items-center justify-center self-stretch focus:outline-none">
                          {node.kind === 'decision' && <span aria-hidden="true" className={`td-flow-spine absolute ${state !== 'idle' ? 'td-flow-dash' : 'td-flow-line'}`} />}
                          {node.no && <span aria-hidden="true" className={`td-branch-stem absolute hidden md:block ${node.no.escalate ? 'bg-danger' : 'td-flow-line-x'}`} />}
                          {(node.no || node.routes) && (
                            <span aria-hidden="true" className={`td-branch-label absolute hidden text-[10px] font-bold uppercase md:block ${node.no?.escalate ? 'text-danger' : 'text-success'}`}>
                              {node.routes ? node.routes[1].label : 'No'}
                            </span>
                          )}
                          {node.kind === 'decision' ? <Diamond node={node} state={state} /> : <NodeBox node={node} state={state} showOpen={!!onOpenWorkflow} />}
                        </button>
                        {node.no ? (
                          <>
                            <div className="hidden items-center md:flex" aria-hidden="true">
                              <span className={`h-0.5 flex-1 ${node.no.escalate ? 'bg-danger' : 'td-flow-line-x'}`} />
                              <span className={`text-xs font-bold ${node.no.escalate ? 'text-danger' : 'text-on-surface-secondary'}`}>▶</span>
                            </div>
                            <BranchCard branch={node.no} code={escalationCode.get(node)} />
                          </>
                        ) : node.routes ? (
                          /* The second route leaves the diamond's right corner and turns down into the right-hand column. */
                          <>
                            <span aria-hidden="true" className={`td-split-across absolute hidden md:block ${reached(node.routes[1].node) ? 'td-flow-dash-x' : 'td-flow-line-x'}`} />
                            <span aria-hidden="true" className={`td-split-down absolute hidden md:block ${reached(node.routes[1].node) ? 'td-flow-dash' : 'td-flow-line'}`} />
                          </>
                        ) : null}
                      </div>

                      {node.routes && (() => {
                        const [left, right] = node.routes;
                        return (
                          <>
                            <div className={GRID}>
                              <Connector lit={reached(left.node)} label={left.label} />
                              <span className="hidden md:block" />
                              <div className="hidden md:block"><Connector lit={reached(right.node)} /></div>
                            </div>
                            <div className={`items-stretch ${GRID}`}>
                              {[left, right].map((r, ri) => (
                                <React.Fragment key={r.node.id}>
                                  {ri === 1 && <span className="hidden md:block" />}
                                  <button type="button" onClick={() => pick(r.node)} aria-label={r.node.title} aria-current={stateOf(r.node) === 'active' ? 'step' : undefined}
                                    className="relative flex w-full items-center justify-center focus:outline-none">
                                    {/* Keeps the line unbroken past the shorter of the two route boxes. */}
                                    <span aria-hidden="true" className={`td-flow-spine absolute hidden md:block ${reached(r.node) ? 'td-flow-dash' : 'td-flow-line'}`} />
                                    <NodeBox node={r.node} state={stateOf(r.node)} showOpen={!!onOpenWorkflow} />
                                  </button>
                                </React.Fragment>
                              ))}
                            </div>
                          </>
                        );
                      })()}
                    </React.Fragment>
                  );
                })}
              </section>
            </React.Fragment>
          );
        })}
      </div>

      <style jsx global>{`
        /* Resting lines are dotted; the live ones run (as on the other SOP charts). */
        .td-flow-line { background: repeating-linear-gradient(to bottom, rgb(var(--c-border-strong)) 0 6px, transparent 6px 10px); }
        .td-flow-line-x { background: repeating-linear-gradient(to right, rgb(var(--c-border-strong)) 0 6px, transparent 6px 10px); }
        .td-flow-dash {
          background: repeating-linear-gradient(to bottom, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: tdFlowDash 0.6s linear infinite;
        }
        .td-flow-dash-x {
          background: repeating-linear-gradient(to right, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 20px 100%; animation: tdFlowDashX 0.6s linear infinite;
        }
        .td-flow-packet { top: 0; animation: tdFlowPacket 1.1s ease-in infinite; }
        .td-flow-live { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); animation: tdFlowPulse 1.6s ease-in-out infinite; }
        @keyframes tdFlowDash { to { background-position: 0 20px; } }
        @keyframes tdFlowDashX { to { background-position: 20px 0; } }
        @keyframes tdFlowPacket { 0% { top: 0; opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% - 0.6rem); opacity: 0.2; } }
        @keyframes tdFlowPulse { 0%, 100% { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); } 50% { box-shadow: 0 0 0 8px rgb(var(--c-primary) / 0.08); } }
        /* Runs the full height of a row behind the diamond or box, on the column's centre. */
        .td-flow-spine { top: 0; bottom: 0; left: 50%; width: 2px; margin-left: -1px; }
        /* No line: from the diamond's right corner (diamond 15rem wide) across the rest of the column and the gap. */
        .td-branch-stem { top: 50%; height: 2px; margin-top: -1px; left: calc(50% + 7.5rem - 3px); right: -0.75rem; }
        .td-branch-label { top: calc(50% - 1.2rem); left: calc(50% + 7.5rem + 0.5rem); line-height: 1; }
        /* Split and join lines, measured on the row: column width C = (100% - 3rem - 2 × 0.75rem) / 2, so the
           flow column's centre is C / 2 from the left and the right-hand column's centre C / 2 from the right. */
        .td-split-across { top: 50%; height: 2px; margin-top: -1px; left: calc((100% - 4.5rem) / 4 + 7.5rem - 3px); right: calc((100% - 4.5rem) / 4 - 1px); }
        .td-split-down { top: 50%; bottom: 0; width: 2px; right: calc((100% - 4.5rem) / 4 - 1px); }
        .td-join-down { top: 0; height: 50%; width: 2px; right: calc((100% - 4.5rem) / 4 - 1px); }
        .td-join-across { top: 50%; height: 2px; margin-top: -1px; left: calc((100% - 4.5rem) / 4); right: calc((100% - 4.5rem) / 4 - 1px); }
        /* Predefined process: a second bar inside each side of a box that calls (or is called by) another workflow. */
        .td-subflow::before, .td-subflow::after { content: ''; position: absolute; top: 0; bottom: 0; width: 2px; background: currentColor; opacity: 0.35; }
        .td-subflow::before { left: 10px; }
        .td-subflow::after { right: 10px; }
        .td-diamond { position: relative; z-index: 1; width: 15rem; height: 7.5rem; display: flex; align-items: center; justify-content: center; }
        .td-diamond::before { content: ''; position: absolute; inset: 0; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning)); }
        .td-diamond::after { content: ''; position: absolute; inset: 3px 6px; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-surface)); }
        .td-diamond-done::before { background: rgb(var(--c-success)); }
        .td-diamond-active::before { background: rgb(var(--c-primary)); }
        .td-diamond-active { filter: drop-shadow(0 0 6px rgb(var(--c-primary) / 0.35)); }
        .td-diamond-text { position: relative; z-index: 1; max-width: 9rem; text-align: center; line-height: 1.2; }
        @media (prefers-reduced-motion: reduce) { .td-flow-dash, .td-flow-dash-x, .td-flow-packet, .td-flow-live { animation: none; } }
      `}</style>
    </div>
  );
};

export default TrainingDeliveryFlowChart;
