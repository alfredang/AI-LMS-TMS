/**
 * SOP → every workflow → "Email Alerts and Escalation" tab (user request, 2026-12-16): which emails a
 * workflow sends, when, and where its To and Cc lists are kept. The addresses are data (templates,
 * Company Settings, Scheduler, env), never code: this file only says WHERE each list lives, and
 * lib/sop/sopEmails.ts reads it. Pure (no database), so the SOP page and the tests share it.
 * Add an entry here when a workflow gains an email. The Direct Application chart keeps its own tab.
 */
export type SopAddressSource =
  /** A person the email is about, e.g. "The learner". */
  | { text: string }
  /** A column of the tenant's training_provider row (comma, semicolon or line separated). */
  | { column: string; orColumn?: string }
  /** A field of an Order Enrolment email template (order_intake_email_template). */
  | { template: string; field: 'to' | 'cc' }
  /** A job's Recipients in Scheduler (first address To, the others Cc, or all of them as one list), else an env list, else a training_provider column. */
  | { scheduler: string; part: 'first' | 'rest' | 'all'; env?: string; orColumn?: string }
  /** An env list (first set one wins), all addresses. */
  | { env: string[] };

export interface SopEmailDef {
  name: string;
  /** email = to a learner, trainer or company; alert = to staff when something needs them. */
  kind: 'email' | 'alert';
  when: string;
  to: SopAddressSource;
  cc?: SopAddressSource;
  /** Extra plain fact, e.g. "Learners in Bcc". */
  note?: string;
  /** Where staff edit the wording and the lists. */
  configure: string;
}

const CLASS_TEMPLATES = 'Training Provider → Templates → Email Templates';
const ORDER_TEMPLATES = 'Training Provider → Templates → Order Enrolment Emails';
const classEmail = (prefix: string): Pick<SopEmailDef, 'to' | 'cc'> => ({
  to: { column: `${prefix}_email_to`, orColumn: 'support_email' }, cc: { column: `${prefix}_email_cc` },
});

const CERTIFICATE: SopEmailDef = {
  name: 'Congratulations and Certificate of Achievement', kind: 'email',
  when: 'Daily at 6:30 PM, for funded classes whose last day is today: learners with a TMS enrolment on the class who met the attendance minimum (Company Settings, default 60%); assessment is not checked; a class member with no TMS enrolment is listed in the job log',
  to: { text: 'The learner (registered email)' }, cc: { column: 'certificate_email_cc' },
  note: 'One email per learner, To that learner alone, with their own certificate attached. The Operations team (Company Setting → Teams) is always added to the Cc.', configure: CLASS_TEMPLATES,
};
/** The Class Evaluation Subflow's email, also listed on Delivery and Assessment, which calls it (user request, 2026-12-18). */
const CLASS_EVALUATION: SopEmailDef = {
  name: 'Class Evaluation (trainer)', kind: 'email', when: 'Daily at 7:30 PM, for classes that ended today with Course Feedback, and late feedback of the last 14 days',
  to: { text: 'The class trainer(s); a class with no trainer goes to the Cc list' },
  cc: { scheduler: 'auto_send_class_evaluation', part: 'all', orColumn: 'feedback_email_cc' },
  note: 'The learners\' Course Feedback, anonymised as Learner 1, Learner 2 …; the same run sends the website any course review that did not get through when the learner submitted',
  configure: 'Scheduler → Auto Send Class Evaluation to Trainers → CC Recipients (blank = the Feedback Email CC)',
};
/** The ASR Signing Subflow's reminder, also listed on Delivery and Assessment, which calls it (user request, 2027-01-01). */
const ASR_SIGNATURE_REMINDER: SopEmailDef = {
  name: 'Assessment Summary Record not signed (trainer reminder)', kind: 'alert',
  when: 'On the last day of a funded class, at 5 PM (9 PM for an evening class), when a learner who attended, or the assessor, has not signed; once per class per day',
  to: { text: 'The class trainer(s); a class with no trainer goes to the Operations team' }, cc: { template: 'asr_signature_reminder', field: 'cc' },
  note: 'The Operations team (Company Setting → Teams) is always added to the Cc', configure: ORDER_TEMPLATES,
};
const TRAINER_REMINDER: SopEmailDef = {
  name: 'Daily trainer reminder', kind: 'alert',
  when: 'Monday to Friday, 9:30 AM: classes with learners and no trainer, and trainers on two classes at the same time',
  to: { scheduler: 'daily_trainer_gap_reminder', part: 'first', env: 'TRAINER_GAP_REMINDER_RECIPIENTS' },
  cc: { scheduler: 'daily_trainer_gap_reminder', part: 'rest', env: 'TRAINER_GAP_REMINDER_RECIPIENTS' },
  note: 'No email on a day with nothing to report', configure: 'Scheduler → Daily trainer reminder → Recipients',
};

