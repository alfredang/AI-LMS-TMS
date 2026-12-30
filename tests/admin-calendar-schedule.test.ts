import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SpecificViewContentArg } from '@fullcalendar/core';
import { AdminCalendarSchedule, scheduleDates } from '../components/admin/AdminCalendarSchedule';
import { CalendarToolbar, classClashNote, classEventSubtitle, renderClassEventContent, viewKeyOf } from '../components/calendar/ClassCalendarKit';
import { ADMIN_CALENDAR_STATUSES } from '../lib/calendar/myCalendarRule';

test('Schedule starts on the selected date even across a year boundary', () => {
  assert.equal(viewKeyOf('schedule'), 'schedule');
  assert.deepEqual(scheduleDates('2026-12-30'), [
    '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05',
  ]);
});

test('the admin toolbar groups the status selector before Day without changing the personal toolbar', () => {
  assert.equal(viewKeyOf('table'), 'table');
  const props = { calRef: { current: null }, title: 'December', view: 'month' as const };
  const admin = renderToStaticMarkup(createElement(CalendarToolbar, {
    ...props, views: ['day', 'week', 'month', 'schedule', 'table'], view: 'schedule',
    center: createElement('button', null, 'Copy ICS link'),
    beforeViews: createElement('div', { 'aria-label': 'Class status' }, 'Confirmed'),
  }));
  assert.match(admin, /Copy ICS link.*calendar-selectors.*Class status.*Confirmed.*Calendar view.*>Day</);
  assert.match(admin, /aria-pressed="true"[^>]*>Schedule<\/button><button[^>]*>Table</);
  const personal = renderToStaticMarkup(createElement(CalendarToolbar, props));
  assert.doesNotMatch(personal, /calendar-selectors|Class status|>Table<|>Schedule</);
  assert.match(personal, /Calendar view.*>Day<.*>List</);
});

test('all calendar chips emphasise only the Virtual marker and keep the trainer and learner lines', () => {
  const render = (type: string) => renderToStaticMarkup(renderClassEventContent({
    timeText: '', event: { title: 'Course', extendedProps: { subtitle: classEventSubtitle(['Danny Choy'], 2, type) } },
  }));
  assert.match(render('Virtual'), /<strong>\[Virtual\]<\/strong> Trainer: Danny Choy;/);
  assert.match(render('Virtual'), /Learners: 2/);
  assert.doesNotMatch(render('Hybrid'), /Virtual|<strong>/);
});

test('Schedule and Table share the class order, empty days and single provisional span', () => {
  const range = { start: new Date('2026-12-30'), end: new Date('2027-01-06') };
  const defs: Record<string, unknown> = {};
  const instances: Record<string, unknown> = {};
  function add(id: string, status: typeof ADMIN_CALENDAR_STATUSES[number], date: string, hour: string, end?: string) {
    const props = { kind: 'runDay', statusOrder: ADMIN_CALENDAR_STATUSES.indexOf(status), classStatus: status,
      trainerNames: ['Danny Choy'], calendarLearners: 2, numLearners: 3, classType: 'Virtual',
      startTime: hour, endTime: '18:00', dayLabel: end ? '' : 'Day 3/4', subtitle: classEventSubtitle(['Danny Choy'], 2, 'Virtual'),
      clashNote: id === 'Morning class' ? classClashNote(['12345', '12346']) : '' };
    defs[id] = { defId: id, publicId: id, title: id, allDay: !!end, extendedProps: props,
      ui: { display: 'block', classNames: ['tms-ev'], constraints: [], allows: [] } };
    instances[id] = { defId: id, range: { start: new Date(date + 'T' + hour + ':00Z'), end: new Date(end || date + 'T18:00:00Z') } };
  }
  add('Cancelled first day', 'Cancelled', '2026-12-30', '08:00');
  add('Afternoon class', 'Confirmed', '2026-12-30', '14:00');
  add('Morning class', 'Confirmed', '2026-12-30', '09:15');
  add('Provisional booking', 'Pending', '2026-12-30', '00:00', '2027-01-02');
  add('Next day class', 'Confirmed', '2026-12-31', '09:00');
  add('Outside range', 'Confirmed', '2027-01-06', '10:00');
  const view = { dateProfile: { activeRange: range, currentRange: range }, eventStore: { defs, instances }, eventUiBases: {} } as SpecificViewContentArg;
  const html = renderToStaticMarkup(createElement(AdminCalendarSchedule, { view, onOpen() {} }));
  assert.equal(html.match(/<section /g)?.length, 7);
  assert.equal(html.match(/No classes/g)?.length, 5);
  assert.match(html, /schedule-row tms-ev tms-ev-pending/);
  const titles = Array.from(html.matchAll(/class="fc-event-title">([^<]+)</g), match => match[1]);
  assert.deepEqual(titles, ['Morning class', 'Afternoon class', 'Provisional booking', 'Cancelled first day', 'Next day class']);
  assert.match(html, /9:15am – 6pm/);
  assert.match(html, /<strong>\[Virtual\]<\/strong>/);
  const rows = html.match(/<button.*?<\/button>/gs)!;
  assert.match(rows[0], /schedule-row tms-ev tms-ev-confirmed tms-ev-clash/);
  assert.match(rows[0], /9:15am.*schedule-progress">Day 3\/4<.*fc-event-title">Morning class/s);
  assert.equal(rows[0].match(/Day 3\/4/g)?.length, 1);
  assert.match(rows[0], /tms-ev-clash-note">⚠ Same trainer also on run 12345, 12346 at this time/);
  assert.doesNotMatch(rows[1], /tms-ev-clash/);
  assert.doesNotMatch(rows[2], /Day 3\/4/);
  assert.match(rows[3], /schedule-row tms-ev tms-ev-cancelled/);
  assert.doesNotMatch(html, /Outside range/);

  const table = renderToStaticMarkup(createElement(AdminCalendarSchedule, { layout: 'table', view, onOpen() {} }));
  assert.equal(table.match(/<tbody>/g)?.length, 7);
  assert.equal(table.match(/No classes/g)?.length, 5);
  assert.deepEqual(Array.from(table.matchAll(/<button[^>]*>([^<]+)</g), match => match[1]), titles);
  assert.match(table, /9:15am.*Morning class.*<strong>\[Virtual\]<\/strong>.*Day 3\/4.*Same trainer.*Danny Choy.*>2<\/td>.*>Confirmed</);
  assert.match(table, /All day.*Provisional booking.*>Pending</);
  assert.match(table, /New Year/);
});
