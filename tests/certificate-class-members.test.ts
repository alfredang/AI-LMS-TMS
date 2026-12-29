import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REGISTERED_LEARNER_JOIN_SQL } from '../lib/learner/registeredLearner';
import { classMemberSql } from '../lib/enrolment/classMembership';

// Certificate Subflow (2026-12-17) reaches every class member (lib/enrolment/classMembership.ts):
// members with an `enrollment` row get the certificate; a member known only from an SSG enrolment
// record, a self-registration request or a present mark has no row to hold one, so the run reports
// them as skipped ("no TMS account" / no enrolment) instead of missing them in silence.

const job = readFileSync(new URL('../pages/api/external/auto-create-certificates.ts', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../pages/api/admin/run-auto-create-certificates.ts', import.meta.url), 'utf8');

/** Build the job's SQL from its source without importing it (the route imports the DB pool). */
function jobSql(name: 'main' | 'orphans'): string {
  const grab = (re: RegExp) => {
    const m = job.match(re);
    assert.ok(m, `missing ${re}`);
    return m[1];
  };
  const runs = grab(/const CERTIFICATE_RUNS_CTE = `([\s\S]*?)`;/);
  const nricBody = grab(/function nricMatchSql\(a: string, b: string\): string \{\s*return (`[\s\S]*?`);\s*\}/);
  const nricMatchSql = new Function('a', 'b', `return ${nricBody}`);
  const text = name === 'main'
    ? grab(/const \{ rows \} = await pool\.query\(`([\s\S]*?)`, \[day\]\);/)
    : grab(/const CLASS_MEMBERS_WITHOUT_ENROLMENT_SQL = `([\s\S]*?)`;\r?\n/);
  const fill = new Function('CERTIFICATE_RUNS_CTE', 'nricMatchSql', 'REGISTERED_LEARNER_JOIN_SQL', 'classMemberSql', `return \`${text}\`;`);
  return fill(runs, nricMatchSql, REGISTERED_LEARNER_JOIN_SQL, classMemberSql);
}

test('both queries share the class rules: last day, TGS only, not Cancelled, not deleted', () => {
  for (const sql of [jobSql('main'), jobSql('orphans')]) {
    assert.match(sql, /cr\.end_date = COALESCE\(\$1::date, \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date\)/);
    assert.match(sql, /LIKE 'TGS-%'/);
    assert.match(sql, /NOT ILIKE 'cancelled'/);
    assert.match(sql, /cr\.is_deleted IS NOT TRUE/);
    assert.doesNotMatch(sql, /\$\{|\$[2-9]/, 'every placeholder filled; only $1 is a parameter');
  }
});

test('enrolled members still come through classMemberSql, once (no second certificate)', () => {
  const sql = jobSql('main');
  assert.ok(sql.includes(classMemberSql('e')));
  assert.match(sql, /e\.certificate IS NULL OR BTRIM\(e\.certificate\) = ''/);
  assert.match(job, /resend: false/);
  assert.match(job, /await ensureClassMembershipTables\(\)/);
});

test('members without an enrolment row are found from every membership source', () => {
  const sql = jobSql('orphans');
  assert.match(sql, /JOIN ssg_enrolment_record s ON s\.course_run_id = r\.course_run_id::text/);
  assert.match(sql, /NOT IN \('cancelled', 'withdrawn'\)/);
  assert.match(sql, /JOIN enrolment_detail_request q ON q\.course_run_uuid = r\.id/);
  assert.match(sql, /JOIN signin_help_request h ON h\.course_run_uuid = r\.id/);
  assert.match(sql, /JOIN course_attendance ca ON ca\.session_id = cs\.id AND ca\.is_present/);
  // Anyone with an enrollment row (by account, NRIC incl. masked, or any of the account's emails) is not here.
  assert.match(sql, /NOT EXISTS \(\s*SELECT 1 FROM enrolled en/);
  assert.match(sql, /RIGHT\(en\.nric, 4\) = RIGHT\(w\.nric, 4\)/);
  assert.match(sql, /additional_emails/);
  // Trainers are never reported as learners (also their SSG e-attendance stored on their NRIC).
  assert.match(sql, /NOT EXISTS \(\s*SELECT 1 FROM trainers tr/);
  assert.match(sql, /trainer_profile tp WHERE UPPER\(BTRIM\(tp\.nric\)\) = w\.nric/);
  // Attendance per person, the same share of the sessions where attendance was taken.
  assert.match(sql, /JOIN taken t ON t\.id = ca\.session_id AND t\.course_run_id = r\.id/);
});

test('they are logged as skipped with the reason, and a failed check is a run error', () => {
  assert.match(job, /'no TMS account'/);
  assert.match(job, /'TMS account but no enrolment for this class'/);
  assert.match(job, /await logResult\(runId, 'skipped', \{[\s\S]*?Skipped: \$\{why\}/);
  assert.match(job, /Could not check for class members with no TMS enrolment[\s\S]*?totalErrors\+\+/);
  assert.match(job, /met the attendance minimum but have no TMS enrolment/);
  assert.doesNotMatch(job, /enrolLearner|INSERT INTO enrollment|INSERT INTO app_user/, 'the job creates no accounts or enrolments');
});

test('admin Run Now: a finished run is 200 with its stats, even with learner errors; only a crash is 500', () => {
  assert.match(admin, /if \(result\.success \|\| 'runId' in result\) return res\.status\(200\)\.json\(result\)/);
  assert.match(admin, /already in progress[\s\S]*?status\(409\)/);
  assert.match(admin, /catch \(err\) \{[\s\S]*?status\(500\)/);
  assert.doesNotMatch(admin, /result\.success \? 200 : 500/);
});