const COMPANY_DOCS_FOLDER: SopEmailDef = {
  name: 'Supporting documents folder to the company', kind: 'email',
  when: 'When a company form comes without its supporting documents, or they do not cover every learner: the link of the company\'s own Google Drive folder',
  to: { text: 'The company contact on the form' }, cc: { template: 'company_docs_folder', field: 'cc' },
  note: 'The folder is <Course Run ID>_<Company Name>; anyone with the link can edit it', configure: ORDER_TEMPLATES,
};

const SFEC_APPLY_GUIDE: SopEmailDef = {
  name: 'How to claim Enhanced SFEC (company)', kind: 'email',
  when: 'When the company will use the Enhanced SFEC (Enhanced SFEC chosen as the payment option at checkout, or the switch on its company form): after its learners are enrolled and the enrolment data has gone to Finance and Operations; once per form',
  to: { text: 'The company contact on the form' }, cc: { template: 'ca_sfec_apply_guide', field: 'cc' },
  note: 'The four steps as cards: unlock, submit the claim, the training provider requests the payment, send the claim ID on the Enhanced SFEC Claim form (QR code and link; a photo or screenshot is optional). The Finance team (Company Setting → Teams) is always added to the Cc', configure: ORDER_TEMPLATES,
};

const SFEC_CLAIM_STAFF: SopEmailDef = {
  name: 'Enhanced SFEC claim to Finance', kind: 'alert',
  when: 'When the company sends its claim ID on the Enhanced SFEC Claim form; the photo or screenshot attached',
  to: { template: 'ca_sfec_claim_staff', field: 'to' }, cc: { template: 'ca_sfec_claim_staff', field: 'cc' },
  note: 'To the Finance team, Cc the Operations team (Company Setting → Teams), beside the lists set here. The claim is recorded on Finance → Claim Management → Enhanced SFEC Claim, then the invoice goes at the net fee less the SFEC', configure: ORDER_TEMPLATES,
};

/** The storefront's own email for a SWDA form the TMS did not take, or has no class for yet. */
const SWDA_FORM_NOT_TAKEN: SopEmailDef = {
  name: 'Form not taken by the TMS (to staff)', kind: 'alert',
  when: 'Sent by the storefront when a SWDA form is submitted and the TMS does not take it (the order flow is off, no documents folder, an IBF class) or has no class for it yet',
  to: { text: 'Storefront: the Finance team' }, cc: { text: 'Storefront: the Operations team' },
  note: 'The whole form with the reason, a company\'s documents attached. A personal form with no class yet also waits at Needs attention (Training Provider → Templates → Order Enrolment Emails → Recent orders)',
  configure: 'Storefront (ai-mms) admin → Company Setting → Teams',
};

