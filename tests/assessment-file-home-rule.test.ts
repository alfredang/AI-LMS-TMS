import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isInsideAssessmentRecords,
  isValidAssessmentHome,
  assessmentHomeProperties,
  homeFromProperties,
  HOME_PROPERTY,
} from '../lib/google-drive/assessmentFileHomeRule';

// Ancestor names are nearest first.
const COURSE = 'TGS-2023037467 - Mastering the Art of Communication';

test('a file in the learner folder of a class is in place', () => {
  assert.equal(isInsideAssessmentRecords(['ONG POH GEK', '2026_11_27/30_Tan Teck Hwa', 'Assessment Records', COURSE]), true);
});

test('a file moved up into the class folder, or a class without dates, is still in place', () => {
  assert.equal(isInsideAssessmentRecords(['2026_11_27/30_Tan Teck Hwa', 'Assessment Records', COURSE]), true);
  assert.equal(isInsideAssessmentRecords(['Assessment Records', COURSE]), true);
  assert.equal(isInsideAssessmentRecords([' assessment records ', COURSE]), true);
});

test('a file in My Drive root or in an unrelated folder is a stray', () => {
  assert.equal(isInsideAssessmentRecords(['My Drive']), false);
  assert.equal(isInsideAssessmentRecords([]), false);
  assert.equal(isInsideAssessmentRecords(['Unidentified', 'My Drive']), false);
  assert.equal(isInsideAssessmentRecords(['Reports & Bank', '80 Finance', 'My Drive']), false);
  assert.equal(isInsideAssessmentRecords(['archive', 'Learner Guide', COURSE]), false);
});

test('Assessment Records too far above the file does not count', () => {
  assert.equal(isInsideAssessmentRecords(['a', 'b', 'c', 'Assessment Records']), false);
});

test('a home folder must itself sit inside Assessment Records', () => {
  assert.equal(isValidAssessmentHome(['ONG POH GEK', '2026_11_27/30_Tan Teck Hwa', 'Assessment Records', COURSE]), true);
  assert.equal(isValidAssessmentHome(['ONG POH GEK', 'My Drive']), false);
  assert.equal(isValidAssessmentHome(['Assessment Records', COURSE]), false);
});

// 2026-12-01: a learner's replaced uploads lost their rows, a trainer removed
// them from the folder, and they sat in My Drive root with nothing to say where
// they belonged. The stamp on the file carries the home instead.
const FOLDER = '14bCeC1cJWh6Ea2smCnNHF3cbtQOxC1ft';
const RUN = '79665d52-ffcc-4a7a-82f1-fa7cb55ce196';

test('the home stamped on an upload reads back', () => {
  const props = assessmentHomeProperties({ folderId: FOLDER, courseRunId: RUN, learnerName: 'CHONG JUNQUAN, SAMUEL' });
  assert.deepEqual(homeFromProperties(props), { folderId: FOLDER, courseRunId: RUN, learnerName: 'CHONG JUNQUAN, SAMUEL' });
});

test('a file the app did not stamp has no home', () => {
  assert.equal(homeFromProperties(null), null);
  assert.equal(homeFromProperties({}), null);
  assert.equal(homeFromProperties({ [HOME_PROPERTY.folder]: FOLDER }), null);
  assert.equal(homeFromProperties({ [HOME_PROPERTY.record]: 'assessment', [HOME_PROPERTY.folder]: 'x' }), null);
});

test('the stamp leaves out what it does not know and keeps the folder', () => {
  const props = assessmentHomeProperties({ folderId: FOLDER });
  assert.deepEqual(Object.keys(props).sort(), [HOME_PROPERTY.folder, HOME_PROPERTY.record].sort());
  assert.equal(homeFromProperties(props)?.folderId, FOLDER);
});

test('every stamped property fits Drive\'s 124-byte limit, even for a very long name', () => {
  const props = assessmentHomeProperties({ folderId: FOLDER, courseRunId: RUN, learnerName: '陳'.repeat(80) + ' NAME' });
  for (const [k, v] of Object.entries(props)) assert.ok(Buffer.byteLength(k + v, 'utf8') <= 124, k);
  assert.ok(homeFromProperties(props)?.learnerName);
});
