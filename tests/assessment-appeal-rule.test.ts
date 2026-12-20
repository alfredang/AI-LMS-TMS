import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAppeal } from '../lib/appeals/assessmentAppealRule';

// User request 2026-12-20: the storefront's internal Candidate Appeal Form is saved here.

const base = {
  sourceSite: 'singapore', sourceId: 7, candidateName: '  Tan  Ah Kow ', nric: 's1234567d', email: 'Tan@Example.com',
  phone: '91234567', courseCode: 'tgs-2024043854', courseTitle: 'WSQ Python', classStartDate: '2027-01-05', classEndDate: '2027-01-06',
  assessmentDate: '2027-01-06', assessmentTime: '14:30', assessorName: 'Alfred Ang',
  reasons: 'Line one\r\nLine two', submittedAt: '2027-01-07T02:00:00Z',
};

test('a complete appeal is normalised', () => {
  const r = normalizeAppeal(base);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.appeal.candidateName, 'Tan Ah Kow');
  assert.equal(r.appeal.email, 'tan@example.com');
  assert.equal(r.appeal.courseCode, 'TGS-2024043854');
  assert.equal(r.appeal.nric, 'S1234567D');
  assert.equal(r.appeal.classEndDate, '2027-01-06');
  assert.equal(r.appeal.reasons, 'Line one\nLine two');
  assert.equal(r.appeal.submittedAt, '2027-01-07T02:00:00.000Z');
});

test('the form\'s required fields are required', () => {
  for (const key of ['candidateName', 'email', 'assessmentDate', 'assessorName', 'reasons']) {
    const r = normalizeAppeal({ ...base, [key]: '' });
    assert.ok(!r.ok, key);
  }
  assert.ok(!normalizeAppeal({ ...base, courseTitle: '', courseCode: '' }).ok);
  assert.ok(normalizeAppeal({ ...base, courseTitle: '' }).ok);
  assert.ok(normalizeAppeal({ ...base, assessmentTime: '' }).ok);
});

test('bad values are refused', () => {
  assert.ok(!normalizeAppeal({ ...base, sourceId: 0 }).ok);
  assert.ok(!normalizeAppeal({ ...base, sourceId: '1; drop' }).ok);
  assert.ok(!normalizeAppeal({ ...base, sourceSite: 'sg site' }).ok);
  assert.ok(!normalizeAppeal({ ...base, email: 'not-an-email' }).ok);
  assert.ok(!normalizeAppeal({ ...base, assessmentDate: '2027-02-30' }).ok);
  assert.ok(!normalizeAppeal({ ...base, assessmentTime: '25:00' }).ok);
  assert.ok(!normalizeAppeal(null).ok);
});
