import test from 'node:test';
import { classEmailHours } from '../lib/email/classEmailHoursRule';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { Pool } from 'pg';
import * as feed from '../lib/mmsSync/coursewareFeed';
import * as ledger from '../lib/mmsSync/coursewareLedger';
import * as renderer from '../lib/learner/coursewareEmailTemplate';
import { buildCoursewareMasterTemplate } from '../lib/learner/coursewareMasterTemplate';

const config = { enabled: true, url: 'https://mms.example.test/courses/api_tms_import', publicOrigin: 'https://mms.example.test',
    apiKey: 'synthetic-key', providerId: 'test-provider', websiteId: 1 };
const row = (id = 1): feed.MmsCoursewareClass => ({ run_id: id, class_id: `C${String(id).padStart(6, '0')}`, product_id: 31,
    course_code: 'C926', course_title: 'Native Pending class', start_date: '2026-12-01', end_date: '2026-12-02', start_time: null, end_time: null,
    mode: 'Physical Classroom', virtual_link: null, login_url: 'https://mms.example.test/learnerlogin', class_url: null,
    courseware_available: false, warnings: ['Materials pending.'], learners: [{ name: 'Learner', email: 'learner@example.test' }] });
const envelope = (classes: feed.MmsCoursewareClass[], next_cursor: number | null = null) => ({ success: true, source: 'mms', timezone: 'Asia/Singapore',
    start_date: '2026-12-01', provider_id: config.providerId, website_id: 1, classes, next_cursor });
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function load(file: string, dependencies: Record<string, any>, extra: Record<string, any> = {}) {
    const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    const exports: any = {};
    vm.runInNewContext(js, { exports, require: (name: string) => {
        if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
        return dependencies[name];
    }, Buffer, URL, console, setTimeout: (fn: () => void) => fn(), ...extra }, { filename: file });
    return exports;
}

test('Singapore date and feed date validation handle UTC boundaries', () => {
    assert.equal(feed.singaporeDate(new Date('2026-11-30T16:00:00Z')), '2026-12-01');
    assert.equal(feed.singaporeDate(new Date('2026-12-01T15:59:59Z')), '2026-12-01');
    for (const date of ['2026-02-30', '2026-13-01', '2026-12-1', '', undefined]) assert.throws(() => feed.validateCoursewareDate(date));
    feed.validateCoursewareDate('2028-02-29');
});
test('authenticated read traverses more than 100 classes and never forwards credentials through redirects', async () => {
    const calls: string[] = [];
    const classes = await feed.readMmsCourseware(config, '2026-12-01', { fetch: (async (url: URL, init: RequestInit) => {
        calls.push(url.href); assert.equal(init.redirect, 'error'); assert.equal((init.headers as any)['x-api-key'], config.apiKey);
        return url.searchParams.get('cursor') === '0' ? reply(envelope(Array.from({ length: 100 }, (_, i) => row(i + 1)), 100)) : reply(envelope([row(101)]));
    }) as any });
    assert.equal(classes.length, 101); assert.equal(calls.length, 2); assert.match(calls[1], /cursor=100/);
    for (const bad of [{ ...config, publicOrigin: 'https://other.test' }, { ...config, url: 'https://evil.test/courses/api_tms_import' },
        { ...config, enabled: false }, { ...config, url: 'https://mms.example.test/courses/api_tms_import?key=oops' }]) assert.throws(() => feed.coursewareEndpoint(bad));
});
test('invalid scope, wrong start day, funded course and nonadvancing cursors fail closed', async () => {
    const cases = [{ ...envelope([row()]), provider_id: 'other' }, envelope([{ ...row(), course_code: 'TGS-123' }]),
        envelope([{ ...row(), start_date: '2026-12-02' }]), envelope([row()], 0), envelope([{ ...row(), login_url: 'https://evil.test/learnerlogin' }])];
    for (const value of cases) await assert.rejects(() => feed.readMmsCourseware(config, '2026-12-01', { fetch: (async () => reply(value)) as any }));
    await assert.rejects(() => feed.readMmsCourseware(config, '2026-12-01', { fetch: (async () => reply({}, 401)) as any }), /HTTP 401/);
});
test('roster normalizes duplicate addresses and separates invalid recipients', async () => {
    const input = { ...row(), learners: [{ name: 'One', email: ' Learner@Example.test ' }, { name: 'Duplicate', email: 'learner@example.test' },
        { name: 'Missing', email: '' }, { name: 'Injection', email: 'x@example.test\r\nBcc:x@evil.test' }] };
    const data = (await feed.readMmsCourseware(config, '2026-12-01', { fetch: (async () => reply(envelope([input]))) as any }))[0];
    assert.equal(feed.coursewareRecipients(data).valid.length, 1); assert.equal(feed.coursewareRecipients(data).invalid.length, 2);
});
test('only definite send rejections are retryable', () => {
    assert.equal(ledger.deliveryFailure({ response: { status: 429 } }).status, 'failed');
    for (const error of [new Error('timeout'), { code: 500 }, { code: 408 }, {}]) assert.equal(ledger.deliveryFailure(error).status, 'review');
});

