import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NEW_CLASS_INVITE_EVERY_MS, newClassesToInviteSql } from '../lib/trainers/newClassInviteRule';

// User rule, 2026-12-30: "make sure it is auto trigger when new class are created with confirmed learner".

const sql = newClassesToInviteSql('public.course_run_has_trainer(cr.id)').replace(/\s+/g, ' ');

test('a class with a confirmed learner, no trainer and no invitation is found', () => {
  assert.match(sql, /e\.enrolment_status, ''\)\) = 'confirmed'/);
  assert.match(sql, /s\.status, ''\)\) = 'confirmed'/);
  assert.match(sql, /CASE WHEN EXISTS \(SELECT 1 FROM trainer_invitation t WHERE t\.course_run_id = cr\.id\)/);
  assert.match(sql, /AND NOT public\.course_run_has_trainer\(cr\.id\)/);
});

test('a class imported after its learner enrolled counts as new; an old backlog does not', () => {
  assert.match(sql, /GREATEST\(s\.created_at, cr\.created_at\) > NOW\(\) - INTERVAL '7 days'/);
  assert.match(sql, /GREATEST\(e\.created_at, cr\.created_at\) > NOW\(\) - INTERVAL '7 days'/);
});

test('never for a cancelled, deleted, paused, past or non-WSQ class, nor after the staff alert', () => {
  assert.match(sql, /class_status::text, ''\) <> 'Cancelled'/);
  assert.match(sql, /is_deleted, false\) = false/);
  assert.match(sql, /invitation_paused, false\) = false/);
  assert.match(sql, /cr\.start_date >= \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date/);
  assert.match(sql, /exhausted_alert_sent_at IS NULL/);
  assert.match(sql, /!~\* '\^C\[0-9\]'/);
});

test('it starts only where the Scheduler runs, and sends through the event trigger', () => {
  const boot = fs.readFileSync('instrumentation.ts', 'utf8');
  const start = boot.indexOf('startNewClassInviteWatcher()');
  assert.ok(start > boot.indexOf('if (schedulerEnabled)') && start < boot.indexOf('Startup scheduler disabled'));
  const watcher = fs.readFileSync('lib/trainers/newClassInviteWatcher.ts', 'utf8');
  assert.match(watcher, /inviteTrainerForClassNow\(/);
  assert.match(watcher, /enabled !== true/);
  assert.ok(NEW_CLASS_INVITE_EVERY_MS <= 5 * 60_000);
});
