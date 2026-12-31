import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { validManualChange } from '../lib/class/classStatusRules';

const fixture = createRequire(__filename);
const { violations, screens } = fixture('../scripts/check-class-status-writes.js');
const id = '12345678-1234-4234-8234-123456789abc';
const cancel = { id, expected: 'Confirmed', status: 'Cancelled', confirmed: true };
const notify = { subject: 'Change', message: 'Class cancelled', recipients: ['learner@example.test'] };

test('only an explicit whole-class cancellation can request learner cancellation and mail', () => {
  assert.ok(validManualChange(cancel));
  for (const patch of [{ confirmed: false }, { expected: 'Cancelled' }, { id: 'run' }, { status: 'other' },
    { cancelEnrolmentsOnTpg: 'true' }, { status: 'Pending', cancelEnrolmentsOnTpg: true },
    { status: 'Unconfirmed', notify }, { releaseTrainer: true }, { notify: { ...notify, recipients: [] } }]) {
    assert.equal(validManualChange({ ...cancel, ...patch }), false);
  }
});

test('every editing surface uses one control and old endpoints cannot save a stale status', () => {
  assert.equal(screens.length, 7);
  for (const file of screens) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /<ClassStatusControl\b/);
    assert.deepEqual(violations(file, source), []);
    assert.doesNotMatch(source, /cancelEnrolmentsOnTpg|class_cancel|\/api\/admin\/unconfirm-class/);
  }
  for (const route of ['ongoing-classes', 'completed-classes', 'upcoming-classes', 'update-course-run-local', 'unconfirm-class']) {
    const source = readFileSync('pages/api/admin/' + route + '.ts', 'utf8');
    assert.doesNotMatch(source, /statusChanged: true|cancelEnrolmentForLearnerOnRun|await unconfirmClass|class_status\s*=\s*COALESCE/);
  }
  const modal = readFileSync('components/admin/ClassStatusConfirmModal.tsx', 'utf8');
  assert.match(modal, /\[cancelTpg, setCancelTpg\] = useState\(false\)/);
  assert.match(modal, /\[notify, setNotify\] = useState\(false\)/);
});

test('reject duplicate entry points, control copies, extra SQL and unapproved side effects', () => {
  for (const code of ['UPDATE course_run SET class_status = $1', 'update public.course_run cr set "class_status" = $1',
    'JSON.stringify({id, class_status: next})', 'changeManualClassStatus(body)', 'removeClassCalendarEvents(run)',
    "fetch('/api/admin/class-status')", 'updateAdminClassRun(id,fields,values,{statusChanged: true})']) {
    assert.ok(violations('pages/api/admin/another.ts', code).length, code);
  }
  assert.ok(violations('components/Another.tsx', '<button>Cancel Class</button>').length);
  assert.ok(violations('components/Another.tsx', '<select value={row.classStatus} onChange={change} />').length);
  assert.ok(violations('pages/api/admin/upcoming-classes.ts', 'SET class_status = $1; SET class_status = $2').length);
  assert.deepEqual(violations('lib/read.ts', "WHERE cr.class_status = 'Cancelled'"), []);
});

