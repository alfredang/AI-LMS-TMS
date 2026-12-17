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
  const source = readFileSync(join('lib', 'calendar', 'confirmTrainerOnCalendar.ts'), 'utf8');
  assert.match(source, /attendees: \[\.\.\.attendees, \{ email: trainerEmail/);
  assert.doesNotMatch(source, /sendUpdates: 'all'/);
});
