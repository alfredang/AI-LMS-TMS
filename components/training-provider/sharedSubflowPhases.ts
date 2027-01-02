import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * Reusable subflows (user request, 2026-12-19: "Create multiple Subflows to modularize all the
 * workflows ... easier to understand and reusable"). A main flow (Direct Application, Website
 * Registration - Personal, - Company) draws one box per subflow and keeps only its own decisions; the
 * steps live here, once. Each is drawn by TrainingDeliveryFlowChart and draws what the code does today:
 * change a chart with the code it draws.
 *
 * The library, by category (lib/sop/sopSidebarItems.ts):
 *   Enrollment & Grant: TPG Enrollment Subflow (here), Enhanced SFEC Subflow (OrderEnrolmentFlowChart),
 *                       Reschedule Subflow and Withdrawal Subflow (here); the Enrollment Cancellation
 *                       Agentic Flow (a main flow, started by staff) is here too
 *   Class Delivery:     Class Creation Subflow (here), Trainer Assignment Subflow, Trainer Ranking
 *                       Subflow, Class Evaluation Subflow, Certificate Subflow; the Certificate Request
 *                       Agentic Flow (a main flow, started by the website's form) is here too
 *   Finance:            Proforma Invoice Subflow, Invoice Generation Subflow, Company Invoice Subflow
 *   Marketing:          Upload Reach Subscribers Subflow (here)
 */

/**
 * TPG Enrollment Subflow: one learner onto a TPGateway course run, the IDs saved, the result to Finance
 * and Operations. Code: Direct Application lib/autoEnrolDirectApplications.ts (processDirectApplication),
 * Personal Form lib/learner/enrolDetailRequestOnTpg.ts, Company Form lib/autoEnrolCompanyApplications.ts
 * (processCompanyApplication, bulkProcessCompanyApplications); details check
 * lib/directApplicationIdentityRule.ts; results lib/directApplicationEnrolmentResult.ts and
 * lib/orderIntake/orderIntake.ts (reportEnrolmentResult).
 */
export const TPG_ENROLMENT_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'A learner to enrol', hint: 'Called by three flows', nodes: [
    { id: 't-start', kind: 'start', who: 'TMS', title: 'Learner ready for TPGateway', lines: [
      'Direct Application Agentic Flow: a Confirmed application pulled from TPGateway',
      'Website Registration - Personal Subflow: the SWDA or IBF Personal Form is submitted',
      'Website Registration - Company Subflow: the company\'s learners are released (documents complete, or verified by staff)',
    ] },
    { id: 't-details', kind: 'decision', who: 'TMS', title: 'Learner details complete?', lines: [
      'NRIC / FIN, full name and email; the date of birth when SSG asks for it',
    ], no: { title: 'Not sent to TPGateway yet', lines: [
      'Direct Application: the learner is emailed the SWDA Personal Form (link and QR code), one reminder after 2 days',
      'The forms check every entry before they can be submitted, so a form learner always passes',
    ] } },
    { id: 't-run', kind: 'decision', who: 'SSG TPGateway', title: 'Course run on TPGateway?', lines: [
      'The enrolment needs the course run ID',
      'A new registration for a cancelled class reopens the same run as Pending and requests Google Calendar restoration.',
    ], no: { title: 'Course run made first', lines: [
      'A website order: the run is imported from TPGateway, else created there with its sessions, when the order arrives',
      'A failed read of TPGateway is never taken as "no run"',
    ] } },
  ] },
  { id: 'enrol', title: 'TPGateway enrolment', hint: 'TPGateway works out the funding', nodes: [
    { id: 't-enrol', kind: 'step', who: 'SSG TPGateway', title: 'Enrol the learner on the course run', lines: [
      'SSG enrolment API; WSQ or IBF-STS funding is worked out by TPGateway',
      'An enrolment that already exists is adopted, never made twice',
    ] },
    { id: 't-ok', kind: 'decision', who: 'SSG TPGateway', title: 'Enrolment accepted?', lines: [], no: {
      escalate: true, title: 'Refused: escalated to Operations', lines: [
        'The reason from SSG goes to Finance and Operations with the result below',
        'Nothing is put on the class, and no invoice is made, for a refused learner',
      ] } },
    { id: 't-ids', kind: 'store', who: 'TMS', title: 'Save the enrolment ID and the SSG grant', lines: [
      'Enrolment ID (ENR-…) saved on the learner\'s record at once',
      'The SSG grant is read from TPGateway; it can take some minutes to appear ("Not issued by SSG yet" until then)',
    ] },
  ] },
  { id: 'report', title: 'Result to staff', hint: 'Enrolled or refused, always', nodes: [
    { id: 't-result', kind: 'step', who: 'Finance', title: 'Enrolment result emailed to Finance and Operations', lines: [
      'Each learner with the enrolment ID and SSG grant, or the reason it was refused; To the Finance team, Cc the Operations team',
      'Direct Application: Enrolment Result to Finance. Personal Form: Form Data to Staff, with the form. Company Form: Enrolment Result to Finance, with the learners as an Excel file',
      'Each result is emailed once',
    ] },
    { id: 't-end', kind: 'end', who: 'TMS', title: 'Back to the calling flow', lines: [
      'Enrolled: the calling flow goes on to the invoice and the class',
      'Refused: the calling flow stops at its escalation point',
    ] },
  ] },
];

/**
 * Class Creation Subflow: the enrolled learner onto the class, the class onto the Admin Calendar and
 * Google Calendar, one Google Meet. Code: lib/directApplicationClass.ts (ensureDaClassInTms,
 * placeDaLearnerInClass), lib/orderIntake/orderIntake.ts (settleClassNow, setUpCompanyLearners,
 * syncOrderCalendar), lib/calendar (ensureClassCalendarEvent, planClassMeet, meetRecording.ts).
 */
