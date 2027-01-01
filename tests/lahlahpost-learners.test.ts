import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LAHLAH_POST_DEFAULT_URL, LAHLAH_POST_LEARNERS_SQL, inBatches, isEmail, lahlahPostBaseUrl, readBatchAnswer, usesLahLahPost,
} from '../lib/lahlahPost/lahlahPostRule';
import { maskCompanySecrets, SECRET_MASK } from '../lib/security/companySecrets';

const src = (file: string) => readFileSync(file, 'utf8');
const item = (website: string) => ({ name: 'App', website, version: '', installers: [] });
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ email: `l${i}@example.com`, name: `Learner ${i}` }));

test('only a course whose software is on the LahLah Post site uses it', () => {
  assert.ok(usesLahLahPost([item('https://example.com/'), item('https://lahlahpost.tertiaryinfotech.com/pricing')]));
  for (const other of ['', 'https://example.com/?u=lahlahpost.tertiaryinfotech.com', 'https://lahlahpost.tertiaryinfotech.com.evil.sg/', 'https://github.com/a/lahlahpost']) {
    assert.equal(usesLahLahPost([item(other)]), false, other);
  }
  assert.equal(usesLahLahPost([]), false);
});

test('the key and the learners go over https only', () => {
  assert.equal(lahlahPostBaseUrl(''), LAHLAH_POST_DEFAULT_URL);
  assert.equal(lahlahPostBaseUrl('https://post.example.com/'), 'https://post.example.com');
  for (const bad of ['http://post.example.com', 'post.example.com', 'https://a:b@post.example.com', 'https://post.example.com/?x=1']) {
    assert.equal(lahlahPostBaseUrl(bad), null, bad);
  }
  assert.match(src('lib/lahlahPost/lahlahPostApi.ts'), /redirect: 'error'/);
});

test('learners: current and upcoming classes, active enrolments, each address once', () => {
  assert.match(LAHLAH_POST_LEARNERS_SQL, /COALESCE\(cr\.end_date, cr\.start_date\) >= \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date/);
  assert.match(LAHLAH_POST_LEARNERS_SQL, /NOT IN \('cancelled', 'withdrawn', 'rejected', 'admin removed'\)/);
  assert.match(LAHLAH_POST_LEARNERS_SQL, /cr\.class_status IS DISTINCT FROM 'Cancelled'/);
  assert.match(LAHLAH_POST_LEARNERS_SQL, /NOT EXISTS \(SELECT 1 FROM lahlahpost_registration/);
  assert.ok(isEmail('a@b.sg') && !isEmail('a@b') && !isEmail('a b@c.sg'));
});

test('at most 200 learners a call', () => {
  assert.deepEqual(inBatches(people(401)).map((b) => b.length), [200, 200, 1]);
  assert.deepEqual(inBatches([]), []);
});

test('a refused address is never taken as registered, and an unclear answer registers nobody', () => {
  const three = people(3);
  assert.deepEqual(readBatchAnswer({ success: true, created: 2, existing: 1, invalid: [] }, three), { created: 2, existing: 1, invalid: [] });
  assert.deepEqual(readBatchAnswer({ success: true, created: 1, existing: 1, invalid: ['L2@example.com'] }, three), { created: 1, existing: 1, invalid: ['l2@example.com'] });
  assert.throws(() => readBatchAnswer({ success: true, created: 2, existing: 0, invalid: 1 }, three), /which addresses/);
  assert.throws(() => readBatchAnswer({ success: true, created: 2, existing: 0, invalid: ['x@example.com'] }, three), /which addresses/);
  assert.throws(() => readBatchAnswer({ success: false, error: 'No such key' }, three), /No such key/);
  assert.throws(() => readBatchAnswer('<html>', three), /unexpected answer/);
});

test('the key never reaches the browser, and a tab opened before the panel existed keeps it', () => {
  assert.equal(maskCompanySecrets({ integrations: { lahlahPostApiKey: 'up_example' } }).integrations.lahlahPostApiKey, SECRET_MASK);
  assert.match(src('pages/api/training-provider/update.ts'), /lahlahPostApiKey !== undefined \|\| profileData\.integrations\?\.lahlahPostApiUrl !== undefined/);
  // Testing a new address never sends the stored key there.
  assert.match(src('pages/api/integrations/lahlahpost/test.ts'), /baseUrl !== saved\.baseUrl/);
});

test('the job is in the scheduler, sends no email, and can be stopped between two calls', () => {
  const scheduler = src('lib/scheduler/scheduler.ts');
  assert.match(scheduler, /id: 'register_lahlahpost_learners'/);
  assert.match(scheduler, /directHandlers\.set\('register_lahlahpost_learners'/);
  const job = src('lib/lahlahPost/registerLearners.ts');
  assert.match(job, /await runStopRequested\(\)/);
  assert.doesNotMatch(job, /sendMail|sendEmail|lib\/email|smtp/i);
});

test('a learner is told about their own account only', () => {
  const api = src('pages/api/courses/software-downloads.ts');
  assert.match(api, /hasLahLahPostAccount\(user\.id\)/);
  assert.equal(api.match(/hasLahLahPostAccount\(/g)?.length, 1);
  assert.match(src('lib/lahlahPost/registerLearners.ts'), /WHERE au\.id::text = \$1 AND r\.status = 'registered'/);
});
