import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  driveFileIdFromSegments, driveFolderName, driveUploadUrl, isDocumentFile, parseDriveUploadUrl,
  safeUploadName, uploadStorageFor,
} from '../lib/uploads/documentStorageRule';

const root = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

test('PDF and office files are documents; images, keys and archives are not', () => {
  for (const name of ['cv.pdf', 'Plan.DOCX', 'old.doc', 'marks.xlsx', 'sheet.xls', 'deck.pptx', 'a.odt', 'b.rtf', 'c.pages', 'd.numbers']) {
    assert.equal(isDocumentFile(name), true, name);
  }
  for (const name of ['photo.png', 'logo.JPG', 'key.pem', 'service-account.json', 'bundle.zip', 'notes.txt', 'data.csv']) {
    assert.equal(isDocumentFile(name), false, name);
  }
});

test('the name decides; the MIME type is used only when the name has no extension', () => {
  assert.equal(isDocumentFile('photo.png', 'application/pdf'), false);
  assert.equal(isDocumentFile('upload', 'application/pdf'), true);
  assert.equal(isDocumentFile('upload', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), true);
  assert.equal(isDocumentFile('upload', 'image/png'), false);
  assert.equal(isDocumentFile('', ''), false);
});

test('a document goes to Drive only on a tenant with a Drive root folder', () => {
  assert.equal(uploadStorageFor({ name: 'cv.pdf', driveConfigured: true }), 'drive');
  assert.equal(uploadStorageFor({ name: 'cv.pdf', driveConfigured: false }), 'disk');
  assert.equal(uploadStorageFor({ name: 'logo.png', driveConfigured: true }), 'disk');
});

test('the stored link is app-relative and round-trips to the Drive file id', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_-12345';
  const url = driveUploadUrl(id, 'My CV (final).pdf');
  assert.equal(url, `/uploads/drive/${id}/My_CV_final_.pdf`);
  assert.equal(parseDriveUploadUrl(url), id);
  assert.equal(parseDriveUploadUrl(`https://lms.example.com${url}?x=1`), id);
  assert.equal(parseDriveUploadUrl(`uploads/drive/${id}/a.pdf`), id);
  assert.equal(parseDriveUploadUrl(`/api/uploads/drive/${id}/a.pdf`), id);
  assert.equal(driveFileIdFromSegments(['drive', id, 'a.pdf']), id);
});

test('anything else is not a Drive document link', () => {
  for (const link of ['', null, '/uploads/trainers/cv/1_cv.pdf', '/uploads/drive/../x/a.pdf', '/uploads/drive/short/a.pdf',
    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view', '/uploads/drive']) {
    assert.equal(parseDriveUploadUrl(link as any), null, String(link));
  }
  assert.equal(driveFileIdFromSegments(['trainers', 'cv', 'a.pdf']), null);
  assert.equal(driveFileIdFromSegments(['drive', '..', 'a.pdf']), null);
});

test('names are safe for a URL segment, a header and a Drive folder', () => {
  assert.equal(safeUploadName('../../etc/passwd'), 'passwd');
  assert.equal(safeUploadName('a"b\r\nc.pdf'), 'a_b_c.pdf');
  assert.equal(safeUploadName(''), 'file');
  assert.equal(driveFolderName('Course/Materials'), 'Course Materials');
  assert.equal(driveFolderName('  '), 'Other');
});

test('every route that stores an uploaded file asks the Drive store first', () => {
  for (const route of [
    'pages/api/upload/trainer-file.ts', 'pages/api/upload/learner-file.ts', 'pages/api/upload/developer-file.ts',
    'pages/api/upload/file.ts', 'pages/api/courses/create-course.ts', 'pages/api/courses/update-course.ts',
    'pages/api/training-provider/update.ts', 'pages/api/training-provider-update.ts',
  ]) {
    assert.match(read(route), /storeDocumentOnDrive\(/, route);
  }
});

test('a Drive document is served and removed only through the stamped-file check', () => {
  const store = read('lib/uploads/documentDrive.ts');
  assert.match(store, /appProperties\?\.\[DOCUMENT_DRIVE_STAMP\] !== '1'/);
  assert.match(store, /const found = await findDriveUpload\(fileId\);\s+if \(!found \|\| !driveAreaIn\(found\.area, folders\)\) return false;/);
  assert.doesNotMatch(store, /permissions\.create/, 'uploaded documents stay private on Drive');
  assert.doesNotMatch(store, /files\.delete/, 'a removed document goes to the bin, never deleted outright');
  assert.match(read('pages/api/uploads/[...path].ts'), /findDriveUpload\(fileId\)/);
});

test('documents are ignored by git, except the blank templates the app serves', () => {
  const ignore = read('.gitignore');
  for (const pattern of ['*.pdf', '*.docx', '*.xlsx', '*.pptx']) assert.ok(ignore.split('\n').includes(pattern), pattern);
  assert.ok(ignore.includes('!public/ssg_templates/**'));
});
