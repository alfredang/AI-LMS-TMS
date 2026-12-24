import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { queryWithTimeout, STATEMENT_TIMEOUT_CODE } from '../../../lib/dbSchemaGuard';
import { ensureInvoiceJobsTable, ensureInvoiceJobSfcColumns } from '../../../lib/services/invoiceJobs';
import { ensureSfecClaimTables } from '../../../lib/finance/sfecClaims';
import { upsertSsgEnrolmentFromLocalEnrollment } from '../../../lib/services/billingSync';
import { ensureSsgEnrolmentGrantRollupColumns } from '../../../lib/services/grantImport/ensureSsgEnrolmentGrantRollups';
import { reconcileConsolidatedFinanceEnrolmentsThrottled } from '../../../lib/services/consolidatedFinanceSync';
import { syncGrantsForShownRows } from '../../../lib/services/missingGrantSync';

/** Normalized course run start date as YYYY-MM-DD text (matches sync-all-course-runs-from-ssg). */
const RUN_START_NORM_SQL = `(
  CASE
    WHEN (se.raw_data->'course'->'run'->>'startDate') ~ '^[0-9]{8}$' THEN
      substr((se.raw_data->'course'->'run'->>'startDate'), 1, 4) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 5, 2) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 7, 2)
    WHEN (se.raw_data->'course'->'run'->>'startDate') ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN
      substr((se.raw_data->'course'->'run'->>'startDate'), 7, 4) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 4, 2) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 1, 2)
    ELSE NULLIF(trim(se.raw_data->'course'->'run'->>'startDate'), '')
  END
)`;

const TODAY_SG_SQL = `to_char((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Singapore')::date, 'YYYY-MM-DD')`;

