import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import DirectApplicationFlowChart, { DaFlowStatusChip } from './DirectApplicationFlowChart';
import OrderEnrolmentFlowChart from './OrderEnrolmentFlowChart';
import WorkflowExecutionsPanel from './WorkflowExecutionsPanel';
import { FlowStatusChip, useSopFacts } from './FlowStatusChip';
import TrainingDeliveryFlowChart, { ASR_SIGNING_SUBFLOW_PHASES, CERTIFICATE_SUBFLOW_PHASES, CLASS_EVALUATION_SUBFLOW_PHASES, CLASS_PROCESS_PHASES, type FlowPhase } from './TrainingDeliveryFlowChart';
import { BILLING_HISTORY_PHASES, COMPANY_INVOICE_PHASES, INVOICE_DUE_DATE_PHASES, PAYROLL_PHASES, INVOICE_CREATION_PHASES, PROFORMA_INVOICE_PHASES, RECEIPT_PHASES } from './financeFlowPhases';
import { CERTIFICATE_REQUEST_PHASES, CLASS_CREATION_PHASES, CLASS_RESCHEDULE_PHASES, CLASS_WITHDRAWAL_PHASES, ENROLMENT_CANCELLATION_PHASES, LEARNER_CANCELLATION_PHASES, SWDA_COMPANY_FORM_PHASES, SWDA_PERSONAL_FORM_PHASES, REACH_SUBSCRIBER_PHASES, TPG_ENROLMENT_PHASES } from './sharedSubflowPhases';
import { SUPPORT_TICKET_PHASES } from './supportTicketPhases';
import { COURSE_FEEDBACK_PHASES } from './courseFeedbackPhases';
import { DATA_SANITISATION_PHASES } from './securityFlowPhases';
import TrainerAssignmentFlowChart from './TrainerAssignmentFlowChart';
import { SOP_SIDEBAR_CATEGORIES, type SopSidebarCategory } from '@lib/sop/sopSidebarItems';

type StepType = 'action' | 'logic' | 'email' | 'success' | 'error' | 'warning' | 'storage';

interface WorkflowStep {
  title: string;
  detail: string;
  type: StepType;
  url?: string;
}

export type SopCategoryId = SopSidebarCategory;

/** The look of each SOP category card; the names and the order are SOP_SIDEBAR_CATEGORIES, shared with the sidebars. */
const SOP_CATEGORY_LOOK: Record<SopCategoryId, { icon: string; accent: string; description: string }> = {
  admin: { icon: '🗂️', accent: 'border-t-primary', description: 'Direct Applications, website registrations (personal and company) and the Enhanced SFEC: enrolment on TPGateway and the SSG grant.' },
  training: { icon: '🎓', accent: 'border-t-info', description: 'From a trainer for the class to the certificate: trainer assignment and ranking, pre-class emails, delivery and assessment, certificates.' },
  finance: { icon: '💰', accent: 'border-t-success', description: 'The website\'s SWDA Personal Form and SWDA Company Form (enrolment, class and invoice from one form), proforma, personal and company invoices, receipts, billing history and trainer payroll.' },
  marketing: { icon: '📣', accent: 'border-t-primary', description: 'The newsletter list on Hostinger Reach: every enrolment, website order and enquiry added as a subscriber.' },
  general: { icon: '🧭', accent: 'border-t-warning', description: 'Support tickets and the SSG process steps.' },
  security: { icon: '🛡️', accent: 'border-t-danger', description: 'Learners\' personal data: NRIC and phone numbers masked to their last 4 characters, dates of birth to their year, after 6 months.' },
};
const SOP_CATEGORIES = SOP_SIDEBAR_CATEGORIES.map(c => ({ ...c, ...SOP_CATEGORY_LOOK[c.id] }));

interface Workflow {
  id: string;
  category: SopCategoryId;
  title: string;
  icon: string;
  color: string;
  description: string;
  steps: WorkflowStep[];
  /** Reference only, not shown on the page (user request, 2026-12-21: two tabs, Workflow and Execution): the APIs, email templates and tables the workflow uses. */
  endpoints?: { method: string; url: string; description: string; service?: string }[];
  emailTemplates?: { name: string; path: string; description: string; email?: string }[];
  dbTables?: { name: string; description: string }[];
  externalUrl?: string;
  /** Draw an animated flow chart in place of the step list. */
  flowChart?: 'trainer-assignment' | 'trainer-assignment-subflow' | 'trainer-ranking-subflow' | 'direct-application' | 'storefront-order' | 'storefront-order-personal' | 'storefront-order-company' | 'enhanced-sfec' | 'training-delivery' | 'class-processes' | 'class-evaluation-subflow' | 'certificate-subflow' | 'phases';
  /** flowChart 'phases': the chart's phases, drawn by TrainingDeliveryFlowChart (the Finance workflows). */
  phases?: FlowPhase[];
  /** A line under a 'phases' chart: where its schedule, wording and lists are set. */
  chartNote?: string;
  /** Date the workflow was last updated to match the system, e.g. '15 Dec 2026'. */
  updated?: string;
}

/** Card order inside a category (user request, 2026-12-16); a guide not listed keeps its place after these. */
const SOP_CARD_ORDER = [
  // Enrollment & Grant (id admin)
  'direct-application', 'storefront-order', 'storefront-order-personal', 'storefront-order-company', 'swda-company-form', 'tpg-enrolment', 'enhanced-sfec', 'class-reschedule', 'class-withdrawal', 'enrolment-cancellation', 'learner-cancellation',
  // Class Delivery (id training)
  'class-creation', 'trainer-invitation', 'trainer-assignment-subflow', 'trainer-ranking-subflow', 'class-processes', 'lesson-delivery', 'asr-signing', 'course-feedback', 'class-evaluation', 'certificate', 'certificate-request',
  // Finance
  'swda-personal-form', 'proforma-invoice', 'personal-invoice', 'company-invoice', 'invoice-due-dates', 'receipt', 'billing-history', 'payroll',
  // Marketing
  'reach-subscriber',
  // General
  'support-ticketing', 'ssg-process-steps',
  // Security
  'data-sanitisation',
];
const sopCardRank = (id: string) => { const i = SOP_CARD_ORDER.indexOf(id); return i === -1 ? SOP_CARD_ORDER.length : i; };

