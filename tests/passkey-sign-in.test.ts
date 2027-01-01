import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  PASSKEY_MESSAGES, challengeOf, deviceLabel, passkeyStillBelongs, relyingParty,
} from '../lib/auth/passkeyRule';

/** User rule, 2027-01-01: passkeys beside the code; Google sign-in says it is for staff only. */
const read = (f: string) => fs.readFileSync(f, 'utf8');

test('a passkey belongs to the site address, over https only', () => {
  assert.deepEqual(relyingParty('https://tms.example.com/'), { id: 'tms.example.com', origin: 'https://tms.example.com' });
  assert.deepEqual(relyingParty('http://localhost:3003'), { id: 'localhost', origin: 'http://localhost:3003' });
  for (const bad of ['http://tms.example.com', 'https://10.0.0.1', '', undefined, 'nonsense']) assert.equal(relyingParty(bad), null);
});

test('it stops when its account no longer holds the email it was made under', () => {
  const account = { email: 'new@x.example', secondary_email: 'Second@x.example', additional_emails: [' third@x.example'] };
  for (const e of ['new@x.example', 'second@x.example', 'third@x.example']) assert.ok(passkeyStillBelongs(e, account), e);
  for (const e of ['old@x.example', '']) assert.equal(passkeyStillBelongs(e, account), false);
});

test('only a well formed answer names a challenge', () => {
  const answer = (v: unknown) => ({ response: { clientDataJSON: Buffer.from(JSON.stringify(v)).toString('base64url') } });
  assert.equal(challengeOf(answer({ challenge: 'a'.repeat(43) })), 'a'.repeat(43));
  for (const bad of [null, {}, answer({}), answer({ challenge: 'short' }), answer({ challenge: { a: 1 } }), { response: { clientDataJSON: '%%' } }]) {
    assert.equal(challengeOf(bad), null);
  }
});

test('the device has a plain name', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)'), 'iPhone');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 15)'), 'Android device');
  assert.equal(deviceLabel(undefined), 'This device');
});

test('the checks that keep it safe stay in place', () => {
  const s = read('lib/auth/passkey.ts');
  assert.equal(s.match(/requireUserVerification: true/g)?.length, 2, 'face, finger or screen lock every time');
  assert.equal(s.match(/await takeChallenge\(/g)?.length, 2, 'an answer works once');
  assert.equal(s.match(/signedInJustNow\(req, userId\)/g)?.length, 2, 'adding one needs a recent sign-in');
  assert.match(s, /account_status !== 'active'/);
  assert.match(s, /passkeyStillBelongs\(/);
});

test('the code stays the way in: every refusal points to it', () => {
  for (const key of ['failed', 'expired', 'unknown', 'unavailable', 'too_many', 'reauth'] as const) assert.match(PASSKEY_MESSAGES[key], /OTP/, key);
  const login = read('components/LoginScreen.tsx');
  assert.match(login, /Not now/);
  assert.match(login, /'Send OTP'/);
});

test('the Google button says it is for staff, with the company address', () => {
  const login = read('components/LoginScreen.tsx');
  assert.match(login, /For staff only/);
  assert.match(login, /Staff sign in with Google/);
  assert.match(login, /Learners and trainers: please use the OTP above/);
});
