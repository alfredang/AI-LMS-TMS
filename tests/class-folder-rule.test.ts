import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SUMMARY_RECORDS_FOLDER,
  currentCourseCode,
  currentCourseCodeSql,
  isSummaryRecordsFolderName,
} from '../lib/google-drive/classFolderRule';
import { isValidAssessmentHome } from '../lib/google-drive/assessmentFileHomeRule';

test('a renewed course is filed under its new code', () => {
  assert.equal(currentCourseCode('TGS-2024048312', 'TGS-2026064177'), 'TGS-2026064177');
  assert.equal(currentCourseCode('TGS-2024048312', '  '), 'TGS-2024048312');
  assert.equal(currentCourseCode('TGS-2024048312', null), 'TGS-2024048312');
  assert.match(currentCourseCodeSql('c'), /COALESCE\(NULLIF\(btrim\(c\.new_course_code\), ''\), c\.course_code\)/);
});

test('the class Assessment Summary Records folder', () => {
  assert.equal(SUMMARY_RECORDS_FOLDER, 'Assessment Summary Records');
  assert.ok(isSummaryRecordsFolderName(' assessment summary records '));
  assert.ok(!isSummaryRecordsFolderName('Assessment Records'));
});

test('the Assessment Summary Records folder is a valid home for assessment files', () => {
  assert.ok(isValidAssessmentHome([SUMMARY_RECORDS_FOLDER, '2026_12_03/04_Ken Hiong', 'Assessment Records', 'TGS-2026064177 - Excel']));
});
