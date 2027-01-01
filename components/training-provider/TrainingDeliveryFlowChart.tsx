import React, { useEffect, useMemo, useState } from 'react';

/**
 * SOP → Training → Delivery and Assessment Agentic Flow: one animated flow chart, from the trainer's
 * class assignment to the assessment records (user request, 2026-12-16; it replaces the two
 * step lists "Lesson Delivery Workflow" and "Assessment Workflow"). Since 2026-12-17 it follows the
 * trainer's class routine: both attendances every session, quiz per topic, CF and TRAQOM, the
 * assessment, ASR, the roster ticks before Competent. Change it with the process.
 */
export type Who = 'Trainer' | 'Learner' | 'Developer' | 'Admin' | 'TMS' | 'Google Drive'
  | 'Finance' | 'Payroll' | 'Company' | 'QuickBooks' | 'SSG TPGateway' | 'Website' | 'Reach';
/** The No branch of a decision diamond: what happens instead, and whether staff are alerted (escalate). */
export interface FlowBranch { title: string; lines: string[]; escalate?: boolean }
export interface FlowNode {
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
export interface FlowRoute { label: string; node: FlowNode }
export interface FlowPhase { id: string; title: string; hint: string; nodes: FlowNode[] }

/** Delivery and Assessment Agentic Flow, Certificate Subflow: a failed job is escalated, Cc the Operations team (user rule, 2026-12-17; SOP_STOPPED_TEAM_CC). */
export const DELIVERY_JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'Workflow Stopped Alert to the admin, Cc the Operations team (Company Setting → Teams), once a day for the same cause',
  'Sent while the workflow status check (sop_flow_status_check) is on in Scheduler',
  'The job runs again on its next slot',
] };

const STOPPED_ALERT = 'While the workflow status check (sop_flow_status_check) is on: Workflow Stopped Alert to the admin, Cc the Operations team, once a day';
/** Delivery and Assessment, last day: class evaluation feedback not emailed yet is tried again, and so is an ASR whose record could not be made (summaryRecordTemplateRule.ts). */
const EVALUATION_NOT_SENT: FlowBranch = { escalate: true, title: 'Class Evaluation not sent: the workflow shows Stopped', lines: [
  'The job\'s run fails with the class and the error in its log (Scheduler)',
  'Feedback not emailed yet goes with the next 7:30 PM run, up to 14 days after the class ended',
  STOPPED_ALERT,
] };
const ASR_EMAIL_NOT_SENT: FlowBranch = { escalate: true, title: 'ASR email not sent: the workflow shows Stopped', lines: [
  'The Execution tab shows the class as Failed, on the step that has the issue, with the reason',
  'A class whose records could not be made is tried again every evening for 14 days and emailed once they are made; staff are emailed the list each day until then',
  'When only the email failed, the records are already on Google Drive and in the TMS; the email is not sent again by itself',
  STOPPED_ALERT,
] };

