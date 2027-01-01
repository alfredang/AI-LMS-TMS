import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { maskJsonPii, maskNric, maskPhone, maskDob, withExtraStar, textNeedsMaskSql, jsonNeedsMaskSql, dobTextNeedsMaskSql, maskedValueSql } from '../lib/security/piiMaskRule';
import { SANITISE_EXEMPT, SANITISE_TARGETS, agedSql, OWN_DATE_MARGIN_DAYS } from '../lib/security/dataSanitisationTargets';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { SOP_SIDEBAR_CATEGORIES, SOP_SIDEBAR_ITEMS } from '../lib/sop/sopSidebarItems';
import { stepsFromJobResult, sanitisedSummary, sanitiseLogSteps } from '../lib/sop/workflowExecutionRule';
import { DATA_SANITISATION_PHASES } from '../components/training-provider/securityFlowPhases';

// User rule, 2026-12-22: "all the data after 6 months, the NRIC and telephone will be sanitized by only [showing]
// the last 4 digits, the front will be masked with *", as the Data Sanitisation Agentic Flow under Security.

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

test('an NRIC or FIN keeps its last 4, the front masked with *', () => {
  assert.equal(maskNric('S1234567D'), '****567D');
  assert.equal(maskNric(' t0123456z '), '****456Z');
  assert.equal(maskNric('E1234567'), '****4567');            // passport-style ID
  assert.equal(maskNric('S1234-567D'), '****567D');
});

test('older masks are brought to the same shape', () => {
  assert.equal(maskNric('Sxxxx567D'), '****567D');          // old weekly sweep
  assert.equal(maskNric('xxxxx567D'), '****567D');          // old SFC import mask
  assert.equal(maskPhone('9xxxx567'), '*****567');           // the 4th last digit was already gone
  assert.equal(maskPhone('+6016xxxx733'), '*****733');
});

test('a phone number keeps its last 4, a Singapore +65 dropped first', () => {
  assert.equal(maskPhone('91234567'), '****4567');
  assert.equal(maskPhone('+65 9123 4567'), '****4567');
  assert.equal(maskPhone('+6591234567'), '****4567');
  assert.equal(maskPhone('9123-4567'), '****4567');
  assert.equal(maskPhone('+60167309733'), '****9733');
  assert.equal(maskPhone(91234567), '****4567');
});

test('masking twice changes nothing, and anything that is not an ID or phone is left alone', () => {
  for (const v of ['****567D', '*****567D', '****4567', '*****567']) {
    assert.equal(maskNric(v), v);
    assert.equal(maskPhone(v), v);
  }
  for (const v of ['_uid_6f1c2a7e-1111-4c4c-8888-1234567890ab', 'N/A', 'PENDING', 'a@b.com', '', '1234', null, undefined]) {
    assert.equal(maskNric(v as string), v);
    assert.equal(maskPhone(v as string), v);
  }
  assert.equal(maskPhone('Not provided'), 'Not provided');
});

test('a colliding mask takes one more star and still shows only the last 4', () => {
  const once = withExtraStar('****567D');
  assert.equal(once, '*****567D');
  assert.equal(maskNric(once), once);
});

test('saved JSON copies: NRICs anywhere, phone numbers under phone keys, nothing else', () => {
  const raw = {
    trainee: { id: 'S1234567D', fullName: 'Tan Ah Kow', email: 'tan@example.com', contactNumber: { mobile: '91234567', areaCode: null, countryCode: 65 } },
    course: { run: { id: '1234567', startDate: '2026-01-05' }, referenceNumber: 'TGS-2024043854' },
    fees: { amount: 12345678 },
    notes: 'Learner S7654321Z asked for a refund',
    nric: 'xxxxx321Z',
  };
  const out = maskJsonPii(raw);
  assert.equal(out.changed, true);
  const v = out.value as typeof raw;
  assert.equal(v.trainee.id, '****567D');
  assert.equal(v.trainee.contactNumber.mobile, '****4567');
  assert.equal(v.trainee.contactNumber.countryCode, 65);
  assert.equal(v.course.run.id, '1234567');                  // a course run ID is not a phone number
  assert.equal(v.fees.amount, 12345678);
  assert.equal(v.notes, 'Learner ****321Z asked for a refund');
  assert.equal(v.nric, '****321Z');
  assert.equal(v.trainee.fullName, 'Tan Ah Kow');
  assert.deepEqual(maskJsonPii(out.value), { value: out.value, changed: false });
  assert.deepEqual(maskJsonPii(['a', 1, null]), { value: ['a', 1, null], changed: false });
});

