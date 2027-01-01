import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  githubRepo, httpsLink, installerFileName, readSoftwareDownloads, shownVersion, validateSoftwareDownloads, versionFromTag,
} from '../lib/course/softwareDownloadRule';
import { withLatestVersions } from '../lib/course/softwareVersions';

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

test('the version is optional, tidied and checked; a list saved before it existed still reads', () => {
  const version = (v: unknown) => { const r = validateSoftwareDownloads([{ ...app, version: v }]); return r.ok ? r.software[0].version : null; };
  assert.equal(version(undefined), '');
  assert.equal(version(' 1.4.1 '), '1.4.1');
  assert.equal(version('v1.4.1'), '1.4.1');
  assert.equal(version('Version 1.4.1'), '1.4.1');
  assert.equal(version('2026.1 beta'), '2026.1 beta');
  assert.equal(version('<b>1</b>'), null);
  assert.equal(version('1'.repeat(41)), null);
  assert.equal(readSoftwareDownloads([app])[0].version, '');
});

test('only a GitHub repo address is looked up, and a tag is read as its version', () => {
  assert.deepEqual(githubRepo('https://github.com/acme/App.git'), { owner: 'acme', repo: 'App' });
  assert.deepEqual(githubRepo('https://github.com/acme/app/releases/latest'), { owner: 'acme', repo: 'app' });
  for (const no of ['', 'https://github.com/acme', 'https://example.com/acme/app', 'https://github.com.evil.sg/a/b', 'https://github.com/acme/app/issues', 'https://github.com/acme/%2e%2e%2fx']) {
    assert.equal(githubRepo(no), null, no);
  }
  const tags = { 'v1.4.1': '1.4.1', '1.4.1': '1.4.1', 'app-v1.4.1': '1.4.1', 'v2.0.0-beta.1': '2.0.0-beta.1', v3: '3', latest: '', 'nightly-build': '' };
  for (const [tag, want] of Object.entries(tags)) assert.equal(versionFromTag(tag), want, tag);
  assert.equal(versionFromTag(undefined), '');
});

test('the latest GitHub release is shown, asked once an hour, and never saved', async (t) => {
  const item = { name: 'App', website: 'https://github.com/acme/app', version: '1.0.0', installers: [] };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/acme/app/releases/latest');
    return new Response(JSON.stringify({ tag_name: 'v1.4.1' }));
  });
  const [seen] = await withLatestVersions([item]);
  await withLatestVersions([item, { ...item, website: 'https://example.com/' }]);
  assert.equal(calls, 1);
  assert.equal(shownVersion(seen), '1.4.1');
  assert.equal(seen.version, '1.0.0');
  // The editor sends back what it loaded: the looked-up version is dropped and the typed one is kept.
  const saved = validateSoftwareDownloads([seen]);
  assert.ok(saved.ok);
  assert.deepEqual(saved.software, [item]);
});

test('GitHub not reachable, limited or without a release: the typed version is shown', async (t) => {
  t.mock.method(console, 'warn', () => undefined);
  const answers: Record<string, () => Response> = {
    down: () => { throw new Error('timeout'); },
    limited: () => new Response('{}', { status: 403 }),
    none: () => new Response('{}', { status: 404 }),
  };
  t.mock.method(globalThis, 'fetch', async (url: string) => answers[url.split('/')[5]]());
  for (const repo of Object.keys(answers)) {
    const [seen] = await withLatestVersions([{ name: 'App', website: `https://github.com/acme/${repo}`, version: '1.0.0', installers: [] }]);
    assert.equal(shownVersion(seen), '1.0.0', repo);
  }
});

test('the class page shows it after WhatsApp Group and before Courseware, for every role', () => {
  const page = readFileSync('components/CourseDetail.tsx', 'utf8');
  const at = page.indexOf('<div id={toId("Software Download")}>');
  assert.ok(at > page.lastIndexOf('toId("WhatsApp Group")'));
  assert.ok(at < page.indexOf('<div id={toId("Courseware Link")}>'));
});
