import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * Reusable subflows (user request, 2026-12-19: "Create multiple Subflows to modularize all the
 * workflows ... easier to understand and reusable"). A main flow (Direct Application, Website
 * Registration - Personal, - Company) draws one box per subflow and keeps only its own decisions; the
 * steps live here, once. Each is drawn by TrainingDeliveryFlowChart and draws what the code does today:
 * change a chart with the code it draws.
 *
 * The library, by category (lib/sop/sopSidebarItems.ts):
 *   Enrollment & Grant: TPG Enrollment Subflow (here), Enhanced SFEC Subflow (OrderEnrolmentFlowChart)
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