export const CLASS_CREATION_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'A learner to place', hint: 'Only after the TPGateway enrolment', nodes: [
    { id: 'k-start', kind: 'start', who: 'TMS', title: 'Learner enrolled on TPGateway', opens: { id: 'tpg-enrolment', label: 'Open TPG Enrollment Subflow' }, lines: [
      'Called by the Direct Application Agentic Flow and the two Website Registration subflows',
      'A website order: only after the enrolment result has gone to Finance and Operations; a company order: also after its invoice step',
    ] },
    { id: 'k-exists', kind: 'decision', who: 'TMS', title: 'Class in the TMS for this course run ID?', lines: [
      'Yes: the learner is added to the existing class, never a second class for one run',
    ], no: { title: 'New class created from TPGateway', lines: [
      'The class is made in the TMS with the course run ID, its sessions read from TPGateway',
      'Could not be made (course not in the TMS, run cancelled on TPGateway): staff are alerted',
    ] } },
  ] },
  { id: 'class', title: 'Admin Calendar', hint: 'The one central calendar', nodes: [
    { id: 'k-learner', kind: 'store', who: 'TMS', title: 'Learner added to the class', lines: [
      'The class shows on the Admin Calendar with its learners: green with a trainer, orange without',
      'A class is Confirmed only with a learner and a confirmed trainer',
    ] },
    { id: 'k-event', kind: 'decision', who: 'TMS', title: 'Google Calendar event for the class?', lines: [
      'Looked up by the course run ID; one that exists is used, never a duplicate',
    ], no: { title: 'Event created from the Admin Calendar class', lines: [
      'One event for the class, its later days as repeat dates',
      'One way: the Admin Calendar writes Google Calendar; nothing is read back',
    ] } },
    { id: 'k-meet', kind: 'step', who: 'TMS', title: 'One Google Meet link for the class', lines: [
      'The same room on every session day, with auto-recording on',
      'Saved on the TMS class as its Virtual Class Link, and corrected there when the class still holds another Meet link (never on a class day)',
    ] },
    { id: 'k-guest', kind: 'step', who: 'Learner', title: 'Learner added to the Google event', lines: [
      'As a guest on every session day; Google sends no email or notice',
      'Learners hear about their class from the TMS class emails only',
    ] },
    { id: 'k-written', kind: 'decision', who: 'TMS', title: 'Google Calendar updated?', lines: [
      'The one calendar worker tries each saved change up to 4 times, over about 20 minutes',
      'An event dragged to another day on Google goes back to the class day, because the Admin Calendar decides',
    ], no: { title: 'Staff are told, and can check the class again', escalate: true, lines: [
      'Google Calendar Not Updated: to the calendar alert recipients, and the Operations team always; each class at most once a day',
      'Check Google Calendar on the class in the Admin Calendar compares that one class again and repairs what is wrong or missing',
    ] } },
  ] },
  { id: 'next', title: 'Trainer', hint: 'A class with learners needs a trainer', nodes: [
    { id: 'k-end', kind: 'end', who: 'Trainer', title: 'On to the Trainer Assignment Subflow', opens: { id: 'trainer-assignment-subflow', label: 'Open Trainer Assignment Subflow' }, lines: [
      'A class with no confirmed trainer invites the course\'s approved trainers in stages, the default trainer first',
      'On accept: the trainer is on the class and TPGateway, a guest on the Google event and co-host of the Meet, with no Google email',
    ] },
  ] },
];

/**
 * Reschedule Subflow (user requests, 2026-12-21): a learner of a funded class asks on the website to
 * move to another date. The website (ai-mms MMD_Reschedule) records the request, sends EVERY WSQ
 * request to the TMS (also one the learner typed by hand, with a date and no class picked) and
 * emails the learner and staff; the TMS finds the two classes, moves the learner and keeps the
 * record. Code: pages/api/external/reschedule-request.ts, lib/reschedule/rescheduleTarget.ts and
 * rescheduleTargetRule.ts (the classes of a request with no run IDs: the new class comes from the
 * website's schedule), lib/orderIntake/orderIntakeClass.ts (class found, imported or created on
 * TPGateway), lib/rescheduleHelpers.ts (checkLmsReadiness, executeRescheduleFlow), lib/reschedule/reEnrolOnNewRun.ts
 * (a new enrolment when TPGateway refuses to move the old one, or when the class and the enrolment were cancelled),
 * lib/reschedule/rescheduleRequest.ts (moveSsgEnrolmentRecord, settleNewClassCalendar,
 * afterLearnerMoved), lib/reschedule/storefrontClassChange.ts (the record). A non-WSQ (C-code)
 * class is moved by the website itself and never reaches the TMS.
 */
