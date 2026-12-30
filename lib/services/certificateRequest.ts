import type { drive_v3 } from 'googleapis';
import { createHash } from 'node:crypto';
import pool from '../db';
import { getGoogleDriveClient } from '../google-auth/googleAuth';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { NO_RECORD_BODY, NO_RECORD_SUBJECT, renderCertificateRequest } from '../email/certificateRequestTemplate';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { nricCertificateName } from '../learner/registeredLearner';
import { checkCertificateIssuance } from './certificateIssuance';
import { claimGeneration } from './certificateDelivery';
import type { CertificateRequestExecution } from '../sop/certificateRequestExecution';
import {
  CertificateRequest, RequestedCertificate, competentCertificates, driveFileId,
  matchLearner, singleEmail, withinLimit,
} from './certificateRequestRules';

const link = (id: string) => `https://drive.google.com/file/d/${id}/view`;

async function usableFile(drive: drive_v3.Drive, id: string, enrollment: string, email: string) {
  try {
    const { data } = await drive.files.get({
      fileId: id, supportsAllDrives: true,
      fields: 'id,trashed,mimeType,appProperties,permissions(type,emailAddress,deleted),resourceKey',
    });
    if (data.trashed || data.mimeType !== 'application/pdf' || !data.id) return null;
    if (data.appProperties?.enrollmentId && data.appProperties.enrollmentId !== enrollment) return null;
    if (!data.permissions?.some(p => !p.deleted && (p.type === 'anyone'
      || (p.type === 'user' && p.emailAddress?.toLowerCase() === email.toLowerCase())))) return null;
    return link(id) + (data.resourceKey ? '?resourcekey=' + encodeURIComponent(data.resourceKey) : '');
  } catch (error) {
    // Never treat a quota, auth or network failure as a deleted certificate.
    if (Number((error as { code?: number }).code) === 404) return null;
    throw error;
  }
}

async function certificateLink(drive: drive_v3.Drive, row: RequestedCertificate) {
  const id = driveFileId(row.certificate);
  if (id) {
    const url = await usableFile(drive, id, row.id, row.email);
    if (url) return { url, source: 'existing' } as const;
  }

  // Recover an orphaned upload by its exact enrolment, never by the learner's filename alone.
  const { data } = await drive.files.list({
    q: `trashed = false and mimeType = 'application/pdf' and appProperties has { key='enrollmentId' and value='${row.id}' }`,
    orderBy: 'createdTime desc', fields: 'files(id)', pageSize: 10,
  });
  for (const file of data.files || []) {
    if (!file.id || file.id === id) continue;
    const url = await usableFile(drive, file.id, row.id, row.email);
    if (!url) continue;
    const saved = await pool.query(`UPDATE enrollment SET certificate=$1 WHERE id=$2
      AND certificate IS NOT DISTINCT FROM $3 AND certificate IS DISTINCT FROM '__generating__'`, [url, row.id, row.certificate]);
    if (saved.rowCount) return { url, source: 'recovered' } as const;
  }

  // Reuse already-issued certificates even when historical attendance is unavailable.
  // A new PDF always needs the normal self-service attendance and cancellation checks.
  if (!(await checkCertificateIssuance(row.id)).allowed) return null;
  const issued = await claimGeneration(
    { enrollmentId: row.id, learnerName: row.name, certificateUrl: null }, pool,
    { missingUrl: row.certificate === '__generating__' ? null : row.certificate },
  );
  const newId = driveFileId(issued.url);
  const url = newId ? await usableFile(drive, newId, row.id, row.email) : null;
  if (!url) throw new Error('Certificate PDF cannot be verified');
  return { url, source: issued.generated ? 'created' : 'existing' } as const;
}