test('a saved Direct Application email: the phone number in its field and in the email text', () => {
  const email = { traineePhone: '91234567', traineePhoneCountryCode: '65', courseRunId: '1234567', applicationId: 'CA-2612-001234',
    dateOfBirth: '', rawText: 'Phone\n\n+65 91234567\n\nClaim 1234567890\nSession 1 Jan 2027 (1234567)\nsee https://example.com/91234567' };
  const out = maskJsonPii(email);
  const v = out.value as typeof email;
  assert.equal(v.traineePhone, '****4567');
  assert.equal(v.rawText, 'Phone\n\n****4567\n\nClaim 1234567890\nSession 1 Jan 2027 (1234567)\nsee https://example.com/91234567');
  assert.equal(v.courseRunId, '1234567');
  assert.equal(v.applicationId, 'CA-2612-001234');
  assert.equal(maskJsonPii(out.value).changed, false);
  assert.equal((maskJsonPii({ notes: 'Call 91234567' }).value as { notes: string }).notes, 'Call 91234567');   // other text is not searched
});

test('leads follow the same rule (user request, 2027-01-01)', () => {
  const swept = new Map(SANITISE_TARGETS.map((t) => [t.table, t]));
  for (const t of ['tentative_class_booking', 'direct_application_email_ingest_log', 'sfc_cancelled_cleanup_rows']) {
    assert.match(swept.get(t)?.aged ?? '', /t\.created_at\)?::date < \$1::date/, `${t}: nothing made in the last 6 months`);
  }
});

test('the SQL predicates escape their regex once', () => {
  assert.match(textNeedsMaskSql('t.nric'), /!~ '\^\\\*\+\[\^\*\]\{0,4\}\$'/);
  assert.match(jsonNeedsMaskSql('t.raw_data'), /\\s\*:\\s\*/);
  assert.equal(maskedValueSql('lp.nric'), `(lp.nric ~ '[*]|[xX]{4}')`);
});

test('every learner table with an NRIC or phone column is swept or exempt on purpose', () => {
  const swept = new Set(SANITISE_TARGETS.map((t) => t.table));
  const schema = read('database/01-schema.sql');
  const tables = new Set<string>();
  let current = '';
  for (const line of schema.split('\n')) {
    const m = /^CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)/.exec(line);
    if (m) current = m[1];
    if (/^\s+"?(\w*nric\w*|\w*_phone|tel|contact_no|contact_number|trainee_id|individual_nric)"?\s/.test(line) && !/_present|_masked/.test(line)) tables.add(current);
  }
  assert.ok(tables.size > 10);
  for (const t of tables) assert.ok(swept.has(t) || t in SANITISE_EXEMPT, `${t} keeps an NRIC or phone number: add it to SANITISE_TARGETS or SANITISE_EXEMPT`);
  for (const t of ['trainer_profile', 'trainer_assessor_signature']) assert.ok(!swept.has(t), `${t} must never be masked`);
});

test('each target is well formed and ages by the cutoff', () => {
  assert.equal(new Set(SANITISE_TARGETS.map((t) => t.table)).size, SANITISE_TARGETS.length);
  for (const t of SANITISE_TARGETS) {
    assert.ok(t.columns.length > 0, t.table);
    assert.match(t.aged, /\$1::date/, `${t.table} must compare with the cutoff`);
    assert.doesNotMatch(t.aged + (t.join ?? ''), /\$2/, `${t.table}: $2 is the sweep's key`);
    assert.ok(!t.columns.some((c) => /trainer/.test(c.name)), `${t.table}: a trainer column`);
  }
  // Bulk logs and import rows last, so a run that hits its time limit has done the learners first.
  assert.equal(SANITISE_TARGETS[SANITISE_TARGETS.length - 1].table, 'grant_import_rows');
});