test('real PostgreSQL ledger and sender preserve native roster eligibility, concurrency and uncertain outcomes', { skip: process.env.MMS_COURSEWARE_ISOLATED_TEST !== '1' }, async () => {
    const connection = { host: process.env.MMS_COURSEWARE_TEST_HOST === 'postgres' ? 'postgres' : '127.0.0.1',
        port: process.env.MMS_COURSEWARE_TEST_HOST === 'postgres' ? 5432 : 15461,
        database: 'mms_courseware_test', user: 'postgres', password: 'local-test-only' };
    const admin = new Pool(connection);
    assert.equal((await admin.query('select current_database() db')).rows[0].db, 'mms_courseware_test');
    await admin.query('CREATE SCHEMA courseware_fixture');
    const db = new Pool({ ...connection, options: '-c search_path=courseware_fixture' });
    const master = buildCoursewareMasterTemplate({ companyName: 'Fixture Academy', teamName: 'Fixture', logoUrl: 'https://example.test/logo.png',
        websiteUrl: 'https://example.test/', fundedPortalUrl: 'https://funded.example.test/', nonFundedPortalUrl: config.publicOrigin + '/learnerlogin', supportPhone: '123', supportEmail: 'support@example.test' });
    let current = row(), gmailError: any = null, refreshFailure = false;
    const sent: string[] = [];
    try {
        await db.query(`CREATE TABLE training_provider(id text PRIMARY KEY,uen text,created_at timestamptz,subject text,body text,courseware_attendance_email_subject text,
            courseware_attendance_email_body text,courseware_attendance_email_cc text,email_user text,google_client_id text,google_client_secret text,google_refresh_token text,contact_person_name text)`);
        await ledger.ensureCoursewareSchema(db); await ledger.ensureCoursewareSchema(db);
        await db.query(`INSERT INTO training_provider(id,uen,courseware_attendance_email_subject,courseware_attendance_email_body,email_user,google_client_id,google_client_secret,google_refresh_token)
            VALUES('fixture','TEST-UEN',$1,$2,'sender@example.test','synthetic','synthetic','synthetic')`, [master.subject, master.body]);
        assert.equal((await db.query('SELECT mms_courseware_enabled FROM training_provider')).rows[0].mms_courseware_enabled, false);
        const service = load('lib/mmsSync/coursewareService.ts', {
            'node:crypto': { randomUUID: () => 'fixture-batch' }, '../db': db,
            '../trainingPartnerIdentifiers': { getTrainingPartnerIdentifiers: async () => ({ name: 'Fixture Academy', uen: 'TEST-UEN' }) },
            './runtimeConfig': { loadMmsRuntimeConfig: async () => config },
            './coursewareFeed': { ...feed, singaporeDate: () => '2026-12-01', readMmsCourseware: async (_: unknown, date: string, options: any) => {
                if (options?.runId && refreshFailure) throw new Error('Synthetic refresh failure');
                return current.start_date === date ? [current] : [];
            } }, './coursewareLedger': ledger, '../learner/coursewareEmailTemplate': renderer,
            'googleapis': { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => ({ users: { messages: { send: async (input: any, options: any) => {
                assert.equal(options.retry, false); if (gmailError) throw gmailError;
                sent.push(Buffer.from(input.requestBody.raw, 'base64url').toString('utf8')); return { data: { id: `msg-${sent.length}` } };
            } } } }) } },
        });
        const preview = await service.previewMmsCourseware('2026-12-01');
        assert.equal(preview.classes[0].recipients.length, 1); assert.equal(sent.length, 0);
        assert.match(preview.classes[0].preview.html, /Course Run Code: C000001/);
        assert.doesNotMatch(preview.classes[0].preview.html, /WSQ|SWDA|take-attendance/);
        await service.updateMmsCoursewareSettings(true);
        assert.equal(sent.length, 0);
        assert.equal((await db.query('SELECT mms_courseware_owned FROM training_provider')).rows[0].mms_courseware_owned, true);
        const first = await service.runMmsCourseware(); assert.equal(first.totalSent, 1);
        const again = await service.runMmsCourseware(); assert.equal(again.totalSent, 0); assert.equal(sent.length, 1);
        assert.equal((await db.query('SELECT message_id FROM mms_courseware_delivery')).rows[0].message_id, 'msg-1');
        current = row(2); gmailError = new Error('Synthetic network timeout');
        assert.equal((await service.runMmsCourseware()).totalReview, 1);
        gmailError = null; assert.equal((await service.runMmsCourseware()).totalSent, 0);
        assert.equal((await db.query("SELECT status FROM mms_courseware_delivery WHERE mms_run_id=2")).rows[0].status, 'review');
        assert.equal((await service.resendMmsCourseware(2, 'learner@example.test', 'operator')).totalSent, 1);
        assert.equal((await db.query('SELECT previous_status FROM mms_courseware_resend')).rows[0].previous_status, 'review');
        current = { ...row(2), learners: [] };
        await assert.rejects(() => service.resendMmsCourseware(2, 'learner@example.test', 'operator'), /not on today/);
        current = row(3); refreshFailure = true;
        assert.equal((await service.runMmsCourseware()).totalErrors, 1); assert.equal(sent.length, 2); refreshFailure = false;
        const claims = await Promise.all(Array.from({ length: 6 }, () => ledger.claimCoursewareDelivery(db, {
            providerId: 'fixture', origin: config.publicOrigin, row: row(4), person: row().learners[0], date: '2026-12-01', batchId: 'parallel',
        })));
        assert.equal(claims.filter(Boolean).length, 1);
        await db.query("UPDATE mms_courseware_delivery SET updated_at=now()-interval '20 minutes' WHERE mms_run_id=4");
        assert.equal(await ledger.claimCoursewareDelivery(db, { providerId: 'fixture', origin: config.publicOrigin, row: row(4), person: row().learners[0], date: '2026-12-01', batchId: 'recover' }), null);
        assert.equal((await db.query('SELECT status FROM mms_courseware_delivery WHERE mms_run_id=4')).rows[0].status, 'review');
        current = row(5); gmailError = { response: { status: 429 } };
        for (let i = 0; i < 4; i++) await service.runMmsCourseware();
        assert.equal((await db.query('SELECT attempts FROM mms_courseware_delivery WHERE mms_run_id=5')).rows[0].attempts, 3);
        current = { ...row(6), learners: [] }; assert.equal((await service.runMmsCourseware()).totalSkipped, 1);
        await service.updateMmsCoursewareSettings(false);
        assert.equal((await db.query('SELECT mms_courseware_owned FROM training_provider')).rows[0].mms_courseware_owned, true);
        assert.equal((await service.runMmsCourseware()).enabled, false);
    } finally {
        await db.end(); await admin.query('DROP SCHEMA courseware_fixture CASCADE'); await admin.end();
    }
});

