import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import { publicCheckIn, type CheckinContext } from '../lib/attendance/checkin';
import { captureLearnerDetails } from '../lib/learner/captureLearnerDetails';

/** A check-in always works; it changes an account's contact details only when the learner is surely the same person. */
const real = pool.query;
const realConnect = pool.connect;
test.after(() => { (pool as any).query = real; (pool as any).connect = realConnect; });

const ctx = { status: 'open', runUuid: 'run', runCode: '1000001', courseId: 'c', title: 'Course', sessionId: 's1', runStart: '2026-01-01', runEnd: '2026-01-02' } as unknown as CheckinContext;
const roster = [{ nric: null, name: 'Tan Mei Ling', email: 'mei@example.com', phone: '80000001', user_id: 'u1' }];

function db(staff = false, tel: string | null = '80000001') {
  const log: { sql: string; v: any[] }[] = [];
  (pool as any).query = async (sql: string, v: any[] = []) => {
    log.push({ sql, v });
    const rows = /information_schema/.test(sql) ? [{ column_name: 'marked_via' }]
      : /UNION ALL[\s\S]*enrolment_detail_request/.test(sql) ? roster
      : /AS staff/.test(sql) ? [{ full_name: 'Tan Mei Ling', email: 'mei@example.com', email2: null, more: [], tel, nric: null, staff }]
      : [];
    return { rows, rowCount: rows.length };
  };
  return {
    emailAdded: () => log.some((q) => /array_append/.test(q.sql)),
    phoneSaved: () => log.some((q) => /INSERT INTO learner_profile \(user_id, tel\)/.test(q.sql)),
    present: () => log.some((q) => /INSERT INTO course_attendance/.test(q.sql) && q.v[2] === 'u1'),
  };
}

test('a name alone checks in but attaches no email and no phone', async () => {
  const d = db(false, null);
  const r = await publicCheckIn(ctx, { name: 'Tan Mei Ling', email: 'other@example.com', phone: '80000009' });
  assert.equal(r.ok, true);
  assert.ok(d.present());
  assert.equal(d.emailAdded(), false);
  assert.equal(d.phoneSaved(), false);
});

test('the name with the phone number on record keeps the new email', async () => {
  const d = db();
  const r = await publicCheckIn(ctx, { name: 'Tan Mei Ling', email: 'other@example.com', phone: '80000001' });
  assert.equal(r.ok, true);
  assert.ok(d.present() && d.emailAdded());
});

test('the email on record keeps the phone when none is saved', async () => {
  const d = db(false, null);
  assert.equal((await publicCheckIn(ctx, { name: 'Mei', email: 'mei@example.com', phone: '80000002' })).ok, true);
  assert.ok(d.phoneSaved());
});

test('an account with a trainer or staff role never gets an email from a check-in', async () => {
  const d = db(true);
  assert.equal((await publicCheckIn(ctx, { name: 'Tan Mei Ling', email: 'other@example.com', phone: '80000001' })).ok, true);
  assert.equal(d.emailAdded(), false);
  assert.equal((await captureLearnerDetails('u1', { email: 'other@example.com' })).email, false);
});