test('the workflow sits under Security, runs the weekly job, emails nobody, and its chart lists every table', () => {
  assert.equal(SOP_SIDEBAR_CATEGORIES.at(-1)?.title, 'Security');
  assert.deepEqual(SOP_SIDEBAR_ITEMS.security.map((i) => i.id), ['data-sanitisation']);
  assert.deepEqual(SOP_FLOW_JOBS['data-sanitisation'], ['auto_sanitise_data']);
  assert.deepEqual(SOP_EMAILS['data-sanitisation'], []);
  const listed = DATA_SANITISATION_PHASES.flatMap((p) => p.nodes).find((n) => n.id === 's-find')?.lines ?? [];
  assert.deepEqual(listed, SANITISE_TARGETS.map((t) => t.label));
  const view = read('components/training-provider/WorkflowGuidesView.tsx');
  assert.match(view, /id: 'data-sanitisation',\n    category: 'security',/);
  assert.match(read('pages/api/external/auto-sanitise-data.ts'), /req\.body\?\.dryRun !== false/);
});

test('the Execution tab shows the steps the run names, one per table', () => {
  const steps = stepsFromJobResult('Auto Sanitise Old PII', { executionSteps: [
    { name: 'Cutoff: 2026-06-22', status: 'completed' },
    { name: 'Class enrolments', status: 'completed', detail: '95 masked of 95 checked' },
    { name: 'Attendance marks', status: 'failed', detail: 'S1234567D: boom' },
  ] });
  assert.deepEqual(steps.map((s) => s.status), ['completed', 'completed', 'completed', 'failed']);
  assert.equal(steps[3].detail, '*****567D: boom');
});

test('only old enrolments are masked: nothing registered in the last 6 months (user rule, 2026-12-23)', () => {
  // The class end decides; with no class, the row's own date needs the margin; the row must be made before the cutoff.
  const sql = agedSql('cre.end_date', 't.created_at', 't.created_at');
  assert.match(sql, /\(cre\.end_date\)::date < \$1::date/);
  assert.match(sql, new RegExp(`\\+ ${OWN_DATE_MARGIN_DAYS} < \\$1::date`));
  assert.match(sql, /AND \(t\.created_at\)::date < \$1::date/);
  assert.ok(OWN_DATE_MARGIN_DAYS >= 60);
  for (const t of SANITISE_TARGETS) {
    // Every age test compares against the cutoff and never masks on a date that may be missing.
    assert.match(t.aged, /\$1::date/, `${t.table}: compares against the cutoff`);
    assert.doesNotMatch(t.aged, /IS NULL OR [^)]*< \$1/, `${t.table}: a missing date never counts as old`);
  }
  for (const name of ['learner_profile', 'learner_signature']) {
    const t = SANITISE_TARGETS.find((x) => x.table === name)!;
    for (const guard of ['enrolment_detail_request', 'da_application', 'ssg_enrolment_record']) {
      assert.ok(t.aged.includes(guard), `${name}: a recent ${guard} keeps the learner unmasked`);
      assert.ok(t.requires?.includes(guard), `${name}: skipped when ${guard} is missing`);
    }
  }
});

test('each Data Sanitisation execution says how many records it sanitised (user request, 2026-12-23)', () => {
  const steps = sanitiseLogSteps([
    { run_id: 'r1', table_name: 'enrollment', label: 'Enrolments', rows_scanned: 8000, rows_updated: 7868, status: 'success', message: null },
    { run_id: 'r1', table_name: 'course_attendance', rows_scanned: 120, rows_updated: 0, status: 'error', message: 'duplicate key S1234567D' },
    { run_id: 'r1', table_name: 'proforma_invoice', rows_scanned: 0, rows_updated: 0, status: 'skipped', message: 'Table not on this system' },
  ]);
  assert.equal(steps[0].name, 'Job started');
  assert.equal(steps[1].name, 'Enrolments');
  assert.equal(steps[1].detail, '7868 masked of 8000 checked');
  assert.equal(steps[2].status, 'failed');
  assert.doesNotMatch(steps[2].detail ?? '', /S1234567D/, 'no NRIC reaches the page');
  assert.equal(steps[3].status, 'skipped');
  assert.equal(sanitisedSummary(steps), '7,868 records sanitised of 8,120 checked');
  assert.equal(sanitisedSummary([{ name: 'Job started', status: 'completed' }]), undefined);
  // The runs the Scheduler records carry the same line, and the history from the log is listed too.
  const src = read('lib/sop/workflowExecutions.ts');
  assert.match(src, /'data-sanitisation': \[sanitiseHistory\]/);
  assert.match(src, /subtitle: r\.job_id === SANITISE_JOB \? sanitisedSummary\(steps\)/);
  assert.match(read('lib/security/dataSanitisation.ts'), /record\(s\) sanitised/);
});

