import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import pool from '../lib/db';
import addUser from '../pages/api/training-provider/add-user';
import assignAll from '../pages/api/admin/assign-all-roles';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

/** New accounts never get a password that is written in the code, and no password is kept as readable text. */
const ROOT = path.join(__dirname, '..');
const files = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);

test('a user added in User Management gets the company default password, or a random one', async (t) => {
  for (const company of ['Company-default-1', null]) {
    const db = fakeDb([{ id: 'admin1', roles: ['Admin'] }], (sql) =>
      /default_password FROM training_provider/.test(sql) ? [{ default_password: company }] : /INSERT INTO app_user/.test(sql) ? [{ id: 'new' }] : []);
    t.mock.method(pool, 'query', db.query);
    t.mock.method(pool, 'connect', async () => ({ query: db.query, release: () => undefined }));
    const res = fakeRes();
    await addUser(fakeReq({ method: 'POST', headers: bearer('admin1'), body: { email: 'n@example.com', full_name: 'New', roles: ['Learner'], password: 'default' } }), res);
    assert.equal(res.statusCode, 201);
    const { values: v } = db.log.find((q: any) => /INSERT INTO app_user/.test(q.sql)) as any;
    assert.equal(v[2], null);
    assert.equal(await bcrypt.compare('default', v[3]), false);
    if (company) assert.equal(await bcrypt.compare(company, v[3]), true);
    t.mock.restoreAll();
  }
});

test('only an administrator may give an account every role', async (t) => {
  t.mock.method(pool, 'query', fakeDb([{ id: 'dev1', roles: ['Developer'] }]).query);
  const res = fakeRes();
  await assignAll(fakeReq({ method: 'POST', headers: bearer('dev1'), body: { email: 'x@example.com' } }), res);
  assert.equal(res.statusCode, 403);
});

test('no password literal is hashed for a new account', () => {
  for (const file of [...files('pages/api'), ...files('lib'), ...files('components')]) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /bcrypt\.hash(Sync)?\(\s*['"`]/, `${file} hashes a literal`);
    assert.doesNotMatch(src, /(password|passwd)\w*\s*(\|\||\?\?|=|:)\s*['"`](changeme|password\d*|default\d+|123456\w*)['"`]/i, `${file} has a guessable password`);
  }
});
