import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../pages/api/auth/login';
import pool from '../lib/db';

process.env.DATABASE_URL ||= 'postgres://nobody@127.0.0.1:1/none';

function response() {
  const out: any = { statusCode: 200, body: null, headers: {} };
  out.setHeader = (k: string, v: string) => { out.headers[k.toLowerCase()] = v; return out; };
  out.status = (c: number) => { out.statusCode = c; return out; };
  out.json = (b: any) => { out.body = b; return out; };
  out.end = () => out;
  return out;
}

test('sign-in accepts the two known methods only and never issues a session otherwise', async (t) => {
  const asked: string[] = [];
  t.mock.method(pool, 'query', async (sql: string) => {
    asked.push(String(sql));
    if (/FROM public\.app_user/.test(sql)) {
      return { rows: [{ id: 'u1', email: 'staff@example.com', full_name: 'Staff', account_status: 'active', password: null }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  for (const loginType of ['other', 'OTP', 'Password', ['otp'], { a: 1 }, true]) {
    const res = response();
    await handler({ method: 'POST', headers: {}, socket: {}, query: {}, body: { email: 'staff@example.com', loginType, password: 'x', otp: '1' } } as any, res);
    assert.equal(res.statusCode, 400, `loginType ${JSON.stringify(loginType)}`);
    assert.equal(res.body.success, false);
    assert.equal(res.body.data, undefined);
  }
  assert.ok(!asked.some((q) => /user_session/i.test(q)), 'no session row was written');
});