/** User request, 2026-12-30: "make sure all the ASR are generated in the future"; "flag any error in the execution". */
const ASR_TEMPLATE_NOT_USABLE: FlowBranch = { escalate: true, title: 'Staff are emailed the courses to fix', lines: [
  'Checked every evening at 7 PM for each class running or starting in the next 14 days',
  'Not usable: no template link, a link that does not open, or a document with no Candidate / Assessor sign-off table',
  'To the CC Recipients of the ASR job in Scheduler (none set = the company mailbox), Cc the Operations team, each course at most once a day until it is fixed',
  'The job\'s run on the Execution tab shows the template check as Failed, with each course and its classes',
] };
const ASR_NOT_MADE: FlowBranch = { escalate: true, title: 'The class is flagged Failed on the Execution tab', lines: [
  'With the learners whose record is missing and the reason; the signatures are kept',
  'The 7 PM job makes every missing record of the last 90 days again; staff can also press Generate PDFs on the class page',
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
    { id: 'a-asr-template', kind: 'decision', who: 'TMS', title: 'Course\'s ASR template works?', lines: [], no: ASR_TEMPLATE_NOT_USABLE },
  ] },
  // Every session, the assessment session included (user request, 2026-12-17).
  { id: 'delivery', title: 'Lesson delivery: every session', hint: 'Morning and afternoon, every day', nodes: [
    // User request, 2026-12-30: every class is recorded, Physical too, and the recording kept in the class folder.
    { id: 'd-recording', kind: 'step', who: 'TMS', title: 'Google Meet records the class by itself', lines: [
      'Every hour the TMS turns auto-recording on for the Meet room of each class that is on now or starts within 2 weeks: Physical, Virtual and Hybrid',
      'It also opens the room, so anyone with the link joins without asking to be let in',
      'The recording starts by itself when the trainer or a co-host joins the class\'s Google Meet with their co-host account; nobody presses Record. A class whose Meet they do not open has no recording',
      'A meeting already running when auto-recording is turned on may not start by itself: the trainer presses Record once',
    ] },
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
      escalate: true, title: 'Follow-up email to the trainer at 11 AM', lines: [
        'Every day at 11 AM (job attendance_tally_followup, tenant opt-in) the TMS first copies the SSG e-attendance, then compares, for each session that has started: SSG enrolment, SSG e-attendance and manual attendance',
        'When they do not tally, the class trainer is emailed the three figures, Cc the Operations team (Company Setting → Teams); a class with no trainer goes To the Operations team',
        'The trainer asks each learner who has not taken the SSG e-attendance or checked in; a learner not on the SSG enrolment goes to the Operations team',
      ] } },
    { id: 'd-sync', kind: 'decision', who: 'TMS', title: 'SSG e-attendance copied to the TMS?', lines: [
    ], no: { ...DELIVERY_JOB_FAILED, lines: [
      'Every hour during the class, and at 6 PM, the TMS copies each session\'s SSG e-attendance and ticks the learner present',
      ...DELIVERY_JOB_FAILED.lines,
    ] } },
    { id: 'd-merge', kind: 'step', who: 'TMS', title: 'Duplicate accounts are merged', lines: [
      'A check-in with a different email can create a second account for one learner',
      'The trainer merges them on the grading roster: Merge, or Auto Merge, which merges only the pairs the trainer confirms',
      'The hourly job (auto_merge_duplicate_learners) merges the rest only where the tenant has switched it on (off on Tertiary)',
    ] },
    { id: 'd-quiz', kind: 'step', who: 'Trainer', title: 'End of each topic: the trainer asks learners to do the quiz', lines: [
      'The trainer shows the topic quiz\'s QR code from the class page; learners answer on their phones',
      'Each learner\'s score is recorded for this class (class page → Quiz Results)',
      'Completed subtopics are marked in the learning unit tracker, so a multi-day course resumes from the right place',
    ] },
    { id: 'd-leaderboard', kind: 'step', who: 'Trainer', title: 'Show the leaderboard', lines: [
      'The trainer shows the class the quiz leaderboard full screen: Quiz Results → Leaderboard',
      'Highest total of best scores first, then more quizzes taken',
    ] },
  ] },
  { id: 'assessment', title: 'Assessment', hint: 'The assessment session', nodes: [
    { id: 'a-attendance', kind: 'step', who: 'Trainer', title: 'Take both attendances for the assessment', lines: [
      'SSG e-attendance and manual attendance, as in every session; the trainer checks in and signs too',
    ] },
    { id: 'a-feedback', kind: 'step', who: 'Learner', title: 'Course Feedback and TRAQOM', opens: { id: 'course-feedback', label: 'Open the Course Feedback Agentic Flow' }, lines: [
      'Before the assessment the trainer asks every learner to do the Course Feedback (CF) and the TRAQOM survey (TQ)',
      'Each Course Feedback goes to the website as a course review at once; 3 stars and above is published',
    ] },
    { id: 'a-brief', kind: 'check', who: 'Trainer', title: 'Brief the learners on the assessment', lines: [
      'The assessment paper is a PDF, Word (DOCX), ODT, Mac Pages file or a Google Doc',
      'Other files (JPG, MP3, MP4 …) can be uploaded as evidence, but the TMS ignores them: they are not signed and not counted',
    ] },
    { id: 'a-conduct', kind: 'step', who: 'Learner', title: 'Do and submit the assessment', lines: [
      'Learners submit the Written Assessment (WA) and the Practical Performance (PP) on the TMS',
      'The files are saved in the learner\'s folder of the class on Google Drive',
    ] },
    { id: 'a-merge', kind: 'step', who: 'TMS', title: 'Duplicate accounts are checked and merged', lines: [
      'After the assessment is submitted: some learners sign in with a different account to do the assessment, not their first TMS account',
      'The trainer merges the accounts of the same person on the grading roster (Merge, or Auto Merge with the trainer confirming each pair), so the submissions, Course Feedback and ASR show on one row',
      'The hourly merge job (auto_merge_duplicate_learners) does it by itself only where the tenant has switched it on (off on Tertiary)',
    ] },
    // Who signs, and the last-day check, are their own subflow (user request, 2027-01-01).
    { id: 'a-asr', kind: 'step', who: 'Learner', title: 'ASR Signing Subflow: learner and assessor sign, checked before the class ends', opens: { id: 'asr-signing', label: 'Open the ASR Signing Subflow' }, lines: [
      'After submitting, each learner signs the Assessment Summary Record (ASR) and the trainer signs as assessor',
      'On the last day, before the class ends, the trainer is emailed the names of anyone who has not signed',
    ] },
    { id: 'a-asr-make', kind: 'step', who: 'TMS', title: 'Make the signed Assessment Summary Record', lines: [
      'After each signature the TMS puts the signatures on the course\'s template, ticks COMPETENT and saves the PDF in the class\'s Assessment Summary Records folder on Google Drive',
      'The Execution tab keeps one execution per class: learners signed, trainer signed, signature check, PDFs made, emailed to the trainer',
    ] },
    { id: 'a-asr-made', kind: 'decision', who: 'TMS', title: 'Every signed record made?', lines: [], no: ASR_NOT_MADE },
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
    ] },
    { id: 'a-signature', kind: 'decision', who: 'TMS', title: 'Manual attendance signed by learner and trainer?', lines: [], no: {
      title: 'Signature taken from the ASR, else the saved signature', lines: [
        'A present learner who forgot to sign: the TMS places their signature from the signed ASR on the attendance sheet; with no signed ASR, their saved signature from assessment grading',
        'A session the trainer forgot to sign: the trainer\'s ASR signature; with none, the class trainer\'s saved assessor signature',
        'A check-in signature is never replaced',
      ] } },
    { id: 'a-sheet', kind: 'store', who: 'Google Drive', title: 'Every ASR and attendance sheet saved in the class folder', lines: [
      'Each learner\'s signed ASR, the combined ASR PDF and the signed attendance sheets (per session and whole class) are kept in the class\'s Assessment Summary Records folder on Google Drive',
      'The attendance sheets are updated every hour; the trainer can also download them from E-Attendance',
      'The hourly run fails only when every class in it failed; a class that failed beside others that saved is only in the run\'s summary and is tried again next hour',
    ] },
    { id: 'a-jobs', kind: 'decision', who: 'TMS', title: 'Attendance sheets saved for any class?', lines: [], no: DELIVERY_JOB_FAILED },
  ] },
  // Moved here from the Class Info flow (user request, 2026-12-17): the last-day emails to the trainer.
  { id: 'trainer-after', title: 'Last day of the class: to the trainer', hint: 'Daily jobs, 7 PM and 7:30 PM', nodes: [
    { id: 'e-asr', kind: 'decision', who: 'TMS', title: 'Signed Assessment Summary Record?', lines: [], no: {
      title: 'No ASR email for the class', lines: ['Only classes with at least one signed record are emailed'] } },
    { id: 'e-asr-mail', kind: 'step', who: 'Trainer', title: 'Send the signed ASR and the signed attendance sheet', lines: [
      '7 PM, classes whose last day is today: two PDFs, every learner\'s signed ASR combined (COMPETENT ticked) and the whole-class signed attendance sheet',
      'Signed after that? The class is emailed at the next 7 PM run, for up to 14 days after the signature; a second email starts with "Updated:"',
      'The attendance sheets in the class\'s Assessment Summary Records folder on Google Drive are refreshed first',
      'To the assessor (the class trainers and whoever signed the Assessor block), Cc the Finance team and the Operations team (Company Setting → Teams) and the CC Recipients of the job in Scheduler (none set = the company mailbox)',
    ] },
    { id: 'e-asr-sent', kind: 'decision', who: 'TMS', title: 'ASR email sent?', lines: [], no: ASR_EMAIL_NOT_SENT },
    // The Class Evaluation is its own subflow (user request, 2026-12-18: "Replace this section with the class evaluation sub flow").
    { id: 'e-evaluation-subflow', kind: 'step', who: 'TMS', title: 'Class Evaluation Subflow: Course Feedback to the trainer, reviews to the website', opens: { id: 'class-evaluation', label: 'Open the Class Evaluation Subflow' }, lines: [
      '7:30 PM: the Course Feedback of each class that ended today, and any late feedback, anonymised, To the class trainer(s), Cc the CC Recipients of the job in Scheduler',
      'A course review that has not reached the website yet is sent in the same run',
      'If the email or a review fails: the workflow shows Stopped and the Workflow Stopped Alert goes to the admin, Cc the Operations team',
    ] },
  ] },
  // User request, 2026-12-30: "Save the recording after the recording ended" (lib/google-drive/classRecordings.ts).
  { id: 'recordings', title: 'Class recordings', hint: 'Every hour, every day of the class', nodes: [
    { id: 'r-ended', kind: 'decision', who: 'Google Drive', title: 'Finished recording on Google Drive?', lines: [], no: {
      title: 'Checked again every hour', lines: [
        'Google makes the file minutes to hours after the recording ends, in Meet Recordings of the company\'s Google account',
      ] } },
    { id: 'r-class', kind: 'decision', who: 'TMS', title: 'Class known?', lines: [], no: {
      title: 'Left in Meet Recordings, listed for staff', lines: [
        'The class comes from the calendar event Google attached the recording to, and the day it was recorded',
        'Not moved: no class or more than one fits, or a non-WSQ class',
        'Each one is named with its reason in the run on the Execution tab',
      ] } },
    { id: 'r-save', kind: 'store', who: 'Google Drive', title: 'Save the recording in the class folder', lines: [
      '<course> / Assessment Records / <class> / Class Recordings, beside the signed ASR and attendance sheets',
      'Moved, never copied or deleted: its link and the link on the calendar event stay the same',
      'Course folder open to anyone with the link: the Class Recordings folder is limited to the class\'s trainers and the staff groups first',
      'A recording a trainer takes out of the folder is put back within the hour',
    ] },
    { id: 'r-saved', kind: 'decision', who: 'TMS', title: 'Job finished without an error?', lines: [], no: DELIVERY_JOB_FAILED },
    // User request, 2026-12-30: "keep track of the step, flag the error in the execution if the step fails".
    { id: 'r-tracked', kind: 'decision', who: 'TMS', title: 'A recording saved for every class day?', lines: [
      'The Execution tab lists each class as "Class recording: run ..." with its steps: Google Meet, auto-recording on, then each class day saved',
    ], no: { title: 'The class shows Failed on the Execution tab', lines: [
      'The step in red says why: no Google Meet, auto-recording could not be turned on, the recording could not be saved, or no recording by the end of the next day',
      'It turns green by itself when the recording is saved later',
    ] } },
  ] },
  // The main flow calls the Certificate Subflow (user request, 2026-12-17).
  { id: 'certificate', title: 'Certificate', hint: 'Every day at 6:30 PM', nodes: [
    { id: 'c-subflow', kind: 'end', who: 'TMS', title: 'Call the Certificate Subflow', opens: { id: 'certificate', label: 'Open the Certificate Subflow' }, lines: [
      'Every day at 6:30 PM: each learner of a class ending that day who attended at least 60% gets the Certificate of Achievement',
      'One email per learner, To that learner alone, Cc the Operations team',
      'If the certificate job fails, or any learner\'s certificate or email fails: the workflow shows Stopped and the Workflow Stopped Alert goes to the admin, Cc the Operations team',
    ] },
  ] },
];

