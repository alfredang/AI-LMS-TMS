import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { httpsLink, installerFileName, readSoftwareDownloads, validateSoftwareDownloads } from '../lib/course/softwareDownloadRule';

const base = 'https://example.com/releases/latest/download/';
const app = {
  name: ' Video  App ',
  website: 'https://example.com/app',
  installers: [
    { platform: 'Mac, M1 or newer', url: `${base}App_aarch64.dmg`, note: 'Open it' },
    { platform: 'Windows 10 or 11', url: `${base}App_x64-setup.exe`, note: '' },
  ],
};

test('a software list is kept as typed, tidied, with empty rows dropped', () => {
  const r = validateSoftwareDownloads([{ ...app, installers: [...app.installers, { platform: '', url: '', note: '' }] }]);
  assert.ok(r.ok);
  assert.equal(r.software[0].name, 'Video App');
  assert.equal(r.software[0].installers.length, 2);
  assert.deepEqual(validateSoftwareDownloads([]), { ok: true, software: [] });
});

test('only https links reach a learner', () => {
  for (const bad of ['javascript:alert(1)', 'http://example.com/a.dmg', 'https://user:pw@example.com/a', 'example.com', '', null]) {
    assert.equal(httpsLink(bad), null, String(bad));
  }
  assert.equal(validateSoftwareDownloads([{ ...app, website: 'javascript:alert(1)' }]).ok, false);
  assert.equal(validateSoftwareDownloads([{ ...app, installers: [{ platform: 'Mac', url: 'http://x.sg/a', note: '' }] }]).ok, false);
});

test('half-filled software is refused; a stored value that is not a list shows as none', () => {
  assert.equal(validateSoftwareDownloads([{ ...app, name: ' ' }]).ok, false);
  assert.equal(validateSoftwareDownloads([{ name: 'App', website: '', installers: [] }]).ok, false);
  assert.equal(validateSoftwareDownloads([{ ...app, installers: [{ platform: '', url: `${base}a.dmg`, note: '' }] }]).ok, false);
  assert.equal(validateSoftwareDownloads([null]).ok, false);
  assert.equal(validateSoftwareDownloads(undefined).ok, false);
  assert.deepEqual(readSoftwareDownloads(null), []);
  assert.deepEqual(readSoftwareDownloads({ a: 1 }), []);
});

test('the file name comes from the link', () => {
  assert.equal(installerFileName(`${base}App_x64.dmg`), 'App_x64.dmg');
  assert.equal(installerFileName('https://www.example.com/download'), 'example.com');
});

test('the class page shows it after WhatsApp Group and before Courseware, for every role', () => {
  const page = readFileSync('components/CourseDetail.tsx', 'utf8');
  const at = page.indexOf('<div id={toId("Software Download")}>');
  assert.ok(at > page.lastIndexOf('toId("WhatsApp Group")'));
  assert.ok(at < page.indexOf('<div id={toId("Courseware Link")}>'));
});