test('existing scheduler retains funded recipients and uses only MMS for owned C-code courses', async () => {
    let owned = true, enabled = true, mmsCalls = 0, mmsFail = false, fundedTakeover = false, shared = 0;
    const enrolmentRuns: string[] = [], sent: string[] = [];
    const db = { query: async (sql: string, values?: any[]) => {
        if (sql.includes('FROM training_provider LIMIT 1')) return { rows: [{ id: 'fixture', mms_courseware_enabled: enabled, mms_courseware_owned: owned,
            email_user: 'sender@example.test', google_client_id: 'synthetic', google_client_secret: 'synthetic', google_refresh_token: 'synthetic',
            email_subject: 'For {COURSE_NAME}', email_body: '<p>{COURSE_CODE} {COURSE_RUN_CODE}</p>' }] };
        if (sql.includes('FROM course_run cr')) return { rows: [{ db_uuid: 'funded', course_run_id: '12345', course_code: 'TGS-123', course_title: 'Funded' },
            { db_uuid: 'unfunded', course_run_id: 'legacy-C', course_code: 'C926', course_title: 'Non-funded' }] };
        if (sql.includes('FROM enrollment e')) { enrolmentRuns.push(values![0]); return { rows: [{ learner_name: 'Learner', learner_email: 'learner@example.test' }] }; }
        return { rows: [] };
    } };
    const sender = load('pages/api/external/auto-send-courseware-attendance.ts', {
        '@lib/auth/serviceKey': { isServiceRequest: () => false }, '../../../lib/db': db, crypto: { randomUUID: () => 'batch' },
        '../../../lib/trainingPartnerIdentifiers': { getTrainingPartnerIdentifiers: async () => ({ name: 'Fixture' }) },
        '../../../lib/google-drive/drive-helpers': { autoShareLearnerMaterials: async () => { shared++; return { files: 0 }; } },
        '../../../lib/mmsSync/legacyRouting': { learnerMail: async () => null },
        '../../../lib/learner/coursewareEmailTemplate': renderer,
        '../../../lib/email/fundedClassEmails': { fundedClassEmailTakeover: async () => fundedTakeover },
        '../../../lib/email/classEmailHoursRule': { classEmailHours },
        '../../../lib/email/classEmailHours': { loadTenantClassHours: async () => null },
        '../../../lib/class/classVenue': { formatClassVenue: () => '', getTenantDefaultClassVenue: async () => '' },
        '../../../lib/class/classVenueRule': { isTenantVenue: () => true },
        '../../../lib/mmsSync/coursewareLedger': { ensureCoursewareSchema: async () => {} },
        '../../../lib/mmsSync/coursewareService': { runMmsCourseware: async () => { mmsCalls++; if (mmsFail) throw new Error('Unavailable'); return { totalSent: 1, totalSkipped: 0, totalErrors: 0 }; } },
        googleapis: { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => ({ users: { messages: { send: async (input: any) => { sent.push(Buffer.from(input.requestBody.raw, 'base64url').toString()); } } } }) } },
    }, { process: { env: {} }, crypto: { randomUUID: () => 'key' } });
    assert.equal((await sender.runAutomation()).stats.totalSent, 2);
    assert.deepEqual(enrolmentRuns, ['funded']); assert.equal(mmsCalls, 1); assert.match(sent[0], /TGS-123/);
    enabled = false; enrolmentRuns.length = 0; await sender.runAutomation();
    assert.deepEqual(enrolmentRuns, ['funded']); assert.equal(mmsCalls, 1);
    enabled = true; mmsFail = true; enrolmentRuns.length = 0;
    assert.equal((await sender.runAutomation()).stats.totalErrors, 1); assert.deepEqual(enrolmentRuns, ['funded']);
    owned = false; enabled = false; enrolmentRuns.length = 0; await sender.runAutomation();
    assert.deepEqual(enrolmentRuns, ['funded', 'unfunded']);
    // While the funded class Welcome to TIA TMS job is on, a TGS class gets no start-day email,
    // but its learner materials are still shared; non-funded classes are unchanged.
    fundedTakeover = true; sent.length = 0; shared = 0; enrolmentRuns.length = 0;
    const res = await sender.runAutomation();
    assert.equal(res.stats.totalSent, 1); assert.doesNotMatch(sent.join('\n'), /TGS-123/); assert.equal(shared, 2);
});

test('real MMS HTTP feed traverses 103 native classes through the LMS client', { skip: process.env.MMS_COURSEWARE_HTTP_TEST !== '1' }, async () => {
    const connection = { ...config, providerId: 'tertiary-sg', url: 'http://localhost:18091/courses/api_tms_import',
        publicOrigin: 'http://localhost:18091', apiKey: 'isolated-courseware-key' };
    const classes = await feed.readMmsCourseware(connection, '2098-12-01', { fetch: (async (url: URL, init: RequestInit) => {
        const target = new URL(url); target.host = 'api:8080';
        return fetch(target, { ...init, headers: { ...init.headers, Host: 'localhost:18091' } });
    }) as any });
    assert.equal(classes.length, 103); assert.equal(classes[0].learners[0].email, 'learner@example.test');
});
