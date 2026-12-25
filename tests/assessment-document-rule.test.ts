import assert from 'node:assert/strict';
import test from 'node:test';
import { isAssessmentDocument, hasFileExtension, assessmentDocumentSql } from '../lib/assessment/assessmentDocumentRule';

test('the Q&A paper is a PDF, Word (DOCX), ODT or Pages file', () => {
  for (const f of ['WA(SAQ) -Lijuan (signed).docx', 'PP Assmnt.PDF', 'Task 1.pages']) {
    assert.equal(isAssessmentDocument(f), true, f);
  }
});

test('images, video, audio and other uploads are evidence, never signed', () => {
  for (const f of ['answers.odt', 'Lijuan.mp4', 'Social media video_V2.mp4', 'photo.JPG', 'shot.png', 'voice.mp3', 'clip.mov',
    'data.xlsx', 'model.ipynb', 'project.zip', 'slides.pptx', 'plan.dwg']) {
    assert.equal(isAssessmentDocument(f), false, f);
  }
});

test('a file with no extension is decided by its Drive type', () => {
  assert.equal(hasFileExtension('TASK 2'), false);
  assert.equal(isAssessmentDocument('TASK 2', 'application/pdf'), true);
  assert.equal(isAssessmentDocument('TASK 2', 'application/vnd.google-apps.document'), true);
  assert.equal(isAssessmentDocument('TASK 2', 'video/mp4'), false);
  assert.equal(isAssessmentDocument('TASK 2', 'image/jpeg'), false);
});

test('the SQL test reads the original name, so a signed Pages paper still counts', () => {
  assert.equal(assessmentDocumentSql('s'), "(COALESCE(s.original_file_name, s.file_name) ~* '\\.(pdf|docx|pages)$' OR (COALESCE(s.original_file_name, s.file_name) ~* '\\.odt$' AND s.assessor_signed_at IS NOT NULL))");
});