/**
 * Agentic Workflows → Training → Certificate Subflow (user requests, 2026-12-17: "Make this a visual
 * animated subflow", "called by the Lesson Delivery main flow", "sent daily at 6:30PM", "send to
 * individual learner email and cc to the operation team"; simplified 2026-12-17: "send the certificate of
 * achievement as long as the learner meets 60% of the attendance, ignore assessment, for all classes ended on
 * the day", "remove all the unnecessary checks"). It draws job auto_create_certificates:
 * pages/api/external/auto-create-certificates.ts and lib/services/certificateDelivery.ts.
 * Change it with the process.
 */
export const CERTIFICATE_SUBFLOW_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Daily trigger', hint: 'Every day at 6:30 PM', nodes: [
    { id: 's-start', kind: 'start', who: 'TMS', title: 'Called by Delivery and Assessment Agentic Flow', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
      'Job Congratulations and Certificate Email, every day at 6:30 PM (Scheduler); staff can also run it by hand',
    ] },
    { id: 's-class', kind: 'decision', who: 'TMS', title: 'Class ends today, not Cancelled?', lines: [], no: {
      title: 'No certificates', lines: [
        'Every funded (TGS) class whose last day is today; a Cancelled class gets none',
      ] } },
  ] },
  { id: 'learner', title: 'Each learner of the class', hint: 'Assessment is not checked', nodes: [
    { id: 's-minimum', kind: 'decision', who: 'TMS', title: 'Attended at least 60%?', lines: [], no: {
      title: 'No certificate', lines: [
        'Counted on the sessions where attendance was taken; the minimum (default 60%) is in Company Settings',
      ] } },
  ] },
  { id: 'issue', title: 'Certificate and email', hint: 'One certificate, one email per learner', nodes: [
    { id: 's-create', kind: 'step', who: 'TMS', title: 'Create the Certificate of Achievement', lines: [
      'The standard template in Company Settings, signed by the Academic Director',
      'Learner name, course title, course code, course start and end date',
      'Saved to the Certificates folder on Google Drive; a learner with a certificate is never sent another',
      'Only learners with a TMS enrolment on the class: a class member known only from the SSG enrolment, a form or an attendance mark gets none here and is listed in the job log with the reason',
    ] },
    { id: 's-send', kind: 'step', who: 'Learner', title: 'Email the certificate to the learner', lines: [
      'To the learner\'s TMS account email, plus their SSG-registered email when it differs, certificate attached; Cc the template\'s Cc list and the Operations team',
      'Each result is in the Auto Create Certificates Log',
    ] },
    { id: 's-sent', kind: 'decision', who: 'TMS', title: 'Every certificate and email sent?', lines: [], no: { ...DELIVERY_JOB_FAILED, lines: [
      'A failed certificate or email is logged as an error and fails the run, so the workflow shows Stopped',
      'The certificate is kept on the TMS, so later runs do not try the email again: staff send it from the TMS (certificate Send)',
      ...DELIVERY_JOB_FAILED.lines.slice(0, 2),
    ] } },
    { id: 's-end', kind: 'end', who: 'Learner', title: 'Learner has the certificate', lines: [
      'In the email, and to download in the TMS',
    ] },
  ] },
];

