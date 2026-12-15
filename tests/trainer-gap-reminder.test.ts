import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildTrainerGapEmail, classesWithoutTrainer, splitRecipients, trainerClashRows,
  TRAINER_GAP_REMINDER_CRON, TRAINER_GAP_REMINDER_TASK_ID, type GapClass,
} from '../lib/trainers/trainerGapReminderRule';

const cls = (over: Partial<GapClass>): GapClass => ({
  runUuid: `u-${over.runId}`, runId: '1', courseTitle: 'Course', courseCode: 'TGS-1', classType: 'Physical',
  startDate: '2026-12-22', endDate: '2026-12-22', learners: 3, trainerNames: [], trainerKeys: [], hasTrainer: false,
  days: [{ date: '2026-12-22', startTime: '09:15', endTime: '18:00' }], ...over,
});
const alfred = { trainerNames: ['Dr. Alfred Ang'], trainerKeys: ['email:a@x.sg', 'name:dr. alfred ang'], hasTrainer: true };

test('classes with no trainer are listed soonest first; a class with a trainer is not', () => {
  const list = classesWithoutTrainer([
    cls({ runId: '3', startDate: '2026-12-29' }), cls({ runId: '2', ...alfred }), cls({ runId: '1' }),
  ]);
  assert.deepEqual(list.map((c) => c.runId), ['1', '3']);
});

test('a trainer on two classes at the same time is one clash row; day and night classes are not', () => {
  const rows = trainerClashRows([
    cls({ runId: '10', ...alfred }),
    cls({ runId: '11', ...alfred, courseTitle: 'Other' }),
    cls({ runId: '12', ...alfred, days: [{ date: '2026-12-22', startTime: '19:00', endTime: '22:00' }] }),
    cls({ runId: '13', trainerNames: ['Someone Else'], trainerKeys: ['email:b@x.sg'], hasTrainer: true }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].trainer, 'Dr. Alfred Ang');
  assert.deepEqual([rows[0].a.runId, rows[0].b.runId], ['10', '11']);
  assert.equal(rows[0].a.time, '09:15–18:00');
});

test('no email when there is nothing to report', () => {
  assert.equal(buildTrainerGapEmail({ classes: [cls({ runId: '2', ...alfred })], days: 14 }), null);
});

test('the email names both lists and escapes course titles', () => {
  const mail = buildTrainerGapEmail({
    classes: [cls({ runId: '1', courseTitle: 'R&D <Basics>' }), cls({ runId: '10', ...alfred }), cls({ runId: '11', ...alfred })],
    days: 14, siteUrl: 'https://tms.example/',
  })!;
  assert.equal(mail.subject, 'Trainers needed: 1 class with no trainer, 1 trainer clash in the next 14 days');
  assert.match(mail.html, /R&amp;D &lt;Basics&gt;/);
  assert.match(mail.html, /Tue 22 Dec 2026/);
  assert.match(mail.html, /Run 10/);
  assert.match(mail.html, /href="https:\/\/tms\.example"/);
});

test('recipients: split, lower-cased, each once', () => {
  assert.deepEqual(splitRecipients('A@x.sg, b@x.sg; a@x.sg'), ['a@x.sg', 'b@x.sg']);
});

test('the job runs Monday to Friday at 9:30 AM and names no tenant staff in code', () => {
  assert.equal(TRAINER_GAP_REMINDER_CRON, '30 9 * * 1-5');
  const scheduler = fs.readFileSync('lib/scheduler/scheduler.ts', 'utf8');
  assert.ok(scheduler.includes(`id: '${TRAINER_GAP_REMINDER_TASK_ID}'`));
  assert.ok(scheduler.includes(`cron_expression: '${TRAINER_GAP_REMINDER_CRON}'`));
  for (const f of ['lib/trainers/trainerGapReminderRule.ts', 'lib/trainers/trainerGapReminder.ts', 'pages/api/external/trainer-gap-reminder.ts']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /@tertiary/i, f);
  }
});
