import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  STOREFRONT_CLASS_CHANGE_SCHEMA_SQL, classChangeStatusLabel, maskNric, recordedHere, rescheduleRecord, withdrawalRecord,
} from '../lib/reschedule/storefrontClassChangeRule';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the NRIC from a withdrawal form is kept masked to its last 4 characters', () => {
  assert.equal(maskNric('S1234567A'), '*****567A');
  assert.equal(maskNric(' s1234567a '), '*****567A');
  assert.equal(maskNric('567A'), '*567A');
  assert.equal(maskNric(''), null);
});

test('a non-WSQ (C-code) request stays on the storefront; everything else is recorded', () => {
  assert.equal(recordedHere('C209'), false);
  assert.equal(recordedHere(' c1468 '), false);
  assert.equal(recordedHere('TGS-2024043854'), true);
  assert.equal(recordedHere('tgs 2024043854'), true);
  assert.equal(recordedHere(''), true);
});

test('a reschedule request is recorded only with the storefront id of the submission', () => {
  assert.equal(rescheduleRecord({ learnerEmail: 'a@b.sg', currentRunId: '1', targetRunId: '2' }), null);
  const rec = rescheduleRecord({ sourceSite: 'sg', sourceId: 17, learnerEmail: ' A@B.sg ', learnerName: 'Tan  Ah Kow', courseCode: 'TGS-2024043854', currentRunId: '1361798', targetRunId: '1361799' });
  assert.deepEqual(rec && [rec.kind, rec.sourceSite, rec.sourceId, rec.learnerEmail, rec.learnerName, rec.currentRunId, rec.targetRunId],
    ['reschedule', 'sg', '17', 'a@b.sg', 'Tan Ah Kow', '1361798', '1361799']);
});

test('a withdrawal request needs its id, the learner and the course, and never keeps the full NRIC', () => {
  assert.deepEqual(withdrawalRecord({}).errors.length, 4);
  const { record, errors } = withdrawalRecord({
    sourceSite: 'sg', sourceId: '42', learnerName: 'Lim Mei', learnerEmail: 'mei@example.com', learnerPhone: '91234567',
    nric: 'T0123456B', courseTitle: 'Advanced Prompt Engineering', courseCode: 'TGS-2024043854', orderRef: '100043051',
    netAmountPaid: '$150', skillsfutureClaimed: '$0', refundAmount: '$150', reason: 'Cannot attend', submittedAt: '2026-12-21 02:10:00',
  });
  assert.deepEqual(errors, []);
  assert.equal(record.kind, 'withdrawal');
  assert.equal(record.nricMasked, '*****456B');
  assert.ok(!JSON.stringify(record).includes('T0123456B'));
  assert.equal(record.refundAmount, '$150');
  assert.equal(record.submittedAt, '2026-12-21T02:10:00.000Z');
  assert.equal(record.targetRunId, null);
});

test('status words on the page', () => {
  assert.equal(classChangeStatusLabel('reschedule', 'completed'), 'Moved');
  assert.equal(classChangeStatusLabel('reschedule', 'failed'), 'Not moved');
  assert.equal(classChangeStatusLabel('withdrawal', 'received'), 'Received');
  assert.equal(classChangeStatusLabel('withdrawal', 'completed'), 'Removed from class');
  assert.equal(classChangeStatusLabel('withdrawal', 'failed'), 'Not removed');
});

test('the migration file is the twin of the schema the app applies', () => {
  assert.ok(read('database/migrations/storefront_class_change.sql').replace(/\r\n/g, '\n').includes(STOREFRONT_CLASS_CHANGE_SCHEMA_SQL));
});

test('both website forms record through the store, and the page lists them', () => {
  assert.ok(read('pages/api/external/reschedule-request.ts').includes('saveClassChangeSafely'));
  assert.ok(/saveClassChange(Safely)?\(/.test(read('pages/api/external/withdrawal-request.ts')));
  assert.ok(read('components/admin/RescheduleCancelView.tsx').includes('StorefrontClassChangesPanel'));
});
