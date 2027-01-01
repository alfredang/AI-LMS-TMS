import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classSignLink,
  defaultSignDate,
  isWellFormedToken,
  parseCourseRunId,
  parseSignDate,
  parseSignKind,
  signatureDataUrlOrNull,
  signOnPhoneLink,
  signedOnAnotherDay,
} from '../lib/assessment/signOnPhoneRule';
import {
  asrFolderViewers,
  assessorEmailHtml,
  assessorEmailSubject,
  assessorEmailText,
  combinedFileName,
  ddmmyyyy,
  resolveAssessorRecipients,
  splitEmails,
} from '../lib/assessment/summaryRecordEmailRule';

// ── Sign on phone ─────────────────────────────────────────────────────────────

test('only the two signing kinds are accepted', () => {
  assert.equal(parseSignKind('learner'), 'learner');
  assert.equal(parseSignKind('assessor'), 'assessor');
  assert.equal(parseSignKind('trainer'), null);
  assert.equal(parseSignKind(undefined), null);
});

test('a token is looked up only when it has the issued shape', () => {
  assert.equal(isWellFormedToken('a'.repeat(32)), true);
  assert.equal(isWellFormedToken('Ab-_'.repeat(8)), true);
  assert.equal(isWellFormedToken('short'), false);
  assert.equal(isWellFormedToken("' OR 1=1 --".padEnd(40, 'x')), false);
  assert.equal(isWellFormedToken(42), false);
});

test('class ids must be UUIDs', () => {
  assert.equal(parseCourseRunId('79665d52-1111-4222-8333-944455556666'), '79665d52-1111-4222-8333-944455556666');
  assert.equal(parseCourseRunId(' 79665d52-1111-4222-8333-944455556666 '), '79665d52-1111-4222-8333-944455556666');
  assert.equal(parseCourseRunId('1513627'), null);
  assert.equal(parseCourseRunId(null), null);
});

test('links: the personal ticket link and the class QR link', () => {
  assert.equal(signOnPhoneLink('https://lms.example/', 'tok_en'), 'https://lms.example/sign/tok_en');
  assert.equal(classSignLink('https://lms.example', 'abc'), 'https://lms.example/asr/abc');
});

test('the sign date defaults to the class last day once it has passed, else today', () => {
  assert.equal(defaultSignDate('2026-12-02', '2026-12-05'), '2026-12-02');
  assert.equal(defaultSignDate('2026-12-02', '2026-12-02'), '2026-12-02');
  assert.equal(defaultSignDate('2026-12-09', '2026-12-05'), '2026-12-05');
  assert.equal(defaultSignDate(null, '2026-12-05'), '2026-12-05');
  assert.equal(parseSignDate('2026-12-02'), '2026-12-02');
  assert.equal(parseSignDate('02/12/2026'), null);
});

test('a late signature shows the day it was really given, in Singapore time', () => {
  // Run 1433372: dated the class's last day, signed on 1 Jan 2027 at 9:33 PM.
  assert.equal(signedOnAnotherDay('2026-11-06', '2027-01-01T13:33:59.639Z'), '2027-01-01');
  assert.equal(signedOnAnotherDay('2026-11-06', '2026-11-06T09:19:18.583Z'), null);
  // 00:30 on 7 Nov in Singapore is still 6 Nov in UTC.
  assert.equal(signedOnAnotherDay('2026-11-07', '2026-11-06T16:30:00Z'), null);
  assert.equal(signedOnAnotherDay('2026-11-06', '2026-11-06T16:30:00Z'), '2026-11-07');
  assert.equal(signedOnAnotherDay('2026-11-06', null), null);
  assert.equal(signedOnAnotherDay(null, '2026-11-06T09:19:18.583Z'), null);
});

