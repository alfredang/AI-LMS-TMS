import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import login from '../pages/api/auth/login';
import { redeemSignInCode } from '../lib/auth/otpSignIn';
import { SIGN_IN_LIMITS, cleanEmail, clientAddress, headerText } from '../lib/auth/attemptLimitRule';
import { fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

process.env.DATABASE_URL ||= 'postgres://nobody@127.0.0.1:1/none';

/** otp_codes in memory: the newest unused code of each email. */
function codes(start: { id: number; email: string; code: string }[]) {
  const held = start.map((c) => ({ ...c, used: false }));
  const db = fakeDb([], (sql, v) => {
    if (/SELECT id, otp_code FROM public\.otp_codes/.test(sql)) {
      const c = held.filter((x) => x.email === v[0] && !x.used).pop();
      return c ? [{ id: c.id, otp_code: c.code }] : [];
    }
    if (/UPDATE public\.otp_codes SET used = TRUE WHERE id/.test(sql)) {
      const c = held.find((x) => x.id === v[0]);
      if (!c || (c.used && /used = FALSE/.test(sql))) return [];
      c.used = true;
      return [{ id: c.id }];
    }
    return undefined;
  });
  return { held, db };
}

test('the right code signs in once', async (t) => {
  const { db } = codes([{ id: 1, email: 'a@example.com', code: '123456' }]);
  t.mock.method(pool, 'query', db.query);
  assert.equal(await redeemSignInCode('A@Example.com ', ' 123456 ', '1.1.1.1'), 'ok');
  assert.equal(await redeemSignInCode('a@example.com', '123456', '1.1.1.1'), 'none');
});

test('four wrong tries still allow the right code; the fifth voids it', async (t) => {
  const one = codes([{ id: 1, email: 'a@example.com', code: '123456' }]);
  const m = t.mock.method(pool, 'query', one.db.query);
  for (let i = 0; i < 4; i++) assert.equal(await redeemSignInCode('a@example.com', '000000', '1.1.1.1'), 'wrong');
  assert.equal(await redeemSignInCode('a@example.com', '123456', '1.1.1.1'), 'ok');
  m.mock.restore();

  const two = codes([{ id: 2, email: 'b@example.com', code: '123456' }]);
  t.mock.method(pool, 'query', two.db.query);
  for (let i = 0; i < 4; i++) assert.equal(await redeemSignInCode('b@example.com', '000000', '1.1.1.1'), 'wrong');
  assert.equal(await redeemSignInCode('b@example.com', '000000', '1.1.1.1'), 'void');
  assert.equal(await redeemSignInCode('b@example.com', '123456', '1.1.1.1'), 'none', 'the void code no longer works');
});

test('wrong codes are counted per email across codes and callers', async (t) => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, email: 'a@example.com', code: '123456' }));
  const { db } = codes(many);
  t.mock.method(pool, 'query', db.query);
  let wrong = 0;
  for (let i = 0; i < 40; i++) {
    const r = await redeemSignInCode('a@example.com', '000000', `9.9.9.${i}`);
    if (r === 'too_many') break;
    wrong++;
  }
  assert.equal(wrong, SIGN_IN_LIMITS.otpWrongPerEmail.max);
  assert.equal(await redeemSignInCode('a@example.com', '123456', '9.9.9.99'), 'too_many');
});

test('a class of 40 signs in from one address, even when everybody mistypes twice', async (t) => {
  const { db } = codes(Array.from({ length: 40 }, (_, i) => ({ id: i, email: `l${i}@example.com`, code: String(100000 + i) })));
  t.mock.method(pool, 'query', db.query);
  for (let i = 0; i < 40; i++) {
    assert.equal(await redeemSignInCode(`l${i}@example.com`, '000000', '203.0.113.7'), 'wrong');
    assert.equal(await redeemSignInCode(`l${i}@example.com`, '000001', '203.0.113.7'), 'wrong');
    assert.equal(await redeemSignInCode(`l${i}@example.com`, String(100000 + i), '203.0.113.7'), 'ok');
  }
});

test('a counter the database cannot keep falls back to memory and never blocks the right code', async (t) => {
  const { db } = codes([{ id: 'mem-1' as any, email: 'mem@example.com', code: '123456' }]);
  t.mock.method(console, 'error', () => undefined);
  t.mock.method(pool, 'query', async (sql: any, v: any[]) => {
    if (/android_otp_limit/.test(String(sql))) throw new Error('no table');
    return db.query(sql, v);
  });
  for (let i = 0; i < 3; i++) assert.equal(await redeemSignInCode('mem@example.com', '000000', '2.2.2.2'), 'wrong');
  assert.equal(await redeemSignInCode('mem@example.com', '123456', '2.2.2.2'), 'ok');
});

test('login wants text for the email, the code and the password', async (t) => {
  const db = fakeDb([]);
  t.mock.method(pool, 'query', db.query);
  for (const body of [
    { email: { a: 1 }, loginType: 'otp', otp: '123456' },
    { email: ['a@example.com'], loginType: 'otp', otp: '123456' },
    { email: 'a@example.com', loginType: 'otp', otp: 123456 },
    { email: 'a@example.com', loginType: 'otp', otp: { $ne: '' } },
    { email: 'a@example.com', loginType: 'otp', otp: ['123456'] },
    { email: 'a@example.com', loginType: 'password', password: ['x'] },
  ]) {
    const res = fakeRes();
    await login(fakeReq({ method: 'POST', body }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.ok(!db.log.some((q) => /user_session/.test(q.sql)));
});

test('wrong passwords: one answer whether or not the account exists, then a limit per email', async (t) => {
  const db = fakeDb([], (sql, v) => /FROM public\.app_user/.test(sql) && v[0] === 'known@example.com'
    ? [{ id: 'u', email: 'known@example.com', full_name: 'K', account_status: 'active', password: null }] : undefined);
  t.mock.method(pool, 'query', db.query);
  t.mock.method(console, 'log', () => undefined);
  const attempt = async (email: string) => {
    const res = fakeRes();
    await login(fakeReq({ method: 'POST', body: { email, loginType: 'password', password: 'nope' } }), res);
    return res;
  };
  const known = await attempt('known@example.com');
  const unknown = await attempt('unknown@example.com');
  assert.equal(known.statusCode, 401);
  assert.deepEqual(known.body, unknown.body);
  for (let i = 1; i < SIGN_IN_LIMITS.passwordWrongPerEmail.max; i++) assert.equal((await attempt('unknown@example.com')).statusCode, 401);
  assert.equal((await attempt('unknown@example.com')).statusCode, 429);
  assert.equal((await attempt('known@example.com')).statusCode, 401, 'another account is not affected');
});

test('address, email and header helpers', () => {
  assert.equal(cleanEmail(' A@B.co '), 'a@b.co');
  for (const bad of ['a@b', 'a@b.co\r\nBcc: x@y.co', 'a@b.co,c@d.co', '<a@b.co>', '', null, 5, ['a@b.co']]) assert.equal(cleanEmail(bad), null);
  assert.equal(clientAddress({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, '10.0.0.1'), '5.6.7.8', 'the address the proxy added');
  assert.equal(clientAddress({}, '10.0.0.1'), '10.0.0.1');
  assert.equal(headerText('Hi\r\nBcc: x@y.co'), 'Hi Bcc: x@y.co');
});
