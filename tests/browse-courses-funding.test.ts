import assert from 'node:assert/strict';
import test from 'node:test';
import { msfApplyUrl, msfCourseUrl, parseMsfCoursePage, providerCoursePage } from '../lib/ssg/myskillsfutureListingParse';
import { fundingBadges, fundingValidityState } from '../lib/learner/fundingBadges';

// Trimmed copy of a real MySkillsFuture page: data inside a
// self.__next_f.push string, quotes escaped as \".
const esc = (json: string) => `<script>self.__next_f.push([1,"${json.replace(/"/g, '\\"')}"])</script>`;

const own = (code: string) => esc(
  `{"courseKeywordTags":["PSEA","Workfare_Absentee Payroll","Free AI Sub"],"courseReferenceNumber":"${code}",` +
  `"courseRuns":[{"courseRunStatus":"COURSE_CAN_BE_APPLIED","vacancyLabelKey":"A","isDirectApply":true,` +
  `"applyButtonLink":"/apply/${code}?courseRunId=1361017","courseApplicationUrl":"https://www.tertiarycourses.com.sg/wsq-lean.html","courseRunId":"1361017"},` +
  `{"courseRunStatus":"COURSE_FULL","vacancyLabelKey":"F","isDirectApply":false,"courseApplicationUrl":"https://www.tertiarycourses.com.sg/wsq-lean.html","courseRunId":"1361018"}],` +
  `"courseSupport":[{"courseReferenceNumber":null,"courseTaggingCode":"1","courseTaggingDescription":"SFC","category":"B"},` +
  `{"courseReferenceNumber":null,"courseTaggingCode":"106","courseTaggingDescription":"SFEC","category":"B"},` +
  `{"courseReferenceNumber":null,"courseTaggingCode":"103","courseTaggingDescription":"MCES","category":"B"},` +
  `{"courseReferenceNumber":null,"courseTaggingCode":"101","courseTaggingDescription":"WSS","category":"B"},` +
  `{"courseReferenceNumber":null,"courseTaggingCode":"101","courseTaggingDescription":"WSS","category":"B"}],"courseTitle":"Lean"}`,
);
// Other courses by the same provider carry their own tags and must be ignored.
const others = esc(
  `{"coursesBySameProvider":{"matches":270,"courses":[{"courseRefNo":"TGS-1","courseTagging":["1","AI Fluent","Free AI Sub"],` +
  `"courseSupport":[{"courseTaggingDescription":"IBF STS"}],"courseRunStatus":"COURSE_CAN_BE_APPLIED","courseRunId":"999"}]}}`,
);

test('parses the course\'s own funding tags, keyword tags and applicable runs', () => {
  const page = parseMsfCoursePage(own('TGS-2025053210') + others, 'TGS-2025053210');
  assert.equal(page.found, true);
  assert.deepEqual(page.supportTags, ['SFC', 'SFEC', 'MCES', 'WSS']);
  assert.deepEqual(page.keywordTags, ['PSEA', 'Workfare_Absentee Payroll', 'Free AI Sub']);
  assert.deepEqual(page.applicableRunIds, ['1361017']);
  assert.deepEqual(page.applicationUrls, ['https://www.tertiarycourses.com.sg/wsq-lean.html']);
});

test('a page without this course is not found', () => {
  const page = parseMsfCoursePage(own('TGS-2025053210'), 'TGS-2099999999');
  assert.equal(page.found, false);
  assert.deepEqual(page.supportTags, []);
  assert.equal(parseMsfCoursePage('<html>Course not found</html>', 'TGS-1').found, false);
});

test('MySkillsFuture links', () => {
  assert.equal(msfCourseUrl('TGS-2025053210'), 'https://courses.myskillsfuture.gov.sg/courses/TGS-2025053210');
  assert.equal(msfApplyUrl('TGS-2025053210', '1361017'), 'https://courses.myskillsfuture.gov.sg/apply/TGS-2025053210?courseRunId=1361017');
});

test('provider course page skips the home page and other sites', () => {
  assert.equal(providerCoursePage(['https://www.tertiarycourses.com.sg/']), null);
  assert.equal(providerCoursePage(['https://www.eversafe.com.sg']), null);
  assert.equal(
    providerCoursePage(['https://www.tertiarycourses.com.sg/', 'https://www.tertiarycourses.com.sg/wsq-lean.html']),
    'https://www.tertiarycourses.com.sg/wsq-lean.html',
  );
});

test('badges come from the MySkillsFuture listing, UTAP from the course flag', () => {
  const keys = fundingBadges({
    supportTags: ['SFC', 'ETSS', 'WSQ', 'MCES', 'Absentee Payroll', 'Course Fee Grant', 'SFEC', 'LTVP+'],
    keywordTags: ['PSEA', 'Free AI Sub'],
    isUtapEligible: true,
    isSkillsFutureEligible: false,
  }).map((b) => b.key);
  assert.deepEqual(keys, ['SFC', 'SFEC', 'PSEA', 'UTAP', 'MCES', 'CFG', 'ETSS', 'AP', 'FREE_AI']);
});

test('IBF course badges', () => {
  const keys = fundingBadges({ supportTags: ['IBF STS', 'SFC', 'IBF STS Course fee grant'], keywordTags: ['Finance'] }).map((b) => b.key);
  assert.deepEqual(keys, ['SFC', 'IBF']);
});

test('without a listing the course funding flags are used; a listing overrides them', () => {
  const flags = { isSkillsFutureEligible: true, isPseaEligible: true, isUtapEligible: false };
  assert.deepEqual(fundingBadges({ supportTags: null, keywordTags: null, ...flags }).map((b) => b.key), ['SFC', 'PSEA']);
  assert.deepEqual(fundingBadges({ supportTags: [], keywordTags: [], ...flags }).map((b) => b.key), []);
});

test('funding validity state', () => {
  assert.equal(fundingValidityState(null, '2026-12-06'), 'unknown');
  assert.equal(fundingValidityState('2026-12-05', '2026-12-06'), 'expired');
  assert.equal(fundingValidityState('2026-12-06', '2026-12-06'), 'expiring');
  assert.equal(fundingValidityState('2027-03-06', '2026-12-06'), 'expiring');
  assert.equal(fundingValidityState('2027-03-07', '2026-12-06'), 'valid');
});
