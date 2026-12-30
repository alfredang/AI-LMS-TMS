import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pool from '../lib/db';
import login from '../pages/api/auth/login';
import androidLogin from '../pages/api/android/login';
import mobileLogin from '../pages/api/mobile/login';
import mobilePassword from '../pages/api/mobile/password';
import forgot from '../pages/api/auth/forgot-password';
import adminReset from '../pages/api/auth/admin-reset-password';
import updatePassword from '../pages/api/auth/update-password';
import profileUpdate from '../pages/api/profile-update';
import adminUpdateProfile from '../pages/api/admin/update-profile';
import updateTrainer from '../pages/api/profile/update-trainer';
import updateDeveloper from '../pages/api/profile/update-developer';
import googleStart from '../pages/api/auth/google-start';
import googleExchange from '../pages/api/auth/google-exchange';
import callbackGoogle from '../pages/api/integrations/google/oauth-callback';
import { forgetSignInPolicy, getSignInPolicy } from '../lib/auth/signInPolicy';
import {
  GOOGLE_SIGN_IN_ROLES, PASSWORD_LOGIN_OFF_MESSAGE, emailInDomains, googleAddress, googleProblemMessage,
  mayUseGoogleSignIn, parseLoginDomains,
} from '../lib/auth/signInPolicyRule';
import { OTP_ONLY, PASSWORDS_ON, bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

/** User rule, 2026-12-30: one-time codes for everyone, no passwords, Google for company staff. */
process.env.DATABASE_URL ||= 'postgres://nobody@127.0.0.1:1/none';
test.beforeEach(() => forgetSignInPolicy());

const USERS = [{ id: 'admin1', roles: ['Admin', 'Trainer'] }];

test('with passwords off every route that checks, sets or sends one refuses and changes nothing', async (t) => {
  const db = fakeDb(USERS, () => undefined, OTP_ONLY);
  t.mock.method(pool, 'query', db.query);
  const routes: [string, any, string, any][] = [
    ['login', login, 'POST', { email: 'a@company.example', loginType: 'password', password: 'right-one' }],
    ['mobile login', mobileLogin, 'POST', { email: 'a@company.example', password: 'right-one' }],
    ['mobile password', mobilePassword, 'POST', { currentPassword: 'right-one', newPassword: 'another-one' }],
    ['forgot', forgot, 'POST', { email: 'a@company.example' }],
    ['admin reset', adminReset, 'POST', { userId: 'admin1' }],
    ['update', updatePassword, 'PUT', { userId: 'admin1', newPassword: 'another-one' }],
    ['profile', profileUpdate, 'PUT', { userId: 'admin1', profileData: { password: 'another-one' } }],
    ['admin profile', adminUpdateProfile, 'PUT', { userId: 'admin1', profileData: { password: 'another-one' } }],
    ['trainer profile', updateTrainer, 'PUT', { userId: 'admin1', profileData: { password: 'another-one' } }],
    ['developer profile', updateDeveloper, 'PUT', { userId: 'admin1', profileData: { password: 'another-one' } }],
  ];
  for (const [name, handler, method, body] of routes) {
    const res = fakeRes();
    await handler(fakeReq({ method, headers: bearer('admin1'), body }), res);
    assert.equal(res.statusCode, 403, `${name}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, PASSWORD_LOGIN_OFF_MESSAGE, name);
  }
  assert.ok(!db.log.some((q) => /INSERT INTO user_session|UPDATE (public\.)?app_user|password_reset_temp/i.test(q.sql)));
});

test('the one-time code signs in even when the old OTP switch is off', async (t) => {
  for (const [handler, body] of [
    [login, { email: 'a@company.example', loginType: 'otp', otp: '123456' }],
    [androidLogin, { email: 'a@company.example', otp: '123456', loginType: 'otp' }],
  ] as [any, any][]) {
    forgetSignInPolicy();
    const db = fakeDb([], (sql) => {
      if (/enable_otp_login/.test(sql)) return [{ enable_otp_login: false }];
      if (/app_user/.test(sql)) return [{ id: 'u1', email: 'a@company.example', account_status: 'active' }];
      return undefined;
    }, OTP_ONLY);
    t.mock.method(pool, 'query', db.query);
    const res = fakeRes();
    await handler(fakeReq({ method: 'POST', body }), res);
    assert.doesNotMatch(JSON.stringify(res.body), /OTP login is (not enabled|disabled)/i);
    assert.ok(db.log.some((q) => /otp_codes/.test(q.sql)), 'the code was checked');
    t.mock.restoreAll();
  }
});

test('a policy that cannot be read refuses passwords and Google', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  t.mock.method(pool, 'query', async () => { throw new Error('down'); });
  assert.deepEqual(await getSignInPolicy(), { passwordLogin: false, googleDomains: [] });
});

test('another tenant keeps passwords and has no Google sign-in', async (t) => {
  t.mock.method(pool, 'query', fakeDb([], () => undefined, PASSWORDS_ON).query);
  assert.deepEqual(await getSignInPolicy(), { passwordLogin: true, googleDomains: [] });
  const res = fakeRes();
  await googleStart(fakeReq(), res);
  assert.equal(res.headers.location, '/?google=unavailable');
});

test('domains match whole', () => {
  const d = parseLoginDomains(' @Company.example, other.example ;bad ');
  assert.deepEqual(d, ['company.example', 'other.example']);
  assert.ok(emailInDomains('A@company.example', d));
  for (const bad of ['a@company.example.org', 'a@sub.company.example', 'a@notcompany.example', 'a@x@company.example', '@company.example', 'company.example']) {
    assert.equal(emailInDomains(bad, d), false, bad);
  }
});

test('Google sign-in is for staff roles, never a trainer or learner', () => {
  for (const role of GOOGLE_SIGN_IN_ROLES) assert.ok(mayUseGoogleSignIn([role]));
  assert.ok(mayUseGoogleSignIn(['Trainer', 'Admin']));
  assert.equal(mayUseGoogleSignIn(['Trainer', 'Learner']), false);
  assert.equal(mayUseGoogleSignIn([]), false);
});

const good = { aud: 'client', email: 'Staff@Company.example', email_verified: true, hd: 'company.example' };
test('only a verified, company-managed address for this app is accepted', () => {
  const domains = ['company.example'];
  assert.deepEqual(googleAddress(good, 'client', domains), { ok: true, email: 'staff@company.example' });
  for (const [change, problem] of [
    [{ aud: 'other' }, 'failed'], [{ email_verified: false }, 'failed'], [{ email: undefined }, 'failed'],
    [{ hd: undefined }, 'domain'], [{ email: 'x@gmail.com' }, 'domain'], [{ email: 'x@company.example.org', hd: 'company.example.org' }, 'domain'],
  ] as [any, string][]) {
    assert.deepEqual(googleAddress({ ...good, ...change }, 'client', domains), { ok: false, problem }, JSON.stringify(change));
  }
});

/** web_google_signin, the accounts and Google's token answer, in memory. */
function world(t: any, { claims = good as any, roles = ['Finance'], account = { id: 'u1', account_status: 'active' } as any } = {}) {
  let rows: { state: string; browser: string; user?: string }[] = [];
  const db = fakeDb([{ id: 'u1', roles }], (sql, v) => {
    if (/google_client_id/.test(sql)) return [{ google_client_id: 'client', google_client_secret: 'secret' }];
    if (/INSERT INTO web_google_signin \(state, browser_digest\) VALUES/.test(sql)) { rows.push({ state: v[0], browser: v[1] }); return []; }
    if (/INSERT INTO web_google_signin/.test(sql)) { rows.push({ state: v[0], browser: v[1], user: v[2] }); return []; }
    if (/DELETE FROM web_google_signin\s+WHERE state/.test(sql)) {
      const hit = rows.filter((r) => r.state === v[0] && r.browser === v[1] && !r.user);
      rows = rows.filter((r) => !hit.includes(r));
      return hit;
    }
    if (/DELETE FROM web_google_signin WHERE browser_digest/.test(sql)) {
      const hit = rows.filter((r) => r.browser === v[0] && r.user);
      rows = rows.filter((r) => !hit.includes(r));
      return hit.map((r) => ({ user_id: r.user, fresh: true }));
    }
    if (/FROM public\.user_role_map/.test(sql)) return roles.map((role: string) => ({ role }));
    if (/FROM public\.app_user/.test(sql)) return account ? [{ email: 'staff@company.example', full_name: 'Staff', ...account }] : [];
    return undefined;
  }, OTP_ONLY);
  t.mock.method(pool, 'query', db.query);
  t.mock.method(pool, 'connect', async () => ({ query: db.query, release: () => undefined }));
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` }),
  }));
  return db;
}

