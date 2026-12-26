import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import pool from '../lib/db';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

const { PUBLIC, PUBLIC_PREFIXES } = require('../scripts/check-api-auth.js');
const API = path.join(__dirname, '..', 'pages', 'api');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);

/** Really calls every route that is not on the public list, without a valid sign-in or key. */
test('no route outside the public list answers a caller who is not signed in', async (t) => {
  for (const m of ['log', 'warn', 'error'] as const) t.mock.method(console, m, () => undefined);
  const db = fakeDb([]);
  t.mock.method(pool, 'query', db.query);
  t.mock.method(pool, 'connect', async () => { throw new Error('no database work before the sign-in check'); });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('no outside call before the sign-in check'); });
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  for (const configured of [true, false]) {
    for (const k of ['EXTERNAL_API_KEY_FOR_CLAWDBOT', 'SCHEDULER_SECRET', 'MOBILE_BRIDGE_SECRET']) {
      if (configured) process.env[k] = 'the-real-key'; else delete process.env[k];
    }
    const open: string[] = [];
    for (const file of walk(API)) {
      const rel = path.relative(API, file);
      if (PUBLIC.has(rel) || PUBLIC_PREFIXES.some((p: string) => rel.startsWith(p))) continue;
      const loaded = await import(file);
      const handler = typeof loaded.default === 'function' ? loaded.default : loaded.default?.default;
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        for (const headers of [{}, bearer('nobody'), { 'x-api-key': 'wrong', 'x-internal-scheduler': '1' }]) {
          const res = fakeRes();
          await handler(fakeReq({ method, headers }), res).catch?.((e: Error) => { res.statusCode = `threw ${e.message}`; });
          // With no key set on the server a machine route may say so instead; it must do nothing else.
          const notSetUp = !configured && [500, 503].includes(res.statusCode) && /not (set|configured)|misconfigur|not set up/i.test(JSON.stringify(res.body));
          if (![401, 403, 405].includes(res.statusCode) && !notSetUp) open.push(`${rel} ${method} ${JSON.stringify(headers)} -> ${res.statusCode} ${JSON.stringify(res.body)}`);
        }
      }
    }
    assert.deepEqual(open, [], `keys configured: ${configured}`);
  }
});

test('the build check: a route names who may call it', () => {
  const { checkRoute } = require('../scripts/check-api-auth.js');
  const src = (last: string) => `import { withAuth, withServiceAuth } from '@lib/auth/withAuth';\nasync function handler() {}\n${last}`;
  assert.match(checkRoute('admin/new.ts', src('export default withAuth(handler);')), /every signed-in person/);
  assert.match(checkRoute('admin/new.ts', src('export default withAuth(handler, {});')), /every signed-in person/);
  assert.match(checkRoute('admin/new.ts', src('export default withAuth(handler, { roles: [] });')), /every signed-in person/);
  assert.match(checkRoute('admin/new.ts', src('export default handler; // withAuth')), /no sign-in/);
  assert.match(checkRoute('admin/new.ts', src("const h = 'x-api-key'; export default handler;")), /no sign-in/);
  for (const ok of ["withAuth(handler, { roles: ['admin'] })", 'withAuth(handler, { roles: OFFICE_ROLES })', "withAuth(handler, { self: 'userId' })", 'withServiceAuth(handler)']) {
    assert.equal(checkRoute('admin/new.ts', src(`export default ${ok};`)), null, ok);
  }
  assert.equal(checkRoute('profile/theme.ts', src('export default withAuth(handler);')), null);
});
