import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Rule 2026-12-14: learners are never notified by Google Calendar. Rule 2026-12-17: nor is the
// trainer ("add the trainer email to Google Calendar, but no Google notice should be sent"), so
// no file may ask Google to send updates.

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

test('no calendar write notifies guests, the trainer included', () => {
  const offenders: string[] = [];
  for (const file of [...files('lib'), ...files('pages')]) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/sendUpdates\s*:(?!\s*'none')/.test(line) || /sendNotifications\s*:\s*true/.test(line)) offenders.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('the trainer is added to the class events as a guest, silently', () => {
  const source = readFileSync(join('lib', 'calendar', 'ensureClassCalendarEvent.ts'), 'utf8');
  assert.match(source, /FROM course_run_trainer t/);
  assert.match(source, /next.push/);
  assert.doesNotMatch(source, /sendUpdates: 'all'/);
});

// Rule 2026-12-18: no Google email reaches a learner or a trainer. Every class email comes from the
// TMS itself; Google Calendar is the one central Admin Calendar, so its guests are added silently
// and no email or template tells anyone to expect or accept a Google Calendar invitation.
const callWindow = (lines: string[], i: number) => lines.slice(i, i + 15).join('\n');

test('every calendar write states sendUpdates (Google never chooses to notify)', () => {
  const offenders: string[] = [];
  for (const file of [...files('lib'), ...files('pages')]) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/\bevents\.(insert|patch|update|delete|move|import)\(/.test(line) && !/sendUpdates/.test(callWindow(lines, i))) {
        offenders.push(`${file}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('a Drive share to a person or group sends no Google email', () => {
  const offenders: string[] = [];
  for (const file of [...files('lib'), ...files('pages')]) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line) || !/\.permissions\.create\(/.test(line)) return;
      const call = callWindow(lines, i);
      if (/type:\s*['"](user|group)['"]/.test(call) && !/sendNotificationEmail:\s*false/.test(call)) offenders.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('no email text tells a learner or trainer to expect or accept a Google Calendar invitation', () => {
  const offenders: string[] = [];
  for (const file of [...files('lib'), ...files('pages'), ...files('components')]) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/(has been sent|you will receive) a Google Calendar invit|accept the Google Calendar invite|invitation for it: please accept/i.test(line)) {
        offenders.push(`${file}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});
