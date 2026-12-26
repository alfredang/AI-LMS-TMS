import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import pool from '../lib/db';
import deleteFile from '../pages/api/upload/delete-file';
import serveUpload from '../pages/api/uploads/[...path]';
import downloadFile from '../pages/api/files/download';
import downloadPath from '../pages/api/download/[...path]';
import {
  COURSE_UPLOAD_FOLDERS, PROFILE_UPLOAD_FOLDERS, companyUploadPath, driveAreaIn, removableUploadPath, uploadSegments,
} from '../lib/uploads/uploadPathRule';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

const ROOT = '/srv/app';
const ME = '11111111-1111-4111-8111-111111111111';

test('a removable link resolves inside its own uploads folder only', () => {
  assert.equal(removableUploadPath('/uploads/trainers/cv/1_a.pdf', PROFILE_UPLOAD_FOLDERS, ROOT), '/srv/app/public/uploads/trainers/cv/1_a.pdf');
  assert.equal(removableUploadPath('https://tms.example.com/uploads/learner/profilePicture/1.png?x=1', PROFILE_UPLOAD_FOLDERS, ROOT),
    '/srv/app/public/uploads/learner/profilePicture/1.png');
  for (const bad of [
    '/../package.json', '../../.env', '/uploads/../../server.js', '/uploads/trainers/../../../package.json',
    '/uploads/trainers/%2e%2e/%2e%2e/index.html', '/uploads/trainers/..%2f..%2fx.png', '/uploads/trainers\\..\\x.png',
    '/index.html', '/uploads/x.png', '/uploads', '', null, undefined, 5, {},
    '/uploads/slides/deck.png', '/uploads/submissions/1_a.png', '/uploads/training_provider/company_logo/logo.png',
  ]) assert.equal(removableUploadPath(bad, PROFILE_UPLOAD_FOLDERS, ROOT), null, String(bad));
  assert.equal(removableUploadPath('/uploads/slides/1-deck.png', COURSE_UPLOAD_FOLDERS, ROOT), '/srv/app/public/uploads/slides/1-deck.png');
  assert.equal(removableUploadPath('/uploads/training_provider/service_account/key.json', null, ROOT), null, 'server keys, whoever asks');
  assert.equal(uploadSegments('/uploads/trainers/cv/%00a.pdf'), null);
});

test('company files are replaced inside the company folder only; Drive documents only in the named areas', () => {
  assert.equal(companyUploadPath('/uploads/training_provider/private_key/1.pem', ROOT), '/srv/app/public/uploads/training_provider/private_key/1.pem');
  for (const bad of ['/uploads/training_provider/../../x', '/uploads/slides/a/b.pdf', '{"type":"service_account"}', null]) {
    assert.equal(companyUploadPath(bad, ROOT), null, String(bad));
  }
  assert.equal(driveAreaIn('Trainers/CV', PROFILE_UPLOAD_FOLDERS), true);
  assert.equal(driveAreaIn('Course Materials/Slides', PROFILE_UPLOAD_FOLDERS), false);
  assert.equal(driveAreaIn(null, PROFILE_UPLOAD_FOLDERS), false);
  assert.equal(driveAreaIn('Submissions', null), true);
});

test('delete-file: own profile file yes; course file, key or somebody else\'s photo no', async (t) => {
  const dir = path.join(process.cwd(), 'public', 'uploads', 'learner', 'profilePicture');
  const made = fs.mkdirSync(dir, { recursive: true });
  const mine = path.join(dir, 'zz_test_mine.png');
  const theirs = path.join(dir, 'zz_test_theirs.png');
  fs.writeFileSync(mine, 'x'); fs.writeFileSync(theirs, 'x');
  t.after(() => {
    for (const f of [mine, theirs]) fs.rmSync(f, { force: true });
    if (made) fs.rmSync(made, { recursive: true, force: true });
  });
  const db = fakeDb([{ id: ME, roles: ['Learner'] }], (sql, v) => /AS used/.test(sql) ? [{ used: String(v[0]).includes('theirs') }] : undefined);
  t.mock.method(pool, 'query', db.query);
  const del = async (fileUrl: string) => {
    const res = fakeRes();
    await deleteFile(fakeReq({ method: 'DELETE', headers: bearer(ME), query: { fileUrl } }), res);
    return res.statusCode;
  };
  assert.equal(await del('/uploads/learner/profilePicture/zz_test_theirs.png'), 403);
  assert.equal(await del('/uploads/slides/deck.pdf'), 403);
  assert.equal(await del('/uploads/training_provider/service_account/key.json'), 403);
  assert.equal(await del('/uploads/learner/../../../package.json'), 403);
  assert.ok(fs.existsSync(theirs));
  assert.equal(await del('/uploads/learner/profilePicture/zz_test_mine.png'), 200);
  assert.ok(!fs.existsSync(mine));
});

test('no route serves the key and certificate folders, however the path is written', async (t) => {
  for (const m of ['log', 'error'] as const) t.mock.method(console, m, () => undefined);
  const folders = ['service_account', 'private_key', 'self_signing_cert', 'ssg_app1_private_key', 'ssg_app3_private_key', 'anything_new'];
  for (const folder of folders) for (const file of ['1_key.json', '1_key.pem', 'renamed.png', 'renamed.pdf', 'renamed.txt']) {
    for (const top of ['training_provider', 'Training_Provider', 'TRAINING_PROVIDER']) {
      const a = fakeRes();
      await serveUpload(fakeReq({ query: { path: [top, folder, file] } }), a);
      assert.equal(a.statusCode, 404, `uploads ${top}/${folder}/${file}`);
      const b = fakeRes();
      await downloadFile(fakeReq({ query: { filePath: `/uploads/${top}/${folder}/${file}` } }), b);
      assert.equal(b.statusCode, 404, `files/download ${folder}`);
      const c = fakeRes();
      await downloadPath(fakeReq({ query: { path: ['uploads', top, folder, file] } }), c);
      assert.equal(c.statusCode, 404, `download ${folder}`);
    }
  }
  for (const p of [['x', '..', 'training_provider', 'service_account', 'k.txt'], ['images', '../training_provider/private_key/k.txt']]) {
    const res = fakeRes();
    await serveUpload(fakeReq({ query: { path: p } }), res);
    assert.ok([403, 404].includes(res.statusCode), p.join('/'));
  }
});
