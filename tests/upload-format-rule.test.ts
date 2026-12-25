import test from 'node:test';
import assert from 'node:assert/strict';
import { courseFormats, evidenceHint, formatAccept, formatError, formatList, isAllowedUpload, suggestedFormats, validateFormats } from '../lib/assessment/uploadFormatRule';

const extra = (title: string) => suggestedFormats(title).filter(k => !['docx', 'pages', 'pdf', 'other'].includes(k));

test('a course takes docx, pages and pdf unless its title says more', () => {
  for (const t of ['Agile Project Management for Business', 'Neo4j Professional Graph Database Course', 'Improve Your Business with Excellent Customer Service',
    'Securing the Future with Quantum Computing and Cryptography', '', null]) {
    assert.deepEqual(suggestedFormats(t), ['docx', 'pages', 'pdf'], String(t));
  }
});

test('video, music, graphics, infographics and Microsoft courses get their formats', () => {
  for (const t of ['Creating Engaging Videos with Generative AI (GenAI)', 'Agentic AI for Video Creation', 'Create Micro Drama with AI',
    'Video Editing with Premiere Pro', 'Compositing and Visual Effects with After Effects', 'Create Short Video Film using AI']) {
    assert.deepEqual(extra(t), ['mp4'], t);
  }
  assert.deepEqual(extra('AI Music Creation'), ['mp3']);
  for (const t of ['Generative AI for Photoshop', 'Creating Professional Graphics with Adobe Illustrator', 'Mastering Adobe Lightroom for Photo Editing',
    'Exploring the Art of Visual Communication with Canva', 'AI Vibe Code of Image Generation']) {
    assert.deepEqual(extra(t), ['image'], t);
  }
  for (const t of ['Create Powerpoint Infographics with AI', 'Data Analytics with Excel', 'Micosoft Copilot for HR', 'Microsoft Azure Fundamentals (AZ-900)',
    'Applications Integration with Power Apps and Power Automate', 'SharePoint Online for End Users']) {
    assert.deepEqual(extra(t), ['pptx', 'xlsx'], t);
  }
});

test('a saved list wins over the title, and an empty or broken one does not', () => {
  assert.deepEqual(courseFormats(['pdf'], 'Agentic AI for Video Creation'), ['pdf']);
  assert.deepEqual(courseFormats(['mp4', 'docx', 'exe'], 'Any'), ['docx', 'mp4']);
  assert.deepEqual(courseFormats([], 'Any'), ['docx', 'pages', 'pdf']);
  assert.deepEqual(courseFormats('x', 'Any'), ['docx', 'pages', 'pdf']);
});

test('the editor cannot save an empty list or an unknown format', () => {
  assert.equal(validateFormats([]).ok, false);
  assert.equal(validateFormats(['exe']).ok, false);
  assert.equal(validateFormats(['mp4', 'other']).ok, false, 'a paper must be possible');
  assert.equal(validateFormats('mp4').ok, false);
  assert.deepEqual(validateFormats(['mp4', 'pdf']), { ok: true, formats: ['pdf', 'mp4'] });
});

test('a file is checked by its extension, in any case', () => {
  const formats = ['docx', 'pdf', 'image'];
  for (const n of ['WA.docx', 'WA.PDF', 'shot.JPEG', 'a.b.png']) assert.equal(isAllowedUpload(n, formats), true, n);
  for (const n of ['clip.mp4', 'pdf', 'WA.pdf.exe', 'model.rvt', '', null]) assert.equal(isAllowedUpload(n, formats), false, String(n));
  assert.equal(formatList(formats), '.docx, .pdf, .jpg, .jpeg, .png, .gif');
  assert.match(formatError(['clip.mp4'], ['pdf']), /"clip\.mp4" cannot be uploaded for this course\. Allowed formats: \.pdf\./);
});

test('learners are told what they may add as evidence', () => {
  assert.equal(evidenceHint(['docx', 'pages', 'pdf']), '');
  assert.equal(evidenceHint(['pdf', 'mp4']), 'Your assessment paper must be .docx, .pages or .pdf. You can also add video (.mp4) as extra evidence of your work.');
  assert.equal(evidenceHint(['pptx', 'xlsx']), 'Your assessment paper must be .docx, .pages or .pdf. You can also add slides (.pptx) and spreadsheets (.xlsx) as extra evidence of your work.');
});

test('Other files takes any file type, never a program', () => {
  const formats = ['docx', 'pdf', 'other'];
  for (const n of ['WA.docx', 'house.rvt', 'plan.DWG', 'lab.ipynb', 'work.zip', 'clip.mov', 'report.pbix', 'WA.odt', 'Dockerfile', 'screenshot.png', 'book.xlsx']) assert.equal(isAllowedUpload(n, formats), true, n);
  for (const n of ['setup.exe', 'WA.pdf.exe', 'app.dmg', '', null]) assert.equal(isAllowedUpload(n, formats), false, String(n));
  assert.equal(isAllowedUpload('house.rvt', ['docx', 'pdf']), false);
  assert.equal(formatList(formats), '.docx, .pdf, other work files');
  assert.equal(formatAccept(formats), undefined);
  assert.equal(formatAccept(['docx', 'pdf']), '.docx,.pdf');
  assert.deepEqual(validateFormats(['other', 'pdf']), { ok: true, formats: ['pdf', 'other'] });
});

test('coding, Autodesk and Sketchbook courses take other files from the start', () => {
  for (const t of ['Python Programming for Finance', 'SQL Fundamental for Beginners', 'Agentic AI Applications with Claude Code', 'Application of BIM using Revit',
    'Certified Kubernetes Administrator  (CKA) Training', 'Data Analytics and Visualization with R', 'Technical Drawing with AutoCAD', 'Product Design with Fusion 360',
    'Architectural Visualization with 3ds Max', 'Basic Technical Drawing with Sketchup for Beginners', 'Creative Digital Art and Design']) {
    assert.equal(suggestedFormats(t).includes('other'), true, t);
  }
  for (const t of ['Decision-Making and Resource Optimization with Linear Programming', 'Conflict Management', 'Certified Lean Six Sigma Black Belt (CLSSBB) Training',
    'Create Micro Drama with AI', 'Digital Marketing on Meta Platforms', 'Business Innovation with AI Agents']) {
    assert.equal(suggestedFormats(t).includes('other'), false, t);
  }
});
