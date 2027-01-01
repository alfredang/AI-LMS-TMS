import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Every sign-in by email code finds the account by any of its emails, the main one first
// (2027-01-01: the Android app read only two of them and said a code was sent when none was).
test('web, iPhone and Android find an account by its additional emails too', () => {
  for (const file of ['pages/api/auth/login.ts', 'pages/api/mobile/auth.ts', 'lib/android/auth.ts']) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /unnest\(coalesce\((u\.)?additional_emails/i, file);
    assert.match(source, /ORDER BY \(lower\((u\.)?email\) = ?(LOWER\()?\$1|ORDER BY \(lower\((u\.)?email\)=\$1/i, file);
  }
});

test('the iPhone sign-in counts attempts per phone network, not per proxy', () => {
  const source = readFileSync('pages/api/mobile/auth.ts', 'utf8');
  assert.match(source, /clientAddress\(req\.headers/);
  assert.doesNotMatch(source, /=\s*req\.socket\.remoteAddress/);
});