export const CLASS_RESCHEDULE_PHASES: FlowPhase[] = [
  { id: 'request', title: 'Request on the website', hint: 'A WSQ, CASL or IBF class that has not started', nodes: [
    { id: 'r-start', kind: 'start', who: 'Learner', title: 'Class Reschedule Request form', lines: [
      'The learner signs in with a code emailed to them, then picks one of their classes that has not started and a new date',
      'Or types the course, the original start date and the new date by hand ("April")',
    ] },
    { id: 'r-post', kind: 'step', who: 'Website', title: 'The website sends every WSQ request to the TMS at once', lines: [
      'The request is saved on the website first, then sent, whether a class was picked or the date was typed; no scheduled job on the TMS',
      'No answer from the TMS, or the new course run is still being created: the website sends it again every hour, up to 24 times',
    ] },
    { id: 'r-record', kind: 'store', who: 'TMS', title: 'Request recorded as Received', lines: [
      'One record per request: learner, course, the class left, the class joined and the new date as the learner asked it',
      'Listed on Admin → Reschedule & Cancel → Learner requests',
    ] },
  ] },
  { id: 'classes', title: 'The two classes', hint: 'Only for a request that names a date, not a class', nodes: [
    { id: 'r-current', kind: 'decision', who: 'TMS', title: 'Class to leave found?', lines: [
      'The learner\'s own class of the course that has not started; with two, the one starting on the original date given',
      'With none: a class that was cancelled together with the learner\'s enrolment',
    ], no: { escalate: true, title: 'Not moved: recorded as Failed with the reason', lines: [
      'The website emails the request and the reason To the Finance team, Cc the Operations team; staff move the learner on Reschedule & Cancel',
    ] } },
    { id: 'r-schedule', kind: 'decision', who: 'Website', title: 'New date on the website\'s schedule?', lines: [
      'The TMS reads the dates the website sells for the course, never its own list of runs',
      'An exact date: the class starting on it. A month: the class in that month; with two, the same kind as the class left (weekend or weekday)',
    ], no: { escalate: true, title: 'Not moved: staff choose the class', lines: [
      'No class that month, a date the website does not sell, a date that cannot be read, or two classes that both fit',
      'Recorded as Failed with the website\'s dates; staff are emailed as above',
    ] } },
    { id: 'r-run', kind: 'decision', who: 'SSG TPGateway', title: 'New class has a course run ID?', lines: [
      'Yes: the class is in the TMS with its course run ID, or the course run is on TPGateway only and is imported with its sessions',
    ], no: { title: 'No course run ID: course run and sessions created on TPGateway', lines: [
      'The TMS creates the course run on TPGateway with its sessions, automatically, with every guard of the WSQ Schedule Sync',
      'The new course run ID is assigned to the class in the TMS, with its sessions',
      'The request stays In progress; the website asks again every hour and the learner is moved once the run is published',
    ] } },
    { id: 'r-sessions', kind: 'step', who: 'TMS', title: 'New class has its sessions', opens: { id: 'class-creation', label: 'Open Class Creation Subflow' }, lines: [
      'A class the TMS holds with no sessions gets them from TPGateway: they give the class its days on the calendars',
    ] },
  ] },
  { id: 'move', title: 'Move the learner', hint: 'TPGateway, class and calendar', nodes: [
    { id: 'r-ready', kind: 'decision', who: 'TMS', title: 'Can the learner be moved?', lines: [
      'The learner is in the class, or was until the class was cancelled; both classes are in the TMS and the new class can take them',
    ], no: { escalate: true, title: 'Not moved: recorded as Failed with the reason', lines: [
      'Nothing is changed on TPGateway, the class or the calendar',
      'The website emails the request and the reason To the Finance team, Cc the Operations team; staff move the learner on Reschedule & Cancel',
    ] } },
    { id: 'r-open', kind: 'decision', who: 'SSG TPGateway', title: 'New course run takes enrolments yet?', lines: [
      'A course run published today can answer "Course run not found" for some hours',
    ], no: { title: 'Not yet: the request stays In progress', lines: [
      'Old class and enrolment cancelled: the learner is put on the new class now, on the Admin Calendar and Google Calendar, and the trainer is invited; only the enrolment waits',
      'Old enrolment still active: the learner stays on the old class until it can be moved',
      'The website asks again every hour, up to 24 times, and the enrolment is made once TPGateway takes it',
    ] } },
    { id: 'r-live', kind: 'decision', who: 'TMS', title: 'Learner still has an active enrolment?', lines: [
      'Yes: it is moved in the next step',
    ], no: { title: 'Class and enrolment were cancelled: new enrolment created on the new course run', lines: [
      'There is nothing to move or cancel: the learner is put on the new class and enrolled on TPGateway with a new enrolment ID',
      'Name, date of birth, phone and employer come from the cancelled SSG enrolment',
      'Finance checks what the learner paid for the cancelled enrolment',
      'Then on to Learner moved to the new class',
    ] } },
    { id: 'r-tpg', kind: 'decision', who: 'SSG TPGateway', title: 'TPGateway moves the enrolment to the new course run?', lines: [
      'Yes: the same enrolment ID, now on the new course run',
      'The TMS copy of the SSG enrolment follows it, so the old class counts one learner fewer at once',
    ], no: { title: 'Enrolment cannot be moved: new enrolment created on the new course run', lines: [
      'The learner is put on the new class and enrolled again on TPGateway, on the new course run, with a new enrolment ID',
      'Only once TPGateway has accepted the new enrolment is the old one cancelled; a learner marked present is never cancelled',
      'SSG allows one enrolment per course: when it refuses the new one for that reason, the old one is cancelled first and the new one made after it',
      'TPGateway refuses the new enrolment too: the learner stays on the old class with the old enrolment, recorded as Failed, and staff are told as above',
    ] } },
    { id: 'r-class', kind: 'step', who: 'TMS', title: 'Learner moved to the new class', lines: [
      'Off the old class and on the new one, so the Admin Calendar shows the change',
      'Guest of the new class\'s Google Calendar event, which is made with its one Meet when the class had none, and no longer of the old one; Google sends no email',
    ] },
  ] },
  { id: 'after', title: 'After the move', hint: 'A trainer for the new class, the old class tidied', nodes: [
    { id: 'r-trainer', kind: 'decision', who: 'TMS', title: 'New class has a confirmed trainer?', lines: [
      'Checked as soon as the learner is on the new class: a trainer on the TMS or on TPGateway',
    ], routes: [
      { label: 'Yes', node: { id: 'r-trainer-kept', kind: 'step', who: 'Trainer', title: 'Trainer kept', lines: [
        'The class has its trainer and is left as it is; nobody is invited',
      ] } },
      { label: 'No', node: { id: 'r-trainer-invite', kind: 'step', who: 'Trainer', title: 'No trainer: Trainer Assignment Subflow starts automatically', opens: { id: 'trainer-assignment-subflow', label: 'Open Trainer Assignment Subflow' }, lines: [
        'The course\'s approved trainers are invited for this class in stages, the default trainer first, by email and WhatsApp',
        'A decline or no answer moves on to the next stage, until one accepts',
      ] } },
    ] },
    { id: 'r-old', kind: 'decision', who: 'TMS', title: 'Old class still has a learner?', lines: [], no: { title: 'Old class Cancelled', lines: [
      'Its Google Calendar events are removed, so it is off the Admin Calendar and Google Calendar; Google sends no email',
      'It returns to its status if a learner joins it later',
    ] } },
    { id: 'r-done', kind: 'store', who: 'TMS', title: 'Request recorded as Completed', lines: [
      'With one line saying what was done (What happened)',
      'A repeated request for a learner already moved answers the same and changes nothing',
    ] },
    { id: 'r-end', kind: 'end', who: 'Website', title: 'Class Reschedule Confirmation emailed to the learner', lines: [
      'Sent by the website with the old and the new class dates, Cc the Finance team and the Operations team',
    ] },
  ] },
];

/**
 * Withdrawal Subflow (user request, 2026-12-21): a learner of a funded class withdraws on the
 * website's Withdrawal Form. The website (ai-mms MMD_Refund) records the request, asks the TMS and
 * emails the learner and staff; the TMS takes the learner off the class and keeps the record. Code:
 * pages/api/external/withdrawal-request.ts, lib/reschedule/withdrawalRequest.ts (withdrawLearner),
 * withdrawalRequestRule.ts, lib/reschedule/storefrontClassChange.ts (the record). The flow cancels
 * the TPGateway enrolment itself, then the learner's SkillsFuture Credit claim when the TMS holds its
 * claim ID, and emails the learner that the claim was cancelled (user rule 2026-12-21:
 * lib/reschedule/withdrawalSfcClaim.ts, withdrawalSfcClaimRule.ts, lib/ssg/sfcClaimCancel.ts).
 * A non-WSQ (C-code) class is handled by the website itself.
 */
