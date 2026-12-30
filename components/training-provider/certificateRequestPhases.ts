import type { FlowPhase } from './TrainingDeliveryFlowChart';

// The storefront acknowledges a request before Drive and email processing finishes.
export const CERT_REQUEST_PHASES: FlowPhase[] = [
  { id: 'request', title: 'Storefront request', hint: 'Choose the right recipient', nodes: [
    { id: 'cr-form', kind: 'start', who: 'Website', title: 'MMS requests WSQ certificates', lines: [
      'The learner selected funded courses or both types. A C-only request stays in MMS.',
      'TMS checks the service credentials, form fields and request limit.',
    ] },
    { id: 'cr-match', kind: 'decision', who: 'TMS', title: 'One registered recipient?', lines: [
      'Match the registered name or email. For a combined request, check the MMS match too.',
    ], no: { title: 'Withhold the reply', lines: [
      'Withhold both replies if no address matches, the match is ambiguous or a name points to different addresses. The public receipt reveals no account details.',
    ] } },
    { id: 'cr-filter', kind: 'step', who: 'TMS', title: 'Check funded enrolments and repeat requests', lines: [
      'Look for Competent or Passed results on eligible TGS courses. Exclude C courses, cancelled classes and withdrawn enrolments.',
      'Suppress repeat selections and apply the learner email limit. Tell MMS when it can send its own links.',
    ] },
    { id: 'cr-eligible', kind: 'decision', who: 'TMS', title: 'Any matching funded results?', lines: [],
      no: { title: 'Coordinate one reply', lines: [
        'If MMS has links, it sends them. Otherwise one system can send a no-record update to a known learner.',
        'If MMS could not check its records, withhold the no-record update.',
      ] } },
  ] },
  { id: 'pdf', title: 'Funded certificates', hint: 'Check each enrolment', nodes: [
    { id: 'cr-drive', kind: 'decision', who: 'Google Drive', title: 'Can the learner open the saved PDF?', lines: [
      'Check the file type, access and enrolment. Reuse a valid PDF.',
    ], no: { title: 'Recover or create the PDF', lines: [
      'Search by exact enrolment. Restore a usable link or check attendance and class eligibility before creating a replacement.',
      'A Drive service error counts as a failure. It does not prove a file is missing.',
    ] } },
    { id: 'cr-check', kind: 'decision', who: 'TMS', title: 'Any links still valid?', lines: [
      'Recheck the recipient, results and saved file IDs just before sending.',
    ], no: { title: 'Withhold the links', lines: ['Check Execution for a changed record, an eligibility check or a PDF error.'] } },
  ] },
  { id: 'reply', title: 'Email result', hint: 'Check what happened after acceptance', nodes: [
    { id: 'cr-send', kind: 'step', who: 'TMS', title: 'Send the WSQ links', lines: [
      'Send one email to the registered address with the available links and the TMS learner login.',
    ] },
    { id: 'cr-end', kind: 'end', who: 'Admin', title: 'Review the execution', lines: [
      'Check the email result and the PDF counts. A partial send can include valid links even if another PDF failed.',
      'Check the mail history before retrying a failed request. A successful send does not confirm inbox delivery.',
    ] },
  ] },
];
