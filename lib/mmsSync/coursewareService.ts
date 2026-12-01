import { randomUUID } from 'node:crypto';
import { google } from 'googleapis';
import pool from '../db';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { loadMmsRuntimeConfig } from './runtimeConfig';
import { coursewareEndpoint, coursewareRecipients, readMmsCourseware, singaporeDate, validateCoursewareDate, type MmsCoursewareClass } from './coursewareFeed';
import { claimCoursewareDelivery, deliveryFailure, ensureCoursewareSchema, finishCoursewareDelivery } from './coursewareLedger';
import { coursewareDates, escapeCoursewareHtml, renderCoursewareEmail, validateCoursewareTemplate } from '../learner/coursewareEmailTemplate';

async function context() {
    await ensureCoursewareSchema(pool);
    const company = await getTrainingPartnerIdentifiers();
    const provider = (await pool.query(`SELECT id,mms_courseware_enabled,mms_courseware_owned,courseware_attendance_email_subject AS subject,
        courseware_attendance_email_body AS body,courseware_attendance_email_cc AS cc,
        email_user,google_client_id,google_client_secret,google_refresh_token,contact_person_name
        FROM training_provider WHERE uen=$1 ORDER BY created_at ASC NULLS LAST LIMIT 1`, [company.uen])).rows[0];
    if (!provider) throw new Error('No training provider is configured.');
    return { provider, config: await loadMmsRuntimeConfig(), company };
}
type Context = Awaited<ReturnType<typeof context>>;

export function renderMmsCourseware(row: MmsCoursewareClass, name: string, provider: { subject: string; body: string }, company: any) {
    const displayDate = (date: string) => new Intl.DateTimeFormat('en-SG', {
        timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric',
    }).format(new Date(`${date}T00:00:00+08:00`));
    const rendered = renderCoursewareEmail(provider.subject, provider.body, {
        studentName: name, courseName: row.course_title, courseCode: row.course_code, courseRunCode: row.class_id,
        courseStartDate: displayDate(row.start_date), courseDates: coursewareDates(displayDate(row.start_date), displayDate(row.end_date || row.start_date)),
        courseStartTime: row.start_time || '', courseVenue: row.mode, attendanceVerified: false,
        companyName: company.name, companyShortName: company.companyShortname, companyWebsite: company.companyWebsite,
        companyEmail: company.supportEmail || company.companyEmail, companyPhone: company.contactTel, siteUrl: row.login_url,
    });
    if (!row.courseware_available) rendered.html += `<p>${escapeCoursewareHtml('Course materials are not yet available. Sign in for class access and contact support if needed.')}</p>`;
    return rendered;
}

export async function mmsCoursewareSettings() {
    const ctx = await context();
    let configured = false;
    try { coursewareEndpoint(ctx.config); configured = true; } catch { /* status only */ }
    return { enabled: ctx.provider.mms_courseware_enabled === true, configured, timezone: 'Asia/Singapore', today: singaporeDate() };
}
export async function updateMmsCoursewareSettings(enabled: boolean) {
    const ctx = await context();
    if (enabled) {
        coursewareEndpoint(ctx.config);
        validateCoursewareTemplate(ctx.provider.subject || '', ctx.provider.body || '');
        if (!ctx.provider.subject || !ctx.provider.body) throw new Error('Save the courseware email template before enabling MMS delivery.');
        assertSender(ctx);
        // A successful read, including an empty date, verifies the actual feed and credential.
        await readMmsCourseware(ctx.config, singaporeDate());
    }
    await pool.query('UPDATE training_provider SET mms_courseware_enabled=$2,mms_courseware_owned=mms_courseware_owned OR $2 WHERE id=$1', [ctx.provider.id, enabled]);
    return { enabled };
}

export async function previewMmsCourseware(date: string) {
    validateCoursewareDate(date);
    const ctx = await context();
    const rows = await readMmsCourseware(ctx.config, date);
    const origin = coursewareEndpoint(ctx.config).origin;
    const deliveries = (await pool.query(`SELECT mms_run_id,learner_email,status,message_id,last_error,updated_at FROM mms_courseware_delivery
        WHERE provider_id=$1 AND mms_origin=$2 AND mms_run_id=ANY($3::bigint[])`, [String(ctx.provider.id), origin, rows.map(r => r.run_id)])).rows;
    return { enabled: ctx.provider.mms_courseware_enabled === true, date, classes: rows.map(row => {
        const recipients = coursewareRecipients(row);
        return { ...row, learners: undefined, recipients: recipients.valid.map(person => ({ ...person,
            delivery: deliveries.find(d => Number(d.mms_run_id) === row.run_id && d.learner_email === person.email)?.status || 'unsent',
        })), invalid_recipients: recipients.invalid, preview: renderMmsCourseware(row, recipients.valid[0]?.name || 'Learner', ctx.provider, ctx.company) };
    }) };
}

