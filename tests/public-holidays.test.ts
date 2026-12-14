import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_HOLIDAYS,
  publicHolidayOn,
  publicHolidayLabel,
  publicHolidayYears,
  localIsoDate,
} from '../lib/calendar/publicHolidays';

const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday

test('SG holidays: valid, sorted, one entry per date', () => {
  const sg = PUBLIC_HOLIDAYS.SG;
  const dates = sg.map((h) => h.date);
  for (const d of dates) assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual([...dates].sort(), dates, 'listed in date order');
  assert.equal(new Set(dates).size, dates.length, 'no date twice');
});

test('an observed holiday is the Monday after the same holiday on a Sunday', () => {
  for (const h of PUBLIC_HOLIDAYS.SG.filter((x) => x.observed)) {
    assert.equal(dow(h.date), 1, `${h.date} is a Monday`);
    const sunday = new Date(`${h.date}T00:00:00Z`);
    sunday.setUTCDate(sunday.getUTCDate() - 1);
    const prev = publicHolidayOn(sunday.toISOString().slice(0, 10));
    assert.ok(prev && prev.name === h.name && !prev.observed, `${h.date} follows ${h.name} on Sunday`);
  }
});

test('MOM 2026: Vesak, National Day and Deepavali fall on Sundays and have an observed Monday', () => {
  assert.equal(publicHolidayOn('2026-12-25')?.name, 'Christmas Day');
  assert.equal(publicHolidayLabel(publicHolidayOn('2026-06-01')!), 'Vesak Day (observed)');
  assert.equal(publicHolidayLabel(publicHolidayOn('2026-08-10')!), 'National Day (observed)');
  assert.equal(publicHolidayLabel(publicHolidayOn('2026-11-09')!), 'Deepavali (observed)');
  assert.equal(publicHolidayOn('2026-12-24'), undefined);
});

test('the coming year is listed (MOM publishes it mid-year: add it to lib/calendar/publicHolidays.ts)', () => {
  const now = new Date();
  const years = publicHolidayYears();
  assert.ok(years.includes(now.getFullYear()), `holidays for ${now.getFullYear()}`);
  if (now.getMonth() >= 6) assert.ok(years.includes(now.getFullYear() + 1), `holidays for ${now.getFullYear() + 1}`);
});

test('localIsoDate uses the local calendar date', () => {
  assert.equal(localIsoDate(new Date(2026, 11, 25, 23, 30)), '2026-12-25');
  assert.equal(localIsoDate(new Date(2027, 0, 1, 0, 5)), '2027-01-01');
});
