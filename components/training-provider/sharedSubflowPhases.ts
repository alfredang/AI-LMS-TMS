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
 *                       Reschedule Subflow and Withdrawal Subflow (here)
 *   Class Delivery:     Class Creation Subflow (here), Trainer Assignment Subflow, Trainer Ranking
 *                       Subflow, Class Evaluation Subflow, Certificate Subflow
 *   Finance:            Proforma Invoice Subflow, Invoice Generation Subflow, Company Invoice Subflow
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
      'Saved on the TMS class as its Virtual Class Link',
    ] },
    { id: 'k-guest', kind: 'step', who: 'Learner', title: 'Learner added to the Google event', lines: [
      'As a guest on every session day; Google sends no email or notice',
      'Learners hear about their class from the TMS class emails only',
    ] },
  ] },
  { id: 'next', title: 'Trainer', hint: 'A class with learners needs a trainer', nodes: [
    { id: 'k-end', kind: 'end', who: 'Trainer', title: 'On to the Trainer Assignment Subflow', opens: { id: 'trainer-assignment-subflow', label: 'Open Trainer Assignment Subflow' }, lines: [
      'A class with no confirmed trainer invites the course\'s next approved trainer',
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
 * TPGateway), lib/rescheduleHelpers.ts (checkLmsReadiness, executeRescheduleFlow),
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
    { id: 'r-run', kind: 'decision', who: 'SSG TPGateway', title: 'Course run on TPGateway for the new date?', lines: [
      'In the TMS already: used. On TPGateway only: imported with its sessions',
    ], no: { title: 'New Course Run and Sessions', lines: [
      'The course run is created on TPGateway with its sessions, with every guard of the WSQ Schedule Sync',
      'The request stays In progress; the website asks again every hour and the learner is moved once the run is published',
    ] } },
    { id: 'r-sessions', kind: 'step', who: 'TMS', title: 'New class has its sessions', opens: { id: 'class-creation', label: 'Open Class Creation Subflow' }, lines: [
      'A class the TMS holds with no sessions gets them from TPGateway: they give the class its days on the calendars',
    ] },
  ] },
  { id: 'move', title: 'Move the learner', hint: 'TPGateway, class and calendar', nodes: [
    { id: 'r-ready', kind: 'decision', who: 'TMS', title: 'Can the learner be moved?', lines: [
      'The learner is in the class, both classes are in the TMS and the new class can take them',
    ], no: { escalate: true, title: 'Not moved: recorded as Failed with the reason', lines: [
      'Nothing is changed on TPGateway, the class or the calendar',
      'The website emails the request and the reason To the Finance team, Cc the Operations team; staff move the learner on Reschedule & Cancel',
    ] } },
    { id: 'r-tpg', kind: 'step', who: 'SSG TPGateway', title: 'Enrolment moved to the new course run', lines: [
      'A failed TPGateway step stops the move: recorded as Failed and staff are told as above',
      'The TMS copy of the SSG enrolment follows it, so the old class counts one learner fewer at once',
    ] },
    { id: 'r-class', kind: 'step', who: 'TMS', title: 'Learner moved to the new class', lines: [
      'Off the old class and on the new one, so the Admin Calendar shows the change',
      'Guest of the new class\'s Google Calendar event, which is made with its one Meet when the class had none, and no longer of the old one; Google sends no email',
    ] },
  ] },
  { id: 'after', title: 'After the move', hint: 'A trainer for the new class, the old class tidied', nodes: [
    { id: 'r-trainer', kind: 'step', who: 'Trainer', title: 'New class with no confirmed trainer: Trainer Assignment Subflow', opens: { id: 'trainer-assignment-subflow', label: 'Open Trainer Assignment Subflow' }, lines: [
      'The course\'s next approved trainer is invited; a class that has its trainer is left as it is',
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
 * withdrawalRequestRule.ts, lib/reschedule/storefrontClassChange.ts (the record). The TPGateway
 * enrolment is not cancelled by the form. A non-WSQ (C-code) class is handled by the website itself.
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
    { id: 'w-done', kind: 'store', who: 'TMS', title: 'Request recorded as Completed', lines: [
      'With one line saying what was done (What happened)',
      'A repeated request for a learner already off the class answers the same and changes nothing',
    ] },
  ] },
  { id: 'refund', title: 'Refund', hint: 'Decided by Finance, never by the form', nodes: [
    { id: 'w-alert', kind: 'step', who: 'Finance', title: 'Withdrawal alert to Finance and Operations', lines: [
      'Sent by the website for every withdrawal, To the Finance team, Cc the Operations team',
      'Refund needed or not, the amount to refund, the net amount paid, SkillsFuture Credit claimed, the order and its payment option, the class and its dates, and what was done',
    ] },
    { id: 'w-refund', kind: 'step', who: 'Finance', title: 'Finance pays any refund', lines: [
      'Outside the TMS; no invoice or order is changed by the form',
    ] },
    { id: 'w-end', kind: 'end', who: 'Website', title: 'Class Withdrawal Confirmation emailed to the learner', lines: [
      'Sent by the website once the learner is off the class',
    ] },
  ] },
];