export const CLASS_WITHDRAWAL_PHASES: FlowPhase[] = [
  { id: 'request', title: 'Request on the website', hint: 'A WSQ, CASL or IBF class', nodes: [
    { id: 'w-start', kind: 'start', who: 'Learner', title: 'Withdrawal Form', lines: [
      'The learner signs in with a code emailed to them and picks the class to leave',
      'They give the net amount paid, any SkillsFuture Credit claimed, the amount to refund and the reason',
    ] },
    { id: 'w-post', kind: 'step', who: 'Website', title: 'The website sends the request to the TMS at once', lines: [
      'The request is saved on the website first, then sent; no scheduled job on the TMS',
      'No answer from the TMS: the website sends it again every hour, up to 24 times',
    ] },
    { id: 'w-record', kind: 'store', who: 'TMS', title: 'Request recorded as Received', lines: [
      'One record per request: learner, course, class, order number, amounts and reason; the NRIC is kept masked',
      'Listed on Admin → Reschedule & Cancel → Learner requests',
    ] },
  ] },
  { id: 'remove', title: 'Take the learner off the class', hint: 'Only a class that has not started', nodes: [
    { id: 'w-ready', kind: 'decision', who: 'TMS', title: 'Class picked, not started, learner not marked present?', lines: [
      'A learner who typed the class by hand (not in the list) has no class picked',
    ], no: { escalate: true, title: 'Not removed: staff decide', lines: [
      'No class picked: the record stays Received. Class started, learner not in it or marked present: recorded as Failed with the reason',
      'Nothing is changed; the website\'s alert to Finance and Operations says so, and staff handle it on Reschedule & Cancel',
    ] } },
    { id: 'w-tpg', kind: 'step', who: 'TMS', title: 'TPGateway enrolment cancelled', lines: [
      'The flow cancels the learner\'s TPGateway enrolment itself; none on TPGateway: nothing to cancel',
      'TPGateway refuses: the withdrawal goes on and What happened says so; staff cancel it on Reschedule & Cancel',
    ] },
    { id: 'w-class', kind: 'step', who: 'TMS', title: 'Learner taken off the class', lines: [
      'The enrolment becomes Admin Removed: off the class list and the Admin Calendar',
      'Removed as a guest of the class\'s Google Calendar events; Google sends no email',
    ] },
    { id: 'w-empty', kind: 'decision', who: 'TMS', title: 'Class still has a learner?', lines: [], no: { title: 'Class Cancelled', lines: [
      'Its Google Calendar events are removed, so it is off the Admin Calendar and Google Calendar',
      'It returns to its status if a learner joins it later',
    ] } },
  ] },
  { id: 'sfc', title: 'Cancel the SkillsFuture Credit claim', hint: 'Only a claim ID the TMS holds for this class', nodes: [
    { id: 'w-sfc', kind: 'decision', who: 'TMS', title: 'SkillsFuture Credit claim ID on record for the learner?', lines: [
      'Looked for on the learner\'s SWDA or IBF Personal Form, Direct Application and Company Application for this class',
      'The learner is matched by every email of their account and by their NRIC',
    ], no: { title: 'No claim to cancel', lines: [
      'What happened says no claim ID is on record; the learner gets no email about a claim',
      'The form says a claim was made but the TMS holds no claim ID: What happened asks Finance to check on TPGateway',
      'An Enhanced SFEC claim is the company\'s: never cancelled here, Finance check it',
    ] } },
    { id: 'w-sfc-open', kind: 'decision', who: 'SSG TPGateway', title: 'SSG has the claim as the learner\'s, for this course and still open?', lines: [
      'The claim is read from SSG first (View Claim Details, with the learner\'s NRIC); nothing is cancelled unread',
    ], no: { escalate: true, title: 'Not cancelled: left for Finance', lines: [
      'Already Cancelled, Rejected or Lapsed on SSG: nothing to cancel',
      'Paid out, for another course, not known to SSG, SSG not readable or no NRIC on the TMS: What happened says why, and Finance cancel or refund it on TPGateway',
    ] } },
    { id: 'w-sfc-cancel', kind: 'decision', who: 'SSG TPGateway', title: 'SSG cancels the claim?', lines: [
      'The TMS cancels the claim on SSG with the reason "not enrolled for the course" (code 55); it cannot be undone',
      'Each claim is cancelled once: a repeated request never cancels it again',
    ], no: { escalate: true, title: 'SSG refuses: Finance cancel it on TPGateway', lines: [
      'The withdrawal stands; What happened carries SSG\'s answer',
      'The same request sent again tries this claim once more',
    ] } },
    { id: 'w-done', kind: 'store', who: 'TMS', title: 'Request recorded as Completed', lines: [
      'With one line saying what was done (What happened): the class, TPGateway and the SkillsFuture Credit claim',
      'The website gets its answer here; the rest follows by itself within minutes, also after a restart',
      'A repeated request for a learner already off the class changes nothing new; it only finishes a claim it had started on',
    ] },
  ] },
  { id: 'invoices', title: 'Cancel the invoices and tell the learner', hint: 'One email with every detail', nodes: [
    { id: 'w-tpg-off', kind: 'decision', who: 'SSG TPGateway', title: 'Enrolment cancelled on TPGateway?', lines: [], no: { escalate: true, title: 'Invoices kept: staff cancel the enrolment first', lines: [
      'TPGateway refused or could not be read: the learner\'s email says the team is still working on it',
      'Never enrolled on TPGateway: there is no invoice to cancel, and the learner is emailed as below',
    ] } },
    { id: 'w-invoices', kind: 'step', who: 'QuickBooks', title: 'Net fee, grant and SkillsFuture Credit invoices cancelled', lines: [
      'The SSG grant is read back, and Finance is emailed each item with its number and result, Cc Operations',
      'An invoice with a payment, or one that bills other learners, is kept for Finance',
    ] },
    { id: 'w-mail', kind: 'end', who: 'Learner', title: 'Withdrawal email to the learner', lines: [
      'Course, Course Run ID and dates; the enrolment ID, each invoice number, the grant ID and the SkillsFuture Credit claim ID that were cancelled; the refund asked; other dates and the course link',
      'To the email on the form, Cc the Finance and Operations teams and the template\'s Cc list; sent once',
      'Not sent by Gmail: tried again, up to 5 times; then it shows in red on the Execution tab',
    ] },
  ] },
  { id: 'refund', title: 'Refund', hint: 'Decided by Finance, never by the form', nodes: [
    { id: 'w-alert', kind: 'step', who: 'Finance', title: 'Withdrawal alert to Finance and Operations', lines: [
      'Sent by the website for every withdrawal, To the Finance team, Cc the Operations team',
      'Refund needed or not, the amount to refund, the net amount paid, SkillsFuture Credit claimed, the order and its payment option, the class and its dates, and what was done',
    ] },
    { id: 'w-refund', kind: 'step', who: 'Finance', title: 'Finance pays any refund', lines: [
      'Outside the TMS; no refund is paid and no website order is changed by the form',
    ] },
  ] },
];

/**
 * Enrollment Cancellation Agentic Flow (user request, 2026-12-25): staff cancel an enrolment. Code:
 * lib/enrolment/cancelUpcomingEnrolment.ts (Upcoming Enrolment), pages/api/admin/ca-delete.ts (Company
 * Applications), then lib/enrolment/enrolmentCancellation.ts (+ Rule) for the claim, invoices, grant and email.
 */
