import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { calendarCourseTitle, classTitleForMode } from '../lib/calendar/ssgCalendarSchedule';
import { classEventSubtitle } from '../components/calendar/ClassCalendarKit';

test('Admin Calendar labels only Virtual and keeps the existing trainer and count rules', () => {
  assert.equal(classEventSubtitle(['Danny Choy', 'Danny Choy'], 2, 'Virtual').join(' '),
    '[Virtual] Trainer: Danny Choy; Learners: 2');
  for (const mode of ['Physical', 'Hybrid', 'External']) {
    assert.equal(classEventSubtitle([], 0, mode).join(' '), 'Trainer: Not assigned; Learners: 0');
  }
});

test('the virtual tag comes before the day and does not change course identity', () => {
  const base = 'Day 4 - WSQ - Kubernetes (CKA) Training';
  for (const title of [base, '[Virtual] ' + base, '[VIRTUAL] [Virtual] ' + base,
    'Day 4 - [virtual] WSQ - Kubernetes (CKA) Training', 'Day 4 - WSQ - [Virtual] Kubernetes (CKA) Training']) {
    const tagged = classTitleForMode(title, true);
    assert.equal(tagged, '[VIRTUAL] ' + base);
    assert.equal(classTitleForMode(title, false), base);
    assert.equal(calendarCourseTitle(tagged), calendarCourseTitle(base));
  }
  assert.equal(classTitleForMode('Team [Virtual] Labs', false), 'Team [Virtual] Labs');
});

test('a type edit cannot directly write Google Calendar outside the watcher', async t => {
  const fixture = createRequire(__filename);
  function stub(name: string, exports: unknown) {
    const id = fixture.resolve(name);
    const original = fixture.cache[id];
    fixture.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
    t.after(() => { if (original) fixture.cache[id] = original; else delete fixture.cache[id]; });
  }
  let stored = 'Physical';
  const query = async (sql: string, args: string[]) => {
    if (sql.includes('WITH previous AS')) {
      assert.match(sql, /FOR UPDATE/);
      assert.match(sql, /previous.class_type AS previous_class_type/);
      const previous_class_type = stored;
      stored = args[0];
      return { rows: [{ id: 'run', previous_class_type, class_type: stored, class_status: 'Pending' }] };
    }
    assert.fail('Unexpected query ' + sql);
  };
  stub('../lib/db', { __esModule: true, default: { query, connect: async () => ({ query, release() {} }) } });
  stub('../lib/calendar/calendarClient', { getCalendarClient: async () => assert.fail('No Google client on a type edit') });
  const { updateAdminClassRun } = fixture('../lib/class/updateAdminClassRun');
  const save = (type: string) => updateAdminClassRun('run', ['class_type = $1'], [type], { statusChanged: false });
  assert.equal((await save('Virtual')).calendarTitleWarning, undefined);
  await save('Hybrid');
  await save('External');
  await save('Physical');
  assert.equal(stored, 'Physical');
});