/**
 * Agentic Workflows → Class Delivery → Assessment Summary Record Signing Subflow (user request, 2027-01-01:
 * "add the daily check to the TMS, show the agentic workflow and execution on the TMS"), called by Delivery
 * and Assessment. It draws job asr_signature_check: lib/assessment/asrSignatureRule.ts (rule) and
 * asrSignatureCheck.ts. The PDF and the 7 PM email stay on Delivery and Assessment. Change it with the process.
 */
export const ASR_SIGNING_SUBFLOW_PHASES: FlowPhase[] = [
  { id: 'sign', title: 'Signing', hint: 'After the assessment', nodes: [
    { id: 'g-start', kind: 'start', who: 'Trainer', title: 'Called by Delivery and Assessment Agentic Flow', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
      'The learner has submitted the assessment',
    ] },
    { id: 'g-learner', kind: 'step', who: 'Learner', title: 'Learner signs their own record', lines: [
      'The trainer shows the Learner QR (class page → Assessment Summary Record); the learner signs in with their email code and signs on their phone',
      'Learners can also sign on their course page; online learners use the same link',
    ] },
    { id: 'g-trainer', kind: 'step', who: 'Trainer', title: 'Trainer signs as assessor', lines: [
      'Sign beside each learner they assessed, Sign All, or Sign on Phone',
      'Nobody signs for somebody else, and the TMS never places a signature by itself',
    ] },
  ] },
  { id: 'check', title: 'Daily signature check', hint: '5 PM; 9 PM for an evening class', nodes: [
    { id: 'g-class', kind: 'decision', who: 'TMS', title: 'Funded class on its last day?', lines: [], no: {
      title: 'Not checked today', lines: [
        'Each class is checked once, at the first run within 90 minutes of its last session\'s end: 5 PM for a day class, 9 PM for an evening class',
        'A Cancelled class, or one nobody attended, is not checked',
      ] } },
    { id: 'g-signed', kind: 'decision', who: 'TMS', title: 'Every attendee\'s record signed by learner and assessor?', lines: [], no: {
      escalate: true, title: 'Reminder to the trainer before the class ends', lines: [
        'Names each learner whose record is not complete, and which signature is missing; with the link for online learners',
        'To the class trainer(s), Cc the Operations team (Company Setting → Teams); a class with no trainer goes To the Operations team',
        'Once per class per day. Template: Order Enrolment Emails → ASR Not Signed: Reminder to Trainer',
      ] } },
    { id: 'g-sent', kind: 'decision', who: 'TMS', title: 'Reminder sent?', lines: [], no: { ...DELIVERY_JOB_FAILED, lines: [
      'The run on the Execution tab shows the class and the error on the step Remind the trainers',
      ...DELIVERY_JOB_FAILED.lines,
    ] } },
  ] },
  { id: 'after', title: 'After the class', hint: 'Tracked until every record is signed', nodes: [
    { id: 'g-complete', kind: 'decision', who: 'TMS', title: 'All signed when the class is over?', lines: [], no: {
      title: 'The class is flagged Failed on the Execution tab', lines: [
        'With the names still missing under Learners sign or Trainer signs as assessor; a class nobody signed in is listed too',
        'Both can still sign on the class page; the class turns Completed once everybody has signed',
      ] } },
    { id: 'g-end', kind: 'end', who: 'Google Drive', title: 'Signed records made, saved and emailed', opens: { id: 'lesson-delivery', label: 'Back to Delivery and Assessment Agentic Flow' }, lines: [
      'Each signature makes the PDF in the class\'s Assessment Summary Records folder; the 7 PM email sends them to the trainer, also when signed later',
    ] },
  ] },
];

