import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastDueToday, missedSlot } from '../lib/scheduler/catchUp';

const sgt = (s: string) => new Date(`${s}+08:00`);

test('lastDueToday: daily fixed time', () => {
  assert.equal(lastDueToday('30 18 * * *', sgt('2026-12-02T19:45:00'))?.toISOString(), sgt('2026-12-02T18:30:00').toISOString());
  assert.equal(lastDueToday('30 18 * * *', sgt('2026-12-02T18:00:00')), null); // not due yet today
});

test('lastDueToday: hour list picks the latest passed slot', () => {
  assert.equal(lastDueToday('0 9,12,15,18 * * *', sgt('2026-12-02T16:10:00'))?.toISOString(), sgt('2026-12-02T15:00:00').toISOString());
});

test('lastDueToday: weekly only on its day', () => {
  // 2026-12-03 is a Thursday (dow 4)
  assert.ok(lastDueToday('0 10 * * 4', sgt('2026-12-03T11:00:00')));
  assert.equal(lastDueToday('0 10 * * 4', sgt('2026-12-02T11:00:00')), null);
});

test('lastDueToday: frequent or unusual crons are ignored', () => {
  for (const c of ['*/5 * * * *', '0 */3 * * *', '15,45 * * * *', '* * * * *', '0 4 1 * *', 'bad']) {
    assert.equal(lastDueToday(c, sgt('2026-12-02T23:00:00')), null, c);
  }
});

test('missedSlot: deploy across the slot -> catch up the same day', () => {
  const t = { enabled: true, cron_expression: '0 18 * * *', last_run_at: sgt('2026-11-30T18:18:00').toISOString() };
  assert.ok(missedSlot(t, sgt('2026-12-02T19:50:00')));
});

test('missedSlot: completed (success or error) after the slot -> nothing', () => {
  const t = { enabled: true, cron_expression: '30 18 * * *', last_run_at: sgt('2026-12-02T18:30:07').toISOString() };
  assert.equal(missedSlot(t, sgt('2026-12-02T19:50:00')), null);
});

test('missedSlot: grace period, window and disabled', () => {
  const base = { enabled: true, cron_expression: '0 3 * * *', last_run_at: null };
  assert.equal(missedSlot(base, sgt('2026-12-02T03:02:00')), null); // cron still has time to fire
  assert.ok(missedSlot(base, sgt('2026-12-02T03:10:00')));
  assert.equal(missedSlot(base, sgt('2026-12-02T15:30:00')), null); // > 12 h later
  assert.equal(missedSlot({ ...base, enabled: false }, sgt('2026-12-02T03:10:00')), null);
});

test('missedSlot: never crosses midnight SGT', () => {
  const t = { enabled: true, cron_expression: '30 18 * * *', last_run_at: null };
  assert.equal(missedSlot(t, sgt('2026-12-03T00:30:00')), null);
});