test('a signature must be a PNG data URL of sensible size', () => {
  assert.equal(signatureDataUrlOrNull('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(signatureDataUrlOrNull('data:image/jpeg;base64,abc'), null);
  assert.equal(signatureDataUrlOrNull('data:image/png;base64,' + 'A'.repeat(900_000)), null);
  assert.equal(signatureDataUrlOrNull({}), null);
});

// ── 7 PM email to the assessor ───────────────────────────────────────────────

test('To = the class trainers; Cc = task CC list, else the company mailbox', () => {
  assert.deepEqual(
    resolveAssessorRecipients(['trainer@x.com'], [], 'sales@tertiary.example'),
    { to: ['trainer@x.com'], cc: ['sales@tertiary.example'], noTrainer: false },
  );
  assert.deepEqual(
    resolveAssessorRecipients(['trainer@x.com'], ['ops@x.com', 'boss@x.com'], 'sales@tertiary.example'),
    { to: ['trainer@x.com'], cc: ['ops@x.com', 'boss@x.com'], noTrainer: false },
  );
});

test('a trainer is never also copied, and duplicates collapse', () => {
  assert.deepEqual(
    resolveAssessorRecipients(['A@x.com', 'a@x.com', 'b@x.com'], ['b@x.com', 'c@x.com'], null),
    { to: ['A@x.com', 'b@x.com'], cc: ['c@x.com'], noTrainer: false },
  );
});

test('no trainer: the CC list becomes To so the records still reach someone', () => {
  assert.deepEqual(resolveAssessorRecipients([], [], 'sales@tertiary.example'), { to: ['sales@tertiary.example'], cc: [], noTrainer: true });
  assert.equal(resolveAssessorRecipients([], [], null), null);
});

test('splitEmails ignores junk', () => {
  assert.deepEqual(splitEmails('a@x.com; b@x.com,  ,nonsense a@X.com'), ['a@x.com', 'b@x.com']);
});

const emailInput = {
  trainerNames: ['Jane Tan'],
  courseTitle: 'Develop AI Agents with OpenAI Agent Development Kit',
  courseCode: 'TGS-2025012345',
  runCode: '1513627',
  assessmentDate: '2026-12-02',
  startDate: '2026-12-01',
  learners: [
    { name: 'Dina Dayal S/O Rajendran', learnerSignDate: '2026-12-02', trainerSignDate: '2026-12-02', fileUrl: 'https://drive.google.com/file/d/1/view' },
    { name: 'Tan Jun Han', learnerSignDate: null, trainerSignDate: '2026-12-02', fileUrl: null },
  ],
  classFolderUrl: 'https://drive.google.com/drive/folders/C',
  summaryFolderUrl: 'https://drive.google.com/drive/folders/F',
  combinedFileUrl: null,
  companyName: 'Training Co',
  noTrainer: false,
};

test('the email names the course title, code, run ID and assessment date', () => {
  const text = assessorEmailText(emailInput);
  assert.match(text, /^Dear Jane Tan,/);
  assert.match(text, /attached as one PDF/);
  assert.match(text, /Course Title: Develop AI Agents with OpenAI Agent Development Kit/);
  assert.match(text, /Course Code: TGS-2025012345/);
  assert.match(text, /Course Run ID: 1513627/);
  assert.match(text, /Assessment Date: 02\/12\/2026/);
  assert.match(text, /Class Dates: 01\/12\/2026 - 02\/12\/2026/);
  assert.match(text, /Signed by the learner: 1\/2 · by the assessor: 2\/2 · by both: 1\/2/);
  assert.match(text, /2\. Tan Jun Han: learner NOT signed, assessor signed 02\/12\/2026/);
  assert.match(text, /Assessment Records folder of the class \(check all the assessments submitted by the learners\): https:\/\/drive.google.com\/drive\/folders\/C/);
  assert.match(text, /Assessment Summary Records folder of the class \(check the ASRs signed by the learners and the assessor\): https:\/\/drive.google.com\/drive\/folders\/F/);
  assert.equal(
    assessorEmailSubject('TIA', emailInput),
    '[TIA] Assessment Summary Records - Develop AI Agents with OpenAI Agent Development Kit (1513627)',
  );
});

test('the HTML email escapes learner names', () => {
  const html = assessorEmailHtml({ ...emailInput, learners: [{ name: '<script>x</script>', learnerSignDate: null, trainerSignDate: null, fileUrl: null }] });
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('02/12/2026'));
  assert.ok(html.includes('href="https://drive.google.com/drive/folders/C"'));
  assert.ok(html.includes('href="https://drive.google.com/drive/folders/F"'));
});

test('no trainer on record: flagged in the subject and the body', () => {
  const input = { ...emailInput, noTrainer: true };
  assert.match(assessorEmailSubject('TIA', input), /no trainer on record$/);
  assert.match(assessorEmailText(input), /^No trainer is recorded/);
  assert.match(assessorEmailText(input), /Dear Team,/);
});

test('combined file name is Drive and attachment safe', () => {
  assert.equal(combinedFileName('TGS-2025012345', '1513627'), 'Assessment Summary Records - TGS-2025012345 - 1513627.pdf');
  assert.equal(combinedFileName(null, null), 'Assessment Summary Records.pdf');
  assert.equal(combinedFileName('A/B:C', '1'), 'Assessment Summary Records - A B C - 1.pdf');
  assert.equal(ddmmyyyy('2026-12-02'), '02/12/2026');
});

test('every email recipient, To and Cc, can open the class folder', () => {
  assert.deepEqual(
    asrFolderViewers({ to: ['trainer.one@example.com'], cc: ['sales@x.com', 'Trainer.One@example.com'] }),
    ['trainer.one@example.com', 'sales@x.com'],
  );
});

test('the email links the combined PDF when it was saved to Drive', () => {
  const input = { ...emailInput, combinedFileUrl: 'https://drive.google.com/file/d/C/view' };
  assert.match(assessorEmailText(input), /All records in one PDF: https:\/\/drive.google.com\/file\/d\/C\/view/);
  assert.match(assessorEmailHtml(input), /<a href="https:\/\/drive.google.com\/file\/d\/C\/view">Open all records in one PDF<\/a>/);
  assert.doesNotMatch(assessorEmailText(emailInput), /All records in one PDF/);
});
