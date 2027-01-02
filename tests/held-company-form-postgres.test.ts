import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A company form sent before its class is in the TMS (order 100043091; user request, 2027-01-02), from the
 * link in the registration email to the learners saved for enrolment. Runs on a disposable PostgreSQL holding
 * database/01-schema.sql and database/migrations/*.sql; Google Drive, Gmail and TPGateway are fakes.
 */
const url = process.env.REGISTRATION_TEST_URL;

test('a company form sent before the class is kept, and runs by itself when the class is there', { skip: !url }, async (t) => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578', 'Disposable PostgreSQL only');
  process.env.DATABASE_URL = url;
  process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT = '';
  const req = createRequire(__filename);
  const stub = (name: string, change: (original: any) => any) => {
    const original = req(name);
    const key = req.resolve(name);
    req.cache[key]!.exports = { ...original, ...change(original) };
  };

  // ── Fakes ──
  const files = new Map<string, { id: string; name: string; parents: string[]; mimeType: string; body?: Buffer }>();
  const shares: Array<{ fileId: string; role: string; type: string }> = [];
  const drive = {
    files: {
      list: async ({ q }: any) => {
        const parent = /'([^']+)' in parents/.exec(q)?.[1]; const name = /name = '([^']*)'/.exec(q)?.[1];
        return { data: { files: [...files.values()].filter((f) => f.parents.includes(parent!) && (!name || f.name === name)) } };
      },
      create: async ({ requestBody, media }: any) => {
        const id = `drive${files.size + 1}`;
        const chunks: Buffer[] = [];
        if (media) for await (const c of media.body as Readable) chunks.push(Buffer.from(c));
        files.set(id, { id, name: requestBody.name, parents: requestBody.parents, mimeType: requestBody.mimeType || media?.mimeType, body: media ? Buffer.concat(chunks) : undefined });
        return { data: { id, webViewLink: `https://drive.google.com/file/d/${id}/view` } };
      },
      get: async ({ fileId, alt }: any) => {
        const f = files.get(fileId); if (!f) throw new Error('File not found');
        return { data: alt === 'media' ? f.body : f };
      },
      update: async ({ fileId, requestBody }: any) => { files.get(fileId)!.name = requestBody.name; return { data: {} }; },
    },
    permissions: { create: async ({ fileId, requestBody }: any) => { shares.push({ fileId, role: requestBody.role, type: requestBody.type }); return { data: {} }; },
      list: async ({ fileId }: any) => ({ data: { permissions: shares.filter((s) => s.fileId === fileId).map((s) => ({ id: 'anyoneWithLink', ...s })) } }) },
  };
  let driveDown = false;
  const mails: any[] = [];
  const released: string[][] = [];
  stub('../lib/google-drive/drive-helpers', () => ({ getDriveClient: async () => { if (driveDown) throw new Error('Drive is down'); return drive; } }));
  stub('../lib/gmailOauthSend', () => ({ sendViaGmailOAuth: async (m: any) => { mails.push(m); return { ok: true }; } }));
  stub('../lib/autoEnrolCompanyApplications', () => ({ bulkProcessCompanyApplications: async (ids: string[]) => { released.push(ids); } }));
  const pool = req('../lib/db').default;
  t.after(() => pool.end());
  const { ensureOrderIntakeSchema } = req('../lib/orderIntake/orderIntakeSchema');
  await ensureOrderIntakeSchema();
  await req('../lib/companyApplicationsTable').ensureCompanyApplicationsTable();
  await req('../lib/staffTeams/staffTeams').saveStaffTeam('finance', [{ name: 'Finance', email: 'finance@example.com' }]);

  // ── An order as the storefront sends it, for a course whose SSG funding period is over ──
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  await pool.query(`DELETE FROM order_intake_document; DELETE FROM order_intake_company_submission; DELETE FROM company_application; DELETE FROM order_intake; DELETE FROM course_run; DELETE FROM course WHERE course_code = 'TGS-2020000001'`);
  await pool.query(`UPDATE order_intake_setting SET enabled = true, auto_enrol = true, drive_parent_folder_id = 'parentFolder' WHERE id = 1`);
  const course = (await pool.query(`INSERT INTO course (title, course_code, course_type, ssg_wsq_support_to, renewed_status)
    VALUES ('Test Course', 'TGS-2020000001', 'WSQ', $1, 'Processing') RETURNING id`, [day(-90)])).rows[0].id;
  const addOrder = async (item: number, sponsorship = 'company') => (await pool.query(
    `INSERT INTO order_intake (source, order_item_id, order_number, course_code, start_date, end_date, sponsorship, buyer_name, buyer_email, quantity, token, state)
     VALUES ('ai-mms', $1, $2, 'TGS-2020000001', $3, $4, $5, 'Contact', 'contact@example.com', 2, $6, 'received') RETURNING id::text, token`,
    [item, `TEST${item}`, day(20), day(21), sponsorship, `token-for-the-held-form-${item}`])).rows[0];
  const order = await addOrder(900001);
  const { processOrderIntake, loadIntake } = req('../lib/orderIntake/orderIntake');
  const { orderFormDestinationFor } = req('../lib/orderIntake/storefrontLinks');
  const { pendingClassFor } = req('../lib/orderIntake/heldCompanyForm');
  const { submitCompanyForm } = req('../lib/orderIntake/companySubmission');

  const first = await processOrderIntake(order.id, { dryRun: false });
  assert.equal(first.state, 'class_pending');
  assert.match((await loadIntake({ id: order.id })).last_error, /Waiting for the SSG renewal/);

  // ── The link opens the company form; a self-sponsored order still waits ──
  assert.deepEqual(await orderFormDestinationFor('900001'), { kind: 'form', url: `/company-enrol/${order.token}` });
  await addOrder(900002, 'self');
  assert.deepEqual(await orderFormDestinationFor('900002'), { kind: 'wait', reason: 'class_pending' });

  // ── The form is sent, with a document ──
  const learner = (fullName: string, nric: string) => ({ fullName, identityType: 'NRIC', idType: 'Singapore Citizen', nric, dateOfBirth: '1990-01-02', email: `${nric}@example.com`, mobile: '91234567', qualification: 'Degree', fundedBefore: 'No' });
  const data = (...learners: any[]) => ({
    companyName: 'Acme Pte Ltd', uen: '200001234A', contactName: 'Contact', contactDesignation: 'Manager', contactPhone: '91234567', contactEmail: 'contact@example.com',
    consentTerms: true, declarationTrue: true, declarationDocuments: true, consentMarketing: false, documentTypes: ['cpf90'], declarationVisible: true, documentsByEmail: false, plansSfec: false, learners,
  });
  const upload = () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'held-')), 'cpf.csv');
    writeFileSync(file, 'Acme Pte Ltd\nTan Ah Kow S1234567D\nLim Bee Bee S7654321J\n');
    return [{ path: file, filename: 'cpf.csv', mimeType: 'text/csv', size: 60 }];
  };
  let intake = await loadIntake({ id: order.id });
  const sent = await submitCompanyForm(intake, data(learner('Tan Ah Kow', 'S1234567D'), learner('Lim Bee Bee', 'S7654321J')), upload(), null, { pending: await pendingClassFor(intake) });
  assert.equal(sent.documents, 1);
  const folder = [...files.values()].find((f) => f.name === 'TGS-2020000001_Acme Pte Ltd')!;
  assert.ok(folder, 'the company folder is named by course code until the class is known');
  assert.deepEqual(shares, [{ fileId: folder.id, role: 'writer', type: 'anyone' }]);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM company_application')).rows[0].n, 0, 'nobody is enrolled without a class');
  assert.equal(released.length, 0);
  assert.equal((await loadIntake({ id: order.id })).state, 'class_pending', 'the order flow goes on looking for the class');
  assert.equal(mails.length, 1, 'staff get the form at once');
  assert.match(mails[0].html, /Nobody is enrolled yet: the class is not in the LMS yet/);
  assert.match(mails[0].html, /Waiting for the SSG renewal/);

  const marked = (await pool.query('SELECT emailed_at, emailed_md5, from_folder FROM order_intake_document')).rows;
  assert.ok(marked.length === 1 && marked[0].emailed_at && marked[0].emailed_md5 && !marked[0].from_folder, 'the folder job must not send the form\'s own document again');
  // The company adds a file to the folder before the class is there: staff check it, the kept form runs without it.
  await pool.query(`INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, from_folder) VALUES ($1, 'notInDrive', 'later.pdf', true)`, [sent.submissionId]);

  // ── Still no class: nothing happens, and the company is not emailed a second form ──
  mails.length = 0;
  await processOrderIntake(order.id, { dryRun: false });
  assert.equal(mails.length, 0);

  // ── The class arrives while Drive is down: the form stays kept and staff can Retry ──
  const run = (await pool.query(`INSERT INTO course_run (course_id, course_run_id, start_date, end_date, class_status) VALUES ($1, '1399999', $2, $3, 'Pending') RETURNING id`, [course, day(20), day(21)])).rows[0].id;
  const preview = await processOrderIntake(order.id, { dryRun: true });
  assert.equal((await loadIntake({ id: order.id })).course_run_uuid, null, 'a dry run changes nothing');
  assert.ok(preview.steps.length);
  driveDown = true;
  const failed = await processOrderIntake(order.id, { dryRun: false });
  assert.equal(failed.state, 'review');
  assert.match((await loadIntake({ id: order.id })).last_error, /could not be run: Drive is down/);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM order_intake_company_submission WHERE held_form IS NOT NULL')).rows[0].n, 1);

  // ── Retry: the learners are saved for the class and go to enrolment; no form is asked for again ──
  driveDown = false; mails.length = 0;
  const ok = await processOrderIntake(order.id, { dryRun: false });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(ok.state, 'form_submitted', ok.steps.join(' | '));
  const apps = (await pool.query('SELECT trainee_nric, course_run_id, employer_uen, supporting_doc_drive_file_id FROM company_application ORDER BY trainee_nric')).rows;
  assert.deepEqual(apps.map((a: any) => [a.trainee_nric, a.course_run_id, a.employer_uen]), [['S1234567D', '1399999', '200001234A'], ['S7654321J', '1399999', '200001234A']]);
  assert.ok(apps.every((a: any) => a.supporting_doc_drive_file_id), 'each learner keeps the document sent with the form');
  assert.equal(released.flat().length, 2, 'the documents cover both learners, so both are enrolled');
  assert.equal(files.get(folder.id)!.name, '1399999_Acme Pte Ltd', 'the folder takes the Course Run ID');
  assert.equal([...files.values()].filter((f) => f.body).length, 1, 'the document is not uploaded twice');
  const subs = (await pool.query('SELECT held_form, application_ids FROM order_intake_company_submission')).rows;
  assert.equal(subs.length, 1);
  assert.equal(subs[0].held_form, null);
  assert.equal(subs[0].application_ids.length, 2);
  assert.ok(!mails.some((m) => /company-enrol/.test(m.html)), 'the company is not asked for the form again');
  assert.equal((await loadIntake({ id: order.id })).course_run_uuid, run);

  // ── Run once more: nothing is enrolled twice ──
  await processOrderIntake(order.id, { dryRun: false });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(released.flat().length, 2);
});
