import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

const config = require('../next.config.js');

test('every answer carries the protective headers', async () => {
  assert.equal(config.poweredByHeader, false);
  const [all] = await config.headers();
  assert.equal(all.source, '/:path*');
  const h = Object.fromEntries(all.headers.map((x: any) => [x.key, x.value]));
  assert.match(h['Strict-Transport-Security'], /max-age=31536000/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['X-Frame-Options'], 'SAMEORIGIN');
  assert.equal(h['Content-Security-Policy'], "frame-ancestors 'self'");
  // YouTube refuses to play an embedded video without a referrer.
  assert.equal(h['Referrer-Policy'], 'strict-origin-when-cross-origin');
});

test('the TRAQOM page still sends no referrer to the survey', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '../pages/traqom/[runId].tsx'), 'utf8'), /<meta name="referrer" content="no-referrer"/);
});
