import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeSupportTags,
  msfApplyUrl,
  msfCourseUrl,
  msfProviderAlias,
  msfSearchUrl,
  parseMsfSearchPage,
  ymdNumber,
} from '../lib/ssg/myskillsfutureListingParse';
import { fundingBadges, fundingValidityState } from '../lib/learner/fundingBadges';

// Shape of the SSG course API `course.supports` list (/courses/courseRuns/reference).
const support = (taggingDescription: string, from: number, to: number) => ({
  category: 'B',
  period: { from, to, taggingCode: '0', taggingDescription },
  referenceNumber: 'TGS-2025053210',
});

test('SSG funding tags in force today', () => {
  const supports = [
    support('Absentee Payroll', 20250228, 20270227),
    support('SFC', 20250228, 20270227),
    support('SFEC', 20250228, 20270227),
    support('MCES', 20230101, 20241231), // ended
    support('ETSS', 20270101, 20281231), // not started
    support('SFC', 20250228, 20270227), // duplicate
    { period: { taggingDescription: 'WSS' } }, // no period: in force
  ];
  assert.deepEqual(activeSupportTags(supports, 20261206), ['Absentee Payroll', 'SFC', 'SFEC', 'WSS']);
  assert.deepEqual(activeSupportTags(null, 20261206), []);
  assert.equal(ymdNumber('2026-12-06'), 20261206);
});

// Trimmed MySkillsFuture search page: data in a self.__next_f.push string, quotes escaped as \".
const esc = (json: string) => `<script>self.__next_f.push([1,"${json.replace(/"/g, '\\"')}"])</script>`;
const searchPage = (matches: number, codes: string[]) => esc(
  `{"request":{"searchTerm":"","page":0,"pageSize":6},"response":{"matches":${matches},"alternateSearchTerms":[],"courses":[` +
  codes.map((c) => `{"courseRefNo":"${c}","courseTagging":["PSEA","Free AI Sub"]}`).join(',') + ']}}',
);

test('parses a MySkillsFuture search page', () => {
  const page = parseMsfSearchPage(searchPage(9, ['TGS-2024043855', 'TGS-2019503161']));
  assert.equal(page.matches, 9);
  assert.deepEqual(page.courseCodes, ['TGS-2024043855', 'TGS-2019503161']);
  assert.deepEqual(parseMsfSearchPage('<html>403 Forbidden</html>'), { matches: null, courseCodes: [] });
  assert.equal(parseMsfSearchPage(searchPage(0, [])).matches, 0);
});

test('MySkillsFuture provider name and links', () => {
  assert.equal(msfProviderAlias('Tertiary Infotech Academy Pte Ltd'), 'TERTIARY INFOTECH ACADEMY PTE. LTD.');
  assert.equal(msfProviderAlias('TERTIARY INFOTECH ACADEMY PTE. LTD.'), 'TERTIARY INFOTECH ACADEMY PTE. LTD.');
  assert.equal(msfProviderAlias(' Chariot  Pte. Ltd '), 'CHARIOT PTE. LTD.');
  assert.equal(
    msfSearchUrl('TERTIARY INFOTECH ACADEMY PTE. LTD.', 'Free AI Sub', 2),
    'https://courses.myskillsfuture.gov.sg/search?page=2&TP_ALIAS_Suggest=TERTIARY%20INFOTECH%20ACADEMY%20PTE.%20LTD.&Tags_text_SFInitiatives=Free%20AI%20Sub&hasUpcomingCourseRun=false',
  );
  assert.equal(msfCourseUrl('TGS-2025053210'), 'https://courses.myskillsfuture.gov.sg/courses/TGS-2025053210');
  assert.equal(msfApplyUrl('TGS-2025053210', '1361017'), 'https://courses.myskillsfuture.gov.sg/apply/TGS-2025053210?courseRunId=1361017');
});

test('badges: SSG tags, MySkillsFuture initiative tags, UTAP flag', () => {
  const keys = fundingBadges({
    supportTags: ['SFC', 'ETSS', 'WSQ', 'MCES', 'Absentee Payroll', 'Course Fee Grant', 'SFEC', 'LTVP+'],
    keywordTags: ['PSEA', 'Free AI Sub'],
    isUtapEligible: true,
    isSkillsFutureEligible: false,
  }).map((b) => b.key);
  assert.deepEqual(keys, ['SFC', 'PSEA', 'UTAP', 'SFEC', 'AP', 'MCES', 'FREE_AI']);
});

test('IBF course badges', () => {
  const badges = fundingBadges({ supportTags: ['IBF STS', 'SFC', 'IBF STS Course fee grant'], keywordTags: [] });
  assert.deepEqual(badges.map((b) => b.key), ['SFC', 'IBF']);
  assert.deepEqual(badges.map((b) => b.css), ['sfc', 'ibf']);
});

test('each source falls back to the course flags on its own', () => {
  const flags = { isSkillsFutureEligible: true, isPseaEligible: true, isUtapEligible: false };
  // Nothing read yet: flags only.
  assert.deepEqual(fundingBadges({ supportTags: null, keywordTags: null, ...flags }).map((b) => b.key), ['SFC', 'PSEA']);
  // SSG read (no SFC), MySkillsFuture not read: PSEA still from the flag.
  assert.deepEqual(fundingBadges({ supportTags: ['MCES'], keywordTags: null, ...flags }).map((b) => b.key), ['PSEA', 'MCES']);
  // Course Fee Grant / ETSS / Workfare are not shown (the storefront does not show them).
  assert.deepEqual(fundingBadges({ supportTags: ['Course Fee Grant', 'ETSS', 'WSS'], keywordTags: [] }).map((b) => b.key), []);
  // Both read: flags ignored.
  assert.deepEqual(fundingBadges({ supportTags: [], keywordTags: [], ...flags }).map((b) => b.key), []);
});

test('funding validity state', () => {
  assert.equal(fundingValidityState(null, '2026-12-06'), 'unknown');
  assert.equal(fundingValidityState('2026-12-05', '2026-12-06'), 'expired');
  assert.equal(fundingValidityState('2026-12-06', '2026-12-06'), 'expiring');
  assert.equal(fundingValidityState('2027-03-06', '2026-12-06'), 'expiring');
  assert.equal(fundingValidityState('2027-03-07', '2026-12-06'), 'valid');
});
