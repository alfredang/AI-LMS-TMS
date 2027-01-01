import type { FlowPhase } from './TrainingDeliveryFlowChart';
import { SANITISE_TARGETS } from '@lib/security/dataSanitisationTargets';

/**
 * Security → Data Sanitisation Agentic Flow (user rule, 2026-12-22: a learner's NRIC and phone number keep only
 * their last 4 characters, the front masked with *, once the data is over 6 months old), drawn by
 * TrainingDeliveryFlowChart. It draws lib/security/dataSanitisation.ts (the sweep), dataSanitisationTargets.ts
 * (the tables, listed from the same array) and piiMaskRule.ts (the mask). Change it with the code.
 */
const tableLines = SANITISE_TARGETS.map((t) => t.label);

export const DATA_SANITISATION_PHASES: FlowPhase[] = [
  { id: 'start', title: 'Weekly run', hint: 'Scheduler: Sunday 2 AM SGT', nodes: [
    { id: 's-trigger', kind: 'start', who: 'TMS', title: 'Job Auto Sanitise Old PII starts', lines: [
      'Every Sunday at 2 AM Singapore time, or Run Now in Scheduler / Run Once on its log page',
    ] },
    { id: 's-switch', kind: 'decision', who: 'TMS', title: 'Auto Sanitise Data switched on?', lines: [
      'Company Settings → Security Setting → Auto Sanitise Data',
    ], no: { title: 'Nothing is masked', lines: ['The run is logged as skipped'] } },
    { id: 's-cutoff', kind: 'step', who: 'TMS', title: 'Cutoff = today less the window', lines: [
      'The window is "Sanitise data older than" in the same setting: 6 months unless changed',
      'A copy is old when its class ended before the cutoff; one with no class goes by its own date',
      'A learner\'s profile and saved signature only when none of their classes ends after the cutoff',
    ] },
  ] },
  { id: 'mask', title: 'Mask', hint: `${SANITISE_TARGETS.length} tables, learners and leads`, nodes: [
    { id: 's-find', kind: 'step', who: 'TMS', title: 'Find each old copy of a learner\'s or lead\'s NRIC, phone number or date of birth', lines: tableLines },
    { id: 's-mask', kind: 'store', who: 'TMS', title: 'Keep the last 4, mask the front with *', lines: [
      'NRIC / FIN: S1234567D → ****567D',
      'Phone: 91234567 or +65 9123 4567 → ****4567',
      'Date of birth: the year only, 15/03/1985 → 1985 (a date column is cleared and its year kept beside it)',
      'Inside saved copies too (SSG enrolment data, imported grant rows, Direct Application emails)',
      'Older masks brought to the same shape: Sxxxx567D → ****567D; 9xxxx567 → *****567',
      'Cannot be undone; already masked values are left as they are',
    ] },
    { id: 's-unique', kind: 'decision', who: 'TMS', title: 'Masked value unique where it must be?', lines: [
      'e.g. two learners in one session whose NRICs end the same',
    ], no: { title: 'One more * in front', lines: ['*****567D: still only the last 4 shown'] } },
    { id: 's-exempt', kind: 'check', who: 'TMS', title: 'Trainers, staff and client company contacts are never masked', lines: [
      'A company that only enquired about a class is a lead: its phone number is masked like a learner\'s',
      'Trainer profiles and the trainer\'s NRIC on an ASR stay whole: TPGateway needs them',
    ] },
  ] },
  { id: 'finish', title: 'Finish', hint: 'Execution tab', nodes: [
    { id: 's-limit', kind: 'decision', who: 'TMS', title: 'Done within 40 minutes?', lines: [
      'Staff can also Stop the run on the Execution tab',
    ], no: { title: 'The rest carries on at the next run', lines: ['What is masked stays masked'] } },
    { id: 's-log', kind: 'end', who: 'TMS', title: 'Each table logged', lines: [
      'Rows checked and masked per table: the Execution tab, and the job\'s Auto Sanitise Data Log in Scheduler',
      'A table that failed shows the workflow Stopped',
    ] },
  ] },
];
