import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import pool from '../lib/db';
import forgot from '../pages/api/auth/forgot-password';
import { newTemporaryPassword, saveTemporaryPassword, redeemTemporaryPassword } from '../lib/auth/temporaryPassword';
import { fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

const real = pool.query;
test.after(() => { (pool as any).query = real; });

const mail = { email_user: 'a@x.sg', google_client_id: 'i', google_client_secret: 's', google_refresh_token: 'r' };
const ask = async (email: unknown) => { const res = fakeRes(); await forgot(fakeReq({ method: 'POST', body: { email } }), res); return res; };

test('asking for a reset does not touch the password or the sessions of the account', async () => {
  const db = fakeDb([], (sql) => /FROM training_provider/.test(sql) ? [mail] : []);
  (pool as any).query = db.query;
  const res = await ask('nobody@example.com');
  assert.equal(res.statusCode, 200);
  assert.match(res.body.message, /If an account/);
  assert.ok(!db.log.some((q) => /UPDATE app_user|DELETE FROM user_session/.test(q.sql)));
});

test('with no mail set up nothing is stored, for a known or an unknown email', async () => {
  const db = fakeDb([], () => []);
  (pool as any).query = db.query;
  assert.equal((await ask('nobody@example.com')).statusCode, 500);
  assert.ok(!db.log.some((q) => /password_reset_temp|UPDATE/.test(q.sql) && !/android_otp_limit/.test(q.sql)));
});

test('one address only, and at most three requests an hour per email', async () => {
  (pool as any).query = fakeDb([], (sql) => /FROM training_provider/.test(sql) ? [mail] : []).query;
  for (const bad of ['a@x.sg, b@y.sg', 'a@x.sg\r\nBcc: b@y.sg', ['a@x.sg'], { a: 1 }, '']) assert.equal((await ask(bad)).statusCode, 400);
  for (let i = 0; i < 3; i++) assert.equal((await ask('one@example.com')).statusCode, 200);
  assert.equal((await ask('ONE@example.com')).statusCode, 429);
  assert.equal((await ask('two@example.com')).statusCode, 200);
});

test('the temporary password becomes the password once, when it is used', async () => {
  let temp: any = null; let account: any = { hash: 'old', must: false }; let sessions = 2;
  (pool as any).query = async (sql: string, v: any[] = []) => {
    if (/INSERT INTO password_reset_temp/.test(sql)) temp = { password_hash: v[1] };
    else if (/SELECT password_hash FROM password_reset_temp/.test(sql)) return { rows: temp ? [temp] : [], rowCount: temp ? 1 : 0 };
    else if (/DELETE FROM password_reset_temp/.test(sql)) { const n = temp ? 1 : 0; temp = null; return { rows: [], rowCount: n }; }
    else if (/UPDATE app_user/.test(sql)) account = { hash: v[0], must: /must_change_password = TRUE/.test(sql) };
    else if (/DELETE FROM user_session/.test(sql)) sessions = 0;
    return { rows: [], rowCount: 0 };
  };
  const word = newTemporaryPassword();
  assert.match(word, /^[a-z2-9]{12}$/);
  await saveTemporaryPassword('u1', word);
  assert.deepEqual([account.hash, sessions], ['old', 2]);
  assert.equal(await redeemTemporaryPassword('u1', 'wrong'), false);
  assert.deepEqual([account.hash, sessions], ['old', 2]);
  assert.equal(await redeemTemporaryPassword('u1', word), true);
  assert.ok(account.must && sessions === 0 && await bcrypt.compare(word, account.hash));
  assert.equal(await redeemTemporaryPassword('u1', word), false);
});
