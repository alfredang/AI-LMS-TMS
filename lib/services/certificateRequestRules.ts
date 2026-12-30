import type { Pool } from 'pg';

export interface CourseSelection { funded: boolean; nonFunded: boolean }
export interface CertificateRequest extends CourseSelection {
  identity: string; courseCode: string; source: string;
  mmsStatus: 'none' | 'empty' | 'links' | 'ambiguous' | 'unavailable';
  mmsRecipient: string | null;
}

export function parseCertificateRequest(body: Record<string, unknown> | null): CertificateRequest | null {
  if (!body || typeof body.identity !== 'string' || typeof body.source !== 'string'
      || !/^[a-f0-9]{64}$/.test(body.source) || (body.courseCode != null && typeof body.courseCode !== 'string')) return null;
  if (/[\x00-\x1f\x7f]/.test(body.identity + (body.courseCode || ''))) return null;
  const identity = body.identity.trim().replace(/\s+/g, ' ');
  const courseCode = String(body.courseCode || '').trim();
  if (!identity || identity.length > 254 || courseCode.length > 80
      || (identity.includes('@') && !singleEmail(identity)) || /^[STFGM]\d{7}[A-Z]$/i.test(identity)) return null;
  const { funded, nonFunded } = body;
  if (typeof funded !== 'boolean' || typeof nonFunded !== 'boolean' || !(funded || nonFunded)) return null;
  const mmsStatus = nonFunded ? body.mmsStatus : 'none';
  if (mmsStatus !== 'none' && mmsStatus !== 'empty' && mmsStatus !== 'links'
      && mmsStatus !== 'ambiguous' && mmsStatus !== 'unavailable') return null;
  const mmsRecipient = mmsStatus === 'links' || mmsStatus === 'empty' ? body.mmsRecipient : null;
  if (mmsRecipient !== null && (typeof mmsRecipient !== 'string' || !/^[a-f0-9]{64}$/.test(mmsRecipient))) return null;
  if ((mmsStatus === 'links' || mmsStatus === 'empty') && !mmsRecipient) return null;
  return { identity, courseCode, source: body.source, funded, nonFunded, mmsStatus, mmsRecipient };
}

export function singleEmail(value: string): boolean {
  return /^[^@\s<>,;:"\\]+@[^@\s<>,;:"\\]+\.[^@\s<>,;:"\\]+$/.test(value) && !/\.invalid$/i.test(value);
}

export function driveFileId(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.origin !== 'https://drive.google.com' || u.username || u.password) return null;
    const id = u.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1]
      || (['/open', '/uc'].includes(u.pathname) ? u.searchParams.get('id') : null);
    return id && /^[\w-]+$/.test(id) ? id : null;
  } catch { return null; }
}

// Match a single account BEFORE applying course or result filters. Never join by a masked NRIC.
export async function matchLearner(db: Pool, identity: string): Promise<string | null | 'ambiguous'> {
  const email = identity.includes('@');
  const matches = (column: string) => `lower(regexp_replace(btrim(${column}), '[[:space:]]+', ' ', 'g')) = lower($1)`;
  const result = await db.query(`
    SELECT DISTINCT user_id FROM (
      SELECT u.id AS user_id FROM app_user u WHERE ${email
        ? `EXISTS (SELECT 1 FROM unnest(ARRAY[u.email,u.secondary_email] || u.additional_emails) addr WHERE ${matches('addr')})`
        : matches('u.full_name')}
      ${email ? `UNION ALL SELECT e.user_id FROM enrollment e WHERE ${matches('e.email')}` : ''}
      UNION ALL
      SELECT coalesce(e.user_id,f.user_id) AS user_id FROM enrolment_detail_request f LEFT JOIN enrollment e ON e.id=f.enrollment_uuid
        WHERE f.status <> 'dismissed' AND ${matches(email ? 'f.email' : 'f.trainee_name')}
      UNION ALL
      SELECT e.user_id FROM ssg_enrolment_record s
        JOIN course_run r ON r.course_run_id::text=s.course_run_id
        JOIN enrollment e ON e.course_run_id=r.id
          AND (s.enrolment_reference=NULLIF(e.enrolment_id,'') OR
            (e.nric ~* '^[STFGM][0-9]{7}[A-Z]$' AND upper(e.nric)=upper(s.learner_nric)))
        WHERE ${matches(email ? 's.learner_email' : 's.learner_name')}
      ${email ? '' : `UNION ALL SELECT e.user_id FROM ssg_enrolments s JOIN enrollment e
        ON s.enrolment_id=NULLIF(e.enrolment_id,'') WHERE ${matches('s.trainee_name')}`}
    ) matches WHERE user_id IS NOT NULL LIMIT 2`, [identity]);
  if (result.rows.length > 1) return 'ambiguous';
  return result.rows[0]?.user_id ?? null;
}

