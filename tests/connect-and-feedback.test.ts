import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import connectQbo from '../pages/api/quickbooks/oauth/connect';
import callbackQbo from '../pages/api/quickbooks/oauth/callback';
import callbackZoom from '../pages/api/integrations/zoom/oauth/callback';
import callbackGoogle from '../pages/api/integrations/google/oauth-callback';
import sendFeedback from '../pages/api/training-provider/send-feedback';
import { newOauthState, redeemOauthState } from '../lib/auth/oauthState';
import { oauthResultPage } from '../lib/oauthResultPage';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

/** Keeps the one-time states like the table does. */
const withStates = (roles: string[] = ['Finance']) => {
  const states = new Set<string>();
  const db = fakeDb([{ id: 'u1', roles }], (sql, v) => {
    if (/INSERT INTO google_oauth_state/.test(sql)) { states.add(v[0]); return []; }
    if (/DELETE FROM google_oauth_state\s+WHERE state/.test(sql)) return states.delete(v[0]) ? [{ state: v[0] }] : [];
    if (/key_value FROM training_provider_api/.test(sql)) return [{ key_name: 'QUICKBOOKS_APP1_CLIENT_ID', key_value: 'client' }];
    return [];
  });
  return { ...db, states };
};

test('a connection code works once, and only for the service it was made for', async (t) => {
  t.mock.method(pool, 'query', withStates().query);
  const state = await newOauthState('zoom_');
  assert.match(state, /^zoom_[0-9a-f]{48}$/);
  assert.equal(await redeemOauthState(state, ['app1_', 'app2_']), false);
  assert.equal(await redeemOauthState(state, ['zoom_']), true);
  assert.equal(await redeemOauthState(state, ['zoom_']), false);
  for (const s of [undefined, ['zoom_x'], '', 'zoom_1713200000000']) assert.equal(await redeemOauthState(s, ['zoom_']), false);
});

test('Connect QuickBooks gives the popup its link with a one-time code', async (t) => {
  const db = withStates();
  t.mock.method(pool, 'query', db.query);
  const res = fakeRes();
  await connectQbo(fakeReq({ method: 'POST', headers: bearer('u1'), query: { app: 'app1' } }), res);
  assert.equal(res.statusCode, 200);
  const state = new URL(res.body.url).searchParams.get('state')!;
  assert.match(state, /^app1_[0-9a-f]{48}$/);
  assert.ok(db.states.has(state));
});

test('returning without the code changes nothing and calls nobody', async (t) => {
  const db = withStates();
  t.mock.method(pool, 'query', db.query);
  const out = t.mock.method(globalThis, 'fetch', async () => { throw new Error('no call expected'); });
  for (const [handler, query] of [
    [callbackQbo, { code: 'c', realmId: '1', state: 'app1_1713200000000' }], [callbackQbo, { code: 'c', realmId: '1' }],
    [callbackZoom, { code: 'c', state: 'zoom_1713200000000' }], [callbackZoom, { code: 'c' }],
    [callbackGoogle, { code: 'c', state: 'app1_' + 'a'.repeat(48) }], [callbackGoogle, { code: 'c', state: 'a'.repeat(48) }],
  ] as [any, any][]) {
    const res = fakeRes();
    await handler(fakeReq({ query }), res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(out.mock.callCount(), 0);
  assert.ok(!db.log.some((q) => /training_provider_api SET|INSERT INTO training_provider_api|UPDATE training_provider /.test(q.sql)));
});

test('what a service sends back is shown as text', async () => {
  assert.doesNotMatch(oauthResultPage('T', '<img src=x>', false), /<img/);
  for (const handler of [callbackQbo, callbackZoom, callbackGoogle]) {
    const res = fakeRes();
    await handler(fakeReq({ query: { error: '<script>x</script>' } }), res);
    assert.doesNotMatch(String(res.body), /<script>/);
  }
});

test('login page feedback: one address, and at most 20 an hour from one place', async (t) => {
  t.mock.method(pool, 'query', fakeDb([]).query);
  const send = async (body: any) => { const res = fakeRes(); await sendFeedback(fakeReq({ method: 'POST', body }), res); return res.statusCode; };
  assert.equal(await send({ name: 'A', email: 'a@x.sg\r\nBcc: b@y.sg', message: 'm' }), 400);
  assert.equal(await send({ name: 'A', email: 'a@x.sg' }), 400);
  // 404: past the limit check, no company row in this stand-in database.
  for (let i = 0; i < 20; i++) assert.equal(await send({ name: 'A', email: 'a@x.sg', message: 'm' }), 404);
  assert.equal(await send({ name: 'A', email: 'a@x.sg', message: 'm' }), 429);
});
