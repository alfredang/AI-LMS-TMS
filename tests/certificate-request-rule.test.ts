import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CERTIFICATE_REQUEST_EMAIL as KEY, CERTIFICATE_REQUEST_SCHEMA_SQL, certificateRequestItemsHtml, matchCertificateRequest, nameKey,
  normalizeCertificateRequest, outcomeOfRefusal, type CertificateRequestCandidate, type CertificateRequestInput,
} from '../lib/certificates/certificateRequestRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES } from '../lib/orderIntake/orderIntakeRule';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../lib/staffTeams/staffTeamRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { stopKindOf } from '../lib/sop/workflowExecutionRule';

// User request, 2026-12-29: the website's Certificate Request form makes the certificate and emails it by itself.
const FORM = { sourceSite: 'sg', sourceId: 7, learnerName: ' Mei  Ling Tan ', email: 'Mei@Example.com', courseTitle: 'Agentic AI', courseCode: 'tgs-2025000001', startDate: '2026-11-22', endDate: '2026-11-23' };
const request = (over: Record<string, unknown> = {}): CertificateRequestInput => {
  const out = normalizeCertificateRequest({ ...FORM, ...over });
  if (out.ok === false) throw new Error(out.error);
  return out.request;
};
const enrolment = (over: Partial<CertificateRequestCandidate> = {}): CertificateRequestCandidate => ({
  enrollmentId: 'e1', courseRunId: '1000001', startDate: '2026-11-22', endDate: '2026-11-23', names: ['TAN MEI LING'], emails: ['mei@example.com'], enrolmentStatus: 'Confirmed', ...over,
});

test('the form is checked and tidied; a C-code or a bad date is refused', () => {
  const r = request();
  assert.deepEqual([r.learnerName, r.email, r.courseCode], ['Mei Ling Tan', 'mei@example.com', 'TGS-2025000001']);
  for (const bad of [{ courseCode: 'C209' }, { email: 'a@b' }, { email: 'a@b.sg, c@d.sg' }, { startDate: '2026-02-30' }, { endDate: '2026-11-01' }, { learnerName: ' ' }, { courseTitle: '' }, { sourceId: 0 }, { sourceId: 'x' }]) {
    assert.equal(normalizeCertificateRequest({ ...FORM, ...bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(normalizeCertificateRequest(null).ok, false);
});

test('the learner is found by email first, else by a full name on those dates', () => {
  const hit = (r: CertificateRequestInput, list: CertificateRequestCandidate[]) => { const m = matchCertificateRequest(r, list); return m.kind === 'match' ? `${m.candidate.enrollmentId}:${m.by}` : m.kind; };
  assert.equal(hit(request(), [enrolment()]), 'e1:email');
  assert.equal(hit(request({ email: 'new@example.com' }), [enrolment()]), 'e1:name');
  assert.equal(hit(request(), [enrolment({ startDate: '2026-10-01', endDate: '2026-10-02' })]), 'e1:email', 'a wrong date with the right email, taken once');
  assert.equal(hit(request({ email: 'new@example.com' }), [enrolment({ startDate: '2026-10-01', endDate: '2026-10-02' })]), 'none', 'a name alone needs the dates');
  assert.equal(hit(request({ email: 'new@example.com', learnerName: 'Tan' }), [enrolment({ names: ['Tan'] })]), 'none', 'one word names nobody');
  assert.equal(hit(request(), [enrolment({ enrollmentId: 'old', startDate: '2026-10-01', endDate: '2026-10-02' }), enrolment()]), 'e1:email', 'the dates choose the class');
  assert.equal(hit(request({ email: 'new@example.com' }), [enrolment(), enrolment({ enrollmentId: 'e2', emails: ['other@example.com'] })]), 'ambiguous', 'two people with one name');
  assert.equal(hit(request(), [enrolment({ enrollmentId: 'gone', enrolmentStatus: 'Admin Removed' }), enrolment()]), 'e1:email', 'a removed row gives way to the live one');
  assert.equal(hit(request(), []), 'none');
  assert.equal(nameKey('Tan, Mei-Ling'), nameKey('mei ling TAN'));
});

test('a class that has not ended waits; low attendance and faults go to staff at the right step', () => {
  assert.deepEqual(outcomeOfRefusal('class_not_ended'), { state: 'waiting', step: 'eligibility' });
  assert.deepEqual(outcomeOfRefusal('attendance_not_met'), { state: 'review', step: 'eligibility' });
  assert.deepEqual(outcomeOfRefusal('delivery_uncertain'), { state: 'review', step: 'email' });
  assert.equal(outcomeOfRefusal('delivery_in_progress').state, 'received');
  assert.deepEqual(outcomeOfRefusal('anything else'), { state: 'review', step: 'certificate' });
});

test('the staff email goes to the Operations team and escapes what was typed', () => {
  assert.equal(EMAIL_TEAM_TO_FALLBACK[KEY], 'operations');
  assert.deepEqual(ccWithTeams(KEY, [], { finance: [], operations: [{ name: 'O', email: 'o@x.sg' }] }, ['a@x.sg']), ['o@x.sg']);
  assert.ok(ORDER_EMAIL_STAFF_KEYS.includes(KEY));
  assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE[KEY]?.name, 'ITEMS');
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES[KEY];
  assert.equal(`${t.to}${t.cc}`, '', 'no address in code');
  for (const [, v] of `${t.subject}${t.body}`.matchAll(/\{([A-Z_]+)\}/g)) assert.ok(ORDER_EMAIL_VARIABLES[KEY].includes(v), v);
  const html = certificateRequestItemsHtml({ ...request(), learnerName: '<img src=x onerror=1>' }, 'a & b');
  assert.ok(!html.includes('<img') && html.includes('a &amp; b'));
});

test('one issuer: the request never makes or addresses a certificate itself', () => {
  const src = readFileSync('lib/certificates/certificateRequests.ts', 'utf8');
  assert.match(src, /await issueCertificate\(/);
  assert.match(src, /eligibilityMode: before\.has_certificate \? 'manual' : 'standard'/);
  assert.ok(!/generateAndUploadCertificate|recipientEmail/.test(src));
  assert.match(readFileSync('pages/api/external/certificate-request.ts', 'utf8'), /withServiceAuth\(handler\)/);
  assert.match(readFileSync('pages/api/external/certificate-request.ts', 'utf8'), /dryRun !== false/);
  // Open requests are tried again by the daily certificate job, which they can never fail.
  assert.match(readFileSync('pages/api/external/auto-create-certificates.ts', 'utf8'), /processOpenCertificateRequests\(\)\s*\.catch\(/);
});

test('the workflow is registered, and the migration is the twin of the code', () => {
  assert.deepEqual(SOP_FLOW_JOBS['certificate-request'], []);
  assert.equal((SOP_EMAILS['certificate-request'][1].to as any).template, KEY);
  assert.equal(stopKindOf('cert:1'), 'cert');
  const squash = (s: string) => s.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
  assert.ok(squash(readFileSync('database/migrations/certificate_request.sql', 'utf8')).includes(squash(CERTIFICATE_REQUEST_SCHEMA_SQL)));
});