export const ENROLMENT_CANCELLATION_PHASES: FlowPhase[] = [
  { id: 'start', title: 'Staff cancel an enrolment', hint: 'One learner, or several at once', nodes: [
    { id: 'x-start', kind: 'start', who: 'Admin', title: 'Cancel on Upcoming Enrolment', lines: [
      'The Cancel button on a record, or tick several learners of a class and press Cancel Enrolment',
      'Several learners are cancelled one after the other: a learner that cannot be cancelled never stops the rest',
      'A learner enrolled by their company is cancelled through their Company Application',
    ] },
    { id: 'x-upcoming', kind: 'decision', who: 'TMS', title: 'Class not started, learner not marked present?', lines: [], no: { title: 'Not cancelled', lines: [
      'A class that has started cannot be cancelled here',
      'A learner marked present needs a second, separate confirmation from staff',
    ] } },
    { id: 'x-tpg', kind: 'decision', who: 'SSG TPGateway', title: 'TPGateway cancels the enrolment?', lines: [], no: { escalate: true, title: 'Nothing is changed', lines: [
      'The reason from TPGateway is shown to staff at once',
      'The learner stays enrolled and on the class, and no invoice is touched',
    ] } },
  ] },
  { id: 'calendar', title: 'Off the class and the calendars', hint: 'Admin Calendar first, then Google', nodes: [
    { id: 'x-class', kind: 'step', who: 'TMS', title: 'Learner removed from the Admin Calendar', lines: [
      'Off the class list of that course run, so off the Admin Calendar and the class emails',
    ] },
    { id: 'x-google', kind: 'step', who: 'TMS', title: 'Learner removed from the Google Calendar event', lines: [
      'Google sends no email',
    ] },
  ] },
  { id: 'money', title: 'Claim, invoices and grant', hint: 'What cannot be cancelled is left for Finance', nodes: [
    { id: 'x-sfc', kind: 'decision', who: 'SSG TPGateway', title: 'SkillsFuture Credit claim cancelled?', lines: [
      'Read from SSG first, then cancelled when it is the learner\'s, for this course and still open; no claim: nothing to cancel',
    ], no: { escalate: true, title: 'Left for Finance to check', lines: [
      'Paid out, for another course, or SSG could not be read or refused',
      'An Enhanced SFEC claim is the company\'s and is never cancelled here',
    ] } },
    { id: 'x-invoices', kind: 'decision', who: 'QuickBooks', title: 'Invoices cancelled in QuickBooks?', lines: [
      'INV1 net fee, INV2 grant and INV3 SkillsFuture Credit, whichever were made',
      'A company invoice that covers other learners is reissued for them',
    ], no: { escalate: true, title: 'Left for Finance to check', lines: [
      'An invoice with a payment is kept, and so is one that also bills another learner',
    ] } },
    { id: 'x-grant', kind: 'decision', who: 'SSG TPGateway', title: 'Grant cancelled on SSG?', lines: [
      'SSG cancels the grant itself with the enrolment; the TMS reads its status back',
    ], no: { escalate: true, title: 'Left for Finance to check', lines: [
      'SSG still shows the grant, or could not be read: check it again on TPGateway',
    ] } },
  ] },
  { id: 'tell', title: 'Tell Finance', hint: 'One email per learner', nodes: [
    { id: 'x-mail', kind: 'step', who: 'Finance', title: 'Email To Finance, Cc Operations', lines: [
      'The learner, the course and class details, and each item with its number and result',
      'One email per learner, also when several are cancelled together',
    ] },
    { id: 'x-learner', kind: 'step', who: 'Learner', title: 'The learner is emailed', lines: [
      'By the Learner Cancellation Agentic Flow, about 15 to 30 minutes later: apology, what was cancelled, other dates and the course link',
      'Not when the learner was moved to another class of the course in the meantime',
    ], opens: { id: 'learner-cancellation', label: 'Open Learner Cancellation' } },
    { id: 'x-end', kind: 'end', who: 'TMS', title: 'Cancellation recorded', lines: [
      'Every step is kept on the Execution tab; anything left to check is shown there in red',
    ] },
  ] },
];

/**
 * Enrollment & Grant (user requests, 2027-01-02): a class or an enrolment cancelled anywhere, cleaned up and told
 * to the learner. Code: lib/enrolment/learnerCancellation.ts (+ Rule, Dates), job learner_cancellation_notice.
 */
export const LEARNER_CANCELLATION_PHASES: FlowPhase[] = [
  { id: 'find', title: 'A cancellation is found', hint: 'Every 15 minutes, 7 AM to 9:45 PM', nodes: [
    { id: 'lc-start', kind: 'start', who: 'TMS', title: 'Class or enrolment cancelled', lines: [
      'In the TMS: staff cancel the class or the enrolment, on any screen',
      'On TPGateway: the course run or the enrolment is cancelled there. 20 classes are read in each run, the ones read longest ago first',
      'Funded classes that have not ended. Cancelled before the job was switched on: recorded, nothing done, no email',
    ] },
    { id: 'lc-wait', kind: 'decision', who: 'TMS', title: 'Still cancelled after 15 minutes?', lines: [
      'Staff cancel an enrolment to move the learner or enrol them again, so the flow waits first',
    ], no: { title: 'Nothing is done, no email', lines: [
      'The learner is back on the class, enrolled again, or on another class of the course',
    ] } },
    { id: 'lc-other', kind: 'decision', who: 'TMS', title: 'Ours to handle?', lines: [], no: { title: 'Nothing is done, no email', lines: [
      'A withdrawal or a reschedule asked for on the website: that subflow does it and emails the learner',
      'The learner is marked present in this class',
    ] } },
  ] },
  { id: 'clean', title: 'Clean up', hint: 'Skipped when staff\'s cancellation already did it', nodes: [
    { id: 'lc-done', kind: 'check', who: 'TMS', title: 'Steps already done are read back', lines: [
      'A cancellation on Upcoming Enrolment or Company Applications has done all of this: its results go in the email',
    ] },
    { id: 'lc-tpg', kind: 'decision', who: 'SSG TPGateway', title: 'Enrolment cancelled on TPGateway?', lines: [
      'Read from TPGateway again, because a cancelled claim cannot be restored',
    ], no: { escalate: true, title: 'Claim and invoices are left as they are', lines: [
      'Still enrolled there: staff cancel it on TPGateway, and a later run then does the clean-up. The learner is emailed now',
      'TPGateway cannot be read: tried again for 6 hours, then the learner is emailed and staff check by hand',
    ] } },
    { id: 'lc-admin', kind: 'step', who: 'TMS', title: 'Off the Admin Calendar', lines: [
      'The enrolment is cancelled in the TMS and a registration form still open is closed',
      'A class left with nobody in it is set to Cancelled and its Google Calendar events are removed',
    ] },
    { id: 'lc-google', kind: 'decision', who: 'TMS', title: 'Off the Google Calendar event?', lines: [
      'Google Calendar follows the Admin Calendar, and the event is read back. Google sends no email',
    ], no: { escalate: true, title: 'Left for staff to check', lines: ['Shown in red on the Execution tab; the flow carries on'] } },
    { id: 'lc-sfc', kind: 'decision', who: 'SSG TPGateway', title: 'SkillsFuture Credit claim cancelled?', lines: [
      'Read first, then cancelled when it is the learner\'s, for this course and still open; no claim: nothing to cancel',
    ], no: { escalate: true, title: 'Left for Finance to check', lines: ['Paid out, for another course, or SSG could not be read or refused'] } },
    { id: 'lc-invoices', kind: 'decision', who: 'QuickBooks', title: 'All 3 invoices cancelled?', lines: [
      'Net fee, grant and SkillsFuture Credit, whichever were made',
    ], no: { escalate: true, title: 'Left for Finance to check', lines: [
      'An invoice with a payment is kept',
      'A learner enrolled by their company: the invoice is cancelled through Company Applications',
    ] } },
    { id: 'lc-finance', kind: 'step', who: 'Finance', title: 'Email To Finance, Cc Operations', lines: [
      'The SSG grant, which SSG cancels with the enrolment, is read back first',
      'Each item with its number and result, one email per learner',
    ] },
  ] },
  { id: 'tell', title: 'Tell the learner', hint: 'One email, never sent twice', nodes: [
    { id: 'lc-dates', kind: 'decision', who: 'Website', title: 'Other dates and the course link found?', lines: [
      'Up to 6 open dates from the website, weekend for weekend and weekday for weekday first; else the TMS\'s own classes',
    ], no: { escalate: true, title: 'The email waits', lines: [
      'Never sent without dates and the link. Tried again every run; add a date for the course',
    ] } },
    { id: 'lc-mail', kind: 'decision', who: 'Learner', title: 'Email sent to the learner?', lines: [
      'Class called off: our apology. Only this learner\'s enrolment: the standard withdrawal email',
      'Both give what was cancelled with its number (enrolment ID, invoices, claim ID), other dates and the course link',
      'Cc the template\'s Cc list and the Finance and Operations teams',
    ], no: { escalate: true, title: 'Shown in red on the Execution tab', lines: [
      'No email address on record, or the email did not go: tried again on the next run',
      'The app stopped while sending: not sent again, staff check the Sent folder',
    ] } },
    { id: 'lc-end', kind: 'end', who: 'TMS', title: 'Recorded on the Execution tab', lines: [
      'One execution per learner, with every step, number and date',
    ] },
  ] },
];