const cookieOf = (res: any) => String(res.headers['set-cookie']).match(/tms_google_signin=([^;]*)/)![1];

async function start() {
  const res = fakeRes();
  await googleStart(fakeReq(), res);
  assert.match(String(res.headers['set-cookie']), /HttpOnly; SameSite=Lax/);
  const to = new URL(res.headers.location);
  assert.equal(to.origin, 'https://accounts.google.com');
  assert.equal(to.searchParams.get('scope'), 'openid email');
  return { state: to.searchParams.get('state')!, cookies: { tms_google_signin: cookieOf(res) } };
}
const back = async (state: string, cookies: any, query: any = { code: 'c' }) => {
  const res = fakeRes();
  await callbackGoogle(fakeReq({ query: { state, ...query }, cookies }), res);
  return res.headers.location;
};
const exchange = async (cookies: any) => {
  const res = fakeRes();
  await googleExchange(fakeReq({ method: 'POST', cookies }), res);
  return res;
};

test('a staff member signs in with Google once, in the browser that started it', async (t) => {
  const db = world(t);
  const { state, cookies } = await start();
  const other = { tms_google_signin: 'a'.repeat(64) };
  assert.equal(await back(state, other), '/?google=expired', 'another browser');
  assert.equal(await back(state, {}), '/?google=expired', 'no cookie');
  assert.equal(await back(state, cookies), '/?google=ready');
  assert.equal(await back(state, cookies), '/?google=expired', 'the state works once');
  assert.equal((await exchange(other)).statusCode, 401);
  const done = await exchange(cookies);
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  assert.match(done.body.data.token, /^lms_/);
  assert.equal(done.body.data.user.email, 'staff@company.example');
  assert.equal((await exchange(cookies)).statusCode, 401, 'the exchange works once');
  assert.ok(!db.log.some((q) => /INSERT INTO (public\.)?app_user/.test(q.sql)), 'no account is made');
});