/**
 * Agentic Workflows → Class Delivery → Class Evaluation Subflow (user request, 2026-12-18: "the class evaluation
 * will be sent to the trainer in the evening and cc to tansc and angch and then added to the
 * www.tertiarycourses.com.sg reviews for the courses"; "can try to send at later time": 9 PM, was 6:30 PM; 7:30 PM since 2026-12-29),
 * called by Delivery and Assessment. It draws job
 * auto_send_class_evaluation: pages/api/external/auto-send-class-evaluation.ts and lib/feedback/postReview.ts.
 * The Cc addresses are the job's CC Recipients in Scheduler (data, never code). Change it with the process.
 */
export const CLASS_EVALUATION_SUBFLOW_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Daily trigger', hint: 'Every day at 7:30 PM', nodes: [
    { id: 'v-start', kind: 'start', who: 'TMS', title: 'Called by Delivery and Assessment Agentic Flow', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
      'Job Auto Send Class Evaluation to Trainers, every day at 7:30 PM (Scheduler), so feedback given after the class ends is included; staff can also run it by hand',
    ] },
    { id: 'v-class', kind: 'decision', who: 'TMS', title: 'Class ended today, or in the last 14 days with new feedback?', lines: [], no: {
      title: 'No Class Evaluation', lines: [
        'A Cancelled class gets none; a Pending class with feedback gets one',
        'Feedback more than 14 days after the class ended is not emailed',
      ] } },
    { id: 'v-feedback', kind: 'decision', who: 'TMS', title: 'Course Feedback received?', lines: [], no: {
      title: 'No email for the class', lines: [
        'Nothing is sent when the class has no Course Feedback by 7:30 PM',
        'Feedback that arrives after the 7:30 PM run is emailed at the next run, marked "late feedback"',
      ] } },
  ] },
  { id: 'email', title: 'Email to the trainer', hint: 'One email per class', nodes: [
    { id: 'v-compile', kind: 'step', who: 'TMS', title: 'Compile the Class Evaluation', lines: [
      'Every rating question with each learner\'s score, as Learner 1, Learner 2 … (no names)',
      'The written comments of the learners who left one',
      'Only responses not emailed before: each response goes once',
    ] },
    { id: 'v-trainer', kind: 'decision', who: 'TMS', title: 'Trainer on the class?', lines: [], no: {
      escalate: true, title: 'To the Cc list, flagged "no trainer on record"', lines: [
        'The trainer is taken from the TMS, else from TPGateway',
        'With none, the email goes To the Cc list with a note to assign the trainer and forward it',
      ] } },
    { id: 'v-send', kind: 'step', who: 'Trainer', title: 'Email the Class Evaluation to the trainer', lines: [
      'To the class trainer(s), Cc the CC Recipients of the job in Scheduler (blank = the Feedback Email CC)',
      'Subject: [company initials] Class Evaluation - <course title> (<course run ID>), from the company mailbox',
    ] },
    { id: 'v-sent', kind: 'decision', who: 'TMS', title: 'Class Evaluation sent?', lines: [], no: EVALUATION_NOT_SENT },
  ] },
  { id: 'review', title: 'Course review on the website', hint: 'Same run: what was not sent yet', nodes: [
    { id: 'v-review', kind: 'step', who: 'Website', title: 'Send each course review not on the website yet', opens: { id: 'course-feedback', label: 'Open the Course Feedback Agentic Flow' }, lines: [
      'A course review is normally sent the moment the learner submits the feedback; this run sends the ones that did not get through',
      'On the course\'s page of the storefront website, matched by the current course code',
      'The star ratings (course, trainer, training environment) and the learner\'s comment',
      'One review per learner per class: another response is skipped',
      'Every class (not Cancelled) with a response not yet sent',
    ] },
    { id: 'v-posted', kind: 'decision', who: 'TMS', title: 'Review posted?', lines: [], no: { escalate: true, title: 'Review not posted: the workflow shows Stopped', lines: [
      'The response is marked as failed and tried again at the next 7:30 PM run',
      STOPPED_ALERT,
    ] } },
    { id: 'v-rating', kind: 'decision', who: 'Website', title: 'Average 3 stars or more?', lines: [], no: {
      title: 'Held as Pending on the website', lines: [
        'The website keeps the review for its admin to read before it is published',
        'The trainer still gets the feedback in the Class Evaluation email',
      ] } },
    { id: 'v-end', kind: 'end', who: 'Website', title: 'Review on the course page', lines: [
      'Published at once on the website',
    ] },
  ] },
];

