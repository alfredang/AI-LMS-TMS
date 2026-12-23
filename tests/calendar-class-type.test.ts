import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { calendar_v3 } from 'googleapis';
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

test('staff changes only patch the saved run’s active day titles and report partial failures', async t => {
  const fixture = createRequire(__filename);
  function stub(name: string, exports: unknown) {
    const id = fixture.resolve(name);
    const original = fixture.cache[id];
    fixture.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
    t.after(() => { if (original) fixture.cache[id] = original; else delete fixture.cache[id]; });
  }
  let stored = 'Physical';
  let funded = true;
  let stale = false;
  const query = async (sql: string, args: string[]) => {
    if (sql.includes('WITH previous AS')) {
      assert.match(sql, /FOR UPDATE/);
      assert.match(sql, /previous.class_type AS previous_class_type/);
      const previous_class_type = stored;
      stored = args[0];
      return { rows: [{ id: 'run', previous_class_type, class_type: stored, class_status: 'Pending' }] };
    }
    if (sql.includes('SELECT cr.course_run_id, cr.class_type')) {
      assert.match(sql, /cr.class_status IS DISTINCT FROM 'Cancelled'/);
      assert.match(sql, /TGS-/);
      return { rows: funded ? [{ course_run_id: '12345', class_type: stored }] : [] };
    }
    if (sql.includes('FROM course_run_calendar_event')) return { rows: [{ day: '2026-12-28', google_event_id: 'series_1' }] };
    if (sql.includes('SELECT DISTINCT start_date')) return { rows: [{ start_date: '20261228' }, { start_date: '20261229' }] };
    return { rows: [] };
  };
  const days: Record<string, calendar_v3.Schema$Event> = {
    series_1: { id: 'series_1', recurringEventId: 'series', etag: 'v1', summary: 'Day 1 - WSQ - Course', description: 'Staff notes' },
    series_2: { id: 'series_2', recurringEventId: 'series', etag: 'v2', summary: 'Day 2 - Special title',
      start: { date: '2026-12-29' }, description: 'Course Run ID: 12345' },
  };
  const writes: string[] = [];
  const events = {
    list: async () => ({ data: { items: [days.series_2, { ...days.series_2, id: 'other', description: 'Course Run ID: 123456' }] } }),
    get: async ({ eventId }: { eventId: string }) => ({ data: { ...days[eventId] } }),
    patch: async (args: calendar_v3.Params$Resource$Events$Patch, options: { headers: Record<string, string> }) => {
      const day = days[args.eventId!];
      assert.equal(args.sendUpdates, 'none');
      assert.equal(options.headers['If-Match'], day.etag);
      assert.deepEqual(Object.keys(args.requestBody!), ['summary']);
      writes.push(args.eventId!);
      if (!stale) day.summary = args.requestBody!.summary;
    },
  };
  stub('../lib/db', { __esModule: true, default: { query, connect: async () => ({ query, release() {} }) } });
  stub('../lib/calendar/calendarClient', { getCalendarClient: async () => ({ calendarId: 'fixture', calendar: { events } }) });
  const { updateAdminClassRun } = fixture('../lib/class/updateAdminClassRun');
  const save = (type: string) => updateAdminClassRun('run', ['class_type = $1'], [type], { statusChanged: false });
  assert.equal((await save('Virtual')).calendarTitleWarning, undefined);
  assert.equal(days.series_1.summary, '[VIRTUAL] Day 1 - WSQ - Course');
  assert.equal(days.series_2.summary, '[VIRTUAL] Day 2 - Special title');
  await save('Virtual');
  assert.deepEqual(writes, ['series_1', 'series_2']);
  await save('Hybrid');
  assert.equal(days.series_1.summary, 'Day 1 - WSQ - Course');
  assert.equal(days.series_2.summary, 'Day 2 - Special title');
  await save('External');
  funded = false;
  await save('Virtual');
  await save('Physical');
  assert.equal(writes.length, 4);
  funded = true;
  stale = true;
  days.series_1.description = 'Course Run ID: 56789';
  const result = await save('Virtual');
  assert.equal(result.data.class_type, 'Virtual');
  assert.match(result.calendarTitleWarning, /Google Calendar/);
  assert.deepEqual(writes.slice(4), ['series_2']);
});