interface ReplyPlan {
  mmsDelivery?: 'links' | 'no_record';
  deliver?: () => Promise<void>;
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Coordinate before either system sends. Each sender resolves its own recipient locally.
export async function prepareCertificateReply(request: CertificateRequest, run?: CertificateRequestExecution): Promise<ReplyPlan> {
  // Older storefront clients still ask for authorisation for MMS-only requests.
  // Do not resolve a TMS identity, search enrolments or touch Drive for them.
  if (!request.funded || /^C-?\d/i.test(request.courseCode)) {
    const { nonFunded, mmsRecipient, mmsStatus } = request;
    if (!nonFunded || !mmsRecipient || (mmsStatus !== 'links' && mmsStatus !== 'empty')) return {};
    const key = digest([mmsRecipient, request.courseCode.toUpperCase(), mmsStatus].join(':'));
    if (!await withinLimit(pool, 'selection:' + key, 1) || !await withinLimit(pool, 'learner:' + mmsRecipient, 3)) return {};
    return { mmsDelivery: mmsStatus === 'links' ? 'links' : 'no_record' };
  }
  await ensureEnrolmentDetailRequestTable();
  const userId = await matchLearner(pool, request.identity);
  const withhold = (reason: string): ReplyPlan => {
    run?.step('Withhold the reply', 'skipped', reason);
    return {};
  };
  if (userId === 'ambiguous' || request.mmsStatus === 'ambiguous') return withhold('Ambiguous learner match. No email sent.');
  const rows = userId ? await competentCertificates(pool, userId, request.courseCode, request) : [];
  let learner: Pick<RequestedCertificate, 'name' | 'email'> | undefined = rows[0];
  if (!learner && userId) {
    const result = await pool.query<{email: string; name: string}>(
      `SELECT trim(email) AS email, full_name AS name FROM app_user u
        WHERE id=$1 AND lower(account_status)='active'
          AND (EXISTS (SELECT 1 FROM enrollment e WHERE e.user_id=u.id)
            OR EXISTS (SELECT 1 FROM learner_profile lp WHERE lp.user_id=u.id))`, [userId]);
    learner = result.rows[0];
  }
  const to = learner && singleEmail(learner.email) ? learner.email : null;
  const recipient = to ? digest(to.toLowerCase()) : request.mmsRecipient;
  if (!recipient) return withhold('No registered recipient found.');
  if (!request.identity.includes('@') && request.mmsRecipient && request.mmsRecipient !== recipient) {
    return withhold('The name matched different recipients in TMS and MMS.');
  }
  run?.step('Check funded enrolments', 'completed', `Matching funded records: ${rows.length}.`);

  const hasMms = request.mmsStatus === 'links';
  if (request.mmsStatus === 'unavailable') {
    run?.step('Check MMS result', 'failed', 'MMS lookup unavailable. A no-record update is withheld.');
    if (!rows.length) return {};
  }
  const noRecord = !rows.length && !hasMms;
  // Current and former codes for the same set of TMS enrolments count as one resend.
  const filter = rows.length && !hasMms ? '' : request.courseCode.toUpperCase();
  const selection = digest([recipient, filter, request.funded, request.nonFunded,
    request.mmsStatus, ...rows.map(r => r.id).sort()].join(':'));
  if (!(await withinLimit(pool, 'selection:' + selection, 1))) return withhold('Repeat selection within the request limit.');
  if (!(await withinLimit(pool, 'learner:' + recipient, 3))) return withhold('Learner email limit reached.');
  run?.step('Check repeat requests', 'completed', 'Request within the sending limits.');

  const plan: ReplyPlan = {};
  if (hasMms) plan.mmsDelivery = 'links';
  if (rows.length && userId && to) {
    plan.deliver = () => deliverRequestedCertificates(request, userId, rows, run);
  } else if (noRecord && to && learner) {
    const message = renderCertificateRequest(nricCertificateName(learner.name) || 'Learner', [], NO_RECORD_SUBJECT, NO_RECORD_BODY);
    plan.deliver = async () => {
      run?.progress('Send the no-record update');
      const sent = await sendViaGmailOAuth({ to, replyTo: 'support@tertiaryinfotech.com', avoidDuplicateRetry: true, ...message });
      if (!sent.ok) throw new Error('Certificate status email failed');
      run?.step('Send the no-record update', 'completed', 'Gmail accepted the no-record email.');
    };
  } else if (noRecord && request.mmsStatus === 'empty') {
    plan.mmsDelivery = 'no_record';
  } else if (!hasMms) {
    return withhold('No usable TMS email address.');
  }
  return plan;
}

async function deliverRequestedCertificates(request: CertificateRequest, userId: string, rows: RequestedCertificate[], run?: CertificateRequestExecution) {
  const { email, name } = rows[0];

  run?.progress('Prepare funded PDFs');
  const drive = await getGoogleDriveClient(pool);
  const counts = { existing: 0, recovered: 0, created: 0, ineligible: 0, failed: 0 };
  const links = new Map<string, string>();
  for (const row of rows) {
    try {
      const file = await certificateLink(drive, row);
      if (file) {
        links.set(row.id, file.url);
        counts[file.source]++;
      } else counts.ineligible++;
    } catch {
      counts.failed++;
      console.error('[certificate-request] Could not retrieve certificate for enrolment', row.id);
    }
  }
  run?.step('Prepare funded PDFs', counts.failed ? 'failed' : links.size ? 'completed' : 'skipped',
    `Existing ${counts.existing}, recovered ${counts.recovered}, created ${counts.created}, ineligible ${counts.ineligible}, failed ${counts.failed}.`);
  if (!links.size) return;

  // Drive may take time. Recheck the registered address and results immediately before sending.
  run?.progress('Recheck the recipient and saved links');
  const current = await competentCertificates(pool, userId, request.courseCode, request);
  const urls = new Set<string>();
  for (const row of current) {
    const url = links.get(row.id);
    if (url && row.email === email && driveFileId(row.certificate) === driveFileId(url)) urls.add(url);
  }
  run?.step('Recheck the recipient and saved links', urls.size ? 'completed' : 'skipped',
    urls.size ? `Verified links: ${urls.size}.` : 'The records changed. No links sent.');
  if (!urls.size) return;
  run?.progress('Send funded certificate links');
  const { rows: [template] } = await pool.query(`SELECT
      to_jsonb(tp)->>'certificate_email_request_subject' AS subject,
      to_jsonb(tp)->>'certificate_email_request_body' AS body
    FROM training_provider tp ORDER BY created_at ASC NULLS LAST LIMIT 1`);
  const message = renderCertificateRequest(nricCertificateName(name) || 'Learner', [...urls],
    template?.subject || undefined, template?.body || undefined);
  const result = await sendViaGmailOAuth({
    to: email, replyTo: 'support@tertiaryinfotech.com', avoidDuplicateRetry: true, ...message,
  });
  if (!result.ok) throw new Error('Certificate link email failed');
  run?.step('Send funded certificate links', 'completed',
    `Gmail accepted ${urls.size} ${urls.size === 1 ? 'link' : 'links'}.${counts.failed ? ' Some PDFs failed. Check before resending.' : ''}`);
}