const WHO_CHIP: Record<Who, string> = {
  Trainer: 'bg-info-bg text-info', Learner: 'bg-warning-bg text-warning', Developer: 'bg-surface-elevated text-on-surface-secondary',
  Admin: 'bg-surface-elevated text-on-surface-secondary', TMS: 'bg-success-bg text-success', 'Google Drive': 'bg-success-bg text-success',
  Finance: 'bg-danger-bg text-danger', Payroll: 'bg-danger-bg text-danger', Company: 'bg-warning-bg text-warning',
  QuickBooks: 'bg-primary/10 text-primary', 'SSG TPGateway': 'bg-primary/10 text-primary', Website: 'bg-primary/10 text-primary',
  Reach: 'bg-info-bg text-info',
};
/** Legend groups, in order: a group shows only when the chart has a box for one of its roles. */
const WHO_LEGEND: { label: string; who: Who[] }[] = [
  { label: 'Trainer', who: ['Trainer'] },
  { label: 'Learner / Company', who: ['Learner', 'Company'] },
  { label: 'Finance / Payroll', who: ['Finance', 'Payroll'] },
  { label: 'QuickBooks / SSG TPGateway', who: ['QuickBooks', 'SSG TPGateway'] },
  { label: 'Website', who: ['Website'] },
  { label: 'Hostinger Reach', who: ['Reach'] },
  { label: 'TMS / Google Drive', who: ['TMS', 'Google Drive'] },
  { label: 'Admin / Developer', who: ['Admin', 'Developer'] },
];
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
 * Agentic Workflows → Class Delivery → Pre Class Info Agentic Flow (formerly Class Info / Class Processes; user requests
 * 2026-12-16/17): the scheduled emails of a Confirmed funded class before it starts, with a diamond for every
 * check the code makes and an escalation where staff are alerted. Since 2026-12-17 it stops at the class: its
 * last box opens the Delivery and Assessment Agentic Flow, which holds the class evaluation, the ASR email and
 * the certificate. Rules: lib/email/fundedClassEmailRule.ts, lib/email/fundedClassEmails.ts,
 * lib/trainers/trainerGapReminderRule.ts, lib/class/emptyClassRule.ts. Change it with the process.
 */
