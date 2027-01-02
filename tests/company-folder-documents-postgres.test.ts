import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

/**
 * Every supporting document reaches Finance as an attachment, with the document check (user rule, 2027-01-02):
 * the files a company adds to its Drive folder after the form. Runs on a disposable PostgreSQL holding
 * database/01-schema.sql and database/migrations/*.sql; Google Drive and Gmail are fakes.
 */
const url = process.env.REGISTRATION_TEST_URL;

test('documents added to the company folder go to Finance as attachments, once, with the check', { skip: !url }, async (t) => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578', 'Disposable PostgreSQL only');
  process.env.DATABASE_URL = url;
  const req = createRequire(__filename);
  const stub = (name: string, change: any) => { const original = req(name); req.cache[req.resolve(name)]!.exports = { ...original, ...change }; };
  const mails: any[] = [];
  let gmailDown = false;
  stub('../lib/gmailOauthSend', { sendViaGmailOAuth: async (m: any) => { if (gmailDown) return { ok: false, error: 'Gmail is down' }; mails.push(m); return { ok: true }; } });
  const mammothText = new Map<string, string>();
  stub('../lib/orderIntake/supportingDocText', { supportingDocText: async (_p: string, name: string) => mammothText.get(name) ?? null });

  const now = Date.now();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const folder: Array<{ id: string; name: string; mimeType: string; body: Buffer; created: string; size?: number }> = [];
  const put = (id: string, name: string, body: string, minutesAgo: number, text?: string, mimeType = 'application/pdf', size?: number) => {
    folder.push({ id, name, mimeType, body: Buffer.from(body), created: at(minutesAgo), size });
    if (text) mammothText.set(name, text);
  };
  const drive: any = { files: {
    list: async () => ({ data: { files: folder.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: String(f.size ?? f.body.length), createdTime: f.created, webViewLink: `https://drive.google.com/file/d/${f.id}/view`, md5Checksum: createHash('md5').update(f.body).digest('hex') })) } }),
    get: async ({ fileId }: any) => ({ data: folder.find((f) => f.id === fileId)!.body }),
  } };

  const pool = req('../lib/db').default;
  t.after(() => pool.end());
  await req('../lib/orderIntake/orderIntakeSchema').ensureOrderIntakeSchema();
  await req('../lib/companyApplicationsTable').ensureCompanyApplicationsTable();
  await req('../lib/staffTeams/staffTeams').saveStaffTeam('finance', [{ name: 'Finance', email: 'finance@example.com' }]);
  await req('../lib/staffTeams/staffTeams').saveStaffTeam('operations', [{ name: 'Ops', email: 'ops@example.com' }]);
  await pool.query(`DELETE FROM order_intake_document; DELETE FROM order_intake_company_submission; DELETE FROM company_application; DELETE FROM order_intake`);
  const { emailCompanyFolderDocuments } = req('../lib/orderIntake/companyFolderDocuments');
  const run = () => emailCompanyFolderDocuments({ drive, now });

  const intake = (await pool.query(`INSERT INTO order_intake (source, order_item_id, order_number, course_code, course_title, start_date, end_date, sponsorship, buyer_name, buyer_email, quantity, token, state)
    VALUES ('ai-mms', 910001, 'TEST910001', 'TGS-2020000001', 'Test Course', CURRENT_DATE + 20, CURRENT_DATE + 21, 'company', 'Contact', 'contact@example.com', 2, 'token-folder-docs-910001', 'form_submitted') RETURNING id`)).rows[0].id;
  const app = (await pool.query(`INSERT INTO company_application (trainee_full_name, trainee_nric, auto_enrol_status) VALUES ('Tan Ah Kow', 'S1234567D', 'awaiting_verification') RETURNING id`)).rows[0].id;
  const check = { status: 'incomplete', documents: 0, unreadable: [], declarations: true, summary: '', learners: [
    { nric: 'S1234567D', fullName: 'Tan Ah Kow', status: 'not_named', foundIn: [] }, { nric: 'S7654321J', fullName: 'Lim Bee Bee', status: 'not_named', foundIn: [] }] };
  const form = (await pool.query(`INSERT INTO order_intake_company_submission (order_intake_id, company_name, uen, drive_folder_id, application_ids, document_check, submitted_at)
    VALUES ($1, 'Acme Pte Ltd', '200001234A', 'acmeFolder', ARRAY[$2]::uuid[], $3::jsonb, now() - interval '1 hour') RETURNING id`, [intake, app, JSON.stringify(check)])).rows[0].id;
  // The form's rows are dated now in this test; the rule only reads folders of forms sent since the release.
  assert.deepEqual(await run(), { folders: 1, emailed: [], waiting: 0, errors: [] }, 'an empty folder sends nothing');

  // ── A file the form's own email carried, and one added two minutes ago: the batch is not finished ──
  put('sent', 'form.pdf', 'form', 60, 'Acme Pte Ltd Tan Ah Kow S1234567D');
  await pool.query(`INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, emailed_at, emailed_md5) VALUES ($1, 'sent', 'form.pdf', now(), $2)`, [form, createHash('md5').update('form').digest('hex')]);
  put('new1', 'cpf.docx', 'cpf', 2, 'Acme Pte Ltd Lim Bee Bee S7654321J');
  assert.equal((await run()).waiting, 1);
  assert.equal(mails.length, 0);

  // ── Quiet for long enough, but Gmail is down: the run fails, nothing is marked, and the next run sends it ──
  folder[1].created = at(15);
  put('zip', 'payslips.zip', 'zip', 15, undefined, 'application/zip');
  gmailDown = true;
  assert.match((await run()).errors[0], /Acme Pte Ltd: the documents were not emailed to staff: Gmail is down/);
  gmailDown = false;
  assert.deepEqual((await run()).emailed, [{ company: 'Acme Pte Ltd', files: 1 }]);
  assert.equal(mails.length, 1);
  const mail = mails[0];
  assert.equal(mail.to, 'finance@example.com');
  assert.ok(mail.cc.includes('ops@example.com'));
  assert.deepEqual(mail.attachments.map((a: any) => [a.filename, a.content.toString()]), [['cpf.docx', 'cpf']], 'the form\'s own file is not sent twice');
  assert.match(mail.html, /Supporting document check \(automatic\)/);
  assert.match(mail.html, /2 of 2 learners named in them/, 'the check covers the whole folder');
  assert.match(mail.html, /payslips\.zip/);
  assert.match(mail.html, /1 learner\(s\) are waiting/);
  assert.doesNotMatch(mail.html, /S7654321J|S1234567D/, 'NRICs stay masked');
  assert.equal((await pool.query(`SELECT auto_enrol_status FROM company_application`)).rows[0].auto_enrol_status, 'awaiting_verification', 'nobody is enrolled by this job');
  assert.equal((await pool.query(`SELECT document_check->>'documents' AS n FROM order_intake_company_submission`)).rows[0].n, '2');

  // ── Once only ──
  assert.deepEqual((await run()).emailed, []);
  assert.equal(mails.length, 1);

  // ── A new version under the same name goes again; a file over the email limit is named with its link ──
  folder[1].body = Buffer.from('cpf corrected');
  put('huge', 'scan.pdf', 'x', 15, undefined, 'application/pdf', 30 * 1024 * 1024);
  assert.deepEqual((await run()).emailed, [{ company: 'Acme Pte Ltd', files: 2 }]);
  assert.deepEqual(mails[1].attachments.map((a: any) => a.content.toString()), ['cpf corrected']);
  assert.match(mails[1].html, /Too large to attach[\s\S]*file\/d\/huge\/view/);
  assert.deepEqual((await run()).emailed, []);

  // ── A second form with the same folder does not send the old files again ──
  await pool.query(`INSERT INTO order_intake_company_submission (order_intake_id, company_name, uen, drive_folder_id, document_check, submitted_at, folder_others_told)
    VALUES ($1, 'Acme Pte Ltd', '200001234A', 'acmeFolder', $2::jsonb, now() - interval '20 minutes', ARRAY['payslips.zip'])`, [intake, JSON.stringify(check)]);
  assert.deepEqual((await run()).emailed, []);
  assert.equal(mails.length, 2);
});
