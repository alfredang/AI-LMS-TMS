import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { labelSessions, pickCheckinSession } from '../lib/attendance/sessionLabel';
import { decodeSignature } from '../lib/attendance/signatureImage';

// Class-wide Manual Attendance QR: the clock picks the session (AM 8am–12pm, PM 12pm–6pm on a
// class day, or the session running now from 30 minutes before it starts).
const sessions = labelSessions([
  { id: 'd1am', start_date: '20261206', start_time: '09:00', end_time: '13:00' },
  { id: 'd1pm', start_date: '20261206', start_time: '14:00', end_time: '18:00' },
  { id: 'd2am', start_date: '2026-12-07', start_time: '09:00', end_time: '13:00' },
]);
const at = (iso: string) => pickCheckinSession(sessions, new Date(`${iso}:00+08:00`))?.id ?? null;

test('no session before 8am or after 6pm', () => {
  assert.equal(at('2026-12-06T07:59'), null);
  assert.equal(at('2026-12-06T18:01'), null);
});

test('the morning session from 8am, and while it runs past noon', () => {
  assert.equal(at('2026-12-06T08:15'), 'd1am');
  assert.equal(at('2026-12-06T12:30'), 'd1am');
});

test('the afternoon session after the morning one ends, including over lunch', () => {
  assert.equal(at('2026-12-06T13:20'), 'd1pm');
  assert.equal(at('2026-12-06T17:59'), 'd1pm');
});

test('only a session on today’s date (either stored date format)', () => {
  assert.equal(at('2026-12-07T10:00'), 'd2am');
  assert.equal(at('2026-12-08T10:00'), null);
});

function png(): string {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => {
    const td = Buffer.concat([Buffer.from(t), d]);
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(200, 0); ihdr.writeUInt32BE(60, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(60 * (1 + 200 * 3));
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251; // ink-like noise, so it does not compress to nothing
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

test('a PNG data URL from the signature pad is accepted', () => {
  const b = decodeSignature(png());
  assert.ok(b && b.length > 50);
});

test('anything else is refused', () => {
  assert.equal(decodeSignature(''), null);
  assert.equal(decodeSignature('data:image/jpeg;base64,/9j/4AAQ'), null);
  assert.equal(decodeSignature(`data:image/png;base64,${Buffer.from('not a png at all, just text padding '.repeat(5)).toString('base64')}`), null);
});