const JOB_FAILED: FlowBranch = { escalate: true, title: 'Job fails: the workflow shows Stopped', lines: [
  'The failed email is retried on the next daily run; nobody gets it twice',
  'While the workflow status check (sop_flow_status_check) is on, the admin is emailed once a day (Workflow Stopped Alert)',
] };
export const CLASS_PROCESS_PHASES: FlowPhase[] = [
  { id: 'confirm', title: '7 days before the class', hint: 'Daily job, 10 AM', nodes: [
    { id: 'c-ready', kind: 'start', who: 'TMS', title: 'Funded class starts in 7 days', lines: [
      'A TGS class; the days before class are the job\'s Days before class in Scheduler',
    ] },
    { id: 'c-confirmed', kind: 'decision', who: 'TMS', title: 'Class has a learner and is not Cancelled?', lines: [], no: {
      title: 'No email: the class is Cancelled or has no learner', lines: [
        'The learner email goes to any funded class with a learner that is not Cancelled, with or without a trainer (user rule, 2026-12-18); nobody is alerted here',
        'No learners: the class is Cancelled on its start date (auto_cancel_empty_classes)',
        'A class with learners and no trainer is in the daily trainer reminder to staff, Monday to Friday 9:30 AM',
      ] } },
    { id: 'c-learner', kind: 'step', who: 'Learner', title: 'Send the Class Confirmation', lines: [
      'One email per class, 7 days in advance: To the template\'s To address, Cc the template\'s Cc list, every learner in Bcc',
      'It carries the SkillsFuture Credit claim procedure; a learner who joins later gets it on the next daily run (in the last 3 days, together with the Welcome)',
      'It tells learners their TIA TMS sign-in details follow in the Welcome to TIA TMS email, 3 days before the class starts',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'c-has-trainer', kind: 'decision', who: 'TMS', title: 'Class Confirmed? (a trainer too)', lines: [], no: {
      title: 'No trainer email yet', lines: [
        'Trainer emails need a Confirmed class (a learner and a trainer)',
        'The Trainer Assignment Subflow invites trainers; the trainer emails go once one accepts',
      ] } },
    { id: 'c-tpg', kind: 'decision', who: 'TMS', title: 'Trainer on TPGateway?', lines: [], no: {
      title: 'Push the TMS-assigned trainer to TPGateway', lines: [
        'A trainer missing from the TP Profile is submitted as New',
        'The result is in the job\'s summary; a trainer only on TPGateway is reported, not emailed',
      ] } },
    { id: 'c-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Class Confirmation', lines: [
      'One email per trainer assigned on the TMS, with the course and class details',
      'The trainer\'s responsibilities: study the courseware in advance; every learner\'s e-attendance every session, assessment submissions, ASR signed on the TMS, Course Feedback and TRAQOM',
      'Payout held when the class rating is 2 or below out of 5; the TMS mobile app badges',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'c-sent', kind: 'decision', who: 'TMS', title: 'Every email sent?', lines: [], no: JOB_FAILED },
  ] },
  { id: 'welcome', title: '3 days before the class', hint: 'Daily jobs, 7 AM and 10 AM; latest 9 AM on the class day', nodes: [
    { id: 'w-confirmed', kind: 'decision', who: 'TMS', title: 'Class has a learner and is not Cancelled?', lines: [], no: {
      title: 'No email: the class is Cancelled or has no learner', lines: [
        'The learner welcome goes to any funded class with a learner that is not Cancelled, with or without a trainer (user rule, 2026-12-18); nobody is alerted here',
        'Never after 9 AM on the first class day: the class is under way',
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
      'One email per class, 3 days in advance (7 AM and 10 AM runs, latest 9 AM on the class day), learners in Bcc: how to sign in, courseware and attendance',
      'Encourages learners to install the TIA TMS app (App Store and Google Play)',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'w-has-trainer', kind: 'decision', who: 'TMS', title: 'Class Confirmed? (a trainer too)', lines: [], no: {
      title: 'Trainer Welcome when a trainer joins', lines: [
        'Trainer emails need a Confirmed class (a learner and a trainer)',
        'Late trainer catch-up: when the Set Up Trainers job (setup_class_trainers, tenant opt-in) sets a trainer up on a funded Confirmed class, the trainer gets the Trainer Class Confirmation and then the Trainer Welcome, up to 9 AM on the class day; learners who already had their emails are not emailed again',
        'Each part only while its welcome job is on in Scheduler: the trainer\'s with the Trainer Welcome job, the learners\' with the Welcome to TIA TMS job',
      ] } },
    { id: 'w-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Welcome to TMS email', lines: [
      'One email per assigned trainer, with the class routine drawn as a step-by-step flow:',
      'Before the class starts: the trainer is encouraged to create a WhatsApp group for the class and add its join link to the TMS (WhatsApp Group on the class page)',
      'Every session: take your own SWDA e-attendance as Trainer, check in as Trainer on the TMS, learners check in and sign on their phones, check every learner has both attendances',
      'End of each topic: ask the learners to do the topic quiz, then show the leaderboard',
      'Before the assessment: Course Feedback and TRAQOM (both mandatory), then the assessment briefing',
      'Grading: every assessment submitted, CF, TRAQOM and the ASR signed by the learner, the trainer countersigns, signs the grading and marks Competent',
      'Cc the Operations team (Company Setting → Teams)',
    ] },
    { id: 'w-sent', kind: 'decision', who: 'TMS', title: 'Every email sent?', lines: [], no: JOB_FAILED },
  ] },
  // Late learners (user request, 2026-12-18): the same daily jobs pick them up; funded_class_email_log + bccBatches.
  { id: 'late', title: 'Every day until the class', hint: 'Daily jobs; a late trainer at once', nodes: [
    { id: 'l-late', kind: 'step', who: 'TMS', title: 'Late learners caught up', lines: [
      'Each learner gets each email once per class; each trainer gets their own trainer emails once',
      'A learner who registers later, or a class Confirmed late, gets it at the next daily run in a new email, Bcc\'d only to the learners who have not had it',
      'Joined in the last 3 days: the welcome job sends both emails at its next run (7 AM or 10 AM), the Class Confirmation first, then the Welcome to TIA TMS; learners and trainers alike',
      'On the class day itself only the Welcome goes; Welcome to TIA TMS: up to 9 AM on the class day (the 7 AM run catches a class confirmed after the day before\'s 10 AM run)',
      'A trainer set up on a funded Confirmed class within 3 days of it (Set Up Trainers job, setup_class_trainers, tenant opt-in) gets the Trainer Class Confirmation and the Trainer Welcome at once, until 9 AM on the class day; nobody gets an email twice (lateTrainerCatchUpEmails, while the welcome jobs are on)',
    ] },
  ] },
  // The class itself, and everything after it, is the Delivery and Assessment Agentic Flow (user request, 2026-12-17).
  { id: 'class', title: 'During the class', hint: 'Every session', nodes: [
    { id: 'w-class', kind: 'end', who: 'Trainer', title: 'Class runs: Delivery and Assessment Agentic Flow', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
      'Attendance every session, the assessment, grading, the Class Evaluation and ASR emails to the trainer and the Certificate of Achievement',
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
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-outline" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
          {trail}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          {WHO_LEGEND.filter((g) => ALL.some((n) => g.who.includes(n.who))).map((g) => (
            <span key={g.label} className={`rounded-full px-2 py-0.5 ${WHO_CHIP[g.who[0]]}`}>{g.label}</span>
          ))}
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