export const SOP_EMAILS: Record<string, SopEmailDef[]> = {
  'storefront-order': [
    { name: 'SWDA enrolment form to the learner', kind: 'email', when: 'When a self-sponsored (or not yet known) order is received and its class is found; the learner joins the class only after the TPGateway enrolment and the result email',
      to: { text: 'The buyer of the order' }, cc: { template: 'swda_form_request', field: 'cc' }, configure: ORDER_TEMPLATES },
    { name: 'Company enrolment form to the company', kind: 'email', when: 'When a company-sponsored order is received',
      to: { text: 'The company contact on the order' }, cc: { template: 'company_form_request', field: 'cc' }, configure: ORDER_TEMPLATES },
    { name: 'IBF Personal Form to the learner', kind: 'email', when: 'When a self-sponsored order for an IBF course is received and its class is found (in place of the SWDA form)',
      to: { text: 'The buyer of the order' }, cc: { template: 'ibf_form_request', field: 'cc' },
      note: 'The learner is enrolled on TPGateway for IBF-STS funding as soon as the form is in, like the SWDA form', configure: ORDER_TEMPLATES },
    { name: 'IBF Company Form to the company', kind: 'email', when: 'When a company-sponsored order for an IBF course is received (in place of the Company SWDA form)',
      to: { text: 'The company contact on the order' }, cc: { template: 'ibf_company_form_request', field: 'cc' },
      note: 'The learners are enrolled for IBF-STS funding once all the supporting documents are in, like the Company SWDA form', configure: ORDER_TEMPLATES },
    { name: 'Submitted form to staff', kind: 'alert', when: 'Every time a learner or a company submits the form, before the company\'s learners are enrolled; summary in the body, form data as an Excel file and documents attached',
      to: { template: 'staff_form_data', field: 'to' }, cc: { template: 'staff_form_data', field: 'cc' },
      note: 'Every form (Personal and Company SWDA) goes To the Finance team and Cc the Operations team (Company Setting → Teams), beside the lists set here; a company form carries a link to the review page (completed form, all supporting documents as one ZIP); company learners are enrolled at once when the supporting documents cover every learner and the flow\'s auto-enrol switch is on, otherwise after the review, when an admin clicks Enrol all learners', configure: ORDER_TEMPLATES },
    { name: 'Enrolment result to Finance', kind: 'alert', when: 'Once every learner of an order is enrolled or refused on TPGateway; again only if the result changes',
      to: { template: 'order_enrolment_result', field: 'to' }, cc: { template: 'order_enrolment_result', field: 'cc' },
      note: 'To the Finance team, Cc the Operations team (Company Setting → Teams), beside the lists set here. Each learner\'s enrolment ID and SSG grant; a company order also attaches them as an Excel file, after the grants are in. A learner TPGateway refused puts the order at Needs attention, which escalates to the Operations team', configure: ORDER_TEMPLATES },
    { name: 'Proforma invoice to the learner, for the SkillsFuture Credit claim', kind: 'email', when: 'When a self-sponsored order came with every learner detail, Yes to SkillsFuture Credit and the amount to claim: the Personal Form is skipped and the proforma (QuickBooks Estimate, PDF) is emailed instead. Once per learner',
      to: { text: 'The learner on the order, with the proforma invoice (PDF) and the steps to claim on MySkillsFuture' }, cc: { template: 'order_sfc_proforma', field: 'cc' },
      note: 'The Finance team (Company Setting → Teams) is always added to the Cc. The learner is enrolled on TPGateway and joins the class at once: nothing waits for the claim', configure: ORDER_TEMPLATES },
    { name: 'Invoice to the learner (website order)', kind: 'email', when: 'After a self-sponsored learner is enrolled on TPGateway and their QuickBooks invoices are made; a learner using SkillsFuture Credit waits for the claim ID. Once per invoice',
      to: { text: 'The learner on the SWDA Personal form, with their QuickBooks invoice (PDF)' }, cc: { template: 'order_invoice_learner', field: 'cc' },
      note: 'The Finance team (Company Setting → Teams) is always added to the Cc. Only while Order Enrolment Emails → Make the QuickBooks invoices of a self-sponsored website order is on', configure: ORDER_TEMPLATES },
    { name: 'Grant and SFC invoices to Finance (website order)', kind: 'alert', when: 'Once the grant invoice and, for a learner using SkillsFuture Credit, the SkillsFuture Credit invoice are made; one email per learner, once per invoice',
      to: { template: 'order_invoice_finance', field: 'to' }, cc: { template: 'order_invoice_finance', field: 'cc' },
      note: 'While To is empty: the Finance team (Company Setting → Teams). Only while the order invoice switch is on', configure: ORDER_TEMPLATES },
    { name: 'Order did not reach the TMS (escalation)', kind: 'alert', when: 'Sent by the storefront right after an order is placed or cancelled, when the TMS has not confirmed it holds the order',
      to: { text: 'Storefront: Agentic Workflows → Registration → Email alerts and escalation (To)' },
      cc: { text: 'The Cc list on that storefront page' },
      configure: 'Storefront (ai-mms) admin → Agentic Workflows → Registration → Email alerts and escalation' },
    { name: 'Order needs attention alert (escalation to Operations)', kind: 'alert', when: 'After every run of the order flow, when an order stops at Needs attention (a failed TPGateway enrolment among them); once a day for each order',
      to: { template: 'order_review_alert', field: 'to' }, cc: { template: 'order_review_alert', field: 'cc' },
      note: 'The Operations team (Company Setting → Teams) is always added. While To is empty: the Escalation Recipients of the Direct Application job in Scheduler', configure: ORDER_TEMPLATES },
  ],
  // The two subflows of Website Course Registration (user request, 2026-12-17): their own emails, from the main list.
  get 'storefront-order-personal'() {
    return pickSopEmails('storefront-order', ['SWDA enrolment form to the learner', 'IBF Personal Form to the learner', 'Submitted form to staff', 'Enrolment result to Finance', 'Invoice to the learner (website order)',
      'Grant and SFC invoices to Finance (website order)', 'Order needs attention alert (escalation to Operations)']);
  },
  get 'storefront-order-company'() {
    return [
      ...pickSopEmails('storefront-order', ['Company enrolment form to the company', 'IBF Company Form to the company', 'Submitted form to staff', 'Enrolment result to Finance']),
      { name: 'Invoice to the company', kind: 'email' as const, when: 'After the learners are enrolled and the QuickBooks invoices are made; only after the supporting documents are verified. The learners join the class after it',
        to: { text: 'The company contact on the company form, sent by the TMS with the invoice PDF' }, cc: { text: 'QuickBooks\' default invoice Cc, the Finance team and the Operations team (Company Setting → Teams)' },
        note: 'Held while Company Application → Auto-send invoice email is off. A company that uses the Enhanced SFEC: held until its claim is in (Enhanced SFEC Claim form, or Finance records it), then sent once by the Enhanced SFEC Subflow at the net fee less the SFEC. Grant invoices are not emailed: they are billed to SSG', configure: 'Company Application → Auto-send invoice email' },
      COMPANY_DOCS_FOLDER,
      SFEC_APPLY_GUIDE,
      SFEC_CLAIM_STAFF,
      ...pickSopEmails('storefront-order', ['Order needs attention alert (escalation to Operations)']),
    ];
  },
  // Called by the Company Subflow (user request, 2026-12-17).
  'enhanced-sfec': [
    SFEC_APPLY_GUIDE,
    SFEC_CLAIM_STAFF,
    { name: 'Enhanced SFEC invoice to Finance', kind: 'alert', when: 'When the claim is in (the company\'s Enhanced SFEC Claim form, or recorded by Finance) and its SFEC invoice is made; once per claim',
      to: { template: 'ca_sfec_invoice_finance', field: 'to' }, cc: { template: 'ca_sfec_invoice_finance', field: 'cc' },
      note: 'While To is empty: the Finance team (Company Setting → Teams)', configure: ORDER_TEMPLATES },
    { name: 'Net-fee invoice to the company (Enhanced SFEC)', kind: 'email', when: 'Once the company invoice carries the SFEC deduction; once per claim',
      to: { text: 'The company contact on the company form, with the updated invoice (PDF)' }, cc: { template: 'ca_sfec_invoice_company', field: 'cc' },
      note: 'The Finance and Operations teams (Company Setting → Teams) are always added to the Cc. Only while Company Application → Auto-send invoice email is on. It is the company\'s invoice email: the held one is not sent after it', configure: ORDER_TEMPLATES },
  ],
  // SWDA Personal / Company Form Submission (user request, 2026-12-21): the website's forms run the Website
  // Registration subflows, so their emails are those subflows' (no form request email: the form is already in),
  // plus the storefront's own email for a form the TMS did not take.
  get 'swda-personal-form'() {
    return [
      ...pickSopEmails('storefront-order', ['Enrolment result to Finance', 'Invoice to the learner (website order)',
        'Grant and SFC invoices to Finance (website order)', 'Order needs attention alert (escalation to Operations)']),
      SWDA_FORM_NOT_TAKEN,
    ];
  },
  get 'swda-company-form'() {
    return [
      ...this['storefront-order-company'].filter((e) => !/form to the company$/i.test(e.name)),
      SWDA_FORM_NOT_TAKEN,
    ];
  },
  // Reschedule and Withdrawal Subflows (user request, 2026-12-21): the emails are the storefront's, except the
  // learner's "SkillsFuture Credit claim cancelled" email of a withdrawal, which the TMS sends (user rule, 2026-12-21).
  'class-reschedule': [
    { name: 'Class Reschedule Confirmation', kind: 'email', when: 'Sent by the storefront once the TMS has moved the learner',
      to: { text: 'The learner (the email on the form)' }, cc: { text: 'Storefront: the Finance team and the Operations team' },
      configure: 'Storefront (ai-mms) admin → System → Transactional Emails (wording); Company Setting → Teams (lists)' },
    { name: 'Reschedule not done (to staff)', kind: 'alert', when: 'Sent by the storefront when the TMS could not move the learner, or has not answered',
      to: { text: 'Storefront: the Finance team' }, cc: { text: 'Storefront: the Operations team' },
      note: 'The request stays on Admin → Reschedule & Cancel → Learner requests with the reason', configure: 'Storefront (ai-mms) admin → Company Setting → Teams' },
  ],
  'enrolment-cancellation': [
    { name: 'Enrolment cancelled (to Finance)', kind: 'alert', when: 'Each time staff cancel a learner\'s enrolment on Upcoming Enrolment or Company Applications; one email per learner, also when several are cancelled together',
      to: { template: 'enrolment_cancelled_finance', field: 'to' }, cc: { template: 'enrolment_cancelled_finance', field: 'cc' },
      note: 'While To is empty: the Finance team. The Operations team is always added to the Cc (Company Setting → Teams). It gives the course and class details and what was cancelled: SkillsFuture Credit claim, grant and invoices. The learner is told by the Learner Cancellation Agentic Flow', configure: ORDER_TEMPLATES },
  ],
  'learner-cancellation': [
    { name: 'Class or enrolment cancelled (to the learner)', kind: 'email', when: 'About 15 to 30 minutes after a class or an enrolment is cancelled, in the TMS or on TPGateway; once per learner and cancellation',
      to: { text: 'The learner (their registered email)' }, cc: { template: 'learner_cancellation', field: 'cc' },
      note: 'For a class that is called off. The Finance and Operations teams (Company Setting → Teams) are always added to the Cc, and none goes without other dates to suggest. A learner whose enrolment alone is cancelled gets the Withdrawn email instead', configure: ORDER_TEMPLATES },
    { name: 'Enrolment cancelled (to Finance)', kind: 'alert', when: 'When the flow did the clean-up itself: the claim, the grant and each invoice with its number and result',
      to: { template: 'enrolment_cancelled_finance', field: 'to' }, cc: { template: 'enrolment_cancelled_finance', field: 'cc' },
      note: 'While To is empty: the Finance team. The Operations team is always added to the Cc', configure: ORDER_TEMPLATES },
  ],
  'class-withdrawal': [
    { name: 'Withdrawal alert (refund and class details)', kind: 'alert', when: 'Sent by the storefront for every withdrawal request, whether or not the learner was taken off the class',
      to: { text: 'Storefront: the Finance team' }, cc: { text: 'Storefront: the Operations team' },
      note: 'Refund needed or not, the amount to refund, the net amount paid, the order, the class and its dates, and what was done', configure: 'Storefront (ai-mms) admin → Company Setting → Teams' },
    { name: 'Withdrawal to the learner', kind: 'email', when: 'Sent by the TMS a few minutes after the learner is off the class; once per request',
      to: { text: 'The learner (the email on the form)' }, cc: { template: 'learner_withdrawal', field: 'cc' },
      note: 'Every number that was cancelled (enrolment ID, invoices, grant, SkillsFuture Credit claim), the refund asked, other dates and the course link. The Finance and Operations teams (Company Setting → Teams) are always added to the Cc. A non-WSQ class gets the storefront\'s own Class Withdrawal Confirmation', configure: ORDER_TEMPLATES },
    { name: 'SkillsFuture Credit claim cancelled (to the learner)', kind: 'email', when: 'Only when the storefront sends its own confirmation instead of the email above: sent by the TMS when the withdrawal cancelled the claim on SSG; once per claim',
      to: { text: 'The learner (the email on the form)' }, cc: { template: 'withdrawal_sfc_cancelled', field: 'cc' },
      note: 'The Finance team (Company Setting → Teams) is always added to the Cc. No email when there was no claim, when it was already cancelled, or when SSG did not cancel it: What happened on Reschedule & Cancel → Learner requests says so for Finance', configure: ORDER_TEMPLATES },
  ],
  'class-processes': [
    { name: 'Class Confirmation (learners)', kind: 'email', when: '7 days before the class, daily at 10 AM',
      ...classEmail('final_course_confirmation'), note: 'One email per class, every learner in Bcc. It says the TIA TMS sign-in details follow in the Welcome to TIA TMS email. The Operations team (Company Setting → Teams) is always added to the Cc.', configure: CLASS_TEMPLATES },
    { name: 'Trainer Class Confirmation', kind: 'email', when: '7 days before the class, daily at 10 AM',
      to: { text: 'Each trainer assigned on the TMS' }, cc: { column: 'trainer_confirmation_email_cc' }, note: 'It lists the trainer\'s responsibilities (prepare and study the courseware; every learner\'s e-attendance every session, assessment submissions, signed ASR, Course Feedback and TRAQOM), says the payout is held at a rating of 2 or below out of 5, and shows the mobile app badges. The Operations team (Company Setting → Teams) is always added to the Cc.', configure: CLASS_TEMPLATES },
    { name: 'Welcome to TMS (learners)', kind: 'email', when: '3 days before the class, daily at 7 AM and 10 AM, at the latest 9 AM on the class day; with or without a trainer',
      ...classEmail('courseware_attendance'), note: 'One email per class, every learner in Bcc. The Operations team (Company Setting → Teams) is always added to the Cc.', configure: CLASS_TEMPLATES },
    { name: 'Trainer Welcome to TMS', kind: 'email', when: '3 days before the class, daily at 7 AM and 10 AM, at the latest 9 AM on the class day; a trainer who joins later gets it at once',
      to: { text: 'Each trainer assigned on the TMS' }, cc: { column: 'trainer_welcome_email_cc' }, note: 'The Operations team (Company Setting → Teams) is always added to the Cc.', configure: CLASS_TEMPLATES },
  ],
  'support-ticketing': [
    { name: 'New ticket to support', kind: 'alert', when: 'When a user opens a ticket, and when the user replies',
      to: { column: 'support_email', orColumn: 'company_email' }, configure: 'Company Settings → support email' },
    { name: 'Ticket received / staff reply', kind: 'email', when: 'When the ticket is opened, and when staff reply',
      to: { text: 'The user who opened the ticket' }, configure: 'Sent by the ticket pages' },
  ],
  'ssg-process-steps': [],
  'lesson-delivery': [
    { name: 'Google Meet auto-recording is not on', kind: 'alert',
      when: 'When a class\'s Meet room cannot be set to record automatically; sent only by the manual Meet recording check on Upcoming Classes (POST /api/external/sync-google-calendar); no scheduled job sends it',
      to: { env: ['MEET_RECORDING_RECIPIENTS', 'FUNDING_REMINDER_RECIPIENTS'] }, configure: 'Server setting MEET_RECORDING_RECIPIENTS' },
    { name: 'Attendance does not tally (trainer follow-up)', kind: 'alert',
      when: 'Daily at 11 AM, for a funded class whose sessions started today: SSG enrolment, SSG e-attendance and manual attendance do not match; once per class per day',
      to: { text: 'The class trainer(s); a class with no trainer goes to the Operations team' }, cc: { template: 'attendance_tally_followup', field: 'cc' },
      note: 'The Operations team (Company Setting → Teams) is always added to the Cc', configure: ORDER_TEMPLATES },
    ASR_SIGNATURE_REMINDER,
    // Moved from Pre Class Info (user request, 2026-12-17): the last-day emails and the certificate.
    CLASS_EVALUATION,
    { name: 'Assessment Summary Records (trainer)', kind: 'email', when: 'Daily at 7 PM, for classes whose last day is today with a signed record',
      to: { text: 'The assessor: the class trainer(s) and whoever signed the Assessor block' },
      cc: { scheduler: 'auto_send_asr_to_assessor', part: 'all', orColumn: 'email_user' },
      note: 'Two PDFs: every learner\'s signed record combined, and the signed attendance sheet; both are also saved in the class\'s Assessment Summary Records folder on Google Drive. The Finance and Operations teams (Company Setting → Teams) are always added to the Cc',
      configure: 'Scheduler → Email Assessment Summary Records to Assessor → CC Recipients (blank = the company mailbox)' },
    { name: 'Assessment Summary Record cannot be made (staff alert)', kind: 'alert',
      when: 'Daily at 7 PM, when the template of a course with a class in the next 14 days cannot make a signed record, or a finished class\'s records are still waiting; each item at most once a day',
      to: { scheduler: 'auto_send_asr_to_assessor', part: 'all', orColumn: 'email_user' },
      note: 'The Operations team (Company Setting → Teams) is always added to the Cc',
      configure: 'Scheduler → Email Assessment Summary Records to Assessor → CC Recipients (blank = the company mailbox)' },
    CERTIFICATE,
  ],
  'class-creation': [
    { name: 'Google Calendar not updated (staff alert)', kind: 'alert',
      when: 'When a class change could not be written to Google Calendar after 4 tries (about 20 minutes); each class at most once a day until it is updated or over',
      to: { template: 'calendar_update_failed', field: 'to' }, cc: { template: 'calendar_update_failed', field: 'cc' },
      note: 'While To is empty it goes to the Escalation Recipients of the Direct Application job in Scheduler. The Operations team (Company Setting → Teams) is always added to the Cc',
      configure: 'Training Provider → Templates → Order Enrolment Emails → Google Calendar Not Updated' },
  ],
  'trainer-invitation': [
    { name: 'Trainer invitation and reminder', kind: 'email', when: 'When a class needs a trainer: a learner is added to a class with no confirmed trainer (at once), or the Monday 10 AM check of the next 2 weeks; one reminder to the same trainer 3 days after it was sent, and every 3 days to the default last trainer until the day before the class (email and WhatsApp); no answer within 7 days: the link expires and the next stage is invited (default trainer, starred trainers, unstarred trainers, default last trainer)',
      to: { text: 'The invited trainer' }, cc: { column: 'trainer_invitation_email_cc' }, configure: CLASS_TEMPLATES },
    { name: 'Invitation accepted', kind: 'email', when: 'When the trainer accepts',
      to: { text: 'The trainer' }, cc: { column: 'trainer_accept_email_cc' }, configure: CLASS_TEMPLATES },
    { name: 'Invitation declined', kind: 'email', when: 'When the trainer declines',
      to: { text: 'The trainer' }, cc: { column: 'trainer_decline_email_cc' }, configure: CLASS_TEMPLATES },
    { name: 'No trainer accepted (escalation)', kind: 'alert', when: 'When nobody is left to invite: every approved trainer was invited and none took the class (declined or no answer), the course has no approved trainer, or none could be invited (a clash, no Trainer account); once per round, again after a new invitation',
      to: { column: 'trainer_exhausted_alert_recipients' },
      note: 'The Training team is always added To, and the Operations team Cc (Company Setting → Teams)', configure: CLASS_TEMPLATES },
    TRAINER_REMINDER,
    { name: 'Late trainer catch-up (Welcome to TIA TMS)', kind: 'email',
      when: 'The Set Up Trainers job sets a trainer up on a Confirmed funded class that starts within 3 days (the welcome job\'s Days before class): at once, up to 9 AM on the first class day; the trainer part only while Trainer Welcome is on, the learner part only while Welcome to TIA TMS is on',
      ...classEmail('courseware_attendance'),
      note: 'The new trainer gets the Trainer Class Confirmation and then the Trainer Welcome to TIA TMS (To the trainer, Cc each template\'s Cc); a learner who has missed either email gets it then, in Bcc; nobody gets an email twice. The Operations team is always added to the Cc.',
      configure: CLASS_TEMPLATES },
  ],
  // The subflow's own emails, from the Trainer Assignment Agentic Flow list (user rule, 2026-12-17).
  get 'trainer-assignment-subflow'() {
    return pickSopEmails('trainer-invitation', ['Trainer invitation and reminder', 'Invitation accepted', 'Invitation declined', 'No trainer accepted (escalation)']);
  },
  // Trainer Ranking Subflow: a rule the invitation uses; it sends nothing itself.
  'trainer-ranking-subflow': [],
  'course-feedback': [CLASS_EVALUATION],
  'class-evaluation': [CLASS_EVALUATION],
  'asr-signing': [ASR_SIGNATURE_REMINDER],
  certificate: [CERTIFICATE],
  'certificate-request': [
    { ...CERTIFICATE, when: 'As soon as a Certificate Request form is matched to an enrolment that passes the usual check (class ended, attendance minimum met); not sent again within 24 hours of the last one' },
    { name: 'Certificate request to follow up', kind: 'alert', when: 'When a request cannot be answered by itself: no matching enrolment, attendance below the minimum, or the certificate or its email failed; once per request, and again when the reason changes',
      to: { template: 'certificate_request_review', field: 'to' }, cc: { template: 'certificate_request_review', field: 'cc' },
      note: 'While To is empty: the Operations team, which is always added to the Cc (Company Setting → Teams). The learner is not emailed', configure: ORDER_TEMPLATES },
  ],
  'proforma-invoice': [
    { name: 'Proforma invoice for the SkillsFuture Credit claim (website order)', kind: 'email', when: 'When a self-sponsored website order skips the Personal Form with SkillsFuture Credit = Yes and the amount to claim: once per learner, before the enrolment, which never waits for it',
      to: { text: 'The learner on the order, with the proforma invoice (PDF) and the steps to claim on MySkillsFuture' }, cc: { template: 'order_sfc_proforma', field: 'cc' },
      note: 'The Finance team (Company Setting → Teams) is always added to the Cc', configure: 'Training Provider → Templates → Order Enrolment Emails' },
    { name: 'Proforma invoice email', kind: 'email', when: 'When Finance presses Send Email on Finance → Claim Management → Invoices → ProForma Invoice (never sent automatically)',
      to: { text: 'The learner (account email, else the enrolment email), with a link to the proforma' }, cc: { column: 'proforma_invoice_email_cc' },
      configure: 'Training Provider → Templates → Proforma Invoice Email' },
  ],
  // A getter, like the subflows: pickSopEmails reads SOP_EMAILS, which is not there yet while this object is built.
  get 'personal-invoice'(): SopEmailDef[] {
    return [
      { name: 'Invoice to the learner (Direct Application)', kind: 'email' as const, when: 'After a scheduled Direct Application run, once the invoices are made and the IDs are in (a learner using SkillsFuture Credit waits for the claim ID); once per invoice',
        to: { text: 'The learner, with their invoice PDF, enrolment ID, grant ID, claim ID and net fee' }, cc: { template: 'da_invoice_learner', field: 'cc' },
        note: 'The Finance team (Company Setting → Teams) is always added to the Cc. Only while the Direct Application invoice email switch is on; while it is off, QuickBooks sends the learner invoice when Auto-send invoice email is on (Cc da_invoice_email_cc)',
        configure: `${ORDER_TEMPLATES} → Direct Application flow` },
      { name: 'Grant and SFC invoices to Finance (Direct Application)', kind: 'alert' as const, when: 'Once the grant invoice and, for a learner using SkillsFuture Credit, the SkillsFuture Credit invoice are made; one email, once per invoice',
        to: { template: 'da_invoice_finance', field: 'to' }, cc: { template: 'da_invoice_finance', field: 'cc' },
        note: 'While To is empty: the Finance team (Company Setting → Teams)', configure: `${ORDER_TEMPLATES} → Direct Application flow` },
      ...pickSopEmails('storefront-order', ['Invoice to the learner (website order)', 'Grant and SFC invoices to Finance (website order)']),
    ];
  },
  'company-invoice': [
    { name: 'Company invoice email', kind: 'email', when: 'After the learners are enrolled and the QuickBooks invoices are made, once the supporting documents are verified; held while a planned Enhanced SFEC claim is not recorded',
      to: { text: 'The company contact, with the invoice PDF' }, cc: { column: 'da_invoice_email_cc' },
      note: 'Only while Company Application → Auto-send invoice email is on. The Cc is the invoice email Cc shared with Direct Applications (else the QuickBooks preference); the Cc saved with the Company Application email switch is not used when sending',
      configure: 'Company Application → Auto-send invoice email' },
    { name: 'Enhanced SFEC: net fee invoice to the company', kind: 'email', when: 'Once per SFEC claim, when its Enhanced SFEC invoice is made and the SFEC offset is on the company invoice',
      to: { text: 'The company contact' }, cc: { template: 'ca_sfec_invoice_company', field: 'cc' },
      note: 'Also copied to the Finance team (Company Setting → Teams). SFEC cannot pay the GST, and the email says so', configure: ORDER_TEMPLATES },
    { name: 'Enhanced SFEC invoice to Finance', kind: 'alert', when: 'Once per SFEC claim, when its Enhanced SFEC invoice is made in QuickBooks; the invoice is attached',
      to: { template: 'ca_sfec_invoice_finance', field: 'to' }, cc: { template: 'ca_sfec_invoice_finance', field: 'cc' },
      note: 'While To is empty: the Finance team of Company Setting → Teams', configure: ORDER_TEMPLATES },
  ],
  'invoice-due-dates': [
    { name: 'Invoice due dates to check (to the Finance team)', kind: 'alert',
      when: 'Daily at 7:30 AM, when the check finds an open invoice whose due date does not follow the rules; each invoice once, and again only if its dates change',
      to: { scheduler: 'check_invoice_due_dates', part: 'first' }, cc: { scheduler: 'check_invoice_due_dates', part: 'rest' },
      note: 'With no Recipients set it goes to the Finance team (Company Setting → Teams). The full list is attached as Excel; no email when nothing is new',
      configure: 'Scheduler → Check Invoice Due Dates → Recipients' },
  ],
  receipt: [
    { name: 'Payment receipt (to the learner)', kind: 'email', when: 'When a learner\'s invoice is paid: the hourly QuickBooks payment check finds the payment, or staff press Paid on Finance → Invoices → Receipt; once per payment',
      to: { text: 'The learner (the email on the invoice)' }, cc: { template: 'payment_receipt_learner', field: 'cc' },
      note: 'QuickBooks\' receipt PDF is attached. The Finance team (Company Setting → Teams) is always added to the Cc', configure: ORDER_TEMPLATES },
  ],
  'billing-history': [],
  // Trainer Payroll Agentic Flow: no email is sent (user request, 2026-12-17: Finance charts draw the code as it is).
  payroll: [],
  // Upload Reach Subscribers Subflow: adds an address to the newsletter list and emails nobody.
  'reach-subscriber': [],
  // Data Sanitisation Agentic Flow: masks data and emails nobody (a failed run shows Stopped like every job).
  'data-sanitisation': [],
};