test('status transitions use the saved status, protect repeat requests and isolate external failures', async t => {
  const stub = (file: string, exports: unknown) => {
    const name = fixture.resolve(file);
    const old = fixture.cache[name];
    fixture.cache[name] = { id: name, filename: name, loaded: true, exports } as NodeModule;
    t.after(() => { if (old) fixture.cache[name] = old; else delete fixture.cache[name]; });
  };
  let before = 'Pending';
  let stored = 'Confirmed';
  let failCalendar = false;
  let hasLearner = true;
  let reopenDuringSync = false;
  const calls: string[] = [];
  stub('../lib/db', { __esModule: true, default: {
    async query(sql: string, args: string[]) {
      if (sql.includes('WITH previous AS')) {
        assert.match(sql, /class_status::text, 'Pending'\) = \$3.*FOR UPDATE/);
        assert.equal(args[1], id);
        if (stored !== args[2]) return { rows: [] };
        const previous = before = stored;
        stored = !hasLearner && args[0] === 'Confirmed' ? 'Pending' : args[0];
        return { rows: [{ id, course_run_id: '456', class_status: stored, previous_class_status: previous }] };
      }
      if (sql.includes('SELECT 1 FROM course_run WHERE id')) return { rows: stored === 'Cancelled' ? [{}] : [] };
      if (sql.includes('AS has_learner')) return { rows: [{ id, funded: true, has_learner: hasLearner, class_status: stored }] };
      if (sql.includes('SELECT DISTINCT e.user_id')) {
        assert.match(sql, /enrolment_id IS NOT NULL/);
        return { rows: [{ user_id: 'ok' }, { user_id: 'attended' }] };
      }
      if (sql.includes('UPDATE enrollment')) { calls.push('clear-' + args[0]); return { rows: [] }; }
      throw new Error('Unexpected SQL: ' + sql);
    },
  } });
  stub('../lib/calendar/googleCalendarWriter', { flushCalendarStatus(key: string) {
    if (before !== 'Cancelled' && stored !== 'Cancelled') { calls.push('display'); return { status: 'synced' }; }
    const { applyRunStatus } = fixture('../lib/calendar/triggerClassCalendarSync');
    return applyRunStatus(key, before, stored);
  } });
  stub('../lib/class/autoCancelEmptyClasses', { forgetAutoCancel() {} });
  stub('../lib/class/unconfirmClass', { unconfirmClass() { calls.push('trainer-reset'); return { status: 'ok' }; } });
  stub('../lib/calendar/ensureClassCalendarEvent', {
    removeClassCalendarEvents() { calls.push('remove'); if (reopenDuringSync) stored = 'Pending'; if (failCalendar) throw Error(); return { status: 'ok' }; },
    restoreClassCalendarEvents() { calls.push('restore'); return { status: 'restored' }; },
    ensureClassCalendarEvent() { calls.push('ensure'); return { status: 'ok' }; },
    syncClassAttendees() { calls.push('attendees'); return { status: 'ok' }; },
    syncExistingCalendarCourseInfo() { return { status: 'ok' }; },
  });
  stub('../lib/notifications/scheduleChangeEmail', { sendScheduleChangeNotification(input: { courseRunId: string }) {
    calls.push('notify-' + input.courseRunId);
    throw Error('simulated mail outage');
  } });
  stub('../lib/ssg/mutateEnrolmentForLearner', { cancelEnrolmentForLearnerOnRun(_id: string, { userId }: {userId: string}) {
    calls.push('ssg-' + userId);
    return { status: userId === 'ok' ? 'synced' : 'blocked_attended', enrolmentRef: 'ref' };
  } });
  const { changeManualClassStatus } = fixture('../lib/class/classStatusService');
  const change = (patch = {}) => changeManualClassStatus({ ...cancel, ...patch }, 'staff');
  assert.equal((await change()).status, 'Cancelled');
  assert.deepEqual(calls.splice(0), ['remove']);
  assert.equal((await change({ cancelEnrolmentsOnTpg: true, notify })).code, 409);
  assert.deepEqual(calls, []);
  hasLearner = false;
  assert.equal((await change({ expected: 'Cancelled', status: 'Confirmed' })).status, 'Pending');
  assert.deepEqual(calls.splice(0), ['restore']);
  hasLearner = true;
  assert.equal((await change({ expected: 'Pending', status: 'Confirmed' })).status, 'Confirmed');
  assert.deepEqual(calls.splice(0), ['display']);
  failCalendar = true;
  const result = await change({ cancelEnrolmentsOnTpg: true, notify });
  assert.equal(result.status, 'Cancelled');
  assert.deepEqual(calls.splice(0), ['remove', 'ssg-ok', 'clear-ok', 'ssg-attended', 'notify-456']);
  assert.match(result.messages.join(' '), /Check Google Calendar.*1\/2.*notification failed/);
  await change({ expected: 'Cancelled', status: 'Unconfirmed' });
  assert.deepEqual(calls.splice(0), ['restore']);
  await change({ expected: 'Unconfirmed', status: 'Unconfirmed', releaseTrainer: true });
  assert.deepEqual(calls.splice(0), ['trainer-reset']);
  stored = 'Confirmed';
  reopenDuringSync = true;
  await change({ cancelEnrolmentsOnTpg: true, notify });
  assert.deepEqual(calls, ['remove'], 'reopening during sync stops outstanding SSG and email work');
});
