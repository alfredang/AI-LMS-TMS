import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'dns';
import http from 'http';
import { EventEmitter } from 'events';
import { checkedImageUrl, fetchPublicImage, ImageLinkError, isPublicAddress, publicLookup } from '../lib/security/publicImageFetch';
import { driveQueryText } from '../lib/google-drive/driveQuery';

test('addresses inside the server, its network or reserved ranges are not public', () => {
  for (const a of ['127.0.0.1', '10.0.1.5', '172.17.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'localhost', '']) assert.equal(isPublicAddress(a), false, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '142.250.4.100', '2404:6800:4003::1']) assert.equal(isPublicAddress(a), true, a);
});

test('links: plain web addresses only, however the address is written', () => {
  for (const u of ['http://127.0.0.1/a.png', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://169.254.169.254/latest',
    'https://example.com:5432/', 'http://user:pw@example.com/a.png', 'file:///etc/passwd', 'ftp://example.com/a.png', 'not a link']) {
    assert.throws(() => checkedImageUrl(u), ImageLinkError, u);
  }
  assert.equal(checkedImageUrl('https://drive.google.com/thumbnail?id=abc&sz=w1000').hostname, 'drive.google.com');
  assert.throws(() => checkedImageUrl('//127.0.0.1/x', 'https://example.com/'), ImageLinkError);
});

test('the address a name resolves to is checked at connection time', async (t) => {
  let answer = [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }];
  t.mock.method(dns, 'lookup', ((_h: string, _o: any, cb: any) => cb(null, answer)) as any);
  const look = (options: any) => new Promise<any[]>((resolve) => publicLookup('img.example', options, ((...a: any[]) => resolve(a)) as any));
  assert.ok((await look({}))[0] instanceof ImageLinkError);
  answer = [{ address: '93.184.216.34', family: 4 }];
  assert.deepEqual(await look({}), [null, '93.184.216.34', 4]);
  assert.deepEqual(await look({ all: true }), [null, answer]);
});

test('photos only, redirects checked, size limited', async (t) => {
  const pages: Record<string, { status?: number; headers: any; body?: Buffer[] }> = {
    '/ok': { headers: { 'content-type': 'image/png; charset=x' }, body: [Buffer.from('png')] },
    '/moved': { status: 302, headers: { location: '/ok' } },
    '/inside': { status: 302, headers: { location: 'http://127.0.0.1/ok' } },
    '/loop': { status: 302, headers: { location: '/loop' } },
    '/svg': { headers: { 'content-type': 'image/svg+xml' } },
    '/html': { headers: { 'content-type': 'text/html' } },
    '/big': { headers: { 'content-type': 'image/png' }, body: [Buffer.alloc(11 * 1024 * 1024)] },
    '/none': { status: 404, headers: {} },
  };
  const opened: string[] = [];
  t.mock.method(http, 'get', ((url: URL, _o: any, cb: any) => {
    opened.push(url.href);
    const page = pages[url.pathname];
    const res: any = new EventEmitter();
    Object.assign(res, { statusCode: page.status || 200, headers: page.headers, destroy: () => undefined });
    setImmediate(() => { cb(res); (page.body || []).forEach((b) => res.emit('data', b)); res.emit('end'); });
    return new EventEmitter();
  }) as any);
  for (const p of ['/ok', '/moved']) assert.deepEqual((await fetchPublicImage(`http://img.example${p}`)).buffer, Buffer.from('png'));
  for (const p of ['/inside', '/loop', '/svg', '/html', '/big', '/none']) await assert.rejects(fetchPublicImage(`http://img.example${p}`), ImageLinkError, p);
  assert.ok(!opened.some((u) => u.includes('127.0.0.1')));
});

test('text in a Google Drive search stays text', () => {
  assert.equal(driveQueryText("O'Neil \\' or name contains 'x"), "O\\'Neil \\\\\\' or name contains \\'x");
});
