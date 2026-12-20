import assert from 'node:assert/strict';
import test from 'node:test';
import { assessmentWordDownloadUrl } from '../lib/assessment/assessmentWordDownloadRule';

const ID = '1AbC_dEf-GhIjKlMnOpQrStUvWxYz012345';

test('a Drive file link downloads the file itself', () => {
  const want = `https://drive.google.com/uc?export=download&id=${ID}`;
  assert.equal(assessmentWordDownloadUrl(`https://drive.google.com/file/d/${ID}/view`), want);
  assert.equal(assessmentWordDownloadUrl(`https://drive.google.com/file/d/${ID}/view?usp=sharing`), want);
  assert.equal(assessmentWordDownloadUrl(`https://drive.google.com/file/u/1/d/${ID}/edit`), want);
  assert.equal(assessmentWordDownloadUrl(`https://drive.google.com/open?id=${ID}`), want);
  assert.equal(assessmentWordDownloadUrl(`  https://drive.google.com/uc?id=${ID}&export=view `), want);
});

test('a Google Doc link is exported as Word', () => {
  const want = `https://docs.google.com/document/d/${ID}/export?format=docx`;
  assert.equal(assessmentWordDownloadUrl(`https://docs.google.com/document/d/${ID}/edit`), want);
  assert.equal(assessmentWordDownloadUrl(`https://docs.google.com/document/d/${ID}/edit#heading=h.gjdgxs`), want);
  assert.equal(assessmentWordDownloadUrl(`https://docs.google.com/document/u/0/d/${ID}/copy`), want);
});

test('any other link has no Word download', () => {
  for (const link of [
    '', null, undefined, 'not a link',
    'https://forms.gle/abc123',
    `https://docs.google.com/forms/d/${ID}/viewform`,
    `https://docs.google.com/spreadsheets/d/${ID}/edit`,
    `https://drive.google.com/drive/folders/${ID}`,
    'https://drive.google.com/open?id=',
    `https://evil.example.com/file/d/${ID}/view`,
    `javascript:alert('${ID}')`,
  ]) {
    assert.equal(assessmentWordDownloadUrl(link as any), null, String(link));
  }
});
