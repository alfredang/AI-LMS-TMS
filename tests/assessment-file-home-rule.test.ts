import assert from 'node:assert/strict';
import test from 'node:test';
import { isInsideAssessmentRecords, isValidAssessmentHome } from '../lib/google-drive/assessmentFileHomeRule';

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