function assertSender(ctx: Context) {
    const p = ctx.provider;
    if (!p.email_user || !p.google_client_id || !p.google_client_secret || !p.google_refresh_token)
        throw new Error('Google email integration is incomplete.');
    if ([p.email_user, p.contact_person_name, p.cc].some(v => /[\r\n]/.test(v || '')))
        throw new Error('Email sender or CC configuration contains invalid line breaks.');
}
async function send(ctx: Context, email: string, subject: string, html: string): Promise<string> {
    const p = ctx.provider;
    const auth = new google.auth.OAuth2(p.google_client_id, p.google_client_secret);
    auth.setCredentials({ refresh_token: p.google_refresh_token });
    const from = p.contact_person_name ? `=?UTF-8?B?${Buffer.from(p.contact_person_name).toString('base64')}?= <${p.email_user}>` : p.email_user;
    const raw = [`From: ${from}`, `To: ${email}`, ...(p.cc ? [`Cc: ${p.cc}`] : []),
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', '', html].join('\r\n');
    const result = await google.gmail({ version: 'v1', auth }).users.messages.send({ userId: 'me', requestBody: { raw: Buffer.from(raw).toString('base64url') } }, { retry: false, timeout: 30000 });
    if (!result.data.id) throw new Error('Email provider did not return a message ID.');
    return result.data.id;
}

/** The existing start-day scheduler owns this path. No Master List or handover gate. */
export async function runMmsCourseware(options: { batchId?: string; actor?: string; runId?: number; email?: string } = {}) {
    const ctx = await context();
    const stats = { totalSent: 0, totalSkipped: 0, totalErrors: 0, totalReview: 0 };
    if (ctx.provider.mms_courseware_enabled !== true) return { ...stats, enabled: false };
    assertSender(ctx);
    if (!ctx.provider.subject || !ctx.provider.body) throw new Error('Save the courseware email template before sending.');
    validateCoursewareTemplate(ctx.provider.subject, ctx.provider.body);
    const date = singaporeDate(), origin = coursewareEndpoint(ctx.config).origin, batchId = options.batchId || randomUUID();
    const rows = await readMmsCourseware(ctx.config, date, { runId: options.runId });
    for (const row of rows) {
        const recipients = coursewareRecipients(row);
        for (const person of recipients.invalid) {
            await noteSkipped(row, date, batchId, person.name, person.email, 'Invalid or missing MMS roster email.'); stats.totalSkipped++;
        }
        if (!row.learners.length) { await noteSkipped(row, date, batchId, '', '', 'MMS class has no roster recipients.'); stats.totalSkipped++; }
        for (const person of recipients.valid) {
            if (options.email && options.email !== person.email) continue;
            // Refresh the exact MMS class immediately before claiming each recipient.
            let current: MmsCoursewareClass | undefined;
            try { current = (await readMmsCourseware(ctx.config, date, { runId: row.run_id }))[0]; }
            catch { stats.totalErrors++; await noteSkipped(row, date, batchId, person.name, person.email, 'MMS eligibility refresh failed; no email sent.'); continue; }
            if (singaporeDate() !== date || !current || !coursewareRecipients(current).valid.some(p => p.email === person.email)) {
                await noteSkipped(row, date, batchId, person.name, person.email, 'Class date or roster changed; no email sent.'); stats.totalSkipped++; continue;
            }
            const rendered = renderMmsCourseware(current, person.name, ctx.provider, ctx.company);
            const id = await claimCoursewareDelivery(pool, { providerId: String(ctx.provider.id), origin, row: current, person, date, batchId, actor: options.actor });
            if (!id) { stats.totalSkipped++; continue; }
            let messageId: string;
            try { messageId = await send(ctx, person.email, rendered.subject, rendered.html); }
            catch (error) {
                const failure = deliveryFailure(error);
                await finishCoursewareDelivery(pool, id, failure.status, null, failure.message);
                stats.totalErrors++; if (failure.status === 'review') stats.totalReview++;
                continue;
            }
            // If recording fails after Gmail accepted, leave sending for review; never retry the email here.
            await finishCoursewareDelivery(pool, id, 'sent', messageId, current.warnings.join(' ') || null);
            stats.totalSent++;
        }
    }
    return { ...stats, enabled: true, batchId };
}

export async function resendMmsCourseware(runId: number, email: string, actor: string) {
    if (!Number.isSafeInteger(runId) || runId < 1 || typeof email !== 'string') throw new Error('Select one class and learner to resend.');
    email = email.trim().toLowerCase();
    const ctx = await context();
    if (!ctx.provider.mms_courseware_enabled) throw new Error('Enable MMS delivery before requesting a resend.');
    const row = (await readMmsCourseware(ctx.config, singaporeDate(), { runId }))[0];
    if (!row || !coursewareRecipients(row).valid.some(p => p.email === email)) throw new Error('This learner is not on today’s MMS class roster.');
    const origin = coursewareEndpoint(ctx.config).origin;
    // Save the previous outcome atomically before making one delivery retryable.
    const result = await pool.query(`WITH previous AS (
        SELECT id,status,message_id FROM mms_courseware_delivery WHERE provider_id=$1 AND mms_origin=$2 AND mms_run_id=$3 AND learner_email=$4
        AND status IN ('sent','review','failed','skipped') FOR UPDATE
    ), audit AS (
        INSERT INTO mms_courseware_resend(delivery_id,actor,previous_status,previous_message_id)
        SELECT id,$5,status,message_id FROM previous RETURNING delivery_id
    ) UPDATE mms_courseware_delivery SET status='pending',attempts=0,resend_count=resend_count+1,requested_by=$5,updated_at=now()
      WHERE id IN (SELECT delivery_id FROM audit) RETURNING id`, [String(ctx.provider.id), origin, runId, email, actor]);
    if (!result.rows.length) throw new Error('No completed or reviewed delivery is available to resend. Refresh the preview.');
    return runMmsCourseware({ actor, runId, email });
}

async function noteSkipped(row: MmsCoursewareClass, date: string, batchId: string, name: string, email: string, reason: string) {
    // Reuse the existing operational log for classes that cannot form a delivery identity.
    await pool.query(`INSERT INTO auto_send_courseware_attendance_log
        (run_id,course_run_id,course_title,course_code,learner_name,learner_email,status,error_message,source_system,mms_run_id,mms_class_id)
        VALUES($1,$2,$3,$4,$5,$6,'skipped',$7,'mms',$8,$2)`, [batchId, row.class_id, row.course_title, row.course_code, name, email, `MMS ${date}: ${reason}`, row.run_id]);
}