const WORKFLOWS: Workflow[] = [
  {
    id: 'class-creation',
    category: 'training',
    title: 'Class Creation Subflow',
    icon: '🗓️',
    color: 'border-emerald-500 bg-success-bg',
    description: 'Reusable: called by the Direct Application Agentic Flow and the two Website Registration subflows once a learner is enrolled on TPGateway. Existing class: the learner is added. New class: created in the TMS with the course run ID → Admin Calendar → one Google Calendar event and one Google Meet → the learner added with no Google email → on to the Trainer Assignment Subflow.',
    flowChart: 'phases',
    phases: CLASS_CREATION_PHASES,
    chartNote: 'It has no job of its own: it runs inside the flow that calls it. The Admin Calendar writes Google Calendar one way; no Google email goes to a learner or a trainer.',
    updated: '19 Dec 2026',
    steps: [
      { title: 'Class in the TMS for the course run ID? Else created from TPGateway', detail: '', type: 'logic' },
      { title: 'Learner added to the class: it shows on the Admin Calendar', detail: '', type: 'storage' },
      { title: 'One Google Calendar event and one Google Meet for the class', detail: '', type: 'action' },
      { title: 'Learner added to the event with no Google email; on to the Trainer Assignment Subflow', detail: '', type: 'action' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/admin/import-course-run', description: 'Creates the class in the TMS from its TPGateway course run' },
      { method: 'POST', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
      { method: 'PATCH', url: 'spaces.patch', service: 'Google Meet', description: 'Turns auto-recording on for the class\'s Meet room' },
    ],
    dbTables: [
      { name: 'course_run / course_session', description: 'The class and its session days' },
      { name: 'enrollment', description: 'The learner on the class' },
      { name: 'course_run_calendar_event', description: 'The class\'s Google Calendar event' },
    ],
  },
  {
    id: 'trainer-invitation',
    category: 'training',
    title: 'Trainer Assignment Agentic Flow',
    icon: '📨',
    color: 'border-blue-500 bg-info-bg',
    description: 'Two triggers start the Trainer Assignment Subflow for a class with no confirmed trainer. Event trigger: a new class is created, or a new learner is added to an existing class (invited at once, however far ahead the class is). Schedule trigger: every Monday, only the classes starting in the next 14 days that still have no confirmed trainer. Accepted → the class is Confirmed (at least one learner and one trainer) and the trainer is set up on it; nobody left to invite → staff are emailed to source a trainer (Cc Operations).',
    flowChart: 'trainer-assignment',
    updated: '25 Dec 2026',
    // Summary only: the detail page draws TrainerAssignmentFlowChart, which is the source of truth.
    steps: [
      { title: 'Event trigger: a learner joins a class with no confirmed trainer (a new class with its first learner), invited at once', detail: '', type: 'logic' },
      { title: 'Schedule trigger: every Monday 10 AM, classes starting in the next 14 days still without a confirmed trainer', detail: '', type: 'logic' },
      { title: 'Trainer Assignment Subflow: default trainer, starred trainers, unstarred trainers, default last trainer, until one accepts', detail: '', type: 'email' },
      { title: 'Accepted: trainer assigned, class Confirmed, trainer set up on the class', detail: '', type: 'success' },
      { title: 'Nobody left to invite: Training team emailed, Cc Operations', detail: '', type: 'warning' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/auto-send-trainer-invitations', description: 'The schedule trigger, Mondays 10 AM (x-api-key): expires invitations unanswered for a week, then runs the subflow for every class in the next 14 days still without a confirmed trainer' },
      { method: 'POST', url: '/api/external/auto-remind-trainer-invitations', description: 'The reminder 3 days after an unanswered invitation, daily 10 AM (x-api-key; previews unless dryRun:false)' },
      { method: 'POST', url: '/api/admin/send-trainer-invitation', description: 'Send Invitation on Upcoming Classes: invites the next stage now, or the one trainer picked, a reserved trainer included (after a confirmation)' },
      { method: 'GET', url: '/api/public/trainer-invitation/respond?token={TOKEN}&action=accept', description: 'The page the email\'s Accept and Decline buttons open: it shows the class and one Confirm button, and records nothing' },
      { method: 'POST', url: '/api/public/trainer-invitation/respond?token={TOKEN}&action=accept|decline', description: 'The Confirm button. Accept: the first to accept is assigned to the class and pushed to TPGateway, and the other trainers\' links close. Decline (or an accept refused for a class at the same time): once every trainer of the stage has declined, the next stage is invited, while Auto Send Trainer Invitations is on' },
      { method: 'POST', url: '/api/external/class-trainer-setup', description: 'Sets up an assigned trainer on the class: TMS account, Google Calendar guest place (no Google notice), Meet co-host (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/expire-trainer-invitations', description: 'Daily 9:30 AM (x-api-key, dryRun): expires invitations unanswered for a week and invites the next stage' },
      { method: 'POST', url: '/api/external/trainer-gap-reminder', description: 'The Daily Trainer Reminder, Monday to Friday 9:30 AM: classes with learners and no trainer, and trainer clashes (x-api-key; dryRun default true, days, previewTo)' },
      { method: 'POST', url: '/api/external/release-default-trainers', description: 'Takes a course\'s default trainer off every class not yet started that they were put on without accepting, then invites them; run by hand, no job (x-api-key; dryRun default true, courseRunId, fromDate, limit)' },
      { method: 'PUT', url: '/api/training-provider/trainer-invitation-email-template', description: 'The invitation template, its CC and the exhausted-alert recipients' },
      { method: 'POST', url: '/api/course/last-trainer', description: 'The default last trainer: of one course (courseId), or of all courses (allCourses:true)' },
      { method: 'PUT', url: '/tpg/courses/runs/{runId}', service: 'SSG TPGateway', description: 'Puts the accepted trainer on the course run (as New in the TP Profile when missing)' },
      { method: 'PATCH', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
      { method: 'POST', url: 'spaces.members', service: 'Google Meet', description: 'Makes the trainer co-host of the class\'s Meet, and takes a replaced trainer off it' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The invitation, reminder, accept and decline emails and the no-trainer escalation' },
    ],
    emailTemplates: [
      { name: 'Trainer Invitation Email', email: 'Trainer invitation and reminder', path: 'Training Provider → Templates → Trainer Invitation Email', description: 'The invitation and its reminder 3 days later, with Accept and Decline buttons and the expiry date (7 days); a WhatsApp alert goes with each' },
      { name: 'Trainer Accept Email', email: 'Invitation accepted', path: 'Training Provider → Templates → Trainer Accept/Decline Email → Accept tab', description: 'Sent when the trainer accepts' },
      { name: 'Trainer Decline Email', email: 'Invitation declined', path: 'Training Provider → Templates → Trainer Accept/Decline Email → Decline tab', description: 'Sent when the trainer declines' },
      { name: 'No Trainer Accepted Alert', email: 'No trainer accepted (escalation)', path: 'Training Provider → Templates → Trainer Invitation Email → exhausted-alert recipients; Company Setting → Teams', description: 'Escalation to staff when every approved trainer was invited and none took the class, or no approved trainer could be invited' },
      { name: 'Daily Trainer Reminder', email: 'Daily trainer reminder', path: 'Scheduler → Daily Trainer Reminder → Recipients (first To, others Cc)', description: 'Monday to Friday 9:30 AM: classes with learners and no trainer, and trainers on two classes at the same time' },
    ],
    dbTables: [
      { name: 'trainer_invitation', description: 'Each invitation: trainer, token, status (pending, accepted, declined, expired, closed when another trainer accepted first, blocked, resent, reset), stage, when it was sent, reminded and answered' },
      { name: 'course_run_trainer', description: 'The trainers on a class; an accepted invitation adds one, which confirms a class that has learners' },
      { name: 'default_trainer_release', description: 'Each default trainer taken off a class they never accepted, and the invitation sent instead' },
      { name: 'course_run', description: 'The class: status (Confirmed only with a learner and a trainer, held by database triggers), invitations paused, when the no-trainer alert was sent' },
      { name: 'auto_send_trainer_invitation_log', description: 'What each sweep and reminder run did, class by class' },
      { name: 'class_trainer_setup', description: 'Per trainer and class: account, silent calendar guest (no Google email) and Meet co-host done, or removed when they were replaced' },
      { name: 'staff_team_member', description: 'The Training and Operations teams the no-trainer alert goes to' },
    ],
  },
  {
    id: 'trainer-assignment-subflow',
    category: 'training',
    title: 'Trainer Assignment Subflow',
    icon: '🔁',
    color: 'border-blue-500 bg-info-bg',
    description: 'Started by the Trainer Assignment Agentic Flow (event or schedule trigger) for a class with no confirmed trainer: invite the default trainer → the starred trainers (up to 3) at the same time → the unstarred (backup) trainers (up to 5) at the same time → the default last trainer. Each course has its own groups. Reserved trainers are invited by hand only. Each stage has 7 days: one reminder 3 days after it was sent (email and WhatsApp), then the links expire and the next stage is invited; the default last trainer is reminded every 3 days until they decline or the day before the class starts; when everyone of a stage has declined, the next stage goes at once. A trainer with a class at the same time (TMS or non-WSQ) is not invited. The first to accept is assigned and pushed to TPGateway, and the other links close; nobody left to invite: staff are emailed to source a trainer (Cc Operations).',
    flowChart: 'trainer-assignment-subflow',
    updated: '26 Dec 2026',
    // Summary only: the detail page draws TrainerAssignmentFlowChart variant="subflow", which is the source of truth.
    steps: [
      { title: 'Ready to invite? Course run ID, a learner, no trainer, no invitation out', detail: '', type: 'logic' },
      { title: 'Invite the next stage, all its trainers at the same time: default trainer, starred trainers, unstarred trainers, default last trainer', detail: '', type: 'email' },
      { title: 'Schedule conflict on the class days (another class on the TMS, or a non-WSQ class on the storefront, under any of the trainer\'s emails): not invited', detail: '', type: 'logic' },
      { title: 'Everyone of the stage declined: the next stage at once while Auto Send Trainer Invitations is on; no answer: reminder after 3 days, next stage after 7; the default last trainer is reminded every 3 days until the day before the class', detail: '', type: 'logic' },
      { title: 'First to accept: on the class, the Admin Calendar, TPGateway and Google Calendar (no Google notice); the other links close', detail: '', type: 'success' },
      { title: 'Nobody left to invite: Training team emailed, Cc Operations', detail: '', type: 'warning' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/admin/send-trainer-invitation', description: 'Send Invitation on Upcoming Classes: invites the next stage now, or the one trainer picked, a reserved trainer included (after a confirmation)' },
      { method: 'POST', url: '/api/external/auto-remind-trainer-invitations', description: 'The reminder 3 days after an unanswered invitation, daily 10 AM (x-api-key; previews unless dryRun:false)' },
      { method: 'POST', url: '/api/external/expire-trainer-invitations', description: 'Daily 9:30 AM (x-api-key, dryRun): expires invitations unanswered for a week and invites the next stage' },
      { method: 'GET', url: '/api/public/trainer-invitation/respond?token={TOKEN}&action=accept', description: 'The page the email\'s Accept and Decline buttons open: it shows the class and one Confirm button, and records nothing' },
      { method: 'POST', url: '/api/public/trainer-invitation/respond?token={TOKEN}&action=accept|decline', description: 'The Confirm button. Accept: the first to accept is assigned to the class and pushed to TPGateway, and the other trainers\' links close. Decline (or an accept refused for a class at the same time): once every trainer of the stage has declined, the next stage is invited, while Auto Send Trainer Invitations is on' },
      { method: 'GET', url: '/courses/api_trainer_classes?trainer_email={EMAIL}', service: 'Storefront website', description: 'Schedule conflict check: the trainer\'s upcoming non-WSQ classes, asked for each of their emails before an invitation and again at accept (read only)' },
      { method: 'PUT', url: '/tpg/courses/runs/{runId}', service: 'SSG TPGateway', description: 'Puts the accepted trainer on the course run (as New in the TP Profile when missing)' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The invitation, reminder, accept and decline emails and the no-trainer escalation' },
    ],
    emailTemplates: [
      { name: 'Trainer Invitation Email', email: 'Trainer invitation and reminder', path: 'Training Provider → Templates → Trainer Invitation Email', description: 'The invitation and its reminder 3 days later, with Accept and Decline buttons and the expiry date (7 days); a WhatsApp alert goes with each' },
      { name: 'Trainer Accept Email', email: 'Invitation accepted', path: 'Training Provider → Templates → Trainer Accept/Decline Email → Accept tab', description: 'Sent when the trainer accepts' },
      { name: 'Trainer Decline Email', email: 'Invitation declined', path: 'Training Provider → Templates → Trainer Accept/Decline Email → Decline tab', description: 'Sent when the trainer declines' },
      { name: 'No Trainer Accepted Alert', email: 'No trainer accepted (escalation)', path: 'Training Provider → Templates → Trainer Invitation Email → exhausted-alert recipients; Company Setting → Teams', description: 'Escalation to staff when every approved trainer was invited and none took the class, or no approved trainer could be invited' },
    ],
    dbTables: [
      { name: 'trainer_invitation', description: 'Each invitation: trainer, token, status (pending, accepted, declined, expired, closed when another trainer accepted first, blocked, resent, reset), stage, when it was sent, reminded and answered' },
      { name: 'course_run_trainer', description: 'The trainers on a class; an accepted invitation adds one' },
      { name: 'auto_send_trainer_invitation_log', description: 'What each Monday sweep and reminder run did, class by class' },
      { name: 'staff_team_member', description: 'The Training and Operations teams the no-trainer alert goes to' },
    ],
  },
  {
    id: 'trainer-ranking-subflow',
    category: 'training',
    title: 'Trainer Ranking Subflow',
    icon: '⭐',
    color: 'border-blue-500 bg-info-bg',
    description: 'Used by the Trainer Assignment Subflow to decide who is invited first. The order: the course\'s one default trainer (invited first, accepts or declines like every trainer), then up to 3 starred trainers, up to 5 unstarred (backup) trainers and the default last trainer; everyone else is a reserved trainer, invited by hand only. The groups are set per course: the admin places a trainer in a group, and the average Course Feedback score and classes conducted fill the places left. Every trainer shows their score and classes conducted.',
    flowChart: 'trainer-ranking-subflow',
    updated: '26 Dec 2026',
    // Summary only: the detail page draws TrainerAssignmentFlowChart variant="ranking", which is the source of truth.
    steps: [
      { title: 'Count the classes each approved trainer conducted for the course', detail: '', type: 'logic' },
      { title: 'Average the 1 to 5 Course Feedback ratings of those classes', detail: '', type: 'logic' },
      { title: 'Automatic rank: highest average score, then most classes conducted', detail: '', type: 'logic' },
      { title: 'The default trainer first, then up to 3 starred trainers, up to 5 unstarred trainers and the default last trainer; the rest are reserved trainers, invited by hand', detail: '', type: 'success' },
      { title: 'The next stage with a trainer not yet invited for the class is invited', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/course/approved-trainer-ranking?courseId={ID}', description: 'The course\'s approved trainers in ranked order, with classes conducted, average score and stars (staff only)' },
      { method: 'POST', url: '/api/course/approved-trainer-ranking', description: 'Star or unstar a trainer: { courseId, trainerName, starred } (Admin, Training Provider, Developer)' },
    ],
    dbTables: [
      { name: 'course', description: 'trainers_list (approved trainers), favorite_trainers (star), unstarred_trainers, reserved_trainers, default_trainer_id, last_trainer_id, no_last_trainer' },
      { name: 'course_run / course_run_trainer', description: 'The classes each trainer conducted for the course' },
      { name: 'feedback_form_response', description: 'The Course Feedback ratings the average score is taken from' },
    ],
  },
  {
    id: 'asr-signing',
    category: 'training',
    title: 'Assessment Summary Record Signing Subflow',
    icon: '✍️',
    color: 'border-warning bg-warning-bg',
    description: 'Called by Delivery and Assessment Agentic Flow: each learner and the assessor sign the Assessment Summary Record. On the last day of every funded class, before it ends, the TMS checks who has not signed and emails the trainer the names, Cc the Operations team. The Execution tab shows each class as Failed, with the names, until all its records are signed.',
    flowChart: 'phases',
    phases: ASR_SIGNING_SUBFLOW_PHASES,
    chartNote: 'The time is the job\'s schedule in Scheduler (Assessment Summary Record Signature Check, 5 PM and 9 PM); the wording and the Cc list are Training Provider → Templates → Order Enrolment Emails → Every workflow; the Operations team is Company Setting → Teams.',
    updated: '1 Jan 2027',
    steps: [
      { title: 'Each learner signs their own record after the assessment', detail: '', type: 'action' },
      { title: 'The trainer signs as assessor', detail: '', type: 'action' },
      { title: 'Last day, 5 PM (9 PM for an evening class): who has not signed?', detail: '', type: 'logic' },
      { title: 'Names emailed to the trainer, Cc the Operations team', detail: '', type: 'email' },
      { title: 'The class stays Failed on the Execution tab until every record is signed', detail: '', type: 'success' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/asr-signature-check', description: 'The daily job (x-api-key): dryRun (default true) lists who has not signed and sends nothing; courseRunId, previewTo' },
    ],
  },
  {
    id: 'course-feedback',
    category: 'training',
    title: 'Course Feedback Agentic Flow',
    icon: '💬',
    color: 'border-info bg-info-bg',
    description: 'Each learner\'s Course Feedback goes to the website (ai-mms) the moment it is submitted and is published as a course review when it averages 3 stars or above; a lower one is held as Pending. At 7:30 PM the Class Evaluation Subflow emails the class\'s feedback to its trainer.',
    flowChart: 'phases',
    phases: COURSE_FEEDBACK_PHASES,
    chartNote: 'The questions are the Course Feedback form. The 7:30 PM time and the Cc list are the job\'s schedule and CC Recipients in Scheduler (Auto Send Class Evaluation to Trainers). Reviews need the storefront review API settings on the server. Classes held on the website only (C codes) collect and publish their feedback there.',
    updated: '30 Dec 2026',
    // Summary only: the detail page draws COURSE_FEEDBACK_PHASES, which is the source of truth.
    steps: [
      { title: 'Learner submits the Course Feedback', detail: '', type: 'action' },
      { title: 'The TMS sends it to the website at once', detail: '', type: 'action' },
      { title: 'Average 3 stars or above: published as a course review; below: held as Pending', detail: '', type: 'logic' },
      { title: '7:30 PM: the Class Evaluation is emailed to the class trainer(s)', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/feedback-form/submit', description: 'The public Course Feedback form (/feedback/<class>)' },
      { method: 'POST', url: '/api/mobile/feedback', description: 'The mobile app\'s Course Feedback' },
      { method: 'POST', url: 'lms_feedback_review_api.php', service: 'Storefront website', description: 'Takes one response as a course review (STOREFRONT_REVIEW_API_URL / _KEY); the response id keeps it to one review' },
      { method: 'POST', url: '/api/external/auto-send-class-evaluation', description: 'The daily 7:30 PM job (x-api-key): the trainer\'s email, then any review not sent yet' },
    ],
    dbTables: [
      { name: 'feedback_form_response', description: 'Each learner\'s Course Feedback, its review (storefront_review_status / _id / _at) and trainer_emailed_at' },
      { name: 'workflow_execution_stop', description: 'A response staff stopped on the Execution tab (feedback:<id>)' },
    ],
  },
  {
    id: 'class-evaluation',
    category: 'training',
    title: 'Class Evaluation Subflow',
    icon: '📝',
    color: 'border-info bg-info-bg',
    description: 'Called by Delivery and Assessment Agentic Flow: every evening at 7:30 PM, the learners\' Course Feedback of each class that ended that day, and any late feedback, goes to the class trainer, anonymised, Cc the job\'s CC Recipients in Scheduler. Any response whose course review has not reached the storefront website yet is sent there in the same run.',
    flowChart: 'class-evaluation-subflow',
    updated: '30 Dec 2026',
    // Summary only: the detail page draws TrainingDeliveryFlowChart with CLASS_EVALUATION_SUBFLOW_PHASES, which is the source of truth.
    steps: [
      { title: 'Every day at 7:30 PM: classes that ended today with Course Feedback, and late feedback of the last 14 days', detail: '', type: 'logic' },
      { title: 'Compile the ratings and comments, learners anonymised as Learner 1, Learner 2 …', detail: '', type: 'action' },
      { title: 'Email To the class trainer(s), Cc the job\'s CC Recipients in Scheduler', detail: '', type: 'email' },
      { title: 'Send any course review that has not reached the storefront website yet', detail: '', type: 'success' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/auto-send-class-evaluation', description: 'The daily 7:30 PM job (x-api-key): emails classes that ended today and late feedback, then sends the reviews not sent yet' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The Class Evaluation email, one per class' },
      { method: 'POST', url: 'lms_feedback_review_api.php', service: 'Storefront website', description: 'Posts one response as a review on the course page (STOREFRONT_REVIEW_API_URL / _KEY); the response id keeps it to one review' },
    ],
    emailTemplates: [
      { name: 'Class Evaluation', email: 'Class Evaluation (trainer)', path: 'Scheduler → Auto Send Class Evaluation to Trainers → CC Recipients', description: 'Built by the job from the Course Feedback form\'s questions; the Cc list is the job\'s CC Recipients (blank = the Feedback Email CC)' },
    ],
    dbTables: [
      { name: 'feedback_form_response', description: 'Each learner\'s Course Feedback; trainer_emailed_at (emailed once) and storefront_review_status / _id / _at (the review)' },
      { name: 'feedback_form_template', description: 'The rating and comment questions, in order' },
      { name: 'course_run_trainer', description: 'The class trainer(s) the email goes to (else the run\'s TPGateway trainer)' },
      { name: 'scheduler_config', description: 'The job\'s schedule and its CC Recipients (alert_recipients)' },
    ],
  },
  {
    id: 'certificate',
    category: 'training',
    title: 'Certificate Subflow',
    icon: '🎓',
    color: 'border-green-500 bg-success-bg',
    description: 'Called by Delivery and Assessment Agentic Flow: every day at 6:30 PM, each learner of a class that ends that day who attended at least 60% gets the Certificate of Achievement (assessment is not checked), saved in Google Drive and emailed To that learner alone, Cc the Operations team.',
    flowChart: 'certificate-subflow',
    updated: '18 Dec 2026',
    // Summary only: the detail page draws TrainingDeliveryFlowChart with CERTIFICATE_SUBFLOW_PHASES, which is the source of truth.
    steps: [
      { title: 'Every day at 6:30 PM: funded classes whose last day is today, not Cancelled', detail: '', type: 'logic' },
      { title: 'Each learner with a TMS enrolment on the class who attended at least 60% (Company Settings) and has no certificate yet; a class member with no TMS enrolment is listed in the job log instead', detail: '', type: 'logic' },
      { title: 'Create the Certificate of Achievement and save it in Google Drive', detail: '', type: 'storage' },
      { title: 'One email per learner, To that learner (TMS email, plus the SSG-registered email when different), Cc the Operations team; a failed email makes the workflow show Stopped', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/auto-create-certificates', description: 'The daily 6:30 PM job (x-api-key): certificates and emails for classes ending today; date in the body runs one class end date' },
      { method: 'POST', url: '/api/external/certificates/issue', description: 'Issue one learner\'s certificate (x-api-key), with a preview mode' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The Congratulations and Certificate email, one per learner' },
    ],
    emailTemplates: [
      { name: 'Certificate Email', email: 'Congratulations and Certificate of Achievement', path: 'Training Provider → Templates → Certificate Email', description: 'One email per learner with their own certificate attached; Cc the template\'s Cc list and the Operations team' },
    ],
    dbTables: [
      { name: 'enrollment', description: 'The class member and the certificate link (certificate)' },
      { name: 'course_attendance', description: 'Present marks per session, for the attendance minimum' },
      { name: 'certificate_delivery_log', description: 'Each certificate email: sent, failed or uncertain, so nobody gets it twice' },
      { name: 'auto_create_certificates_log', description: 'What each daily run did, learner by learner: created, skipped or error' },
      { name: 'staff_team_member', description: 'The Operations team the email is copied to' },
    ],
  },
  // Finance (user request, 2026-12-17): each one an animated chart (components/training-provider/financeFlowPhases.ts) that
  // draws what the code does today; the steps here are the card summary only.
  {
    id: 'proforma-invoice',
    category: 'finance',
    title: 'Proforma Invoice Subflow',
    icon: '🧾',
    color: 'border-amber-500 bg-warning-bg',
    description: 'A learner chooses SkillsFuture Credit on the SWDA or IBF Personal Form → QuickBooks makes the proforma as an Estimate in the invoice\'s format (course fee, less the WSQ subsidy, add GST, net fee to pay; no SkillsFuture Credit line) → the learner downloads its PDF on the form, with a copy on their Billing History, and goes back to the form to submit the SkillsFuture Credit claim. A self-sponsored website order that came with every learner detail, Yes to SkillsFuture Credit and the amount to claim skips the form: its proforma is emailed to the learner, who is enrolled and placed in the class at once. These are the only two triggers.',
    flowChart: 'phases',
    phases: PROFORMA_INVOICE_PHASES,
    chartNote: 'The proforma is a QuickBooks Estimate and its PDF is the one QuickBooks prints; nothing is drawn in the TMS. Active with no job: the SWDA / IBF Personal Form, and a website order that skipped it with SkillsFuture Credit = Yes, are its only triggers (no sweep, no enrolment proforma, no Finance Generate). The SkillsFuture Credit claim and its SSG check are the form\'s step (Website Registration - Personal Subflow); a skipped form\'s learner claims from the emailed proforma, and the enrolment never waits for the claim. Finance\'s Send Email (older enrolment proformas) wording and Cc are Training Provider → Templates → Proforma Invoice Email.',
    updated: '20 Dec 2026',
    steps: [
      { title: 'SkillsFuture Credit: Yes on the SWDA or IBF Personal Form, or at checkout on a website order that skips the form (the only triggers)', detail: '', type: 'action' },
      { title: 'QuickBooks Estimate: course fee, less WSQ subsidy, add GST, net fee to pay; its PDF on the form and on Billing History', detail: '', type: 'storage' },
      { title: 'Back to the form, which takes the SkillsFuture Credit claim; a skipped form: emailed to the learner, who is enrolled at once', detail: '', type: 'action' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/public/enrolment-request', description: 'The Personal form, action proforma: the QuickBooks Estimate and its PDF' },
      { method: 'POST', url: 'estimate · estimate/{id}/pdf', service: 'QuickBooks', description: 'Create or update the Estimate (POST), then download its PDF (GET)' },
      { method: 'GET', url: '/api/public/proforma/{id}?k={signature}', description: 'The proforma PDF (QuickBooks\' copy; signed link; download=1 to save it)' },
      { method: 'GET', url: '/api/billing/billing-history', description: 'The learner\'s Billing History, every proforma included' },
      { method: 'POST', url: '/api/finance/invoice/send-proforma-email?stream=true', description: 'Send Email: an existing proforma link to each chosen learner' },
    ],
    emailTemplates: [
      { name: 'Proforma Invoice Email', email: 'Proforma invoice email', path: 'Training Provider → Templates → Proforma Invoice Email', description: 'Sent when Finance presses Send Email, with the proforma link; To the learner, Cc the template\'s CC' },
    ],
    dbTables: [
      { name: 'proforma_invoice', description: 'Every proforma: the QuickBooks Estimate id, its PDF, the figures, the learner, and the SkillsFuture Credit Claim ID with its SSG status' },
      { name: 'enrolment_detail_request', description: 'The Personal form: sfc_claim_id, sfc_claim_status, sfc_claim_verified, proforma_id' },
      { name: 'enrollment', description: 'pro_forma_url: an older enrolment proforma, still listed and sent by Finance (no new ones are made there)' },
    ],
  },
  {
    id: 'personal-invoice',
    category: 'finance',
    title: 'Invoice Generation Subflow',
    icon: '📄',
    color: 'border-blue-500 bg-info-bg',
    description: 'Called by Direct Application and Web Registration once a self-sponsored learner is enrolled on TPGateway → QuickBooks makes up to three invoices: the net fee after the WSQ subsidy and SFC claim (TC<yy>-<mmdd>-<last 6 of the enrolment ID>), the SWDA or IBF grant (numbered by the grant ID) and the SFC claim, if any (SFC-<application ID> for a Direct Application; a website order\'s is numbered by its SkillsFuture Credit claim ID) → Direct Application PDFs saved to Google Drive (a website order\'s are read from QuickBooks) → the learner gets the net fee invoice and Finance the grant and SFC invoices, once the claim ID is in.',
    flowChart: 'phases',
    phases: INVOICE_CREATION_PHASES,
    chartNote: 'Formerly the Invoice Creation Subflow. The invoices are made through the QuickBooks Online Accounting API v3 from the TMS server. The switches (Auto generate QuickBooks invoice, invoice ID sync, invoice emails, website order invoices) are in Company Settings and Training Provider → Templates → Order Enrolment Emails. Red boxes are escalations: staff are told.',
    updated: '21 Dec 2026',
    steps: [
      { title: 'Called by Direct Application or Web Registration (Personal) after the TPGateway enrolment, or Generate Invoice', detail: '', type: 'action' },
      { title: 'Needs the enrolment ID, the SSG grant, the course fee and the QuickBooks product; else it waits and staff are alerted', detail: '', type: 'logic' },
      { title: 'QuickBooks: net fee invoice TC<yy>-<mmdd>-<last 6>, grant invoice <grant ID> to WSG, SFC invoice to WSG, only with SFC (SFC-<application ID>; a website order: its SkillsFuture Credit claim ID); Direct Application PDFs to Google Drive', detail: '', type: 'storage' },
      { title: 'Learner gets the net fee invoice (Cc Finance); Finance gets the grant and SFC invoices', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/admin/da-generate-invoice', description: 'Generate Invoice on View Direct Application or Finance → All Course Runs' },
      { method: 'POST', url: '/api/external/da-invoice-ids', description: 'Add the SkillsFuture Credit claim ID to issued invoices (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/da-invoice-numbers', description: 'Save the numbers of grant and SkillsFuture Credit invoices the TMS holds only by id, read from QuickBooks (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/da-invoice-emails', description: 'The invoice emails to the learner and Finance (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/order-invoices', description: 'Invoices of self-sponsored website orders (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/admin/run-auto-generate-da-invoices', description: 'The manual Direct Application invoice sweep: invoices every enrolled application that has none, even with Auto generate QuickBooks invoice off; a failed invoice is not retried by the scheduled run' },
      { method: 'GET', url: '/v3/company/{realmId}/query', service: 'QuickBooks', description: 'Finds the customer, the product (SKU = course code), the term and any invoice already holding the number' },
      { method: 'POST', url: '/v3/company/{realmId}/invoice', service: 'QuickBooks', description: 'Creates the net fee, grant and SkillsFuture Credit invoices; with sparse: true adds the PO# or the claim ID' },
      { method: 'GET', url: '/v3/company/{realmId}/invoice/{id}/pdf', service: 'QuickBooks', description: 'The invoice PDF for Google Drive and the emails' },
      { method: 'POST', url: 'files.create', service: 'Google Drive', description: 'Saves each Direct Application invoice PDF' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The invoice emails' },
    ],
    emailTemplates: [
      { name: 'Direct Application invoice to learner', email: 'Invoice to the learner (Direct Application)', path: 'Training Provider → Templates → Order Enrolment Emails → Direct Application flow', description: 'The learner\'s invoice with the enrolment ID, grant ID, claim ID and net fee; Cc the Finance team' },
      { name: 'Direct Application invoices to Finance', email: 'Grant and SFC invoices to Finance (Direct Application)', path: 'Training Provider → Templates → Order Enrolment Emails → Direct Application flow', description: 'The grant and SkillsFuture Credit invoices in one email' },
      { name: 'Website order invoice to learner', email: 'Invoice to the learner (website order)', path: 'Training Provider → Templates → Order Enrolment Emails', description: 'The same for a self-sponsored website order' },
      { name: 'Website order invoices to Finance', email: 'Grant and SFC invoices to Finance (website order)', path: 'Training Provider → Templates → Order Enrolment Emails', description: 'The grant and SkillsFuture Credit invoices of a website order' },
    ],
    dbTables: [
      { name: 'da_application', description: 'Each Direct Application with its enrolment ID, grant ID, SkillsFuture claim ID, and the QuickBooks IDs and numbers of its three invoices, with their Drive links' },
      { name: 'invoice_jobs', description: 'Every finished invoice, read by the learner\'s Billing History' },
      { name: 'ssg_grants', description: 'The SSG grant of each enrolment' },
      { name: 'order_intake / enrolment_detail_request', description: 'A website order\'s invoice IDs and its learner\'s SkillsFuture Credit claim ID' },
      { name: 'da_invoice_email_log / order_invoice_email_log', description: 'Each invoice email, so none goes twice' },
      { name: 'da_invoice_id_sync', description: 'Each invoice the claim ID was added to' },
    ],
  },
  {
    id: 'company-invoice',
    category: 'finance',
    title: 'Company Invoice Subflow',
    icon: '🏢',
    color: 'border-violet-500 bg-violet-50 dark:bg-violet-900/10',
    description: 'A company\'s learners are enrolled on TPGateway from the Company SWDA form → once every learner has an enrolment ID and a grant, QuickBooks makes one company invoice per class and a grant invoice per learner (and the Enhanced SFEC invoice when the company claims it) → the invoice is emailed to the company contact.',
    flowChart: 'phases',
    phases: COMPANY_INVOICE_PHASES,
    chartNote: 'The invoice email switch is Company Application → Auto-send invoice email; the Enhanced SFEC emails are templates in Training Provider → Templates → Order Enrolment Emails. Red boxes are escalations: staff are told.',
    updated: '18 Dec 2026',
    steps: [
      { title: 'Company form complete: learners enrolled on TPGateway, result to Finance', detail: '', type: 'action' },
      { title: 'Every learner needs an enrolment ID and a grant, the course a fee; else the invoice is held', detail: '', type: 'logic' },
      { title: 'QuickBooks: company found or created, one company invoice, a grant invoice per learner, Enhanced SFEC when claimed', detail: '', type: 'storage' },
      { title: 'Invoice emailed to the company contact', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/admin/supporting-documents-zip', description: 'Enrol all learners on the supporting documents page' },
      { method: 'POST', url: '/api/admin/ca-verify-and-send', description: 'Check Supporting Document for one learner' },
      { method: 'POST', url: '/api/admin/ca-run-pipeline', description: 'Run the company pipeline: enrolment, grants, invoices' },
      { method: 'POST', url: '/api/external/auto-resume-company-applications', description: 'Pick up company applications that stopped part way (x-api-key)' },
      { method: 'POST', url: '/api/finance/sfec-claims', description: 'Record an Enhanced SFEC claim; action invoice makes its invoices (dryRun default true)' },
      { method: 'POST', url: 'invoice', service: 'QuickBooks', description: 'Creates the company, grant and Enhanced SFEC invoices; finds or creates the company' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The invoice email to the company and the SFEC emails' },
    ],
    emailTemplates: [
      { name: 'Company invoice email', email: 'Company invoice email', path: 'Company Application → Auto-send invoice email', description: 'The invoice to the company contact, once the documents are verified' },
      { name: 'Enhanced SFEC: net fee invoice to the company', email: 'Enhanced SFEC: net fee invoice to the company', path: 'Training Provider → Templates → Order Enrolment Emails', description: 'The updated net-fee invoice, once per SFEC claim; Cc Finance' },
      { name: 'Enhanced SFEC invoice to Finance', email: 'Enhanced SFEC invoice to Finance', path: 'Training Provider → Templates → Order Enrolment Emails', description: 'The SFEC invoice, once per claim' },
    ],
    dbTables: [
      { name: 'company_application', description: 'One row per learner: enrolment, grant and invoice IDs' },
      { name: 'order_intake_company_submission', description: 'The company form and its supporting documents' },
      { name: 'employer_qbo_alias', description: 'The company\'s QuickBooks customer, found by UEN' },
      { name: 'sfec_claim / sfec_claim_trainee', description: 'Enhanced SFEC claims recorded by Finance' },
      { name: 'ssg_grants', description: 'The SSG grant of each learner' },
    ],
  },
  {
    id: 'invoice-due-dates',
    category: 'finance',
    title: 'Invoice Due Date Check Agentic Flow',
    icon: '📆',
    color: 'border-teal-500 bg-success-bg',
    description: 'Every day at 7:30 AM the TMS reads every open invoice in QuickBooks → works out its due date by the rule for its type → emails the Finance team the new ones that are wrong, with an Excel list.',
    flowChart: 'phases',
    phases: INVOICE_DUE_DATE_PHASES,
    chartNote: 'The check only reports: it never changes an invoice. New invoices made by the TMS, and by the Create form in Finance → Quickbooks → Invoices, already get their due date from the same rules.',
    updated: '2 Jan 2027',
    steps: [
      { title: 'Read every open invoice from QuickBooks and find its class', detail: '', type: 'action' },
      { title: 'Compare its due date with the rule for its type', detail: '', type: 'logic' },
      { title: 'Email the Finance team the new findings, once per invoice', detail: '', type: 'action' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/invoice-due-date-check', description: 'The same check; a preview (no email, nothing saved) unless dryRun is false' },
      { method: 'POST', url: '/api/quickbooks/proxy', description: 'Reads the open invoices' },
    ],
    dbTables: [
      { name: 'invoice_due_date_finding', description: 'Which findings Finance was already told about' },
      { name: 'workflow_execution', description: 'Every run, for the Execution tab' },
    ],
  },
  {
    id: 'receipt',
    category: 'finance',
    title: 'Receipt Agentic Flow',
    icon: '🧾',
    color: 'border-emerald-500 bg-success-bg',
    description: 'A payment comes in → it is recorded against its invoice in QuickBooks (SFC Payment Sync, or Finance → Quickbooks → Payments) → Finance sends the payment receipt from QuickBooks. The TMS does not make receipts yet.',
    flowChart: 'phases',
    phases: RECEIPT_PHASES,
    chartNote: 'Receipts in the TMS are not built yet: Finance → Invoices → Receipt is a placeholder, and the Auto Send Receipt switch and Receipt Template ID in Company Settings are not used.',
    updated: '18 Dec 2026',
    steps: [
      { title: 'A payment comes in', detail: '', type: 'action' },
      { title: 'Recorded against its invoice in QuickBooks', detail: '', type: 'storage' },
      { title: 'Finance sends the receipt from QuickBooks; TMS receipts not built yet', detail: '', type: 'warning' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/quickbooks/proxy', description: 'Finance → Quickbooks → Payments: find, create, PDF, send, void a payment' },
      { method: 'POST', url: 'payment', service: 'QuickBooks', description: 'Records a payment against its invoice' },
    ],
    dbTables: [
      { name: 'training_provider', description: 'auto_send_receipt and receipt_template_url: saved, not used yet' },
    ],
  },
  {
    id: 'billing-history',
    category: 'finance',
    title: 'Billing History Agentic Flow',
    icon: '💰',
    color: 'border-orange-500 bg-warning-bg',
    description: 'The proforma and invoice flows record each document → the learner opens Profile menu → Billing History and sees, per class, the Proforma Invoice and the Personal Invoice (or Pending) and their Direct Application invoices; when staff (Admin, Training Provider, Finance) open it, every Google Drive link is checked and a deleted file is cleared.',
    flowChart: 'phases',
    phases: BILLING_HISTORY_PHASES,
    chartNote: 'The page is built from the proformas (proforma_invoice; older ones are the enrolment\'s link) and the finished invoice jobs, one per enrolment, so grant and SFC invoices are not listed; the old billing_history table is not written by any code. There is no company Billing History.',
    updated: '18 Dec 2026',
    steps: [
      { title: 'Each proforma recorded (older ones as the enrolment\'s link); each invoice recorded as a finished invoice job', detail: '', type: 'storage' },
      { title: 'Learner opens Billing History: Proforma, Personal Invoice or Pending, Direct Application invoices', detail: '', type: 'action' },
      { title: 'When staff open it, every Drive link is checked; a deleted file is cleared and taken off the list', detail: '', type: 'logic' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/billing/billing-history?userId={ID}', description: 'The learner\'s documents, class by class' },
      { method: 'GET', url: '/api/billing/verify-drive', description: 'Checks one document\'s Google Drive link (Admin, Training Provider, Finance; a deleted file is cleared)' },
      { method: 'GET', url: '/api/billing/invoice-pdf', description: 'A website order invoice PDF, read from QuickBooks' },
    ],
    dbTables: [
      { name: 'proforma_invoice', description: 'Every proforma made from the Personal form' },
      { name: 'enrollment', description: 'The proforma link of older classes (pro_forma_url)' },
      { name: 'invoice_jobs', description: 'Every finished invoice: Consolidated Finance, Direct Applications, website orders, SFC import' },
    ],
  },
  {
    id: 'payroll',
    category: 'finance',
    title: 'Trainer Payroll Agentic Flow',
    icon: '💵',
    color: 'border-rose-500 bg-danger-bg',
    description: 'A class completes → it is added to the payroll records: a non-WSQ (C-code) class when it completes on the SG storefront (ai-mms), a WSQ (TGS-) class when it completes on the TMS, each with its course, course run ID, dates, attendance, trainer and estimated payout (tier % of the course fee) → Payroll reviews it and marks it paid → a supplier bill for the trainer is posted to QuickBooks → the trainer sees it in Trainer Payout History.',
    flowChart: 'phases',
    phases: PAYROLL_PHASES,
    chartNote: 'Payroll runs for a tenant with Payroll switched on (Company Settings); the tiers are its payroll tiers. A class triggers its own payroll record when it completes: a WSQ class when its last session ends on the TMS, a non-WSQ class when the storefront tells the TMS it is done. One Scheduler job, the daily sanity check at 11:45 PM, adds any class a trigger missed. No email: a failed bill shows on Billing Invoices.',
    updated: '21 Dec 2026',
    steps: [
      { title: 'WSQ class completes on the TMS (its last session ends): a Pending row for each trainer on it (course_run_trainer) with course, course run ID, dates, SSG enrolment, SSG e-attendance, manual attendance and estimated payout', detail: '', type: 'action' },
      { title: 'Non-WSQ class completes on ai-mms, which tells the TMS: a Pending row with course, course run ID, dates, attendees, trainer and estimated payout', detail: '', type: 'action' },
      { title: 'Daily sanity check (11:45 PM): every class completed in the last 7 days is in payroll, a missing one is added', detail: '', type: 'logic' },
      { title: 'Pax = Confirmed SSG enrolments who took e-attendance; payout = course fee × pax × tier %', detail: '', type: 'logic' },
      { title: 'Payroll reviews and marks paid (Completed)', detail: '', type: 'action' },
      { title: 'Supplier bill for the trainer posted to QuickBooks; trainer sees it in Payout History', detail: '', type: 'storage' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/payroll/payouts', description: 'The Payout List; makes the payout rows of completed WSQ classes not in payroll yet' },
      { method: 'POST', url: '/api/external/ai-mms-class-completed', description: 'The storefront tells the TMS a non-WSQ class is done: one payroll row (dryRun default true)' },
      { method: 'POST', url: '/api/external/payroll-sanity-check', description: 'The daily check that every completed class, WSQ and non-WSQ, is in payroll; adds the missing ones (dryRun default true, days)' },
      { method: 'POST', url: '/api/external/wsq-payroll-class-completed', description: 'Payroll rows for completed WSQ classes, by hand (dryRun default true, days)' },
      { method: 'POST', url: '/api/external/ai-mms-payroll-pull', description: 'Payroll rows for completed non-WSQ classes read from ai-mms, by hand (dryRun default true)' },
      { method: 'PUT', url: '/api/payroll/payouts/{id}', description: 'Edit a payout or change its status (Pending, Completed, Cancelled)' },
      { method: 'GET', url: '/api/payroll/manual-classes', description: 'Non-WSQ classes typed in by hand (POST adds one)' },
      { method: 'GET', url: '/api/payroll/bills', description: 'Billing Invoices: the trainer bills and their QuickBooks status' },
      { method: 'POST', url: '/api/payroll/bills/{id}', description: 'Retry a failed bill (DELETE removes it)' },
      { method: 'POST', url: '/api/payroll/bills/regenerate', description: 'Raise a bill again; rebuild replaces it when the amount changed' },
      { method: 'GET', url: '/api/payroll/tiers', description: 'The payroll tiers and the Payroll switch (PUT saves them)' },
      { method: 'POST', url: '/api/payroll/recalculate-pax', description: 'Put pending payouts on today\'s pax (dryRun default true)' },
      { method: 'GET', url: '/api/trainer/{id}/payout-history', description: 'Trainer Payout History' },
      { method: 'POST', url: 'bill', service: 'QuickBooks', description: 'Posts the trainer\'s supplier bill; deletes it when a payout is put back' },
    ],
    dbTables: [
      { name: 'trainer_payout', description: 'One row per class and trainer: pax, fee, %, estimated and actual payout, status, payment date' },
      { name: 'trainer_bill', description: 'The QuickBooks bill of each paid payout: pending, posted, failed or voided' },
      { name: 'payroll_manual_class', description: 'Non-WSQ classes: one row per completed ai-mms class (ai_mms_class_code = its course run ID), and older ones typed in by hand' },
      { name: 'payroll_pax_recalc_log', description: 'Every pax change made by Recalculate Pax' },
      { name: 'training_provider', description: 'payroll_enabled and payroll_tiers' },
    ],
  },
  {
    id: 'lesson-delivery',
    category: 'training',
    title: 'Delivery and Assessment Agentic Flow',
    icon: '📚',
    color: 'border-purple-500 bg-purple-50 dark:bg-purple-900/10',
    description: 'The trainer\'s class routine: both attendances every session, a quiz per topic, Course Feedback and TRAQOM, the assessment, the signed ASR and the roster ticks before grading Competent; on the last day the signed ASR and attendance sheet (7 PM) go to the trainer, the Class Evaluation Subflow sends the Class Evaluation (7:30 PM) and posts the course reviews on the website, every class\'s Google Meet recording is saved in its class folder on Google Drive (hourly), and the Certificate Subflow sends the Certificate of Achievement (6:30 PM).',
    flowChart: 'training-delivery',
    updated: '30 Dec 2026',
    steps: [
      { title: '1. Trainer Receives Class Assignment', detail: 'After accepting the trainer invitation (or being manually assigned), the trainer can see the class under "My Classes" in the TMS portal. The class card shows course title, dates, class type (Physical/Virtual/Hybrid), and Google Meet link if virtual.', type: 'action' },
      { title: '2. Access Courseware & Resources', detail: 'Trainer clicks "View Class" to access the Course Detail page. This includes: Courseware Link, Lesson Plan, Learner Guide, Facilitator Guide, Trainer Slides, and Assessment materials. All resources are linked from Google Drive.', type: 'action' },
      { title: '3. Review the Class Guide', detail: 'From Trainer Guides in the sidebar, the trainer opens the Physical, Virtual or Hybrid Class Guide for the class\'s mode: what to do before, during and after each session.', type: 'logic' },
      { title: '4. Track Learning Units & Subtopics', detail: 'During delivery, the trainer can bookmark completed subtopics using the learning unit tracker. This helps track progress through the curriculum and resume from the right place on multi-day courses.', type: 'action' },
      { title: '5. Take E-Attendance', detail: 'For each session, the trainer takes digital attendance via the E-Attendance feature. This records: date, time, learner presence, and generates a digital attendance record linked to the SSG Digital Attendance ID.', type: 'action' },
      { title: '6. Virtual Class Delivery', detail: 'For Virtual or Hybrid classes, the Google Meet link is displayed in the Course Detail page under the Google Meet section. Trainer and learners can join directly from the portal.', type: 'logic' },
      { title: '7. Class Completion', detail: 'After the last session, the class end date passes and the status moves to "Completed". The trainer can then proceed to assessment grading. Training hours are automatically tracked in the Training Hours page.', type: 'success' },
      { title: '8. Assessment Setup', detail: 'The course developer adds the course\'s assessments: title and category (Written Exam, Online Exam, Project, Assignments, Oral Interview, Demonstration, Practical Exam, Role Play, Oral Questioning). Assessments are linked to the course record.', type: 'action' },
      { title: '9. Publish Assessments', detail: 'Admin or developer publishes assessments for a specific course run. This makes the assessments visible to the assigned trainer. Published assessment methods are stored per course run.', type: 'action' },
      { title: '10. Review Assessment Guide', detail: 'Trainer opens the Assessment Guide from the sidebar to review: assessment criteria, marking rubrics, grading scales, and submission requirements before conducting assessments.', type: 'logic' },
      { title: '11. Conduct Assessment', detail: 'During or after the class, the trainer conducts assessments. For written assessments, learners submit via the portal. For practical assessments, the trainer evaluates in-person and records results.', type: 'action' },
      { title: '12. Grade Submissions', detail: 'From "Assessment Grading" in the sidebar, the trainer opens the class roster, checks each learner\'s ticks (WA, PP, CF, TQ, AS, ASR) and sets the grade: Competent, Not Yet Competent or Pending. The roster does not block Competent when a tick is missing.', type: 'action' },
      { title: '13. Record Results', detail: 'The grade is saved on the learner\'s enrolment (assessment status). The learner\'s uploads are kept per class (link_assessment_submission) in their Google Drive folder, and the assessor signs the assessment papers only (PDF, DOCX, ODT, Pages, Google Docs); other uploads are evidence.', type: 'storage' },
      { title: '14. View Past Assessments', detail: 'Trainer can review past assessment results from "Past Assessment" in the sidebar. Admin can view all assessment results from the class detail view and generate assessment summary reports.', type: 'success' },
      { title: '15. Assessment Records in Google Drive', detail: 'On the class\'s first day (2 PM job auto_create_trainer_folders) the class folder is created under <course folder> / Assessment Records, named by its date and trainer, with its Assessment Summary Records folder; each learner\'s uploads go into their own learner folder inside it.', type: 'storage' },
    ],
    dbTables: [
      { name: 'assessment', description: 'The course\'s assessments: title and category' },
      { name: 'enrollment', description: 'The learner\'s place in the class and their grade (assessment_status)' },
      { name: 'link_assessment_submission', description: 'Each learner upload for the class, with its Google Drive file and the assessor\'s signature' },
      { name: 'course_attendance', description: 'Every session\'s attendance mark and who set it (check-in, trainer, SSG)' },
      { name: 'assessment_summary_record', description: 'Each learner\'s signed Assessment Summary Record' },
      { name: 'funded_class_email_log', description: 'Which class email went to whom, so nobody gets it twice' },
    ],
  },
  {
    id: 'support-ticketing',
    category: 'general',
    title: 'Support Ticketing Agentic Flow',
    icon: '🎫',
    color: 'border-pink-500 bg-pink-50 dark:bg-pink-900/10',
    description: 'A user raises a ticket on Help & Support → it is saved as Open with its ticket number → support is emailed and the user gets an acknowledgement → staff reply in the ticket\'s thread (Open becomes In Progress, the reply is emailed to the user) → the user replies in the same thread → staff set it Resolved or Closed.',
    flowChart: 'phases',
    phases: SUPPORT_TICKET_PHASES,
    chartNote: 'No Scheduler job: every step runs when the user or the staff act. Support emails go to the support email of Company Settings, else the company email.',
    updated: '22 Dec 2026',
    steps: [
      { title: '1. Learner Raises Ticket', detail: 'From the Help & Support page, a learner clicks "Raise a New Ticket". The learner fills out a form containing the subject, category (General, Course, Payment, Technical, LMS, TMS, Courseware, Certificate, Claim, Other), and details of their query.', type: 'action' },
      { title: '2. System Processes Ticket', detail: 'A unique ticket number (e.g. TKT-000001) is automatically generated. The ticket is immediately saved to the database with a default status of "Open".', type: 'logic' },
      { title: '3. Notifications Sent', detail: 'An email is dispatched to the admin (via the support email configured in Company Settings) to notify them of the new ticket, and an acknowledgement email is sent to the learner directly.', type: 'email' },
      { title: '4. Admin Reviews and Responds', detail: 'From the Support Tickets admin sidebar, the admin views the central list of tickets. Clicking the ticket opens the detail view where the admin can type a response to the learner.', type: 'action' },
      { title: '5. Ticket Status Updates', detail: 'Upon an admin submitting a reply, the ticket status automatically transitions from "Open" to "In Progress". The admin can manually change the status to "Resolved" or "Closed" via the dropdown menu.', type: 'logic' },
      { title: '6. Learner Receives Support', detail: 'The learner gets the response directly within the same Help & Support interface. A threaded conversation is built allowing continuous communication until the ticket is marked Closed.', type: 'success' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/tickets/create', description: 'Learner raises a new ticket and sends initial emails' },
      { method: 'GET', url: '/api/tickets/list', description: 'Fetch all tickets (admins see all, learners see their own)' },
      { method: 'GET', url: '/api/tickets/detail', description: 'Retrieve ticket info and conversation thread' },
      { method: 'POST', url: '/api/tickets/reply', description: 'Post responses and auto-updates status' },
      { method: 'PUT', url: '/api/tickets/update-status', description: 'Manually change ticket status' }
    ],
    dbTables: [
      { name: 'support_ticket', description: 'Main ticket entry with generated ticket_number and status' },
      { name: 'support_ticket_reply', description: 'Threaded conversation logs attached to a ticket.' },
    ],
  },
  {
    id: 'ssg-process-steps',
    category: 'general',
    title: 'SSG Process Steps Agentic Flow',
    icon: '🏛️',
    color: 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/10',
    description: 'Complete SSG WSQ process from Course Dashboards to Certificates — all 13 stages of the WSQ workflow.',
    externalUrl: 'https://alfredang.github.io/ssgwsqprocess/index.html',
    steps: [
      { title: '1. Course Dashboards', detail: 'Overview of course management dashboards and key metrics. Access the SSG portal to view course listings, approval statuses, and training provider performance indicators.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#course-dashboards' },
      { title: '2. Course Applications', detail: 'Managing and processing course applications. Submit new course applications to SSG for approval, track application status, and manage required documentation.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#course-applications' },
      { title: '3. Course Runs', detail: 'Setting up and administering course runs. Create course runs on the TPGateway portal with session dates, venues, trainers, and vacancy information.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#course-runs' },
      { title: '4. Grant Calculator', detail: 'Calculating eligible training grants. Use the SSG grant calculator to determine funding amounts for different learner categories (SC, PR, MCES-eligible).', type: 'logic', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#grant-calculator' },
      { title: '5. Trainee Enrolment', detail: 'Enrolling trainees into approved courses. Process enrolment through the SSG portal, verify learner eligibility, and submit enrolment records.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#trainee-enrolment' },
      { title: '6. Attendance', detail: 'Recording and managing trainee attendance. Submit digital attendance records to SSG, track attendance rates, and manage makeup sessions.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#attendance' },
      { title: '7. Assessments', detail: 'Conducting assessments and recording results. Manage WSQ assessments, record competency outcomes (C/NYC), and submit results to SSG.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#assessments' },
      { title: '8. Grants', detail: 'Applying for and managing training grants. Submit grant applications to SSG, track approval status, and manage grant disbursement.', type: 'logic', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#grants' },
      { title: '9. Claims', detail: 'Submitting and tracking grant claims. File claims for approved grants, upload supporting documents, and monitor claim processing status.', type: 'action', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#claims' },
      { title: '10. Outcome Submission', detail: 'Submitting training outcomes and competency results. Submit final training outcomes to SSG including assessment results and completion status.', type: 'success', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#outcome-submission' },
      { title: '11. Financial Transactions', detail: 'Viewing and managing financial transactions. Track grant disbursements, reconcile payments, and monitor financial records on the SSG portal.', type: 'logic', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#financial-transactions' },
      { title: '12. Refunds', detail: 'Processing refund requests and adjustments. Handle grant refunds, process overpayment returns, and manage financial adjustments with SSG.', type: 'warning', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#refunds' },
      { title: '13. Certificates', detail: 'Generating and issuing training certificates. Issue WSQ certificates to competent learners, manage certificate records, and handle re-issuance requests.', type: 'success', url: 'https://alfredang.github.io/ssgwsqprocess/steps.html#certificates' },
    ],
  },
  {
    id: 'class-processes',
    category: 'training',
    title: 'Pre Class Info Agentic Flow',
    icon: '📅',
    color: 'border-sky-500 bg-info-bg',
    description: 'The scheduled emails before a funded class: Class Confirmation 7 days ahead and Welcome to TMS 3 days ahead (by 9 AM on the class day at the latest) to the learners of every class with a learner that is not Cancelled, trainer or not, and to the trainers of a Confirmed class; learners who join later are caught up by the same daily jobs, and a trainer set up late gets the welcome at once. The class itself, the after-class emails and the certificate are the Delivery and Assessment Agentic Flow.',
    flowChart: 'class-processes',
    updated: '18 Dec 2026',
    steps: [
      { title: '1. Class Confirmation, 7 days in advance', detail: 'Daily at 10 AM. One email per funded class with a learner that is not Cancelled (a trainer is not needed), learners in Bcc; the trainers of a Confirmed class get the Trainer Class Confirmation.', type: 'email' },
      { title: '2. Welcome to TMS, 3 days in advance', detail: 'Daily at 7 AM and 10 AM, never after 9 AM on the class day. One email per class with a learner, learners in Bcc; the trainers of a Confirmed class get the Trainer Welcome. A trainer set up on the class inside these 3 days (Set Up Trainers job) gets both emails at once, while the welcome jobs are on; nobody gets an email twice.', type: 'email' },
      { title: '3. Late learners caught up', detail: 'Each learner gets each email once per class. A learner who registers later, or a class Confirmed late, gets it at the next daily run in a new email Bcc\'d only to the learners who have not had it (Welcome up to 9 AM on the class day). A learner or trainer who joins in the last 3 days gets both emails, the Class Confirmation first, then the Welcome; on the class day, the Welcome only.', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/funded-class-emails', description: 'Preview or send the confirmation and welcome emails (kind, dryRun default true, courseRunId, previewTo)' },
    ],
    dbTables: [
      { name: 'funded_class_email_log', description: 'Which class email went to which learner or trainer, so nobody gets it twice' },
    ],
  },
  {
    id: 'storefront-order',
    category: 'admin',
    title: 'Website Course Registration Agentic Flow',
    icon: '🛒',
    color: 'border-sky-500 bg-sky-50 dark:bg-sky-900/10',
    description: 'A new website order for a funded course → class found, imported or created on TPGateway → SWDA form (self-sponsored) or company form with supporting documents (company-sponsored, replaces the Excel) → auto-enrol on TPGateway → enrolment result emailed to the Finance and Operations teams → learner on the class: Admin Calendar updates Google Calendar.',
    flowChart: 'storefront-order',
    updated: '18 Dec 2026',
    // Summary only: the detail page draws OrderEnrolmentFlowChart, which is the source of truth.
    steps: [
      { title: 'New order reaches the TMS', detail: '', type: 'action' },
      { title: 'Class found, imported or created on TPGateway', detail: '', type: 'logic' },
      { title: 'SWDA form or company form emailed', detail: '', type: 'email' },
      { title: 'Supporting documents saved to Google Drive and checked', detail: '', type: 'storage' },
      { title: 'Learners enrolled on TPGateway', detail: '', type: 'action' },
      { title: 'Enrolment result emailed to the Finance and Operations teams', detail: '', type: 'email' },
      { title: 'Learner on the class: Admin Calendar updates Google Calendar', detail: '', type: 'success' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/mms-order', description: 'The trigger (x-api-key): the storefront posts each new or cancelled order with its details (learner, course, dates, sponsorship, company) the moment it happens, and the TMS also reads the storefront feed for any order an earlier call missed. No scheduled job. dryRun is on by default. The answer lists savedItemIds, the order items the TMS holds.' },
      { method: 'GET', url: '/api/external/mms-order?orderItemIds=…', description: 'Receipt check (x-api-key): the storefront asks again 45 seconds later which order items the TMS holds; one still missing is escalation E1. No personal data.' },
      { method: 'POST', url: '/api/admin/import-course-run', description: 'Checkpoint "Class in the TMS?": imports the course run from TPGateway when the class is not in the TMS yet' },
      { method: 'POST', url: '/api/external/wsq-submit-runs', description: 'Creates the course run on TPGateway from the website schedule when TPGateway has none (guarded: a failed SSG read is never "no run")' },
      { method: 'GET', url: '/api/public/order-form-qr', description: 'The QR code picture in the form email (Option 1); a live order token only' },
      { method: 'GET', url: '/api/public/storefront-link', description: 'The links and QR codes of the storefront\'s registration email, signed by the storefront (form, class change request, PayNow)' },
      { method: 'GET', url: '/api/public/enrolment-request', description: 'Opens the SWDA Personal Form at /enrol/<class>?order=<token> (IBF course: the IBF Personal Form at /ibf-enrol/<class>), filled in with the order\'s name and email' },
      { method: 'POST', url: '/api/public/enrolment-request', description: 'The learner submits the SWDA Personal form; every entry is checked, saved in the TMS, then the learner is enrolled on TPGateway' },
      { method: 'POST', url: '/api/public/company-enrolment', description: 'The company submits the Company SWDA Form at /company-enrol/<token> (IBF course: the IBF Company Form at /ibf-company-enrol/<token>): company, UEN, learners, supporting documents and whether it will use the Enhanced SFEC' },
      { method: 'GET', url: '/api/admin/supporting-documents-zip?id=<id>&download=1', description: 'The review page /supporting-documents/<id>: download the form and every document as one ZIP' },
      { method: 'POST', url: '/api/admin/supporting-documents-zip', description: 'Enrol all learners on the review page (Admin, Training Provider, Developer)' },
      { method: 'POST', url: '/api/admin/ca-verify-and-send', description: 'Check Supporting Document: a verified learner from the company form is enrolled on TPGateway' },
      { method: 'POST', url: '/api/external/order-review-alert', description: 'Needs Attention Alert, the escalation email to the Operations team (x-api-key; dryRun default true, previewTo)' },
      { method: 'GET', url: '/api/training-provider/order-enrolment-settings', description: 'The Order Enrolment Emails page: templates, To and Cc lists, switches, Drive folder, Recent orders' },
      { method: 'PUT', url: '/api/training-provider/order-enrolment-settings', description: 'Saves the templates, To and Cc lists, switches and Drive folder' },
      { method: 'POST', url: '/api/training-provider/order-enrolment-settings', description: 'Retry on a stopped order (action: retry)' },
      { method: 'GET', url: '/api/training-provider/staff-teams', description: 'The Finance, Operations and Training teams (Company Setting → Teams) the emails go to' },
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Enrols each learner on the class\'s course run; its answer is the enrolment ID, or the reason it refused (escalation E4)' },
      { method: 'GET', url: '/courses/courseRuns/reference, /courses/runs/{id}/sessions', service: 'SSG TPGateway', description: 'Finds the course run and its sessions when the class is imported' },
      { method: 'POST', url: 'files.create, folders', service: 'Google Drive', description: 'Saves the company\'s supporting documents in WSQ Supporting Document / <Course Run ID>_<Company Name>, shared so that anyone with the link can edit' },
      { method: 'POST', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'Sends the form emails, the form data to staff, the enrolment result and the Needs Attention Alert' },
    ],
    dbTables: [
      { name: 'order_intake', description: 'One row per website order item: order number, buyer, course, class dates, course run, sponsorship, form token and when the form was emailed, state (Received → Course run being created → Form emailed → Form received → Enrolled; Needs attention with its reason), enrolment result sent' },
      { name: 'order_intake_company_submission', description: 'A submitted Company SWDA form: company, UEN, contact, learners, its Google Drive folder, the automatic supporting document check and the declaration' },
      { name: 'order_intake_document', description: 'Each supporting document uploaded with a company form, with its Google Drive file' },
      { name: 'order_intake_email_template', description: 'Every email of the flow (Personal and Company SWDA form, form data to staff, enrolment result, Needs Attention Alert) with its wording and To and Cc lists' },
      { name: 'order_intake_setting', description: 'The flow\'s switches (on/off, create course runs on TPGateway) and the supporting documents Drive folder' },
      { name: 'enrolment_detail_request', description: 'A learner\'s SWDA Personal form: NRIC / FIN, date of birth, nationality, contact, SkillsFuture Credit, and its TPGateway enrolment result' },
      { name: 'company_application', description: 'One row per company-sponsored learner: waits for document verification (awaiting_verification), then is enrolled; enrolment ID, grant and invoice' },
      { name: 'enrollment', description: 'The learner\'s place in the TMS class, so the class shows on the Admin Calendar' },
      { name: 'course_run', description: 'The class: course run ID, dates, sessions, Virtual Class Link (the Google Meet)' },
      { name: 'course_run_calendar_event', description: 'The class\'s Google Calendar event, so the TMS writes one event per class and never a duplicate' },
      { name: 'staff_team_member', description: 'The Finance, Operations and Training teams (Company Setting → Teams) the emails and escalations go to' },
      { name: 'da_escalation_log', description: 'Which Needs Attention Alerts were sent on which day (order_review:<order>), so each order is emailed at most once a day' },
    ],
  },
  {
    id: 'storefront-order-personal',
    category: 'admin',
    title: 'Website Registration - Personal Subflow',
    icon: '👤',
    color: 'border-sky-500 bg-sky-50 dark:bg-sky-900/10',
    description: 'The self-sponsored part of Website Course Registration: all learner details sent by the website? Yes: the Personal Form is skipped and the learner is enrolled directly; No: SWDA Personal form (IBF course: IBF Personal Form) emailed (QR code or link) → learner submits it → auto-enrol on TPGateway → enrolment result to Finance, then the learner joins the class → form data to Finance and Operations → QuickBooks invoices (learner, SWDA grant, SkillsFuture Credit) → learner invoice emailed to the learner, grant and SkillsFuture Credit invoices to the Finance team, with an escalation at every decision point.',
    flowChart: 'storefront-order-personal',
    updated: '21 Dec 2026',
    // Summary only: the detail page draws OrderEnrolmentFlowChart variant="self", which is the source of truth.
    steps: [
      { title: 'All learner details sent by the website? Yes: skip the form, enrol directly', detail: '', type: 'action' },
      { title: 'Otherwise: SWDA or IBF Personal Form emailed', detail: '', type: 'email' },
      { title: 'Learner submits the form', detail: '', type: 'action' },
      { title: 'Auto-enrol on TPGateway; result to Finance', detail: '', type: 'action' },
      { title: 'Learner joins the class', detail: '', type: 'action' },
      { title: 'QuickBooks invoices made and emailed', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/public/order-form-qr', description: 'The QR code picture in the form email (Option 1); a live order token only' },
      { method: 'GET', url: '/api/public/enrolment-request', description: 'Opens the SWDA Personal form at /enrol/<class>?order=<token>, filled in with the order\'s name and email' },
      { method: 'POST', url: '/api/public/enrolment-request', description: 'The learner submits the SWDA Personal form; every entry is checked, saved in the TMS, then the learner is enrolled on TPGateway' },
      { method: 'POST', url: '/api/public/enrolment-request', description: 'SkillsFuture Credit step: action proforma opens the Proforma Invoice Subflow; action claim checks the Claim ID with SSG and saves it' },
      { method: 'GET', url: 'skillsFutureCredits/claims/{claimId}?nric=', service: 'SSG', description: 'View Claim Details: the claim\'s status, amount and course' },
      { method: 'POST', url: '/api/external/order-invoices', description: 'QuickBooks invoices and invoice emails of a self-sponsored order (x-api-key; dryRun default true, intakeId)' },
      { method: 'POST', url: '/api/external/order-review-alert', description: 'Needs Attention Alert, the escalation email to the Operations team (x-api-key; dryRun default true, previewTo)' },
      { method: 'PUT', url: '/api/training-provider/order-enrolment-settings', description: 'Templates, To and Cc lists, switches' },
      { method: 'POST', url: '/api/training-provider/order-enrolment-settings', description: 'Retry on a stopped order (action: retry)' },
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Enrols the learner on the class\'s course run; its answer is the enrolment ID, or the reason it refused (escalation E4)' },
      { method: 'POST', url: '/tpg/grants/search', service: 'SSG TPGateway', description: 'Reads the grant ID and amounts for the invoices' },
      { method: 'POST', url: 'Invoice create, invoice PDF', service: 'QuickBooks', description: 'The learner, SWDA grant and SkillsFuture Credit invoices' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The form email, the form data to staff, the invoice emails and the Needs Attention Alert' },
    ],
    dbTables: [
      { name: 'order_intake', description: 'The website order item: class, form token and when it was emailed, state, invoices' },
      { name: 'enrolment_detail_request', description: 'The learner\'s SWDA Personal form and its TPGateway enrolment result' },
      { name: 'enrollment', description: 'The learner\'s place in the TMS class' },
      { name: 'order_intake_email_template', description: 'The emails of the subflow with their To and Cc lists' },
      { name: 'order_intake_setting', description: 'The switches, among them billing website orders' },
      { name: 'staff_team_member', description: 'The Finance and Operations teams the emails go to' },
      { name: 'da_escalation_log', description: 'Which Needs Attention Alerts were sent on which day' },
    ],
  },
  {
    id: 'storefront-order-company',
    category: 'admin',
    title: 'Website Registration - Company Subflow',
    icon: '🏢',
    color: 'border-sky-500 bg-sky-50 dark:bg-sky-900/10',
    description: 'The company-sponsored part of Website Course Registration, in this order: Company SWDA Form or IBF Company Form emailed (QR code or link) → company submits the learners and the supporting documents → documents checked and saved to Google Drive (WSQ or IBF Supporting Document) → form and documents emailed to Finance and Operations → TPG Enrollment Subflow: the learners are enrolled on TPGateway (all documents received: at once; otherwise staff verify and click Enrol all learners) and the enrolment data goes to Finance and Operations → Class Creation Subflow: the learners join the class → Trainer Assignment Subflow → only then the Enhanced SFEC check: Enhanced SFEC chosen as the payment option, the Enhanced SFEC Subflow (how-to-claim email with a QR code, claim form) → SFEC or not, Company Invoice Subflow: net fee less any SFEC, emailed to the company, Cc Finance and Operations → website order set to Enrolled, with an escalation at every decision point.',
    flowChart: 'storefront-order-company',
    updated: '19 Dec 2026',
    // Summary only: the detail page draws OrderEnrolmentFlowChart variant="company", which is the source of truth.
    steps: [
      { title: 'Company SWDA or IBF Company Form emailed', detail: '', type: 'email' },
      { title: 'Company submits learners and documents', detail: '', type: 'action' },
      { title: 'Documents saved to Google Drive and checked', detail: '', type: 'storage' },
      { title: 'Form and documents emailed to Finance and Operations', detail: '', type: 'email' },
      { title: 'TPG Enrollment Subflow: learners enrolled on TPGateway; enrolment data to Finance and Operations', detail: '', type: 'action' },
      { title: 'Class Creation Subflow: learners join the class; then the Trainer Assignment Subflow', detail: '', type: 'action' },
      { title: 'Enhanced SFEC payment option? Yes → Enhanced SFEC Subflow', detail: '', type: 'email' },
      { title: 'SFEC or not: Company Invoice Subflow; invoice emailed to the company, Cc Finance and Operations', detail: '', type: 'email' },
      { title: 'Website order set to Enrolled', detail: '', type: 'action' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/public/order-form-qr', description: 'The QR code picture in the form email (Option 1); a live order token only' },
      { method: 'POST', url: '/api/public/company-enrolment', description: 'The company submits the Company SWDA form at /company-enrol/<token>: company, UEN, learners and supporting documents (checked, saved to Google Drive)' },
      { method: 'GET', url: '/api/admin/supporting-documents-zip?id=<id>&download=1', description: 'The review page /supporting-documents/<id>: the form and every document as one ZIP' },
      { method: 'POST', url: '/api/admin/supporting-documents-zip', description: 'Enrol all learners on the review page' },
      { method: 'POST', url: '/api/admin/ca-verify-and-send', description: 'Check Supporting Document, for learners the documents do not cover: a verified learner is enrolled on TPGateway; the invoice email goes once the whole group is verified' },
      { method: 'POST', url: '/api/admin/ca-run-pipeline', description: 'Runs the company pipeline for chosen learners: SSG enrolment → grant → Google Calendar' },
      { method: 'POST', url: '/api/admin/ca-generate-invoice', description: 'Makes the company\'s QuickBooks invoice for one company and class' },
      { method: 'POST', url: '/api/admin/ca-upload-supporting-doc', description: 'Uploads one learner\'s supporting document to Google Drive (Check Supporting Document)' },
      { method: 'POST', url: '/api/admin/upload-company-applications', description: 'The older way in, for staff: an Excel of company learners, whose rows join the same pipeline (the company form replaces it)' },
      { method: 'POST', url: '/api/external/order-review-alert', description: 'Needs Attention Alert, the escalation email to the Operations team (x-api-key; dryRun default true, previewTo)' },
      { method: 'PUT', url: '/api/training-provider/order-enrolment-settings', description: 'Templates, To and Cc lists, switches, Drive folder' },
      { method: 'POST', url: '/api/training-provider/order-enrolment-settings', description: 'Retry on a stopped order (action: retry)' },
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Enrols each verified learner; its answer is the enrolment ID, or the reason it refused (escalation E4)' },
      { method: 'POST', url: '/tpg/grants/search', service: 'SSG TPGateway', description: 'Reads each learner\'s grant for the invoices' },
      { method: 'POST', url: 'files.create, folders', service: 'Google Drive', description: 'Saves the supporting documents in WSQ Supporting Document (IBF course: IBF Supporting Document) / <Course Run ID>_<Company Name>, shared so that anyone with the link can edit' },
      { method: 'POST', url: 'Customer query, customer create', service: 'QuickBooks', description: 'Finds the company by its UEN, then its name; a new company is created with its contact, email, phone and ACRA address' },
      { method: 'POST', url: 'Invoice create, invoice send', service: 'QuickBooks', description: 'The company invoice at the net fee, the SWDA grant invoices and the Enhanced SFEC invoice; the company invoice is emailed by the TMS (Gmail) with its PDF' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The form email, the form data to staff, the enrolment result and the Needs Attention Alert' },
    ],
    dbTables: [
      { name: 'order_intake', description: 'The website order item: class, form token and when it was emailed, state' },
      { name: 'order_intake_company_submission', description: 'The submitted Company SWDA form, its Drive folder, the document check and the declaration' },
      { name: 'order_intake_document', description: 'Each supporting document with its Google Drive file' },
      { name: 'company_application', description: 'One row per learner: waits for verification, then enrolled; enrolment ID, grant, invoice and when it was emailed' },
      { name: 'enrollment', description: 'The learner\'s TMS enrolment, made once SSG enrols them, which puts them on the Admin Calendar class' },
      { name: 'sfec_claim', description: 'An Enhanced SFEC claim recorded by Finance, billed as its own invoice' },
      { name: 'order_intake_email_template', description: 'The emails of the subflow with their To and Cc lists' },
      { name: 'staff_team_member', description: 'The Finance and Operations teams the emails go to' },
      { name: 'da_escalation_log', description: 'Which Needs Attention Alerts were sent on which day' },
    ],
  },
  {
    id: 'tpg-enrolment',
    category: 'admin',
    title: 'TPG Enrollment Subflow',
    icon: '🏛️',
    color: 'border-amber-500 bg-warning-bg',
    description: 'Reusable: called by the Direct Application Agentic Flow and the two Website Registration subflows. Learner details checked → course run on TPGateway → the learner is enrolled → enrolment ID and SSG grant saved → the result, enrolled or refused, emailed to Finance and Operations.',
    flowChart: 'phases',
    phases: TPG_ENROLMENT_PHASES,
    chartNote: 'It has no job of its own: it runs inside the flow that calls it. Red boxes are escalations: staff are told.',
    updated: '19 Dec 2026',
    steps: [
      { title: 'Learner details complete? Course run on TPGateway?', detail: '', type: 'logic' },
      { title: 'Enrol the learner on TPGateway; refused is escalated', detail: '', type: 'action' },
      { title: 'Save the enrolment ID and the SSG grant', detail: '', type: 'storage' },
      { title: 'Enrolment result emailed to Finance and Operations', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Creates the enrolment on the course run' },
      { method: 'POST', url: '/tpg/grants/search', service: 'SSG TPGateway', description: 'Reads the learner\'s SSG grant' },
      { method: 'POST', url: '/api/external/wsq-submit-runs', description: 'Creates a missing course run on TPGateway (x-api-key; preview first)' },
    ],
    dbTables: [
      { name: 'da_application', description: 'A Direct Application with its enrolment ID and grant' },
      { name: 'enrolment_detail_request', description: 'A Personal Form with its enrolment result' },
      { name: 'company_application', description: 'A company learner with the enrolment ID and grant' },
      { name: 'ssg_enrolment_record / ssg_grants', description: 'The SSG enrolment and grant of each learner' },
    ],
  },
  {
    id: 'enhanced-sfec',
    category: 'admin',
    title: 'Enhanced SFEC Subflow',
    icon: '💳',
    color: 'border-sky-500 bg-sky-50 dark:bg-sky-900/10',
    description: 'Called by the Company Subflow after the learners are enrolled on TPGateway, the enrolment data has gone to Finance and Operations and the learners are on the class, when the company chose Enhanced SFEC as its payment option (at checkout on the website, or on the company form): how-to-claim email in four steps with a QR code (unlock, submit the claim, the training provider requests the payment, send the claim ID on the Enhanced SFEC Claim form) → the claim goes to Finance and Operations → the company invoice email waits → Finance enters the claim ID on Finance → Claim Management → Enhanced SFEC Claim → Enhanced SFEC invoice made and deducted from the company invoice (net fee after the grant and the SFEC; SFEC never pays the GST) → SFEC invoice emailed to Finance and the net-fee invoice to the company, once.',
    flowChart: 'enhanced-sfec',
    updated: '19 Dec 2026',
    // Summary only: the detail page draws OrderEnrolmentFlowChart variant="sfec", which is the source of truth.
    steps: [
      { title: 'How to claim Enhanced SFEC emailed to the company', detail: '', type: 'email' },
      { title: 'Company unlocks, submits the claim; training provider requests the payment', detail: '', type: 'action' },
      { title: 'Company sends the claim ID on the Enhanced SFEC Claim form (photo optional); the claim is emailed to Finance and Operations', detail: '', type: 'action' },
      { title: 'Enhanced SFEC invoice made; company invoice at the net fee', detail: '', type: 'action' },
      { title: 'SFEC invoice to Finance; net-fee invoice to the company', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/public/company-enrolment', description: 'The company form with its Enhanced SFEC answer; Yes sends the how-to-claim email' },
      { method: 'POST', url: '/api/public/sfec-claim', description: 'The Enhanced SFEC Claim form (/sfec-claim/<token>): claim ID, amount per learner, optional photo' },
      { method: 'GET', url: '/api/finance/sfec-claims', description: 'The recorded Enhanced SFEC claims (Finance → Claim Management → Enhanced SFEC Claim)' },
      { method: 'POST', url: '/api/finance/sfec-claims', description: 'Records a claim; { action: \'invoice\', dryRun } previews, then makes the SFEC invoice, the deduction and the two emails' },
      { method: 'POST', url: 'Invoice create, invoice update, invoice PDF', service: 'QuickBooks', description: 'The Enhanced SFEC invoice (billed to SWDA, numbered by the claim ID) and the negative Out of Scope line on the company invoice' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The how-to-claim email, the SFEC invoice to Finance and the net-fee invoice to the company' },
    ],
    dbTables: [
      { name: 'order_intake_company_submission', description: 'The company form: plans_sfec (the answer), sfec_guide_sent_at (when the how-to-claim email went), sfec_claim_id and sfec_screenshot_link (the claim form)' },
      { name: 'sfec_claim', description: 'The claim Finance recorded: claim ID, company, amount, SFEC invoice, when each email went' },
      { name: 'sfec_claim_trainee', description: 'Each learner of the claim, by enrolment ID, with their amount' },
      { name: 'company_application', description: 'The learner: claim ID and amount (SFC / SFEC Claims), company invoice and when it was emailed' },
      { name: 'order_intake_email_template', description: 'The three emails with their To and Cc lists' },
      { name: 'staff_team_member', description: 'The Finance team the emails go to' },
    ],
  },
  {
    id: 'swda-personal-form',
    category: 'finance',
    title: 'SWDA Personal Form Submission Agentic Flow',
    icon: '👤',
    color: 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/10',
    description: 'A learner submits the SWDA Personal Form on the website: sent to the TMS at once → the form becomes a website order → class found, learner looked up → enrolled on TPGateway (enrolment ID) → added to the class, trainer assigned → SkillsFuture Credit: proforma invoice for download on the website, the learner submits the claim and enters the Claim ID, checked with SSG → invoice for the net fee.',
    flowChart: 'phases',
    phases: SWDA_PERSONAL_FORM_PHASES,
    chartNote: 'It has no job of its own: the website calls it when the form is submitted, and it then runs as the Website Registration - Personal Subflow. It runs only while the order flow is on (Training Provider → Templates → Order Enrolment Emails). Red boxes are escalations: staff are told.',
    updated: '21 Dec 2026',
    steps: [
      { title: 'SWDA Personal Form on the website, sent to the TMS at once', detail: '', type: 'action' },
      { title: 'The form becomes a website order (its own, or the order whose number it gives)', detail: '', type: 'storage' },
      { title: 'Class in the TMS? Learner not yet enrolled? Else Needs attention, or nothing done twice', detail: '', type: 'logic' },
      { title: 'Enrolled on TPGateway, added to the class, trainer assigned', detail: '', type: 'action' },
      { title: 'SkillsFuture Credit: proforma invoice on the website, Claim ID checked with SSG', detail: '', type: 'logic' },
      { title: 'Invoice for the net fee to the learner', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/swda-form-submission', description: 'The website\'s form: kind personal, company or claim, with payload (JSON) and a company\'s documents (multipart; x-api-key). Answers accepted, reference, classFound and, for SkillsFuture Credit, the proforma invoice' },
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Create Enrolment: the learner on the TPGateway course run' },
      { method: 'GET', url: '/skillsFutureCredits/claims/{claimId}', service: 'SSG', description: 'View Claim Details: the Claim ID typed on the website is checked before it is recorded' },
      { method: 'POST', url: '/api/training-provider/order-enrolment-settings', description: 'Retry on a form stopped at Needs attention (action: retry); its order row is under Recent orders' },
    ],
    dbTables: [
      { name: 'order_intake', description: 'One row per form (source swda-form) or the website order it continues' },
      { name: 'enrolment_detail_request', description: 'The learner\'s details, SkillsFuture Credit answer, Claim ID and TPGateway result' },
      { name: 'proforma_invoice', description: 'The proforma invoice shown on the website, and the claim recorded on it' },
    ],
  },
  {
    id: 'swda-company-form',
    category: 'admin',
    title: 'SWDA Company Form Submission Agentic Flow',
    icon: '🏢',
    color: 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/10',
    description: 'A company contact submits the SWDA Company Form on the website with the learners and the supporting documents: sent to the TMS at once → the form becomes a website order → supporting documents saved, checked and emailed to Finance and Operations with the check summary → learners enrolled on TPGateway (enrolment IDs) → added to the class, trainer assigned → Enhanced SFEC checked → company invoice for the net fee.',
    flowChart: 'phases',
    phases: SWDA_COMPANY_FORM_PHASES,
    chartNote: 'The website calls it when the form is submitted, and it then runs as the Website Registration - Company Subflow. Two scheduled jobs look after each company\'s documents folder: every hour, that it is still open to anyone with the link; every 10 minutes, that documents added to it have gone to the Finance team as attachments with the document check. It runs only while the order flow is on and a documents folder is set (Training Provider → Templates → Order Enrolment Emails). Red boxes are escalations: staff are told.',
    updated: '2 Jan 2027',
    steps: [
      { title: 'SWDA Company Form and documents on the website, sent to the TMS at once', detail: '', type: 'action' },
      { title: 'The form becomes a website order; class in the TMS? Else the form is kept until it is, and the website emails staff', detail: '', type: 'logic' },
      { title: 'Supporting documents (PDF, DOCX, XLSX or images) saved to the company\'s own Google Drive folder, kept open to anyone with the link', detail: '', type: 'storage' },
      { title: 'Automatic check: documents received, declarations, readable files, every learner named, last 4 of NRIC / FIN, company name', detail: '', type: 'logic' },
      { title: 'Form, every document and the check summary emailed to Finance, Cc Operations', detail: '', type: 'email' },
      { title: 'Documents added to the folder later: emailed the same way, with a new check summary', detail: '', type: 'email' },
      { title: 'Learners enrolled on TPGateway, added to the class, trainer assigned', detail: '', type: 'action' },
      { title: 'Enhanced SFEC? The Enhanced SFEC Subflow', detail: '', type: 'logic' },
      { title: 'Company invoice for the net fee', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/swda-form-submission', description: 'The website\'s form: kind personal, company or claim, with payload (JSON) and a company\'s documents (multipart; x-api-key). Answers accepted, reference, classFound and, for SkillsFuture Credit, the proforma invoice' },
      { method: 'POST', url: '/tpg/enrolments', service: 'SSG TPGateway', description: 'Create Enrolment: each learner on the TPGateway course run, employer sponsored' },
      { method: 'POST', url: 'files.create', service: 'Google Drive', description: 'The supporting documents, in the class\'s folder' },
      { method: 'POST', url: '/api/external/check-company-docs-folders', description: 'Hourly job: opens a company\'s documents folder again when it is no longer open to anyone with the link (x-api-key)' },
      { method: 'POST', url: '/api/external/email-company-folder-documents', description: 'Every 10 minutes: documents a company added to its folder after the form go to the Finance team, Cc Operations, as attachments with the document check (x-api-key)' },
      { method: 'POST', url: '/api/training-provider/order-enrolment-settings', description: 'Retry on a form stopped at Needs attention (action: retry); its order row is under Recent orders' },
    ],
    dbTables: [
      { name: 'order_intake', description: 'One row per form (source swda-form) or the website order it continues' },
      { name: 'order_intake_company_submission', description: 'The submitted form, its Drive folder, the document check and the declaration' },
      { name: 'order_intake_document', description: 'Each supporting document with its Google Drive file' },
      { name: 'company_application', description: 'One row per learner: waits for verification, then enrolled; enrolment ID, grant and invoice' },
    ],
  },
  {
    id: 'class-reschedule',
    category: 'admin',
    title: 'Reschedule Subflow',
    icon: '🔀',
    color: 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/10',
    description: 'A learner of a funded class asks on the website\'s Class Reschedule Request form to move to another date: every request is sent to the TMS and recorded, whether a class was picked or the date was typed → for a typed date the new class is the one the website sells for it, found in the TMS, imported from TPGateway or created there with its sessions → enrolment moved on TPGateway → learner moved to the new class on the Admin Calendar and Google Calendar → a new class with no trainer starts Trainer Assignment → an old class with nobody left is Cancelled and its calendar events removed → the website emails the confirmation to the learner, Cc Finance and Operations. A non-WSQ class is moved by the website itself.',
    flowChart: 'phases',
    phases: CLASS_RESCHEDULE_PHASES,
    chartNote: 'It has no job of its own: the website calls it when the form is submitted. The emails are the website\'s (ai-mms). Red boxes are escalations: staff are told.',
    updated: '21 Dec 2026',
    steps: [
      { title: 'Class Reschedule Request form on the website; the request is recorded', detail: '', type: 'storage' },
      { title: 'Can the learner be moved? If not, staff are told', detail: '', type: 'logic' },
      { title: 'TPGateway enrolment, class and calendar guests moved', detail: '', type: 'action' },
      { title: 'New class with no trainer: Trainer Assignment; old class with nobody left: Cancelled', detail: '', type: 'logic' },
      { title: 'Confirmation emailed to the learner by the website', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'GET', url: '/api/external/reschedule-request?learnerEmail=', description: 'The learner\'s funded classes that have not started and the dates each can move to (x-api-key)' },
      { method: 'POST', url: '/api/external/reschedule-request', description: 'Moves the learner, by course run IDs or by course code and the date asked; { dryRun } default true checks and changes nothing (x-api-key)' },
      { method: 'GET', url: '/api/admin/storefront-class-changes', description: 'The recorded website requests (Admin → Reschedule & Cancel → Learner requests)' },
      { method: 'POST', url: 'Enrolment update', service: 'SSG TPGateway', description: 'Moves the enrolment to the new course run' },
      { method: 'PATCH', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
    ],
    dbTables: [
      { name: 'storefront_class_change', description: 'One row per website request: Received, Completed or Failed, with what happened' },
      { name: 'enrollment', description: 'The learner\'s place, moved to the new class' },
      { name: 'course_run / class_auto_cancel', description: 'An old class with nobody left, Cancelled, and the status it returns to' },
      { name: 'trainer_invitation', description: 'The invitation sent for a new class with no trainer' },
    ],
  },
  {
    id: 'class-withdrawal',
    category: 'admin',
    title: 'Withdrawal Subflow',
    icon: '↩️',
    color: 'border-rose-500 bg-rose-50 dark:bg-rose-900/10',
    description: 'A learner of a funded class withdraws on the website\'s Withdrawal Form: request recorded → TPGateway enrolment cancelled and the learner taken off a class that has not started, off the Admin Calendar and Google Calendar → a class with nobody left is Cancelled and its calendar events removed → the SkillsFuture Credit claim and the net fee, grant and SkillsFuture Credit invoices are cancelled → the learner gets one email with every number, the refund asked, other dates and the course link → the website alerts Finance and Operations with the refund amount.',
    flowChart: 'phases',
    phases: CLASS_WITHDRAWAL_PHASES,
    chartNote: 'It has no job of its own: the website calls it when the form is submitted. The refund alert is the website\'s (ai-mms); the learner\'s email is the TMS\'s: Training Provider → Templates → Order Enrolment Emails → Withdrawal to the Learner. The flow cancels the TPGateway enrolment and the SkillsFuture Credit claim itself (a refusal is reported for staff); it never pays a refund. Red boxes are escalations: staff are told.',
    updated: '2 Jan 2027',
    steps: [
      { title: 'Withdrawal Form on the website; the request is recorded', detail: '', type: 'storage' },
      { title: 'Class picked, not started, learner not marked present? If not, staff decide', detail: '', type: 'logic' },
      { title: 'TPGateway enrolment cancelled by the flow; a refusal is left for staff on Reschedule & Cancel', detail: '', type: 'action' },
      { title: 'Learner taken off the class and its calendar events; a class with nobody left is Cancelled', detail: '', type: 'action' },
      { title: 'SkillsFuture Credit claim ID on record? Read from SSG and cancelled there; anything unclear is left for Finance', detail: '', type: 'logic' },
      { title: 'Net fee, grant and SkillsFuture Credit invoices cancelled in QuickBooks; Finance emailed the result', detail: '', type: 'action' },
      { title: 'Learner emailed once: what was cancelled with its numbers, the refund asked, other dates, course link', detail: '', type: 'email' },
      { title: 'Withdrawal alert with the refund amount to Finance and Operations, by the website', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/withdrawal-request', description: 'Records the request, cancels the TPGateway enrolment, takes the learner off the class and cancels their SkillsFuture Credit claim; { dryRun } default true changes nothing (x-api-key)' },
      { method: 'GET', url: '/skillsFutureCredits/claims/{claimId}', service: 'SSG', description: 'View Claim Details: the claim is read before anything is cancelled' },
      { method: 'POST', url: '/skillsFutureCredits/claims/{claimId}', service: 'SSG', description: 'Cancel Claim, with the learner\'s NRIC and cancel code 55 (not enrolled for the course)' },
      { method: 'GET', url: '/api/admin/storefront-class-changes', description: 'The recorded website requests (Admin → Reschedule & Cancel → Learner requests)' },
      { method: 'PATCH', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
    ],
    dbTables: [
      { name: 'storefront_class_change', description: 'One row per website request: Received, Completed or Failed, with what happened; the NRIC masked' },
      { name: 'enrollment', description: 'The learner\'s place, set to Admin Removed' },
      { name: 'withdrawal_sfc_cancel', description: 'One row per SkillsFuture Credit claim the flow cancelled or tried to: the outcome, and when the learner was emailed; the NRIC masked' },
      { name: 'course_run / class_auto_cancel', description: 'A class with nobody left, Cancelled, and the status it returns to' },
    ],
  },
  {
    id: 'certificate-request',
    category: 'training',
    title: 'Certificate Request Agentic Flow',
    icon: '📜',
    color: 'border-amber-500 bg-amber-50 dark:bg-amber-900/10',
    description: 'A learner fills in the Certificate Request form on the website: the TMS finds their class, checks that it has ended and that they met the attendance minimum, makes the Certificate of Achievement and emails it to their registered email. A request it cannot answer goes to the Operations team with the reason.',
    flowChart: 'phases',
    phases: CERTIFICATE_REQUEST_PHASES,
    chartNote: 'It has no job of its own: it runs as each form is submitted, and the daily certificate job tries the open requests again for 60 days. The follow-up email\'s wording and lists are in Training Provider → Templates → Order Enrolment Emails. Red boxes are left for staff.',
    updated: '29 Dec 2026',
    steps: [
      { title: 'Learner submits the Certificate Request form on the website', detail: '', type: 'action' },
      { title: 'Request saved in the TMS (funded courses; the website handles non-WSQ ones)', detail: '', type: 'storage' },
      { title: 'Learner enrolled on this class, class ended, attendance minimum met?', detail: '', type: 'logic' },
      { title: 'Certificate made and emailed to the registered email', detail: '', type: 'email' },
      { title: 'Anything else: the Operations team is emailed the reason', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/certificate-request', description: 'One form from the website (x-api-key); dryRun (the default) says what would happen' },
    ],
    dbTables: [
      { name: 'certificate_request', description: 'Each request, where it stopped and why' },
      { name: 'certificate_delivery_log', description: 'Each certificate email' },
    ],
  },
  {
    id: 'learner-cancellation',
    category: 'admin',
    title: 'Learner Cancellation Agentic Flow',
    icon: '💌',
    color: 'border-rose-500 bg-rose-50 dark:bg-rose-900/10',
    description: 'A class or an enrolment is cancelled, in the TMS or on TPGateway: learner off the Admin Calendar and Google Calendar → SkillsFuture Credit claim and the net fee, grant and SkillsFuture Credit invoices cancelled → the learner is emailed an apology, what was cancelled, other dates and the course link.',
    flowChart: 'phases',
    phases: LEARNER_CANCELLATION_PHASES,
    chartNote: 'Switched on in Scheduler (Learner Cancellation). Wording and Cc list: Training Provider → Templates → Order Enrolment Emails → Cancellation to the Learner. Red boxes are left for staff and shown in red on the Execution tab.',
    updated: '2 Jan 2027',
    steps: [
      { title: 'A class or an enrolment is cancelled in the TMS or on TPGateway', detail: '', type: 'action' },
      { title: 'Still cancelled after 15 minutes, and not a website withdrawal or reschedule?', detail: '', type: 'logic' },
      { title: 'Enrolment confirmed as cancelled on TPGateway', detail: '', type: 'logic' },
      { title: 'Learner off the Admin Calendar, then off the Google Calendar event (no Google email)', detail: '', type: 'action' },
      { title: 'SkillsFuture Credit claim, net fee, grant and SkillsFuture Credit invoices cancelled; Finance emailed', detail: '', type: 'action' },
      { title: 'Other dates and the course link read from the website', detail: '', type: 'action' },
      { title: 'Learner emailed: apology, what was cancelled, other dates, course link', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/learner-cancellation', description: 'The run (x-api-key); dryRun (the default) lists who would be told and the dates, and changes nothing' },
      { method: 'GET', url: '/courses/api_schedule', service: 'Website', description: 'The course page and its open dates' },
      { method: 'POST', url: '/skillsFutureCredits/claims/{claimId}', service: 'SSG', description: 'Cancel Claim, after the claim was read' },
    ],
    dbTables: [
      { name: 'learner_cancellation', description: 'One row per learner and cancellation: each step, the dates and the email' },
      { name: 'learner_cancellation_scan', description: 'When each class was last read on TPGateway' },
      { name: 'enrolment_invoice_snapshot', description: 'The invoice numbers of live enrolments, so they can be named after the invoice is gone' },
    ],
  },
  {
    id: 'enrolment-cancellation',
    category: 'admin',
    title: 'Enrollment Cancellation Agentic Flow',
    icon: '🚫',
    color: 'border-rose-500 bg-rose-50 dark:bg-rose-900/10',
    description: 'Staff cancel an enrolment on Upcoming Enrolment: TPGateway enrolment cancelled → learner off the Admin Calendar, then off the Google Calendar event (no Google email) → SkillsFuture Credit claim, QuickBooks invoices (net fee, grant, SkillsFuture Credit) and grant cancelled → one email per learner To Finance, Cc Operations, with the course and class details.',
    flowChart: 'phases',
    phases: ENROLMENT_CANCELLATION_PHASES,
    chartNote: 'It has no job: it runs when staff press Cancel. Nothing is changed when TPGateway refuses. After that a later step never undoes the cancellation: what could not be cancelled is marked To check in the email and shown in red on the Execution tab. Red boxes are left for staff.',
    updated: '25 Dec 2026',
    steps: [
      { title: 'Staff press Cancel on a record, or tick several learners and press Cancel Enrolment', detail: '', type: 'action' },
      { title: 'Class not started, learner not marked present?', detail: '', type: 'logic' },
      { title: 'Enrolment cancelled on TPGateway; a refusal stops here and changes nothing', detail: '', type: 'action' },
      { title: 'Learner off the class and the Admin Calendar, then off the Google Calendar event (no Google email)', detail: '', type: 'action' },
      { title: 'SkillsFuture Credit claim read from SSG and cancelled there', detail: '', type: 'action' },
      { title: 'Net fee, grant and SkillsFuture Credit invoices cancelled in QuickBooks; one with a payment is kept', detail: '', type: 'action' },
      { title: 'Grant status read back from SSG, which cancels it with the enrolment', detail: '', type: 'logic' },
      { title: 'One email per learner To the Finance team, Cc the Operations team', detail: '', type: 'email' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/admin/cancel-upcoming-enrolment', description: 'Cancels one enrolment of an upcoming class and runs this flow; called once per learner' },
      { method: 'POST', url: '/api/admin/ca-delete', description: 'Cancels Company Applications, at most 5 in one call; { dryRun: true } previews' },
      { method: 'POST', url: '/skillsFutureCredits/claims/{claimId}', service: 'SSG', description: 'Cancel Claim, after the claim was read' },
      { method: 'PATCH', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
    ],
    dbTables: [
      { name: 'enrolment_cancellation', description: 'One row per cancelled learner: each step with its result, and who was emailed; no NRIC' },
      { name: 'enrollment / ssg_enrolment_record', description: 'The learner\'s place, taken off the class' },
      { name: 'withdrawal_sfc_cancel', description: 'Each SkillsFuture Credit claim cancelled or tried; the NRIC masked' },
    ],
  },
  {
    id: 'data-sanitisation',
    category: 'security',
    title: 'Data Sanitisation Agentic Flow',
    icon: '🛡️',
    color: 'border-red-500 bg-red-50 dark:bg-red-900/10',
    description: 'Every Sunday 2 AM: when Auto Sanitise Data is on, every copy of a learner\'s NRIC and phone number whose class ended more than 6 months ago (the window in Company Settings) keeps only its last 4 characters, the front masked with * (S1234567D → ****567D, 91234567 → ****4567), and a date of birth only its year (15/03/1985 → 1985), in the TMS tables and their saved JSON copies. Trainers, staff and company contacts are never masked. Cannot be undone.',
    flowChart: 'phases',
    phases: DATA_SANITISATION_PHASES,
    chartNote: 'Job Auto Sanitise Old PII (Scheduler, Sunday 2 AM SGT). The switch and the window ("Sanitise data older than", 6 months) are in Company Settings → Security Setting → Auto Sanitise Data. No email is sent.',
    updated: '22 Dec 2026',
    steps: [
      { title: 'Sunday 2 AM: is Auto Sanitise Data on?', detail: '', type: 'logic' },
      { title: 'Cutoff = today less the window (6 months)', detail: '', type: 'logic' },
      { title: 'Each learner NRIC and phone number of a class that ended before the cutoff: last 4 kept, front masked with *; date of birth: the year only', detail: '', type: 'storage' },
      { title: 'Each table logged; the rest carries on next run after 40 minutes', detail: '', type: 'success' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/auto-sanitise-data', description: '{ dryRun } default true counts the rows to check per table and changes nothing; dryRun:false masks them (x-api-key)' },
    ],
    dbTables: [
      { name: 'auto_sanitise_data_log', description: 'One row per table per run: rows checked, rows masked, status' },
      { name: 'enrollment, ssg_enrolments, da_application, learner_profile and the other learner tables', description: 'Listed in lib/security/dataSanitisationTargets.ts' },
    ],
  },
  {
    id: 'reach-subscriber',
    category: 'marketing',
    title: 'Upload Reach Subscribers Subflow',
    icon: '📣',
    color: 'border-violet-500 bg-violet-50 dark:bg-violet-900/10',
    description: 'Reusable: puts every lead\'s email on the site\'s newsletter list on Hostinger Reach. Direct Applications, SWDA and IBF forms and new learners from the TMS every hour; website orders and enquiry forms from the website; enquiry emails from n8n → government, role and invalid addresses left out → added with the site\'s tag and where it came from. Someone who unsubscribed stays unsubscribed.',
    flowChart: 'phases',
    phases: REACH_SUBSCRIBER_PHASES,
    chartNote: 'The TMS part is the job Add Direct Application and Enrolment Leads to Reach (Scheduler, hourly); its key is in Company Settings → Integrations → Hostinger Reach. The website and n8n send their own leads. It runs beside the enrolment flows: none of them waits for it.',
    updated: '21 Dec 2026',
    steps: [
      { title: 'A new email: Direct Application, website registration, form, enquiry or learner account', detail: '', type: 'logic' },
      { title: 'Sent by the TMS (hourly), the website or n8n', detail: '', type: 'action' },
      { title: 'gov.sg, role, no-reply and invalid addresses are left out', detail: '', type: 'logic' },
      { title: 'Added to Hostinger Reach with the site\'s tag and its source', detail: '', type: 'storage' },
      { title: 'Not accepted: tried again at the next hourly run', detail: '', type: 'warning' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/sync-leads-to-reach', description: 'The TMS half, run hourly by its job; { dryRun } default true lists the leads and sends nothing (x-api-key)' },
      { method: 'POST', url: '/courses/api_subscriber', service: 'Storefront', description: 'Adds one address to the site\'s Reach list: email, name, source (X-API-Key)' },
      { method: 'POST', url: '/api/reach/v1/profiles/{profile}/contacts', service: 'Hostinger Reach', description: 'The contact, with its tags; called by the website and n8n, never by the TMS' },
    ],
    dbTables: [
      { name: 'reach_synced_email', description: 'Every address the TMS has sent: source, added / skipped / rejected, and when' },
      { name: 'da_application, enrolment_detail_request, company_application, order_intake_company_submission, app_user', description: 'Where the TMS finds the new leads' },
    ],
  },
  {
    id: 'direct-application',
    category: 'admin',
    title: 'Direct Application Agentic Flow',
    icon: '📋',
    color: 'border-sky-500 bg-sky-50 dark:bg-sky-900/10',
    description: 'TPGateway Instant Confirm → TMS pull 4 times a day → enrol on SSG → apply for the grant → learner on the Admin Calendar class (found or created from TPGateway by its course run ID) → learner on the class\'s Google Calendar event → enrolment, grant and SkillsFuture Credit emailed to the Finance and Operations teams → trainer assigned → Google Meet → SkillsFuture Credit checked → trainer made co-host → QuickBooks invoices (learner, SWDA grant, SkillsFuture Credit) → net fee invoice emailed to the learner. A confirmed applicant is always on both calendars, whatever the enrolment, the grant or the invoice did. Every checkpoint with an issue emails the admin, Cc the Operations team.',
    flowChart: 'direct-application',
    updated: '22 Dec 2026',
    // Summary only: the detail page draws DirectApplicationFlowChart, which is the source of truth.
    steps: [
      { title: 'TPGateway Instant Confirm', detail: '', type: 'logic' },
      { title: 'Fetch & Enrol Direct Applications (9 AM, noon, 3 PM, 6 PM SGT)', detail: '', type: 'action' },
      { title: 'Learner details missing (NRIC / ID, date of birth): SWDA Personal form emailed to the learner (QR code or website link), Cc the Finance and Operations teams', detail: '', type: 'email' },
      { title: 'Auto-enrol on SSG', detail: '', type: 'action' },
      { title: 'Class found by course run ID, or created from TPGateway', detail: '', type: 'logic' },
      { title: 'Learner on the Admin Calendar class', detail: '', type: 'success' },
      { title: 'Google Calendar event from the class', detail: '', type: 'action' },
      { title: 'QuickBooks invoice with the SkillsFuture claim, emailed to the learner', detail: '', type: 'email' },
      { title: 'Escalation email to the admin', detail: '', type: 'warning' },
      { title: 'Hourly flow status check: Active, Inactive or Stopped (alert when Stopped)', detail: '', type: 'warning' },
    ],
    endpoints: [
      { method: 'POST', url: '/api/external/auto-retrieve-enrol-direct-applications', description: 'The scheduled job (x-api-key; 9 AM, noon, 3 PM, 6 PM SGT): pull from TPGateway, import, reconcile cancellations, enrol, then escalate' },
      { method: 'POST', url: '/api/admin/run-da-automation', description: 'Sync now from Retrieve Direct Application (mode incremental or recovery)' },
      { method: 'POST', url: '/api/admin/retrieve-da-applications', description: 'Reads the Direct Applications from TPGateway into the TMS' },
      { method: 'POST', url: '/api/admin/upload-da-applications', description: 'Manual alternative: upload the TPGateway Direct Application Excel' },
      { method: 'POST', url: '/api/admin/auto-enrol-direct-applications', description: 'Retry the enrolment pipeline for selected applications' },
      { method: 'POST', url: '/api/admin/import-course-run', description: 'Class not in the TMS: imports it from TPGateway by its course run ID' },
      { method: 'POST', url: '/api/admin/da-add-to-calendar', description: 'Put one learner on the class on the Admin Calendar; Google Calendar then follows' },
      { method: 'POST', url: '/api/admin/cancel-da-applications', description: 'Staff cancel an application: learner off the class and its Google event, QuickBooks invoices removed, Finance emailed' },
      { method: 'GET', url: '/api/admin/da-automation-report', description: 'Run reports and the flow status (Active, Inactive, Stopped) shown on the chart' },
      { method: 'GET', url: '/api/public/da-form-qr', description: 'The QR code picture in the SWDA Personal form email; a live token only' },
      { method: 'POST', url: '/api/external/da-identity-forms', description: 'Email the SWDA form to learners whose application has no NRIC / ID (x-api-key; dryRun default true, applicationId)' },
      { method: 'POST', url: '/api/external/da-invoice-ids', description: 'Adds the SkillsFuture Credit claim ID to an issued invoice (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/da-invoice-numbers', description: 'Save the numbers of grant and SkillsFuture Credit invoices the TMS holds only by id, read from QuickBooks (x-api-key; dryRun default true)' },
      { method: 'POST', url: '/api/external/da-invoice-emails', description: 'Invoice emails to the learner and the Finance team (x-api-key; dryRun default true, applicationId, previewTo)' },
      { method: 'POST', url: '/api/external/da-escalation', description: 'Preview the escalation email (x-api-key; dryRun default true, previewTo)' },
      { method: 'POST', url: '/api/external/da-flow-status', description: 'Hourly flow status check (x-api-key; dryRun default true, previewTo): emails the admin when the flow is Stopped' },
      { method: 'GET', url: '/api/training-provider/staff-teams', description: 'The Finance and Operations teams (Company Setting → Teams) the emails go to' },
      { method: 'GET', url: 'Direct Applications (Instant Confirm)', service: 'SSG TPGateway', description: 'Reads the confirmed applications, their payment status and SkillsFuture claim ID' },
      { method: 'POST', url: '/tpg/enrolments, /tpg/enrolments/search', service: 'SSG TPGateway', description: 'Enrols the learner and reads the enrolment ID back' },
      { method: 'POST', url: '/tpg/grants/search', service: 'SSG TPGateway', description: 'Reads the grant ID and amounts for the invoices' },
      { method: 'POST', url: 'Invoice create / update / delete, invoice PDF', service: 'QuickBooks', description: 'The learner, SWDA grant and SkillsFuture Credit invoices; removed when an application is cancelled (never one with a payment)' },
      { method: 'POST', url: 'Admin Calendar change', service: 'Google Calendar', description: 'Google Calendar follows saved Admin Calendar changes. Google sends no guest notifications.' },
      { method: 'POST', url: 'users.messages.send', service: 'Gmail', description: 'The SWDA form, escalation, flow stopped, invoice and cancellation emails' },
    ],
    dbTables: [
      { name: 'da_application', description: 'One row per TPGateway application: status, payment status (Paid / Pending), SkillsFuture claim ID, Enrolment ID, grant ID, calendar state, and the QuickBooks IDs and numbers of its three invoices (learner, grant, SkillsFuture Credit)' },
      { name: 'da_automation_run', description: 'Report of every Fetch & Enrol run: fetched, imported, enrolled, cancelled, errors; read for the flow status (Active, Inactive, Stopped)' },
      { name: 'da_application_sync_state', description: 'Where the last pull from TPGateway stopped, so the next pull carries on from there' },
      { name: 'da_application_source_sync', description: 'Each application as TPGateway last returned it, to spot changes and cancellations' },
      { name: 'da_identity_request', description: 'The SWDA form sent to a learner whose application has no NRIC / ID: link token, emails sent, when it was submitted' },
      { name: 'ssg_enrolment_record', description: 'SSG enrolment of the learner; puts a TGS class on the Admin Calendar' },
      { name: 'enrollment', description: 'The learner\'s place in the TMS class' },
      { name: 'course_run', description: 'The class, found or imported from TPGateway by its course run ID' },
      { name: 'course_run_calendar_event', description: 'The class\'s Google Calendar event the learner is added to' },
      { name: 'da_invoice_id_sync', description: 'Which issued invoices had the SkillsFuture Credit claim ID added, each once' },
      { name: 'da_invoice_email_log', description: 'Which invoice emails were sent (learner, Finance), each once' },
      { name: 'da_escalation_log', description: 'Which escalation items were emailed on which day (each at most once a day)' },
      { name: 'order_intake_email_template', description: 'The flow\'s email templates (SWDA form, enrolment result to Finance, escalation, flow stopped, cancellation, invoices to the learner and to Finance) with their To and Cc lists' },
      { name: 'order_intake_setting', description: 'The flow\'s switches: SWDA form for a missing NRIC, claim ID sync, invoice emails' },
      { name: 'staff_team_member', description: 'The Finance and Operations teams (Company Setting → Teams) the emails go to' },
      { name: 'scheduler_config', description: 'The Fetch & Enrol job: on/off, times, Escalation Recipients' },
    ],
  },
];

const stepColors: Record<StepType, { bg: string; border: string; icon: string; label: string }> = {
  action: { bg: 'bg-info-bg', border: 'border-blue-200 dark:border-blue-800', icon: '🚀', label: 'Action' },
  logic: { bg: 'bg-purple-50 dark:bg-purple-900/20', border: 'border-purple-200 dark:border-purple-800', icon: '⚙️', label: 'Logic' },
  email: { bg: 'bg-cyan-50 dark:bg-cyan-900/20', border: 'border-cyan-200 dark:border-cyan-800', icon: '📧', label: 'Email' },
  success: { bg: 'bg-success-bg', border: 'border-green-200 dark:border-green-800', icon: '✅', label: 'Complete' },
  error: { bg: 'bg-danger-bg', border: 'border-red-200 dark:border-red-800', icon: '❌', label: 'Decline Path' },
  warning: { bg: 'bg-warning-bg', border: 'border-amber-200 dark:border-amber-800', icon: '⚠️', label: 'Edge Case' },
  storage: { bg: 'bg-teal-50 dark:bg-teal-900/20', border: 'border-teal-200 dark:border-teal-800', icon: '💾', label: 'Storage' },
};

/**
 * How a sidebar opens the SOP page. The SOP heading shows the category cards; a category heading
 * (Training, Admin, Finance) shows that category's SOP cards. A sidebar does both of these:
 *   - passes `sopCategoryTarget(id)` (or '' for all categories) as the page's `initialWorkflowId`,
 *     which a page that is not open yet reads when it opens;
 *   - calls `showSopHome(id?)`, which a page that is already open hears (its prop may not change).
 */
const SOP_HOME_EVENT = 'lms:sop-home';
const SOP_CATEGORY_PREFIX = 'category:';
export const sopCategoryTarget = (id: SopCategoryId) => `${SOP_CATEGORY_PREFIX}${id}`;
const categoryOfTarget = (target?: string | null): SopCategoryId | null => {
  if (!target || !target.startsWith(SOP_CATEGORY_PREFIX)) return null;
  const id = target.slice(SOP_CATEGORY_PREFIX.length);
  return SOP_CATEGORIES.some(c => c.id === id) ? (id as SopCategoryId) : null;
};
export const showSopHome = (category?: SopCategoryId) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SOP_HOME_EVENT, { detail: category || null }));
};

/**
 * Share link of one SOP: `/?view=workflowGuides&adminPage=workflowGuides&sop=<id>`. It opens the SOP page for a
 * signed-in Admin or Training Provider (the app restores `view` / `adminPage` from the URL) and for Finance
 * (FinanceLayout reads `sop`); anyone not signed in gets the sign-in screen first.
 *
 * The page URL always names what is open (user request, 2026-12-16): `sop=<id>` for one SOP,
 * `sopCategory=<id>` for a category's cards, neither for the category cards. So a refresh stays on the
 * same SOP, the address bar is the SOP's own link, and Back / Forward move between SOPs. Both parameters
 * are taken off the URL when the SOP page is left.
 */
const SOP_LINK_PARAM = 'sop';
export const sopShareLink = (workflowId: string): string => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/?view=workflowGuides&adminPage=workflowGuides&${SOP_LINK_PARAM}=${encodeURIComponent(workflowId)}`;
};
const SOP_CATEGORY_PARAM = 'sopCategory';
/**
 * Old workflow ids that now open another workflow: Assessment was merged into Lesson Delivery and
 * Assessment (2026-12-16), and the Excel Company Application Workflow became the Website Registration -
 * Company Subflow (user request, 2026-12-17).
 */
const SOP_ID_ALIASES: Record<string, string> = { assessment: 'lesson-delivery', 'company-application': 'storefront-order-company' };
const sopAlias = (raw?: string | null): string | null | undefined => (raw && SOP_ID_ALIASES[raw]) || raw;
const validSopId = (raw?: string | null): string | null => {
  const id = sopAlias(raw);
  return id && WORKFLOWS.some(w => w.id === id) ? id : null;
};
/** A category that was renamed or merged: its old `?sopCategory=` links open the one that holds its flows now. */
const SOP_CATEGORY_ALIASES: Record<string, SopCategoryId> = { wsq: 'finance' };
const validSopCategory = (raw?: string | null): SopCategoryId | null => {
  const id = (raw && SOP_CATEGORY_ALIASES[raw]) || raw;
  return id && SOP_CATEGORIES.some(c => c.id === id) ? (id as SopCategoryId) : null;
};
/** The SOP id in the page URL, if any. */
export const sopIdInUrl = (): string | null => {
  if (typeof window === 'undefined') return null;
  return validSopId(new URLSearchParams(window.location.search).get(SOP_LINK_PARAM));
};
/** The SOP category in the page URL, if any. */
export const sopCategoryInUrl = (): SopCategoryId | null => {
  if (typeof window === 'undefined') return null;
  return validSopCategory(new URLSearchParams(window.location.search).get(SOP_CATEGORY_PARAM));
};
/** Is the page URL on the SOP page at one SOP or one category? (Finance opens its SOP page from this.) */
export const sopPlaceInUrl = (): boolean => !!(sopIdInUrl() || sopCategoryInUrl());

/** The page URL's query with the SOP place set to `place` (the other parameters are kept). */
const queryWithSopPlace = (place: { sop?: string | null; category?: string | null }): Record<string, string> => {
  const query: Record<string, string> = {};
  new URLSearchParams(window.location.search).forEach((value, key) => {
    if (key !== SOP_LINK_PARAM && key !== SOP_CATEGORY_PARAM) query[key] = value;
  });
  if (place.sop) query[SOP_LINK_PARAM] = place.sop;
  else if (place.category) query[SOP_CATEGORY_PARAM] = place.category;
  return query;
};
/** SOP pages on screen: the URL's SOP place is cleared only when the last one has gone. */
let sopPagesOpen = 0;

interface WorkflowGuidesViewProps {
  initialWorkflowId?: string;
  visibleWorkflows?: string[];
}

const WorkflowGuidesView: React.FC<WorkflowGuidesViewProps> = ({ initialWorkflowId, visibleWorkflows }) => {
  const targetCategory = categoryOfTarget(initialWorkflowId);
  const targetWorkflow = targetCategory ? null : (sopAlias(initialWorkflowId) || null);
  const [selectedWorkflow, setSelectedWorkflow] = useState<string | null>(targetWorkflow);
  const [selectedCategory, setSelectedCategory] = useState<SopCategoryId | null>(targetCategory);
  const [linkCopied, setLinkCopied] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  // The status of the open workflow (the Direct Application flow has its own, deeper one).
  const ownStatus = selectedWorkflow === 'direct-application';
  const sopFacts = useSopFacts(selectedWorkflow && !ownStatus ? selectedWorkflow : null);
  // Two tabs only, Workflow and Execution (user request, 2026-12-21). The alert emails themselves are not a tab: they are always sent.
  const [sopTab, setSopTab] = useState<'flow' | 'execution'>('flow');
  useEffect(() => { setSopTab('flow'); }, [selectedWorkflow]);
  const lastTarget = useRef(initialWorkflowId || '');
  const router = useRouter();

  const [urlOpened, setUrlOpened] = useState(false);
  useEffect(() => {
    // The URL's SOP (a share link, or a refresh) opens it; read in an effect: the URL is not known while the server renders.
    const shared = sopIdInUrl();
    if (shared) setSelectedWorkflow(shared);
    else {
      const sharedCategory = sopCategoryInUrl();
      if (sharedCategory && !targetWorkflow) setSelectedCategory(sharedCategory);
    }
    setUrlOpened(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The URL names what is open, so a refresh stays here: written once the URL has been read (above), and
  // one tick later, because the navigation that opened this page may still be writing its own parameters.
  useEffect(() => {
    if (!urlOpened) return;
    const timer = setTimeout(() => {
      const openSop = validSopId(selectedWorkflow);
      const openCategory = openSop ? null : selectedCategory || null;
      if (sopIdInUrl() === openSop && (openSop || sopCategoryInUrl() === openCategory)) return;
      router.push({ pathname: router.pathname, query: queryWithSopPlace({ sop: openSop, category: openCategory }) }, undefined, { shallow: true }).catch(() => {});
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlOpened, selectedWorkflow, selectedCategory]);

  // Back / Forward: open what the URL now names.
  const urlSop = typeof router.query[SOP_LINK_PARAM] === 'string' ? (router.query[SOP_LINK_PARAM] as string) : '';
  const urlCategory = typeof router.query[SOP_CATEGORY_PARAM] === 'string' ? (router.query[SOP_CATEGORY_PARAM] as string) : '';
  const lastUrlPlace = useRef<string | null>(null);
  useEffect(() => {
    if (!router.isReady) return;
    const place = `${urlSop}|${urlCategory}`;
    const first = lastUrlPlace.current === null;
    if (lastUrlPlace.current === place) return;
    lastUrlPlace.current = place;
    if (first) return;
    const sop = validSopId(urlSop);
    setSelectedWorkflow(sop);
    if (!sop) setSelectedCategory(validSopCategory(urlCategory));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, urlSop, urlCategory]);

  // Leaving the SOP page takes its place off the URL, so the next page's link does not carry an SOP. The app's
  // own navigation already drops it (`pushQueryIfDifferent` in LmsContext); this covers pages that are not in
  // the URL (Finance), after that navigation has settled.
  useEffect(() => {
    sopPagesOpen += 1;
    return () => {
      sopPagesOpen -= 1;
      setTimeout(() => {
        if (sopPagesOpen > 0 || !sopPlaceInUrl()) return;
        router.replace({ pathname: router.pathname, query: queryWithSopPlace({}) }, undefined, { shallow: true }).catch(() => {});
      }, 400);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copyShareLink = async (workflowId: string) => {
    const link = sopShareLink(workflowId);
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Clipboard API refused (older browser, not a secure page): copy through a hidden field.
      const field = document.createElement('textarea');
      field.value = link;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      document.execCommand('copy');
      document.body.removeChild(field);
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2500);
  };

  useEffect(() => {
    // A sidebar SOP link opens that SOP; a category heading opens that category's cards;
    // the sidebar's SOP heading (no id) goes back to the category cards.
    // Only when the sidebar's choice changes: on first render the state already holds it (and a share link may have set the SOP).
    if (lastTarget.current === (initialWorkflowId || '')) return;
    lastTarget.current = initialWorkflowId || '';
    setSelectedWorkflow(targetWorkflow);
    if (!targetWorkflow) setSelectedCategory(targetCategory);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialWorkflowId]);

  useEffect(() => {
    const goHome = (e: Event) => {
      setSelectedWorkflow(null);
      setSelectedCategory(((e as CustomEvent).detail as SopCategoryId | null) || null);
    };
    window.addEventListener(SOP_HOME_EVENT, goHome);
    return () => window.removeEventListener(SOP_HOME_EVENT, goHome);
  }, []);

  const filteredWorkflows = (visibleWorkflows
    ? WORKFLOWS.filter(w => visibleWorkflows.includes(w.id))
    : WORKFLOWS).slice().sort((a, b) => sopCardRank(a.id) - sopCardRank(b.id));

  const workflow = filteredWorkflows.find(w => w.id === selectedWorkflow);
  const category = SOP_CATEGORIES.find(c => c.id === selectedCategory);

  // Landing: the SOP categories, three cards per row
  if (!workflow && !category) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-3xl font-bold text-on-surface">Agentic Workflows</h2>
          <p className="text-sm text-muted mt-1">
            How each process works in this system, step by step, and what runs it automatically. Pick a category.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {SOP_CATEGORIES.map(c => {
            const items = filteredWorkflows.filter(w => w.category === c.id);
            if (items.length === 0) return null;
            return (
              <button
                key={c.id}
                onClick={() => setSelectedCategory(c.id)}
                className={`text-left p-8 min-h-[18rem] rounded-2xl bg-surface border border-default border-t-8 ${c.accent} hover:shadow-xl hover:-translate-y-1 transition-all duration-200 flex flex-col`}
              >
                <div className="text-6xl mb-4">{c.icon}</div>
                <h3 className="text-3xl font-bold text-on-surface">{c.title}</h3>
                <p className="text-sm text-muted leading-relaxed mt-2">{c.description}</p>
                <ul className="mt-4 space-y-1 text-sm text-on-surface-secondary flex-1">
                  {items.map(w => (
                    <li key={w.id} className="truncate"><span className="mr-2">{w.icon}</span>{w.title}</li>
                  ))}
                </ul>
                <p className="text-sm text-primary mt-4 font-semibold">{items.length} workflow{items.length === 1 ? '' : 's'} →</p>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Category view: the SOPs of one category
  if (!workflow && category) {
    const items = filteredWorkflows.filter(w => w.category === category.id);
    return (
      <div className="space-y-6">
        <button onClick={() => setSelectedCategory(null)} className="text-primary hover:underline text-sm font-medium">
          ← Back to Agentic Workflows
        </button>
        <div>
          <h2 className="text-3xl font-bold text-on-surface">{category.icon} {category.title} Agentic Workflows</h2>
          <p className="text-sm text-muted mt-1">{category.description}</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {items.map(w => w.externalUrl ? (
            <a
              key={w.id}
              href={w.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`text-left p-5 rounded-xl border-l-4 ${w.color} border border-default hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 flex flex-col items-start justify-start`}
            >
              <div className="text-3xl mb-3">{w.icon}</div>
              <h3 className="font-bold text-on-surface mb-1">{w.title}</h3>
              <p className="text-sm text-muted leading-relaxed">{w.description}</p>
              <p className="text-xs text-primary mt-3 font-medium">{w.steps.length} steps — Opens in new tab ↗</p>
            </a>
          ) : (
            <button
              key={w.id}
              onClick={() => setSelectedWorkflow(w.id)}
              className={`text-left p-5 rounded-xl border-l-4 ${w.color} border border-default hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 flex flex-col items-start justify-start`}
            >
              <div className="text-3xl mb-3">{w.icon}</div>
              <h3 className="font-bold text-on-surface mb-1">{w.title}</h3>
              <p className="text-sm text-muted leading-relaxed">{w.description}</p>
              <p className="text-xs text-primary mt-3 font-medium">{w.flowChart ? 'Animated flow chart →' : `${w.steps.length} steps →`}{w.updated ? ` · Updated ${w.updated}` : ''}</p>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (!workflow) return null;
  const workflowCategory = SOP_CATEGORIES.find(c => c.id === workflow.category);
  const hasChart = !!workflow.flowChart;
  const shareLink = sopShareLink(workflow.id);
  const shareText = `${workflow.title} (Agentic Workflow)`;
  // Share: copy the link, or hand it to email or WhatsApp. The link opens for staff signed in to the TMS.
  const shareMenu = (
    <div className="relative">
      <button type="button" className="btn btn-outline" aria-haspopup="menu" aria-expanded={shareOpen} onClick={() => setShareOpen(o => !o)}>
        {linkCopied ? '✓ Link copied' : '🔗 Share'}
      </button>
      {shareOpen && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-default bg-surface p-1 text-sm shadow-lg">
          <button type="button" role="menuitem" className="block w-full rounded px-3 py-2 text-left hover:bg-surface-hover" onClick={() => { setShareOpen(false); copyShareLink(workflow.id); }}>
            📋 Copy link
          </button>
          <a role="menuitem" className="block rounded px-3 py-2 hover:bg-surface-hover" onClick={() => setShareOpen(false)}
            href={`mailto:?subject=${encodeURIComponent(shareText)}&body=${encodeURIComponent(`${shareText}\n${shareLink}`)}`}>
            ✉ Send by email
          </a>
          <a role="menuitem" className="block rounded px-3 py-2 hover:bg-surface-hover" onClick={() => setShareOpen(false)} target="_blank" rel="noopener noreferrer"
            href={`https://wa.me/?text=${encodeURIComponent(`${shareText} ${shareLink}`)}`}>
            💬 Send by WhatsApp
          </a>
          <p className="px-3 py-1.5 text-[11px] text-muted">Opens for staff signed in to the TMS (Admin, Training Provider or Finance).</p>
        </div>
      )}
    </div>
  );
  const sopTabs = (
    <div className="tabs" role="tablist" aria-label="Workflow views">
      {([['flow', 'Workflow'], ['execution', 'Execution']] as const).map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={sopTab === id} className={`tab ${sopTab === id ? 'tab-active' : ''}`} onClick={() => setSopTab(id)}>
          {label}
        </button>
      ))}
    </div>
  );
  const sopTrail = (
    <>
      {ownStatus ? <DaFlowStatusChip /> : <FlowStatusChip state={sopFacts.status?.state} detail={sopFacts.status?.detail} lastRunAt={sopFacts.status?.lastRunAt} />}
      {shareMenu}
    </>
  );

  // Detail view
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={() => { setSelectedCategory(workflow.category); setSelectedWorkflow(null); }} className="text-primary hover:underline text-sm font-medium">
          ← Back to {workflowCategory ? `${workflowCategory.title} Agentic Workflows` : 'Agentic Workflows'}
        </button>
      </div>

      <div className="flex items-center gap-3">
        <span className="text-3xl">{workflow.icon}</span>
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold dark:text-white">{workflow.title}</h2>
            {workflow.externalUrl && (
              <a href={workflow.externalUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary text-sm font-medium">
                ↗
              </a>
            )}
          </div>
          <p className="text-sm text-muted">{workflow.description}</p>
          {workflow.updated && (
            <p className="mt-1 inline-block rounded-full bg-info-bg px-2.5 py-0.5 text-xs font-semibold text-info">Workflow updated: {workflow.updated}</p>
          )}
        </div>
      </div>

      {!(hasChart && sopTab === 'flow') && (
        <div className="flex flex-wrap items-center gap-2">
          {sopTabs}
          <div className="ml-auto flex flex-wrap items-center gap-2">{sopTrail}</div>
        </div>
      )}
      {!ownStatus && sopFacts.status && sopFacts.status.state !== 'active' && (
        <p className={`rounded-lg border px-3 py-1.5 text-xs ${sopFacts.status.state === 'stopped' ? 'border-danger text-danger' : 'border-default text-on-surface-secondary'}`} role="status">
          {sopFacts.status.detail}
        </p>
      )}
      {sopTab === 'execution' && <WorkflowExecutionsPanel workflowId={workflow.id} />}

      {/* Steps */}
      {sopTab === 'flow' && (<>
      {workflow.flowChart === 'storefront-order' || workflow.flowChart === 'storefront-order-personal' || workflow.flowChart === 'storefront-order-company' || workflow.flowChart === 'enhanced-sfec' ? (
        <div>
          <OrderEnrolmentFlowChart
            variant={workflow.flowChart === 'storefront-order-personal' ? 'self' : workflow.flowChart === 'storefront-order-company' ? 'company' : workflow.flowChart === 'enhanced-sfec' ? 'sfec' : 'main'}
            onOpenWorkflow={(id) => setSelectedWorkflow(id)}
            lead={sopTabs} trail={sopTrail} />
        </div>
      ) : workflow.flowChart === 'direct-application' ? (
        <div>
          <DirectApplicationFlowChart trail={shareMenu} onOpenWorkflow={(id) => setSelectedWorkflow(id)} lead={sopTabs} />
        </div>
      ) : workflow.flowChart === 'trainer-assignment' || workflow.flowChart === 'trainer-assignment-subflow' || workflow.flowChart === 'trainer-ranking-subflow' ? (
        <TrainerAssignmentFlowChart
          variant={workflow.flowChart === 'trainer-assignment-subflow' ? 'subflow' : workflow.flowChart === 'trainer-ranking-subflow' ? 'ranking' : 'main'}
          onOpenWorkflow={(id) => setSelectedWorkflow(id)}
          lead={sopTabs} trail={sopTrail} />
      ) : workflow.flowChart === 'class-processes' ? (
        <div>
          <TrainingDeliveryFlowChart phases={CLASS_PROCESS_PHASES} lead={sopTabs} trail={sopTrail} onOpenWorkflow={(id) => setSelectedWorkflow(id)} />
          <p className="mt-3 text-xs text-muted">The days before class are each job&apos;s Days before class in Scheduler; the wording and the To and Cc lists of the class emails are the email templates in Training Provider → Templates. Red boxes are escalations: staff are told.</p>
        </div>
      ) : workflow.flowChart === 'training-delivery' ? (
        <div>
          <TrainingDeliveryFlowChart lead={sopTabs} trail={sopTrail} onOpenWorkflow={(id) => setSelectedWorkflow(id)} />
        </div>
      ) : workflow.flowChart === 'phases' && workflow.phases ? (
        <div>
          <TrainingDeliveryFlowChart phases={workflow.phases} lead={sopTabs} trail={sopTrail} onOpenWorkflow={(id) => setSelectedWorkflow(id)} />
          {workflow.chartNote && <p className="mt-3 text-xs text-muted">{workflow.chartNote}</p>}
        </div>
      ) : workflow.flowChart === 'class-evaluation-subflow' ? (
        <div>
          <TrainingDeliveryFlowChart phases={CLASS_EVALUATION_SUBFLOW_PHASES} lead={sopTabs} trail={sopTrail} onOpenWorkflow={(id) => setSelectedWorkflow(id)} />
          <p className="mt-3 text-xs text-muted">The time and the Cc list are the job&apos;s schedule and CC Recipients in Scheduler (Auto Send Class Evaluation to Trainers, daily 7:30 PM); the questions are the Course Feedback form; reviews need the storefront review API settings on the server.</p>
        </div>
      ) : workflow.flowChart === 'certificate-subflow' ? (
        <div>
          <TrainingDeliveryFlowChart phases={CERTIFICATE_SUBFLOW_PHASES} lead={sopTabs} trail={sopTrail} onOpenWorkflow={(id) => setSelectedWorkflow(id)} />
          <p className="mt-3 text-xs text-muted">The time is the job&apos;s schedule in Scheduler (Congratulations and Certificate Email, daily 6:30 PM); the wording and the Cc list are the Certificate Email template in Training Provider → Templates; the Operations team is Company Setting → Teams.</p>
        </div>
      ) : (
      <div>
        <h4 className="text-sm font-bold text-on-surface-secondary uppercase tracking-wider mb-3">Workflow Steps</h4>
        <div className="space-y-3">
          {workflow.steps.map((step, i) => {
            const color = stepColors[step.type];
            const Wrapper = step.url ? 'a' : 'div';
            const wrapperProps = step.url ? { href: step.url, target: '_blank', rel: 'noopener noreferrer' } : {};
            return (
              <Wrapper key={i} {...wrapperProps} className={`${color.bg} border ${color.border} rounded-lg p-4 block ${step.url ? 'hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 cursor-pointer' : ''}`}>
                <div className="flex items-start gap-3">
                  <span className="text-lg flex-shrink-0 mt-0.5">{color.icon}</span>
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <h5 className="font-bold text-on-surface text-sm">{step.title}</h5>
                      <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/60 dark:bg-black/20 text-on-surface-secondary">{color.label}</span>
                      {step.url && <span className="text-xs text-primary ml-auto">↗</span>}
                    </div>
                    <p className="text-sm text-on-surface-secondary whitespace-pre-line leading-relaxed">{step.detail}</p>
                  </div>
                </div>
              </Wrapper>
            );
          })}
        </div>
      </div>
      )}

      </>)}

    </div>
  );
};

export default WorkflowGuidesView;
