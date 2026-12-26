import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfTypedSecretError, SECRET_MASK, maskCompanySecrets, restoreCompanySecrets } from '../lib/security/companySecrets';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

const profile = () => ({
  companyName: 'Example Pte Ltd', ssgEncryptionKey: 'enc-1', ssgApp4ClientId: 'client-4', ssgApp4ClientSecret: '',
  integrations: { googleClientId: 'gid', googleClientSecret: 'gsecret', googleRefreshToken: 'rtoken', smtpHost: 'mail', smtpPassword: 'pw' },
  apiKeys: { OPENAI_API_KEY: 'sk-1', gemini_api_key: 'g-1', DEFAULT_AI_PROVIDER: 'OPENAI_API_KEY', QUICKBOOKS_DEFAULT_APP: 'app1', QUICKBOOKS_APP1_CLIENT_ID: 'qid', QUICKBOOKS_APP1_REFRESH_TOKEN: 'qr-1', MS_PASSWORD: 'mp', EXTERNAL_API_KEY_FOR_CLAWDBOT: 'x' },
});
const stored = () => ({
  company: { ssg_encryption_key: 'enc-1', google_client_secret: 'gsecret', google_refresh_token: 'rtoken', smtp_password: 'pw' },
  apiKeys: { ...profile().apiKeys, QUICKBOOKS_APP1_REFRESH_TOKEN: 'qr-2' },
});

test('no stored key reaches the browser; plain settings do', () => {
  const page = maskCompanySecrets(profile());
  const text = JSON.stringify(page);
  for (const secret of ['enc-1', 'gsecret', 'rtoken', '"pw"', 'sk-1', 'g-1', 'qr-1', '"mp"', '"x"']) assert.ok(!text.includes(secret), secret);
  assert.equal(page.ssgApp4ClientSecret, '');                         // not set stays "Not Set"
  assert.equal(page.integrations.googleClientId, 'gid');
  assert.equal(page.apiKeys.DEFAULT_AI_PROVIDER, 'OPENAI_API_KEY');
  assert.equal(page.apiKeys.QUICKBOOKS_DEFAULT_APP, 'app1');
});

test('saving the page unchanged keeps every key, also one renewed since the page was opened', () => {
  const form = maskCompanySecrets(profile());
  restoreCompanySecrets(form, stored());
  assert.deepEqual(form, { ...profile(), apiKeys: { ...profile().apiKeys, QUICKBOOKS_APP1_REFRESH_TOKEN: 'qr-2' } });
});

test('a typed key replaces the stored one, an emptied field clears it, a half-typed one is refused', () => {
  const form = maskCompanySecrets(profile());
  form.integrations.smtpPassword = 'new-pw';
  form.integrations.googleRefreshToken = '';
  restoreCompanySecrets(form, stored());
  assert.equal(form.integrations.smtpPassword, 'new-pw');
  assert.equal(form.integrations.googleRefreshToken, '');
  form.apiKeys.OPENAI_API_KEY = `${SECRET_MASK}abc`;
  assert.throws(() => restoreCompanySecrets(form, stored()), HalfTypedSecretError);
});

test('every settings route masks on the way out, restores on the way in, and logs no form', () => {
  assert.match(read('pages/api/profile-new.ts'), /maskCompanySecrets\(company\)/);
  assert.match(read('pages/api/training-provider/profile.ts'), /maskCompanySecrets\(/);
  for (const p of ['pages/api/training-provider/update.ts', 'pages/api/training-provider-update.ts']) {
    assert.match(read(p), /restoreCompanySecrets\(profileData/);
    assert.doesNotMatch(read(p), /console\.\w+\([^\n]*(JSON\.stringify\(profileData|, profileData\))/);
  }
});

test('the stored mail password is only sent to the stored server and user', () => {
  const text = read('pages/api/integrations/smtp/test.ts');
  assert.match(text, /saved\.host !== String\(config\.host[\s\S]{0,80}saved\.user !== String\(config\.user[\s\S]{0,120}status\(400\)/);
});