export interface RequestedCertificate {
  id: string; name: string; email: string; certificate: string | null;
}

export async function competentCertificates(db: Pool, userId: string, code: string, selection: CourseSelection): Promise<RequestedCertificate[]> {
  if (!selection.funded || /^C-?\d/i.test(code)) return [];
  const { rows } = await db.query<RequestedCertificate>(`
    SELECT e.id, e.certificate, trim(u.email) AS email,
      COALESCE(NULLIF(trim(s.learner_name),''), NULLIF(trim(ssg.trainee_name),''), NULLIF(trim(f.trainee_name),''), u.full_name) AS name
    FROM enrollment e JOIN app_user u ON u.id=e.user_id
    JOIN course c ON c.id=e.course_id JOIN course_run r ON r.id=e.course_run_id
    LEFT JOIN ssg_enrolment_record s ON s.enrolment_reference=NULLIF(e.enrolment_id,'') AND s.course_run_id=r.course_run_id::text
    LEFT JOIN LATERAL (SELECT trainee_name FROM ssg_enrolments
      WHERE enrolment_id=NULLIF(e.enrolment_id,'') AND course_run_id=r.course_run_id::text
      ORDER BY imported_at DESC LIMIT 1) ssg ON true
    LEFT JOIN LATERAL (SELECT trainee_name FROM enrolment_detail_request
      WHERE enrollment_uuid=e.id AND status<>'dismissed' ORDER BY submitted_at DESC LIMIT 1) f ON true
    WHERE e.user_id=$1 AND lower(u.account_status)='active'
      AND lower(trim(e.assessment_status::text)) IN ('competent','passed')
      AND lower(trim(coalesce(e.enrolment_status,''))) NOT IN ('cancelled','withdrawn','admin removed')
      AND r.is_deleted IS NOT TRUE AND lower(trim(coalesce(r.class_status::text,''))) <> 'cancelled'
      -- A historical C enrolment stays with MMS even if the catalogue now lists a TGS code.
      AND coalesce(trim(e.course_reference),'') !~* '^C-?[0-9]'
      AND coalesce(trim(c.course_code),'') !~* '^C-?[0-9]'
      AND coalesce(trim(c.new_course_code),'') !~* '^C-?[0-9]'
      AND (trim(e.course_reference) ILIKE 'TGS-%' OR trim(c.course_code) ILIKE 'TGS-%'
        OR trim(c.new_course_code) ILIKE 'TGS-%')
      AND ($2='' OR lower(trim(c.course_code))=lower($2) OR lower(trim(c.new_course_code))=lower($2)
        OR lower(trim(e.course_reference))=lower($2))
    ORDER BY r.end_date DESC NULLS LAST, e.id`, [userId, code]);
  return rows;
}

// Atomic across app replicas. Store only opaque IP digests and internal account IDs for throttling.
export async function withinLimit(db: Pool, key: string, limit: number): Promise<boolean> {
  await db.query(`CREATE TABLE IF NOT EXISTS certificate_request_limit (
    bucket text PRIMARY KEY, expires_at timestamptz NOT NULL, hits integer NOT NULL)`);
  await db.query('DELETE FROM certificate_request_limit WHERE expires_at <= now()');
  const result = await db.query(`INSERT INTO certificate_request_limit AS t (bucket,expires_at,hits)
    VALUES ($1, now()+interval '10 minutes', 1)
    ON CONFLICT (bucket) DO UPDATE SET hits=t.hits+1 WHERE t.hits<$2 RETURNING hits`, [key,limit]);
  return result.rows.length === 1;
}