test('Google sign-in stops for anybody else, and no session is made', async (t) => {
  for (const [setup, problem] of [
    [{ claims: { ...good, email: 'someone@gmail.com', hd: undefined } }, 'domain'],
    [{ roles: ['Trainer', 'Learner'] }, 'not_staff'],
    [{ account: null }, 'no_account'],
    [{ account: { id: 'u1', account_status: 'disabled' } }, 'disabled'],
  ] as [any, string][]) {
    forgetSignInPolicy();
    const db = world(t, setup);
    const { state, cookies } = await start();
    assert.equal(await back(state, cookies), `/?google=${problem}`);
    assert.equal((await exchange(cookies)).statusCode, 401, problem);
    assert.ok(!db.log.some((q) => /INSERT INTO user_session/.test(q.sql)));
    assert.ok(googleProblemMessage(problem).length > 10);
    t.mock.restoreAll();
  }
});

test('welcome emails and screens carry no password where passwords are off', () => {
  const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('lib/learner/selfEnrolment.ts'), /'\{PASSWORD_SECTION\}': escape && passwordLogin \?/);
  assert.doesNotMatch(read('components/training-provider/CoursewareAttendanceEmailTemplateView.tsx'), /temporary password/i);
  for (const f of ['lib/email/trainerClassRoutine.ts', 'lib/email/trainerConfirmationDuties.ts']) assert.doesNotMatch(read(f), /temporary password|your password/i);
  for (const f of ['components/ProfileView.tsx', 'components/MultiRoleProfileCard.tsx', 'components/TrainerProfileCard.tsx',
    'components/common/LearnerProfileCard.tsx', 'components/common/AdminProfileCard.tsx']) {
    assert.match(read(f), /if \(!passwordLogin\) return <OtpLoginDetails/, f);
  }
});