/** Split a stored list: commas, semicolons or new lines; trimmed, lower-cased, no duplicates. */
export function splitSopAddresses(value: unknown): string[] {
  const text = Array.isArray(value) ? value.join(',') : String(value ?? '');
  return [...new Set(text.split(/[,;\n]+/).map((a) => a.trim().toLowerCase()).filter((a) => a.includes('@')))];
}

export interface SopAddressFacts {
  provider: Record<string, unknown>;
  templates: Record<string, { to?: string; cc?: string }>;
  scheduler: Record<string, unknown>;
  env: Record<string, string | undefined>;
}
export interface SopResolvedList { text?: string; addresses: string[] }

export function resolveSopAddresses(source: SopAddressSource | undefined, facts: SopAddressFacts): SopResolvedList {
  if (!source) return { addresses: [] };
  if ('text' in source) return { text: source.text, addresses: [] };
  if ('column' in source) {
    const own = splitSopAddresses(facts.provider[source.column]);
    return { addresses: own.length || !source.orColumn ? own : splitSopAddresses(facts.provider[source.orColumn]) };
  }
  if ('template' in source) return { addresses: splitSopAddresses(facts.templates[source.template]?.[source.field]) };
  if ('scheduler' in source) {
    const saved = splitSopAddresses(facts.scheduler[source.scheduler]);
    const fromEnv = saved.length ? saved : splitSopAddresses(source.env ? facts.env[source.env] : '');
    const list = fromEnv.length || !source.orColumn ? fromEnv : splitSopAddresses(facts.provider[source.orColumn]);
    return { addresses: source.part === 'all' ? list : source.part === 'first' ? list.slice(0, 1) : list.slice(1) };
  }
  for (const name of source.env) { const list = splitSopAddresses(facts.env[name]); if (list.length) return { addresses: list }; }
  return { addresses: [] };
}

export interface SopEmailRow { name: string; kind: 'email' | 'alert'; when: string; note?: string; configure: string; to: SopResolvedList; cc: SopResolvedList }

export function sopEmailRows(workflowId: string, facts: SopAddressFacts): SopEmailRow[] {
  return (SOP_EMAILS[workflowId] ?? []).map((d) => {
    const to = resolveSopAddresses(d.to, facts);
    const cc = resolveSopAddresses(d.cc, facts);
    return { name: d.name, kind: d.kind, when: d.when, note: d.note, configure: d.configure, to,
      cc: { ...cc, addresses: cc.addresses.filter((a) => !to.addresses.includes(a)) } };
  });
}

/** Emails of one workflow chosen by name, for a subflow that shows part of a bigger workflow's list. */
function pickSopEmails(workflowId: string, names: string[]): SopEmailDef[] {
  const all = SOP_EMAILS[workflowId] || [];
  return names.map((n) => all.find((e) => e.name === n)).filter((e): e is SopEmailDef => !!e);
}