/**
 * The website's SWDA Personal Form (Finance) and SWDA Company Form (Enrollment & Grant since 2027-01-02, user request)
 * (ai-mms /swda-personal-form/ and /swda-company-form/) are sent to the TMS the moment they are submitted
 * and run as a website order. Code: pages/api/external/swda-form-submission.ts,
 * lib/orderIntake/swdaFormSubmission.ts (+ Rule); the storefront side is ai-mms MMD_SwdaForm (Helper/Lms.php).
 */
const SWDA_FORM_ROW = [
  'A form with the order number of a website registration (same course) continues that order',
  'Any other form gets its own order row and reference (FORM-######), listed with the website orders: Training Provider → Templates → Order Enrolment Emails → Recent orders',
  'The same learner or company for the same class updates the same row: safe to submit twice',
];

export const SWDA_PERSONAL_FORM_PHASES: FlowPhase[] = [
  { id: 'form', title: 'Form on the website', hint: 'A WSQ or CASL course', nodes: [
    { id: 'sp-start', kind: 'start', who: 'Learner', title: 'SWDA Personal Form submitted', lines: [
      'Website: /swda-personal-form/. Course, start date, optional order number; name as in NRIC, NRIC/FIN, date of birth, nationality, mobile, email',
      'Self or company sponsored; Will you use SkillsFuture Credit? (self sponsored only)',
    ] },
    { id: 'sp-post', kind: 'step', who: 'Website', title: 'The website sends the form to the TMS at once', lines: [
      'After its own field checks (the TMS\'s rules) and the spam check; no scheduled job',
      'The TMS checks every field again; a field it refuses is shown beside the field on the form',
    ] },
    { id: 'sp-row', kind: 'store', who: 'TMS', title: 'The form becomes a website order', lines: SWDA_FORM_ROW },
  ] },
  { id: 'class', title: 'Learner and class', hint: 'Found, never guessed', nodes: [
    { id: 'sp-class', kind: 'decision', who: 'TMS', title: 'Class in the TMS for the course and start date?', lines: [
      'A class that is only on TPGateway is brought into the TMS first',
    ], no: { escalate: true, title: 'Needs attention: staff create the course run', lines: [
      'The form waits on its order row; the Operations team is alerted (Order needs attention)',
      'The website also emails the form to the Finance and Operations teams with the reason',
      'Once the class exists, the flow carries on by itself',
    ] } },
    { id: 'sp-new', kind: 'decision', who: 'TMS', title: 'Learner not yet enrolled for this class?', lines: [
      'Looked up on the class by NRIC/FIN',
    ], no: { title: 'Already enrolled: nothing is done twice', lines: [
      'The website tells the learner; the order row is marked Enrolled',
    ] } },
    { id: 'sp-flow', kind: 'step', who: 'TMS', title: 'Carries on as Website Registration - Personal', opens: { id: 'storefront-order-personal', label: 'Website Registration - Personal Subflow' }, lines: [
      'The form is the order\'s Personal Form: no form request is emailed',
      'An IBF class: the TMS emails its IBF Personal Form instead (the IBF-STS questions)',
    ] },
  ] },
  { id: 'enrol', title: 'Enrolment, class and trainer', hint: 'Does not wait for the claim', nodes: [
    { id: 'sp-tpg', kind: 'step', who: 'SSG TPGateway', title: 'Learner enrolled on TPGateway: enrolment ID saved', opens: { id: 'tpg-enrolment', label: 'TPG Enrollment Subflow' }, lines: [
      'The result is emailed to the Finance and Operations teams; a refusal stops at Needs attention',
    ] },
    { id: 'sp-roster', kind: 'step', who: 'TMS', title: 'Learner added to the class', opens: { id: 'class-creation', label: 'Class Creation Subflow' }, lines: [
      'On the class roster, the Admin Calendar and the class\'s Google Calendar event (no Google email)',
    ] },
    { id: 'sp-trainer', kind: 'step', who: 'TMS', title: 'Trainer assigned', opens: { id: 'trainer-assignment-subflow', label: 'Trainer Assignment Subflow' }, lines: [
      'A class with no confirmed trainer: the approved trainers are invited in stages, starting at once',
    ] },
    { id: 'sp-reach', kind: 'step', who: 'TMS', title: 'Added to the newsletter list', opens: { id: 'reach-subscriber', label: 'Upload Reach Subscribers Subflow' }, lines: [
      'The learner\'s email, within the hour of the form, on Hostinger Reach; no step waits for it',
    ] },
  ] },
  { id: 'money', title: 'SkillsFuture Credit and invoice', hint: 'The invoice waits for the Claim ID', nodes: [
    { id: 'sp-sfc', kind: 'decision', who: 'TMS', title: 'Use SkillsFuture Credit?', lines: [], no: { title: 'No claim: straight to the invoice', lines: [
      'A company-sponsored learner has no SkillsFuture Credit question: the company is invoiced',
    ] } },
    { id: 'sp-proforma', kind: 'step', who: 'QuickBooks', title: 'Proforma invoice, for download on the website', opens: { id: 'proforma-invoice', label: 'Proforma Invoice Subflow' }, lines: [
      'Made the moment the form is submitted; the Thank-you page shows it with the course fee, grant, GST and net fee',
      'QuickBooks cannot make it then: the order flow emails it on its next pass',
    ] },
    { id: 'sp-claim', kind: 'step', who: 'Learner', title: 'Learner submits the claim and enters the Claim ID', lines: [
      'The claim is submitted on MySkillsFuture with the proforma invoice',
      'The Claim ID is typed on the same website page (open for a day), or replied to the proforma email',
    ] },
    { id: 'sp-valid', kind: 'decision', who: 'SSG TPGateway', title: 'Claim ID valid on SSG?', lines: [
      'View Claim Details with the learner\'s NRIC: the course, the status and the amount',
    ], no: { title: 'The learner is told on the page', lines: [
      'A claim for another course, cancelled or rejected: the learner corrects the Claim ID',
      'SSG not reachable: the Claim ID is recorded unverified and Finance confirm it',
    ] } },
    { id: 'sp-end', kind: 'end', who: 'QuickBooks', title: 'Invoice for the net fee sent to the learner', opens: { id: 'personal-invoice', label: 'Invoice Generation Subflow' }, lines: [
      'Course fee less the grant and the SkillsFuture Credit claimed, with GST',
    ] },
  ] },
];

