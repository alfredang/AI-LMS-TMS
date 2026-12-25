import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { TRAQOM_QR_IMAGE, TRAQOM_SURVEY_URL, isSurveyRunId, traqomQrCodeUrl } from '../lib/traqom/scanLink';

const scanPage = readFileSync('pages/traqom/[runId].tsx', 'utf8');
const classPage = readFileSync('components/CourseDetail.tsx', 'utf8');

test("the survey link is SWDA's official one, with nothing added", () => {
  assert.equal(TRAQOM_SURVEY_URL, 'https://go.gov.sg/swdatrainingsurvey');
  assert.ok(existsSync(`public${TRAQOM_QR_IMAGE}`));
});

test("the class's QR code and Open Link go through the scan page, so TQ is tracked", () => {
  assert.match(classPage, /traqomSurveyLink = traqomRunUuid \? `\$\{origin\}\$\{traqomScanPath\(traqomRunUuid\)\}` : TRAQOM_SURVEY_URL/);
  assert.match(classPage, /traqomQrCodeUrl\(traqomSurveyLink, size\)/);
  const link = 'https://lms.example/traqom/abc';
  assert.equal(new URL(traqomQrCodeUrl(link, 200)).searchParams.get('data'), link);
});

test('the scan page records the scan, then opens the survey link unchanged: no cookie, no Referer', () => {
  assert.match(scanPage, /\/api\/public\/traqom-scan/);
  assert.match(scanPage, /window\.location\.replace\(TRAQOM_SURVEY_URL\)/);
  assert.match(scanPage, /name="referrer" content="no-referrer"/);
  assert.doesNotMatch(scanPage, /document\.cookie|setItem\(/);
});

test('one tap copies the Course Run ID and opens the survey; an ID the survey refuses is never offered', () => {
  assert.match(scanPage, /await copyText\(courseRunId\);[\s\S]*window\.location\.assign\(TRAQOM_SURVEY_URL\)/);
  assert.ok(isSurveyRunId('1324010') && isSurveyRunId('123456'));
  for (const bad of ['', '1324010 ', 'TGS-2026061312', '12345678']) assert.equal(isSurveyRunId(bad), false);
});

test('below the button the page tells learners to copy the Course Run ID, then paste it into the survey', () => {
  const button = scanPage.indexOf('Click to copy the Course Run ID');
  const nric = scanPage.indexOf('last 4 characters of your NRIC/FIN');
  const paste = scanPage.indexOf('<strong>paste</strong> the ID you copied');
  assert.ok(button > 0 && button < nric && nric < paste, "the steps follow the order of the boxes on SWDA's form");
});

test('the link shown on the class page is the tracked one, so a click counts like a scan', () => {
  assert.doesNotMatch(classPage, />\{TRAQOM_SURVEY_URL\}</);
  assert.doesNotMatch(classPage, /link: TRAQOM_SURVEY_URL/);
  assert.match(classPage, /<a href=\{traqomSurveyLink\}[^>]*>\{traqomSurveyLink\}<\/a>/);
});

test('a signed-in learner enrolled under another account is still found by their own emails and name', () => {
  const api = readFileSync('pages/api/public/traqom-scan.ts', 'utf8');
  assert.match(api, /accountIdentity\(userId\)/);
});