// Server-side cap per query. One view of this page ran 9+ minutes on prod (2026-11-23) and its
// read locks stalled a Bulk SFC upload and ~30 other sessions; a capped query releases them.
const QUERY_TIMEOUT_MS = 30_000;
const timedQuery = (sql: string, params: unknown[] = []) => queryWithTimeout(pool, sql, params, QUERY_TIMEOUT_MS);

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    await ensureInvoiceJobsTable();
    await ensureInvoiceJobSfcColumns().catch(() => {});
    await ensureSfecClaimTables();
    await ensureSsgEnrolmentGrantRollupColumns();
    // Learners enrolled through any LMS path (or pulled by the scheduler) but never written
    // to ssg_enrolments would otherwise be invisible here. Insert-only, throttled to 1/min.
    await reconcileConsolidatedFinanceEnrolmentsThrottled();

    const backfill = await pool.query(
      `SELECT ij.enrolment_id::text AS enrolment_id
       FROM public.invoice_jobs ij
       WHERE ij.status = 'done'
         AND ij.enrolment_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM ssg_enrolments se
           WHERE TRIM(COALESCE(se.enrolment_id, '')) = TRIM(COALESCE(ij.enrolment_id, ''))
         )
       ORDER BY ij.updated_at DESC
       LIMIT 100`
    );
    for (const row of backfill.rows) {
      try {
        if (row.enrolment_id) await upsertSsgEnrolmentFromLocalEnrollment(row.enrolment_id);
      } catch (e) {
        console.warn('[finance/all-course-runs] ssg backfill:', e);
      }
    }

    const page = parseInt(req.query.page as string) || 0;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
    const search = (req.query.search as string || '').trim();
    const courseRunId = (req.query.courseRunId as string || '').trim();
    const status = (req.query.status as string || '').trim();
    const sort = req.query.sort === 'oldest' ? 'ASC' : 'DESC';
    // 'individualNonDa' powers the admin "Non-DA Invoice" page — is_da = false
    // rows (same flag Consolidated Finance already shows) that also aren't a
    // Company Application, pre-filtered server-side so that page only ever
    // routes through the standard (non-DA) invoice pipeline.
    const scope = (req.query.scope as string || '').trim();
    const individualNonDaOnly = scope === 'individualNonDa';
    const offset = page * limit;
    const includeFuture =
      req.query.includeFuture === '1' ||
      req.query.includeFuture === 'true';
    const rawStartFrom = (req.query.startFrom as string | undefined)?.trim() || '';
    const rawStartTo = (req.query.startTo as string | undefined)?.trim() || '';
    const startFrom = rawStartFrom && rawStartTo ? (rawStartFrom <= rawStartTo ? rawStartFrom : rawStartTo) : rawStartFrom;
    const startTo = rawStartFrom && rawStartTo ? (rawStartFrom <= rawStartTo ? rawStartTo : rawStartFrom) : rawStartTo;

    // An explicit Course Run ID search ("1353296"-style number, or the courseRunId param) means the user
    // knows the exact run they want — bypass the "through today" and start-date-range filters so a known
    // run never gets hidden by date scoping. Why: previously a future run would silently return zero rows
    // and the UI would suggest re-importing, which is misleading when the row already exists in the DB.
    const searchIsCourseRunId = /^\d{6,12}$/.test(search);
    const targetedRunLookup = searchIsCourseRunId || !!courseRunId;

    const throughTodayClause = (includeFuture || targetedRunLookup)
      ? ''
      : ` AND ${RUN_START_NORM_SQL} IS NOT NULL AND ${RUN_START_NORM_SQL} <= ${TODAY_SG_SQL}`;

    // Build WHERE conditions — always exclude incomplete rows
    const conditions: string[] = ['se.enrolment_id IS NOT NULL'];
    // When a trainee has TWO ssg_enrolments rows for the same course run (SSG cancelled their
    // original enrolment and re-confirmed them under a new reference number — seen 2026-10-14),
    // hide the older one. NOT based on enrolment_status: the cached status for the dead reference
    // stays stale as "Confirmed" forever (nothing ever re-syncs a cancelled/orphaned enrolment_id
    // once it's been superseded), so the two duplicates are indistinguishable by status alone.
    // SSG's enrolment reference numbers are sequential — a later ("ENR-2610-049598" >
    // "ENR-2610-030403") reference for the same trainee_nric + course run always supersedes the
    // earlier one. Otherwise admins can select the dead reference (assessment still "succeeds"
    // against it, but the Full Payment push fails with "Enrolment cannot be updated").
    conditions.push(`NOT (
      NULLIF(TRIM(COALESCE(se.trainee_nric, '')), '') IS NOT NULL
      AND NULLIF(TRIM(COALESCE(se.raw_data->'course'->'run'->>'id', '')), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM ssg_enrolments se2
        WHERE se2.enrolment_id > se.enrolment_id
          AND se2.trainee_nric = se.trainee_nric
          AND se2.raw_data->'course'->'run'->>'id' = se.raw_data->'course'->'run'->>'id'
      )
    )`);
    const params: (string | number)[] = [];
    let paramIndex = 1;

    if (search) {
      conditions.push(`(
        COALESCE(se.trainee_name::text, '') ILIKE $${paramIndex}
        OR COALESCE(se.enrolment_id::text, '') ILIKE $${paramIndex}
        OR COALESCE(se.course_title::text, '') ILIKE $${paramIndex}
        OR COALESCE(se.course_reference::text, '') ILIKE $${paramIndex}
        OR COALESCE(se.course_run_id::text, '') ILIKE $${paramIndex}
        OR COALESCE((se.raw_data->'course'->'run'->>'id')::text, '') ILIKE $${paramIndex}
        OR COALESCE(se.trainee_nric::text, '') ILIKE $${paramIndex}
      )`);
      params.push(`%${search}%`);
      paramIndex++;
    }

    if (courseRunId) {
      conditions.push(`(
        se.course_run_id = $${paramIndex}
        OR se.raw_data->'course'->'run'->>'id' = $${paramIndex}
      )`);
      params.push(courseRunId);
      paramIndex++;
    }

    if (status) {
      conditions.push(`se.enrolment_status = $${paramIndex}`);
      params.push(status);
      paramIndex++;
    }

    // Optional view filter by course run start date (normalized to YYYY-MM-DD).
    // Skipped for targeted CR-ID lookups so a known run is never hidden by an ambient date range.
    if (!targetedRunLookup && (startFrom || startTo)) {
      conditions.push(`${RUN_START_NORM_SQL} IS NOT NULL`);
      if (startFrom) {
        conditions.push(`${RUN_START_NORM_SQL} >= $${paramIndex}`);
        params.push(startFrom);
        paramIndex++;
      }
      if (startTo) {
        conditions.push(`${RUN_START_NORM_SQL} <= $${paramIndex}`);
        params.push(startTo);
        paramIndex++;
      }
    }

    if (individualNonDaOnly) {
      // NOT IN over a subquery, not a correlated NOT EXISTS: the planner underestimates how many
      // enrolments pass the other filters (21 vs 17,103 measured) and ran the NOT EXISTS as a nested
      // loop over every DA / company application per enrolment — 97s on prod-sized data, and the
      // likely 9-minute query of 2026-11-23. NOT IN is executed as one hashed lookup. Same result:
      // both sides are COALESCEd, so no NULL can make NOT IN differ from NOT EXISTS.
      conditions.push(`LOWER(TRIM(COALESCE(se.enrolment_id,''))) NOT IN (
        SELECT LOWER(TRIM(COALESCE(da2.enrolment_id,''))) FROM public.da_application da2
        WHERE LOWER(COALESCE(da2.application_status, '')) NOT IN ('cancelled', 'rejected', 'failed')
      )`);
      conditions.push(`LOWER(TRIM(COALESCE(se.enrolment_id,''))) NOT IN (
        SELECT LOWER(TRIM(COALESCE(ca2.enrolment_id,''))) FROM public.company_application ca2
      )`);
      // SSG's own sponsorshipType — only self-sponsored ("Individual") rows belong
      // on this page; "Employer"-sponsored rows are excluded even without a
      // company_application row (e.g. employer-sponsored but not yet CA-tracked).
      conditions.push(`LOWER(TRIM(COALESCE(se.sponsorship_type,''))) = 'individual'`);
    }

    let whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    whereClause += throughTodayClause;

    // Main query: enrolments with lateral-joined grants and claims
    const dataQuery = `
      SELECT
        se.enrolment_id,
        se.trainee_name,
        CASE WHEN se.trainee_nric IS NOT NULL AND LENGTH(se.trainee_nric) > 4
          THEN '****' || RIGHT(se.trainee_nric, 4)
          ELSE se.trainee_nric
        END AS trainee_nric,
        se.course_title,
        se.course_reference,
        se.course_run_id,
        se.enrolment_status,
        se.sponsorship_type,
        se.raw_data->'course'->'run'->>'id' AS course_run_number,
        se.raw_data->'course'->'run'->>'startDate' AS start_date,
        se.raw_data->'course'->'run'->>'endDate' AS end_date,
        se.raw_data->'trainee'->'email'->>'full' AS trainee_email,
        se.raw_data->'trainee'->'contactNumber'->>'phoneNumber' AS trainee_contact,
        se.raw_data->'trainee'->>'dateOfBirth' AS trainee_dob,
        se.raw_data->'trainee'->'employer'->>'uen' AS employer_uen,
        se.raw_data->'trainee'->'employer'->>'name' AS employer_name,
        se.raw_data->'trainee'->'employer'->'contact'->>'fullName' AS employer_contact_name,
        se.raw_data->'trainee'->'employer'->'contact'->'email'->>'full' AS employer_contact_email,
        se.raw_data->'trainee'->'employer'->'contact'->'contactNumber'->>'countryCode' AS employer_phone_country,
        se.raw_data->'trainee'->'employer'->'contact'->'contactNumber'->>'phoneNumber' AS employer_phone,
        se.raw_data->'trainee'->'fees'->>'collectionStatus' AS fee_collection_status,
        se.total_grant_expected,
        se.total_grant_received,
        se.total_grant_pending,
        se.grant_payment_status,
        se.last_grant_import_at,
        bl.grant_id AS bl_grant_id,
        bl.status AS bl_status,
        bl.estimated_grant_amount AS bl_amount,
        nbl.grant_id AS nbl_grant_id,
        nbl.status AS nbl_status,
        nbl.estimated_grant_amount AS nbl_amount,
        nbl.funding_scheme_code AS nbl_scheme,
        -- A company's Enhanced SFEC claim shows in the same columns as a personal SFC claim.
        COALESCE(sc.claim_id, sfe.claim_id) AS sfc_claim_id,
        COALESCE(sc.claim_amount, sfe.claim_amount) AS sfc_amount,
        sc.payment_date AS sfc_payment_date,
        COALESCE(sc.claim_status, sfe.claim_status) AS sfc_status,
        sc.claim_payment_status AS sfc_claim_payment_status,
        sc.qb_payment_id AS sfc_qb_payment_id,
        NULLIF(TRIM(COALESCE(ij.qbo_invoice_id::text, '')), '') AS invoice_id,
        COALESCE(
          CASE
            WHEN ij.invoice_no IS NOT NULL
             AND TRIM(ij.invoice_no) <> ''
             AND TRIM(ij.invoice_no) NOT ILIKE 'GRN-%'
            THEN TRIM(ij.invoice_no)
          END,
          CASE
            WHEN ij.qbo_doc_number IS NOT NULL
             AND TRIM(ij.qbo_doc_number) <> ''
             AND TRIM(ij.qbo_doc_number) NOT ILIKE 'GRN-%'
            THEN TRIM(ij.qbo_doc_number)
          END,
          NULLIF(TRIM(COALESCE(ij.qbo_invoice_id::text, '')), ''),
          CASE WHEN ca_chk.doc_ok THEN ca_chk.invoice_doc_number END
        ) AS invoice_no,
        ij.invoice_sent_at AS invoice_sent_at,
        ij.qbo_sfc_status AS qbo_sfc_status,
        ij.sfc_line_kind AS sfc_line_kind,
        ij.sfc_line_amount AS sfc_line_amount,
        COALESCE(
          ij.grn_doc_number,
          CASE WHEN TRIM(COALESCE(ij.invoice_no, '')) ILIKE 'GRN-%' THEN TRIM(ij.invoice_no) END,
          CASE WHEN TRIM(COALESCE(ij.qbo_doc_number, '')) ILIKE 'GRN-%' THEN TRIM(ij.qbo_doc_number) END,
          CASE WHEN ca_chk.doc_ok THEN ca_chk.grant_invoice_doc_number END,
          da_chk.grant_invoice_doc_number
        ) AS grn_doc_number,
        da_chk.sfc_invoice_doc_number AS sfc_invoice_doc_number,
        COALESCE(ij.drive_web_view_link, CASE WHEN ca_chk.doc_ok THEN ca_chk.invoice_drive_web_view_link END) AS invoice_drive_web_view_link,
        COALESCE(
          ij.grn_drive_web_view_link,
          da_chk.grant_invoice_drive_web_view_link,
          CASE WHEN ca_chk.doc_ok THEN ca_chk.grant_invoice_drive_web_view_link END
        ) AS grn_drive_web_view_link,
        (da_chk.found IS NOT NULL) AS is_da,
        da_chk.da_application_id,
        da_chk.sfc_invoice_id,
        da_chk.sfc_invoice_drive_web_view_link,
        (ca_chk.found IS NOT NULL) AS is_company,
        ca_chk.company_application_id,
        CASE
          WHEN da_chk.found IS NOT NULL THEN 'DA'
          WHEN ca_chk.found IS NOT NULL THEN 'COMPANY'
          WHEN LOWER(TRIM(COALESCE(se.sponsorship_type, ''))) = 'employer' THEN 'COMPANY'
          ELSE 'NON-DA'
        END AS enrolment_type
      FROM ssg_enrolments se
      LEFT JOIN LATERAL (
        SELECT inv.invoice_no, inv.qbo_invoice_id, inv.qbo_doc_number, inv.invoice_sent_at, inv.qbo_sfc_status, inv.grn_doc_number, inv.drive_web_view_link, inv.grn_drive_web_view_link,
               inv.sfc_line_kind, inv.sfc_line_amount
        FROM public.invoice_jobs inv
        WHERE inv.status = 'done'
          AND LOWER(TRIM(COALESCE(inv.enrolment_id::text, ''))) = LOWER(TRIM(COALESCE(se.enrolment_id::text, '')))
        ORDER BY inv.updated_at DESC
        LIMIT 1
      ) ij ON true
      LEFT JOIN LATERAL (
        SELECT grant_id, status, estimated_grant_amount
        FROM ssg_grants
        WHERE LOWER(TRIM(COALESCE(enrollment_id::text, ''))) = LOWER(TRIM(COALESCE(se.enrolment_id::text, '')))
          AND funding_scheme_code = 'Baseline'
        ORDER BY (CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END), grant_id DESC
        LIMIT 1
      ) bl ON true
      LEFT JOIN LATERAL (
        SELECT grant_id, status, estimated_grant_amount, funding_scheme_code
        FROM ssg_grants
        WHERE LOWER(TRIM(COALESCE(enrollment_id::text, ''))) = LOWER(TRIM(COALESCE(se.enrolment_id::text, '')))
          AND funding_scheme_code != 'Baseline'
        ORDER BY (CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END), grant_id DESC
        LIMIT 1
      ) nbl ON true
      LEFT JOIN LATERAL (
        SELECT claim_id, claim_amount, payment_date, claim_status, claim_payment_status, qb_payment_id
        FROM ssg_claims
        WHERE LOWER(TRIM(COALESCE(enrollment_id::text, ''))) = LOWER(TRIM(COALESCE(se.enrolment_id::text, '')))
        ORDER BY claim_id DESC
        LIMIT 1
      ) sc ON true
      LEFT JOIN LATERAL (
        SELECT c.claim_id, t.claim_amount, c.claim_status
        FROM sfec_claim_trainee t JOIN sfec_claim c ON c.id = t.sfec_claim_id
        WHERE LOWER(t.enrolment_id) = LOWER(TRIM(COALESCE(se.enrolment_id::text, '')))
        ORDER BY (c.claim_status = 'Withdrawn'), c.claim_id DESC
        LIMIT 1
      ) sfe ON true
      LEFT JOIN LATERAL (
        SELECT 1 AS found,
               da.id AS da_application_id,
               da.grant_invoice_drive_web_view_link,
               da.grant_invoice_drive_file_id,
               da.sfc_invoice_id,
               da.sfc_invoice_drive_web_view_link,
               -- Read through to_jsonb: the two columns are added at start-up and may not exist yet.
               NULLIF(TRIM(to_jsonb(da)->>'grant_invoice_doc_number'), '') AS grant_invoice_doc_number,
               NULLIF(TRIM(to_jsonb(da)->>'sfc_invoice_doc_number'), '') AS sfc_invoice_doc_number
        FROM public.da_application da
        WHERE LOWER(TRIM(COALESCE(da.enrolment_id,''))) = LOWER(TRIM(COALESCE(se.enrolment_id,'')))
          -- A cancelled Direct Application leaves the SSG enrolment Confirmed but no longer makes it
          -- a DA row: /api/admin/da-generate-invoice skips these statuses, so flagging the row DA
          -- here routed it to a pipeline that silently did nothing ("DA: 0/1 generated").
          AND LOWER(COALESCE(da.application_status, '')) NOT IN ('cancelled', 'rejected', 'failed')
        LIMIT 1
      ) da_chk ON true
      LEFT JOIN LATERAL (
        SELECT 1 AS found, ca.id AS company_application_id,
               -- The company flow keeps its documents on company_application; use them when they
               -- describe the same QB invoice as the row's job (or the row has no job yet).
               (ij.qbo_invoice_id IS NULL OR TRIM(COALESCE(ca.invoice_id::text, '')) = TRIM(ij.qbo_invoice_id::text)) AS doc_ok,
               NULLIF(TRIM(ca.invoice_doc_number), '') AS invoice_doc_number,
               ca.invoice_drive_web_view_link,
               NULLIF(TRIM(ca.grant_invoice_doc_number), '') AS grant_invoice_doc_number,
               ca.grant_invoice_drive_web_view_link
        FROM public.company_application ca
        WHERE LOWER(TRIM(COALESCE(ca.enrolment_id,''))) = LOWER(TRIM(COALESCE(se.enrolment_id,'')))
        LIMIT 1
      ) ca_chk ON true
      ${whereClause}
      ORDER BY se.enrolment_id ${sort}
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;
    params.push(limit, offset);

    const countQuery = `
      SELECT COUNT(*) AS total
      FROM ssg_enrolments se
      ${whereClause}
    `;

    const enrolThroughTodaySql = `(${RUN_START_NORM_SQL} IS NOT NULL AND ${RUN_START_NORM_SQL} <= ${TODAY_SG_SQL})`;
    const enrolStartRangeSqlParts: string[] = [];
    if (startFrom) enrolStartRangeSqlParts.push(`${RUN_START_NORM_SQL} >= '${startFrom.replace(/'/g, "''")}'`);
    if (startTo) enrolStartRangeSqlParts.push(`${RUN_START_NORM_SQL} <= '${startTo.replace(/'/g, "''")}'`);
    const enrolStartRangeSql = enrolStartRangeSqlParts.length > 0
      ? ` AND ${RUN_START_NORM_SQL} IS NOT NULL AND (${enrolStartRangeSqlParts.join(' AND ')})`
      : '';

    // Stats query — same “through today” scope as the table when includeFuture is off
    const statsQuery = includeFuture
      ? `
      SELECT
        (SELECT COUNT(*) FROM ssg_enrolments WHERE enrolment_id IS NOT NULL) AS total_enrolments,
        COALESCE((SELECT SUM(estimated_grant_amount) FROM ssg_grants WHERE funding_scheme_code = 'Baseline'), 0) AS total_bl,
        COALESCE((SELECT SUM(estimated_grant_amount) FROM ssg_grants WHERE funding_scheme_code != 'Baseline'), 0) AS total_nbl,
        COALESCE((SELECT SUM(claim_amount) FROM ssg_claims), 0) AS total_sfc
    `
      : `
      SELECT
        (SELECT COUNT(*) FROM ssg_enrolments se WHERE se.enrolment_id IS NOT NULL AND ${enrolThroughTodaySql}${enrolStartRangeSql}) AS total_enrolments,
        COALESCE((
          SELECT SUM(g.estimated_grant_amount) FROM ssg_grants g
          WHERE g.funding_scheme_code = 'Baseline'
            AND EXISTS (
              SELECT 1 FROM ssg_enrolments se
              WHERE se.enrolment_id = g.enrollment_id AND se.enrolment_id IS NOT NULL AND ${enrolThroughTodaySql}${enrolStartRangeSql}
            )
        ), 0) AS total_bl,
        COALESCE((
          SELECT SUM(g.estimated_grant_amount) FROM ssg_grants g
          WHERE g.funding_scheme_code != 'Baseline'
            AND EXISTS (
              SELECT 1 FROM ssg_enrolments se
              WHERE se.enrolment_id = g.enrollment_id AND se.enrolment_id IS NOT NULL AND ${enrolThroughTodaySql}${enrolStartRangeSql}
            )
        ), 0) AS total_nbl,
        COALESCE((
          SELECT SUM(c.claim_amount) FROM ssg_claims c
          WHERE EXISTS (
            SELECT 1 FROM ssg_enrolments se
            WHERE se.enrolment_id = c.enrollment_id AND se.enrolment_id IS NOT NULL AND ${enrolThroughTodaySql}${enrolStartRangeSql}
          )
        ), 0) AS total_sfc
    `;

    const statusBreakdownQuery = includeFuture
      ? `
      SELECT enrolment_status AS status, COUNT(*)::int AS count
      FROM ssg_enrolments
      WHERE enrolment_id IS NOT NULL
      GROUP BY enrolment_status
      ORDER BY count DESC
    `
      : `
      SELECT se.enrolment_status AS status, COUNT(*)::int AS count
      FROM ssg_enrolments se
      WHERE se.enrolment_id IS NOT NULL AND ${enrolThroughTodaySql}${enrolStartRangeSql}
      GROUP BY se.enrolment_status
      ORDER BY count DESC
    `;

    // Filter params exclude the pagination params (limit, offset) added last
    const filterParams = params.slice(0, paramIndex - 1);

    const [dataResult, countResult, statsResult, statusResult] = await Promise.all([
      timedQuery(dataQuery, params),
      timedQuery(countQuery, filterParams),
      timedQuery(statsQuery),
      timedQuery(statusBreakdownQuery),
    ]);

    // Rows on this page with no grants stored: ask TPG for just those (a new enrolment, or one
    // whose earlier pull failed) and re-read the page if any came back. Bounded to ~4s.
    let rows = dataResult.rows;
    const rowsWithoutGrants = rows
      .filter((r: { bl_grant_id?: string | null; nbl_grant_id?: string | null }) => !r.bl_grant_id && !r.nbl_grant_id)
      .map((r: { enrolment_id: string }) => r.enrolment_id);
    if (rowsWithoutGrants.length > 0 && (await syncGrantsForShownRows(rowsWithoutGrants))) {
      rows = (await timedQuery(dataQuery, params)).rows;
    }

    return res.status(200).json({
      success: true,
      data: {
        rows,
        total: Number(countResult.rows[0]?.total ?? 0),
        page,
        limit,
        stats: {
          totalEnrolments: Number(statsResult.rows[0]?.total_enrolments ?? 0),
          totalBL: Number(statsResult.rows[0]?.total_bl ?? 0),
          totalNBL: Number(statsResult.rows[0]?.total_nbl ?? 0),
          totalSFC: Number(statsResult.rows[0]?.total_sfc ?? 0),
          byStatus: statusResult.rows.map((r: { status: string | null; count: string | number }) => ({
            status: r.status ?? '',
            count: Number(r.count ?? 0),
          })),
        },
      },
    });
  } catch (error) {
    if ((error as { code?: string })?.code === STATEMENT_TIMEOUT_CODE) {
      console.warn('[finance/all-course-runs] query hit the timeout', { query: req.query });
      return res.status(503).json({
        error: 'This view took too long to load. Narrow the search or the start-date range and try again.',
      });
    }
    console.error('[ERROR] [finance/all-course-runs] Failed to fetch:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