export const SWDA_COMPANY_FORM_PHASES: FlowPhase[] = [
  { id: 'form', title: 'Form on the website', hint: 'A WSQ or CASL course', nodes: [
    { id: 'sc-start', kind: 'start', who: 'Company', title: 'SWDA Company Form submitted', lines: [
      'Website: /swda-company-form/. Course, start date, optional order number; company name, UEN, contact person',
      'Up to 50 learners with NRIC/FIN, date of birth, qualification, mobile and email',
      'Supporting documents with the kind ticked; Enhanced SFEC; declarations',
    ] },
    { id: 'sc-post', kind: 'step', who: 'Website', title: 'The website sends the form and documents to the TMS at once', lines: [
      'After its own field and file checks (the TMS\'s rules) and the spam check; no scheduled job',
      'The TMS checks every field again; a field it refuses is shown beside the field on the form',
    ] },
    { id: 'sc-row', kind: 'store', who: 'TMS', title: 'The form becomes a website order', lines: SWDA_FORM_ROW },
    { id: 'sc-class', kind: 'decision', who: 'TMS', title: 'Class in the TMS for the course and start date?', lines: [
      'A class that is only on TPGateway is brought into the TMS first',
    ], no: { escalate: true, title: 'Form kept until the class is there', lines: [
      'The form is saved and its documents go to the company\'s own Google Drive folder; nobody is enrolled yet',
      'The whole form, its documents and the document check are emailed to the Finance team, Cc the Operations team, with the reason',
      'When the class is there the form runs by itself from the next box; the company sends nothing again',
      'A course not in the TMS, or a class date already past, is not kept: staff work from the email',
      'An IBF class is not taken either: the TMS emails the company its IBF Company Form',
    ] } },
  ] },
  { id: 'documents', title: 'Supporting documents', hint: 'Checked before anyone is enrolled', nodes: [
    { id: 'sc-drive', kind: 'store', who: 'Google Drive', title: 'Documents saved to the company\'s own folder', lines: [
      '<Course Run ID>_<Company Name>: anyone with the link can edit, so the company and staff can add and download documents',
      'Accepted files: PDF, DOCX, XLSX or images. Another type put in the folder is shown to staff on the review page, never read or zipped',
      'Checked every hour: a folder that was closed or set to view only is opened again; if Google refuses, staff are alerted',
      'The form carries on as Website Registration - Company: no form request is emailed',
      'No document yet, or not for every learner: the company is emailed the folder link to add them',
      'Documents added to the folder later: emailed to the Finance team, Cc the Operations team, as attachments with the document check, within about 20 minutes. Staff then press Enrol all learners',
    ], opens: { id: 'storefront-order-company', label: 'Website Registration - Company Subflow' } },
    { id: 'sc-check', kind: 'step', who: 'TMS', title: 'Automatic check of the supporting documents', lines: [
      '1. Supporting documents received: at least one file',
      '2. Both declarations ticked',
      '3. Files the system could read: a scanned or picture file is marked to check by hand',
      '4. Every learner named: by full NRIC / FIN, full name, or name with the last 4 characters',
      '5. Last 4 characters of the NRIC / FIN visible',
      '6. Company name visible: by name or UEN',
      'Each check is OK, Check or Missing. Checks 3, 5 and 6 are for staff to look at and never hold back an enrolment',
    ] },
    { id: 'sc-staff', kind: 'step', who: 'TMS', title: 'Form, documents and check summary emailed to staff', lines: [
      'To the Finance team, Cc the Operations team (Company Setting → Teams), before anyone is enrolled',
      'Opens with the check summary: each check, each learner, each document, and the next step for staff',
      'Attached: the form data as Excel and every supporting document; a set too large for one email follows in more emails',
    ] },
    { id: 'sc-docs', kind: 'decision', who: 'TMS', title: 'Documents cover every learner?', lines: [
      'Yes when checks 1 and 2 pass and every learner is named in a document or has a scanned file: enrolled at once',
    ], no: { escalate: true, title: 'Staff verify the documents', lines: [
      'The learners wait on Company Application until staff confirm the documents or ask the company for more',
      'Once verified, the flow carries on from the next box',
    ] } },
  ] },
  { id: 'enrol', title: 'Enrolment, class and trainer', hint: 'Every learner on the form', nodes: [
    { id: 'sc-tpg', kind: 'step', who: 'SSG TPGateway', title: 'Learners enrolled on TPGateway: enrolment IDs saved', opens: { id: 'tpg-enrolment', label: 'TPG Enrollment Subflow' }, lines: [
      'Employer sponsored, with the company\'s UEN and contact; the result is emailed to the Finance and Operations teams',
      'A refusal stops at Needs attention with the reason',
    ] },
    { id: 'sc-roster', kind: 'step', who: 'TMS', title: 'Learners added to the class', opens: { id: 'class-creation', label: 'Class Creation Subflow' }, lines: [
      'On the class roster, the Admin Calendar and the class\'s Google Calendar event (no Google email)',
    ] },
    { id: 'sc-trainer', kind: 'step', who: 'TMS', title: 'Trainer assigned', opens: { id: 'trainer-assignment-subflow', label: 'Trainer Assignment Subflow' }, lines: [
      'A class with no confirmed trainer: the approved trainers are invited in stages, starting at once',
    ] },
    { id: 'sc-reach', kind: 'step', who: 'TMS', title: 'Added to the newsletter list', opens: { id: 'reach-subscriber', label: 'Upload Reach Subscribers Subflow' }, lines: [
      'The learners\' emails and the contact person, within the hour of the form, on Hostinger Reach; no step waits for it',
    ] },
  ] },
  { id: 'money', title: 'Enhanced SFEC and invoice', hint: 'The net fee', nodes: [
    { id: 'sc-sfec', kind: 'decision', who: 'TMS', title: 'Company uses the Enhanced SFEC?', lines: [
      'The switch on the form',
    ], no: { title: 'No: the company is invoiced the net fee', lines: [
      'Course fees less each learner\'s grant, with GST',
    ] } },
    { id: 'sc-sfec-flow', kind: 'step', who: 'Company', title: 'Enhanced SFEC form and claim guide', opens: { id: 'enhanced-sfec', label: 'Enhanced SFEC Subflow' }, lines: [
      'The company invoice is held until the claim is in, then sent at the net fee less the SFEC',
    ] },
    { id: 'sc-end', kind: 'end', who: 'QuickBooks', title: 'Company invoice for the net fee sent', opens: { id: 'company-invoice', label: 'Company Invoice Subflow' }, lines: [
      'To the contact person on the form, Cc the Finance and Operations teams',
    ] },
  ] },
];

/**
 * Marketing: Upload Reach Subscribers Subflow (user request, 2026-12-21: "Create a Reach Subscriber Subflow to push
 * the lead email to the Reach subscriber"): every lead's email onto the site's newsletter list on Hostinger
 * Reach. Three senders, one list. Code: the TMS half is job sync_leads_to_reach
 * (lib/marketing/reachLeadRule.ts, reachLeadSync.ts) through the storefront's POST /courses/api_subscriber;
 * the website half is ai-mms MMD_Marketing (Helper/Reach.php mirrorLead, Model/Cron/Reach.php syncOrders and
 * cleanupJunk); enquiry emails are the n8n email classifier flows. MailerLite is no longer used by any of them.
 */
