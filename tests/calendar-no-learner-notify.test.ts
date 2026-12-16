import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Rule 2026-12-14: learners are never notified by Google Calendar. Only the trainer's own
// invitation (confirmTrainerOnCalendar) may ask Google to send updates.
const ALLOWED = [join('lib', 'calendar', 'confirmTrainerOnCalendar.ts')];

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

test('no calendar write notifies guests, except the trainer invitation', () => {
  const offenders: string[] = [];
  for (const file of [...files('lib'), ...files('pages')]) {
    if (ALLOWED.includes(file)) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/sendUpdates\s*:(?!\s*'none')/.test(line) || /sendNotifications\s*:\s*true/.test(line)) offenders.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('the trainer invitation changes only the guest list', () => {
  const source = readFileSync(ALLOWED[0], 'utf8');
  const call = source.slice(source.lastIndexOf('calendar.events.patch', source.indexOf("sendUpdates: 'all'")), source.indexOf("sendUpdates: 'all'"));
  const body = call.slice(call.indexOf('requestBody:'), call.indexOf('//'));
  const keys = [...body.replace(/\[[^\]]*\]/g, '').matchAll(/(\w+)\s*:/g)].map(m => m[1]);
  assert.deepEqual(keys, ['requestBody', 'attendees']);
});
