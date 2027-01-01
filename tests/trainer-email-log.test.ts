import test from 'node:test';
import assert from 'node:assert/strict';
import { expiredStep, invitationSteps, jobEmailStep, trainerEmailLog, trainerEmailSummary } from '../lib/trainers/trainerEmailLogRule';
import { stepsFromJobResult } from '../lib/sop/workflowExecutionRule';

// User request, 2027-01-01: "The execution logs must show email send to which trainers at what date and time".
const at = (day: string, time = '10:00') => `2026-12-${day}T${time}:00+08:00`;

test('one step per email, oldest first: who, which group, when, and the answer', () => {
  const log = trainerEmailLog([
    { name: 'Dee', email: 'dee@example.com', status: 'declined', stage: 'default', sent: at('01'), answered: at('02', '14:30') },
    { name: 'Lee', email: 'lee@example.com', status: 'pending', stage: 'last', sent: at('03'), reminded: at('09') },
  ], [{ name: 'Lee', email: 'LEE@example.com', at: at('06') }, { name: 'Lee', email: 'lee@example.com', at: at('09') }]);
  assert.deepEqual(log.map((s) => [s.name, s.at]), [
    ['Invitation emailed to Dee (default trainer)', at('01')],
    ['Invitation emailed to Lee (default last trainer)', at('03')],
    ['Reminder 1 emailed to Lee', at('06')],
    ['Reminder 2 emailed to Lee', at('09')],
  ]);
  assert.match(String(log[0].detail), /dee@example\.com\nDeclined, 2 Dec 2026, 14:30/);
  assert.match(String(log[1].detail), /Waiting for an answer/);
  assert.match(trainerEmailSummary(log), /^4 emails to trainers, last: Reminder 2 to Lee, 9 Dec 2026, 10:00$/);
  assert.equal(trainerEmailSummary([]), '');
});

test('a reminder with no log row still shows; one belongs to the latest invitation before it', () => {
  const log = trainerEmailLog([
    { name: 'A', status: 'resent', stage: 'manual', sent: at('01'), reminded: at('04') },
    { name: 'A', status: 'pending', stage: 'manual', sent: at('05') },
  ], [{ name: 'A', at: at('08') }]);
  assert.deepEqual(log.filter((s) => s.name.startsWith('Reminder')).map((s) => s.at), [at('04'), at('08')]);
});

test('a job run names every trainer it emailed, with the time, on the Execution tab', () => {
  const now = new Date(at('07'));
  const steps = [
    ...invitationSteps({ status: 'sent', invited: ['A', 'B'], trainerEmail: 'a@example.com, b@example.com', courseRunId: '1500123', courseTitle: 'X' }, now),
    ...invitationSteps({ status: 'error', courseRunId: '1500124', message: 'Gmail send failed' }, now),
    ...invitationSteps({ status: 'skipped_all_invited', courseRunId: '1500125' }, now),
    jobEmailStep('Reminder', { trainerName: 'C', trainerEmail: 'c@example.com', courseRunId: '1500126' }, now),
    expiredStep({ trainer_name: 'D', trainer_email: 'd@example.com', external_run_id: '1500127' }, now),
  ];
  assert.deepEqual(steps.map((s) => s.status), ['completed', 'completed', 'failed', 'skipped', 'completed', 'completed']);
  assert.equal(steps[1].name, 'Invitation emailed to B');
  assert.equal(steps[1].detail, 'b@example.com\nRun 1500123 · X');
  const shown = stepsFromJobResult('Auto Send Trainer Invitations', { executionSteps: steps });
  assert.equal(shown[1].at, now.toISOString());
  assert.equal(shown.length, steps.length + 1);
});
