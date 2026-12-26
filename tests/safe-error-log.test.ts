import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installSafeErrorLog } from '../lib/security/safeErrorLog';

const capture = () => {
  const lines: string[] = [];
  const push = (...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : inspect(x))).join(' ')); };
  const target = { error: push, warn: push, log: push };
  installSafeErrorLog(target);
  return { target, lines };
};

test('a failed request is logged with its reason, never with its token', () => {
  const { target, lines } = capture();
  const error = Object.assign(new Error('invalid_grant'), {
    code: '400', config: { data: new URLSearchParams({ refresh_token: 'S3CRET' }), headers: { Authorization: 'Bearer S3CRET' } },
    response: { status: 400, data: { error: 'invalid_grant' }, config: { data: 'S3CRET' } },
  });
  target.error('Google failed:', error);
  assert.doesNotMatch(lines[0], /S3CRET/);
  assert.match(lines[0], /Google failed: Error: invalid_grant[\s\S]*status: 400[\s\S]*"error":"invalid_grant"/);
});

test('everything else is logged as it was', () => {
  const { target, lines } = capture();
  const plain = new Error('plain');
  target.warn('a', 1, { config: { b: 2 } }, null, plain);
  assert.equal(lines[0], ['a', '1', inspect({ config: { b: 2 } }), 'null', inspect(plain)].join(' '));
});

test('it is installed first at server start', () => {
  const text = readFileSync(join(__dirname, '..', 'instrumentation.ts'), 'utf8');
  assert.ok(text.indexOf('installSafeErrorLog()') > 0 && text.indexOf('installSafeErrorLog()') < text.indexOf('initScheduler'));
});
