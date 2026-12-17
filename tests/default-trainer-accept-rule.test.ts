import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { releaseDecision, defaultTrainerAcceptedSql } from '../lib/trainers/defaultTrainerAcceptRule';

// User rule, 2026-12-18: the default trainer is listed on a class only after accepting its invitation.

const base = { startDate: '2026-12-22', today: '2026-12-18', cancelledOrDeleted: false, accepted: false, otherTrainerOnClass: false, tpgTrainerIsDefault: true as boolean | null };

test('a default trainer who never accepted is taken off a class that has not started, TPGateway cleared', () => {
  assert.deepEqual(releaseDecision(base), { release: true, tpg: 'clear' });
});

test('a default trainer who accepted stays', () => {
  assert.deepEqual(releaseDecision({ ...base, accepted: true }), { release: false, reason: 'accepted' });
});

test('a class already running (or starting today) keeps its trainer', () => {
  assert.deepEqual(releaseDecision({ ...base, startDate: '2026-12-18' }), { release: false, reason: 'started' });
  assert.deepEqual(releaseDecision({ ...base, startDate: '2026-12-10' }), { release: false, reason: 'started' });
});

test('a cancelled class is left alone', () => {
  assert.deepEqual(releaseDecision({ ...base, cancelledOrDeleted: true }), { release: false, reason: 'cancelled' });
});

test('TPGateway is changed only when it lists the default trainer', () => {
  assert.deepEqual(releaseDecision({ ...base, tpgTrainerIsDefault: null }), { release: true, tpg: 'none' });
  assert.deepEqual(releaseDecision({ ...base, tpgTrainerIsDefault: false }), { release: true, tpg: 'none' });
  assert.deepEqual(releaseDecision({ ...base, otherTrainerOnClass: true }), { release: true, tpg: 'push_other' });
});

test('acceptance is read from trainer_invitation', () => {
  const sql = defaultTrainerAcceptedSql('cr', 'u');
  assert.match(sql, /trainer_invitation/);
  assert.match(sql, /'accepted'/);
});

test('the database function still assigns nobody', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', 'default_trainer_is_invited.sql'), 'utf8');
  assert.match(sql, /RETURN false;/);
});