test('a date of birth keeps only its year (user rule, 2026-12-24: "DOB only show the YYYY")', () => {
  assert.equal(maskDob('1985-03-15'), '1985');
  assert.equal(maskDob('15/03/1985'), '1985');
  assert.equal(maskDob('5/3/1985'), '1985');
  assert.equal(maskDob('15-03-1985'), '1985');
  assert.equal(maskDob('15 Mar 1985'), '1985');
  assert.equal(maskDob('1985'), '1985');                          // already masked
  assert.equal(maskDob('1984-12-31T16:00:00.000Z'), '1985');      // 1 Jan 1985 in Singapore, stored in UTC
  assert.equal(maskDob(new Date(1985, 2, 15)), '1985');           // a DATE column read by pg
  assert.equal(maskDob('N/A'), 'N/A');
  const j = maskJsonPii({ fullName: 'A', dateOfBirth: '1985-03-15', trainee: { dob: '15/03/1985', idNumber: 'S1234567D' } });
  assert.deepEqual(j.value, { fullName: 'A', dateOfBirth: '1985', trainee: { dob: '1985', idNumber: 'S1234567D'.replace(/^.{5}/, '****') } });
  assert.match(jsonNeedsMaskSql('x'), /date_\?of_\?birth/);
  assert.match(dobTextNeedsMaskSql('x'), /\^\[0-9\]\{4\}\$/);
  // The four places a learner's DOB is kept are swept: text kept as the year, a DATE cleared with its year beside it.
  const kinds = Object.fromEntries(SANITISE_TARGETS.flatMap((t) => t.columns.filter((c) => c.kind === 'dob' || c.kind === 'dobDate').map((c) => [`${t.table}.${c.name}`, c.kind])));
  assert.deepEqual(kinds, { 'da_application.date_of_birth': 'dobDate', 'company_application.date_of_birth': 'dob',
    'enrolment_detail_request.date_of_birth': 'dobDate', 'learner_profile.dob': 'dobDate' });
  const sweep = read('lib/security/dataSanitisation.ts');
  assert.match(sweep, /ADD COLUMN IF NOT EXISTS \$\{dobYearColumn\(c\.name\)\} TEXT/);
  assert.match(read('database/migrations/dob_year_columns.sql'), /learner_profile ADD COLUMN IF NOT EXISTS dob_year TEXT/);
  // The admin Learners screen shows the year, read so a database without the column does not fail.
  assert.match(read('pages/api/admin/learners-detail.ts'), /to_jsonb\(lp\)->>'dob_year'/);
});

test('a DATE date of birth column allows NULL before it is cleared (2026-12-26: NOT NULL failed the whole Personal Form table)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(process.cwd(), 'lib/security/dataSanitisation.ts'), 'utf8');
  assert.match(src, /ALTER COLUMN \$\{c\.name\} DROP NOT NULL/);
});

test('a learner seen in the last 6 months under another record keeps their profile (2026-12-26: 22 would have been masked)', () => {
  for (const name of ['learner_profile', 'learner_signature']) {
    const t = SANITISE_TARGETS.find((x) => x.table === name)!;
    for (const seen of ['course_attendance', 'company_application']) assert.ok(t.requires?.includes(seen), `${name} needs ${seen}`);
    assert.match(t.aged, /a\.nric IS NOT NULL AND r\.end_date >= \$1::date/);
    assert.match(t.aged, /au\.secondary_email/);
    assert.match(t.aged, /additional_emails/);
    for (const col of ['r.email', 'd.trainee_email', 'c.trainee_email', 's.learner_email']) assert.ok(t.aged.includes(`lower(${col})`), `${name}: ${col}`);
  }
});