export const REACH_SUBSCRIBER_PHASES: FlowPhase[] = [
  { id: 'lead', title: 'A lead comes in', hint: 'Enrolments, orders and enquiries', nodes: [
    { id: 'rs-start', kind: 'start', who: 'Learner', title: 'A new email address', lines: [
      'Direct Application: the learner, and the employer\'s contact',
      'Website registration: the buyer, then the learners and company contact on the SWDA or IBF form',
      'Enquiries: the website\'s contact and enquiry forms, and emails to the company mailbox',
      'A new learner account on the TMS',
    ] },
  ] },
  { id: 'send', title: 'Sent by the system that has it', hint: 'Three senders, one list', nodes: [
    { id: 'rs-tms', kind: 'step', who: 'TMS', title: 'TMS: Direct Applications, forms and new learners', lines: [
      'Every hour at :35 (Scheduler → Add Direct Application and Enrolment Leads to Reach)',
      'Each address is sent once, one every 1.5 seconds and at most 200 a run, to stay under Reach\'s limit',
      'Sent through the website\'s subscriber API: the TMS never holds the Reach token',
    ] },
    { id: 'rs-web', kind: 'step', who: 'Website', title: 'Website: orders and enquiry forms', lines: [
      'Order emails every hour; an enquiry or contact form as soon as it is submitted',
    ] },
    { id: 'rs-n8n', kind: 'step', who: 'Website', title: 'n8n: enquiry emails', lines: [
      'The email auto-reply flows add the sender as they answer the email',
    ] },
  ] },
  { id: 'check', title: 'Checks', hint: 'Who is never added', nodes: [
    { id: 'rs-allowed', kind: 'decision', who: 'Website', title: 'Address allowed?', lines: [
      'A valid address that belongs to a person',
    ], no: { title: 'Not added to the newsletter', lines: [
      'Government (gov.sg), role and no-reply mailboxes, and invalid addresses',
      'One that n8n added directly is unsubscribed by the website\'s daily clean-up',
    ] } },
    { id: 'rs-known', kind: 'decision', who: 'Reach', title: 'New to Reach?', lines: [], no: { title: 'Kept as it is', lines: [
      'Reach never overwrites a contact it has: someone who unsubscribed stays unsubscribed',
    ] } },
  ] },
  { id: 'list', title: 'On the newsletter list', hint: 'Hostinger Reach', nodes: [
    { id: 'rs-add', kind: 'store', who: 'Reach', title: 'Contact added with its tags', lines: [
      'The site\'s own tag, which puts it on that site\'s newsletter list',
      'Where it came from: src-da, src-enrolment, src-company, src-lms, src-order, src-lead or src-enquiry',
    ] },
    { id: 'rs-ok', kind: 'decision', who: 'TMS', title: 'Did Reach accept it?', lines: [
      'The TMS records the address, so it is never sent twice',
    ], no: { escalate: true, title: 'Tried again at the next hourly run', lines: [
      'Three failed calls in a row end the run; the rest wait for the next hour',
      'The API key refused or not set up on the website: the job fails and this workflow shows Stopped',
    ] } },
    { id: 'rs-end', kind: 'end', who: 'Reach', title: 'Gets the site\'s next newsletter', lines: [
      'Every newsletter carries an unsubscribe link; Reach takes the person off the list at once',
    ] },
  ] },
];

/**
 * Class Delivery → Certificate Request Agentic Flow (user request, 2026-12-29): a learner asks for their certificate
 * on the website. Code: ai-mms MMD_Certificate (/certificate/request/), then pages/api/external/certificate-request.ts and
 * lib/certificates/certificateRequests.ts (+ Rule); the certificate is made and sent by the Certificate Subflow's
 * own code (lib/services/certificateDelivery.ts). Its Execution tab names the same steps.
 */
export const CERTIFICATE_REQUEST_PHASES: FlowPhase[] = [
  { id: 'form', title: 'Learner asks', hint: 'Certificate Request form on the website', nodes: [
    { id: 'q-start', kind: 'start', who: 'Learner', title: 'Certificate Request form submitted', lines: [
      'Name, email, course title, course code, course start date and course end date',
      'The link is in the automatic reply to every email that asks for a certificate, and on the website',
    ] },
    { id: 'q-funded', kind: 'decision', who: 'Website', title: 'Funded course (TGS code)?', lines: [], no: { title: 'Handled on the website', lines: [
      'A non-WSQ (C code) class keeps its attendance and certificates there: see Certificate on its own Agentic Workflows',
    ] } },
    { id: 'q-save', kind: 'store', who: 'TMS', title: 'Request saved in the TMS', lines: [
      'Sent as the form is submitted, and again every hour while the TMS cannot be reached',
      'The same form is never saved twice',
    ] },
  ] },
  { id: 'check', title: 'Check', hint: 'What is typed only finds the class', nodes: [
    { id: 'q-match', kind: 'decision', who: 'TMS', title: 'Learner enrolled on this class?', lines: [
      'By any email the TMS or SSG holds for the learner, else by name, with the course code and dates',
    ], no: { escalate: true, title: 'Left for the Operations team', lines: [
      'No enrolment found, or more than one fits: nothing is made',
      'Certificate request to follow up: To the Operations team, with the reason',
    ] } },
    { id: 'q-ended', kind: 'decision', who: 'TMS', title: 'Class has ended?', lines: [], no: { title: 'Waits for the class to end', lines: [
      'Tried again every evening after the 6:30 PM certificate job',
    ] } },
    { id: 'q-attended', kind: 'decision', who: 'TMS', title: 'Attendance minimum met?', lines: [
      'The same minimum as the Certificate Subflow (Company Settings, default 60%); assessment is not checked',
      'A certificate already issued is simply sent again',
    ], no: { escalate: true, title: 'Left for the Operations team', lines: [
      'The email gives the attendance on record and the minimum',
      'Once staff correct it, the evening run sends the certificate by itself',
    ] } },
  ] },
  { id: 'send', title: 'Certificate', hint: 'To the registered email only', nodes: [
    { id: 'q-issue', kind: 'step', who: 'TMS', title: 'Certificate of Achievement made and emailed', opens: { id: 'certificate', label: 'Open the Certificate Subflow' }, lines: [
      'The registered name and the class\'s real dates are printed, not what was typed on the form',
      'To the learner\'s registered email, never to another address typed on the form; Cc the template\'s Cc list and the Operations team',
      'Not sent twice within 24 hours',
    ] },
    { id: 'q-sent', kind: 'decision', who: 'TMS', title: 'Certificate and email went?', lines: [], no: { escalate: true, title: 'Left for the Operations team', lines: [
      'The reason is in the email and on the Execution tab',
    ] } },
    { id: 'q-end', kind: 'end', who: 'Learner', title: 'Learner has the certificate', lines: [
      'In the email, and to download in the TMS',
    ] },
  ] },
];
