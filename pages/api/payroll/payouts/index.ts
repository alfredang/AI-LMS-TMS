import { NextApiRequest, NextApiResponse } from 'next';
import { runHasLmsSessionsSql, attendanceComparisonColumnsSql } from '@lib/class/actualPaxRule';
import { payrollAttendeesSql } from '@lib/payroll/payrollPaxRule';
import pool from '@lib/db';
import { comparePayrollRowsLatestFirst } from '@lib/payroll/wsqPayoutRule';
import { createWsqPayoutRows, loadPayrollTiers } from '@lib/payroll/wsqPayoutCreate';
import { requireRole } from '@lib/auth/requireRole';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { ensureClassDatesColumn } from '@lib/payroll/ensureClassDates';
import { ensureTrainerUnlinkedColumn } from '@lib/payroll/ensureTrainerUnlinked';
import { ensureBillNoColumn } from '@lib/payroll/billNo';
import { ensurePayoutColumns, EFFECTIVE_END_DATE } from '@lib/payroll/ensurePayoutColumns';
import { ensureTrainerBillTable } from '@lib/payroll/ensureTrainerBillTable';
import { DEFAULT_FEEDBACK_FORM_SECTIONS } from '@lib/feedbackFormDefaults';
import type { FeedbackFormSection } from '@app-types';

/**
 * Each learner's overall course review score per class: the mean of the 1-5
 * star questions on their feedback form, to one decimal. Payroll reads these
 * against the rule that no trainer payment is made for a learner rating the
 * course 2 or below. Best-effort — a feedback lookup failure must not take the
 * payout list down with it.
 */
export interface LearnerReviewScore {
  learner_name: string;
  /** Mean of the learner's answered star questions. */
  score: number;
  /** Each star question's answer, in form order; null when left unanswered. */
  ratings: { label: string; score: number | null }[];
}

// Column headings for the default form's star questions; a custom question
// falls back to its own label.
const SHORT_RATING_LABELS: Record<string, string> = {
  rate_learning_objectives: 'Learning Objectives',
  rate_trainer_knowledge: 'Trainer Knowledge',
  rate_training_environment: 'Training Environment',
};

async function loadReviewScores(courseRunIds: string[]): Promise<Map<string, LearnerReviewScore[]>> {
  const scores = new Map<string, LearnerReviewScore[]>();
  if (courseRunIds.length === 0) return scores;
  try {
    const tmpl = await pool.query(`SELECT sections FROM feedback_form_template ORDER BY created_at ASC LIMIT 1`);
    const sections: FeedbackFormSection[] = tmpl.rows[0]?.sections || DEFAULT_FEEDBACK_FORM_SECTIONS;
    const ratingFields = sections
      .flatMap((s) => s.fields || [])
      .filter((f) => f.type === 'rating1to5')
      .map((f) => ({ id: f.id, label: SHORT_RATING_LABELS[f.id] || f.label }));
    if (ratingFields.length === 0) return scores;

    const r = await pool.query(
      `SELECT course_run_id, learner_name, answers FROM feedback_form_response
        WHERE course_run_id = ANY($1::uuid[])
        ORDER BY submitted_at ASC`,
      [courseRunIds]
    );
    for (const row of r.rows) {
      const answers = row.answers || {};
      const ratings = ratingFields.map((f) => {
        const n = Number(answers[f.id]);
        return { label: f.label, score: Number.isFinite(n) && n >= 1 && n <= 5 ? n : null };
      });
      const vals = ratings.map((x) => x.score).filter((n): n is number => n !== null);
      if (vals.length === 0) continue;
      const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
      const list = scores.get(row.course_run_id) || [];
      list.push({
        learner_name: String(row.learner_name || answers.learner_name || '').trim() || 'Learner',
        score: avg,
        ratings,
      });
      scores.set(row.course_run_id, list);
    }
  } catch (e) {
    console.warn('payroll: failed to load review scores', e);
  }
  return scores;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  const authed = await requireRole(req, res, ['payroll', 'admin']);
  if (!authed) return;
  if (!(await requirePayrollEnabled(res))) return;

  try {
    const months = Math.max(1, Math.min(24, parseInt((req.query.months as string) || '2')));
    // Month mode (?month=YYYY-MM) shows a single calendar month (capped at
    // today), for monthly payroll cycles; otherwise the rolling "last N months".
    const monthParam = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : null;
    // Shared end_date window clause. $1 carries either the month string or N.
    // Built over an expression so the same window can be applied to the raw
    // class date (when scanning course_run for new payouts to materialize) or
    // to the payroll-effective date (once a payout row exists and may carry an
    // end_date_override) — a corrected date has to move the row's month too.
    const dateBoundOver = (expr: string) =>
      monthParam
        ? `${expr} >= ($1 || '-01')::date
           AND ${expr} <= LEAST((($1 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')::date, CURRENT_DATE)`
        : `${expr} <= CURRENT_DATE
           AND ${expr} >= (CURRENT_DATE - ($1 || ' months')::interval)`;
    const effectiveDateBoundSql = dateBoundOver(EFFECTIVE_END_DATE);
    const dateBoundParam = monthParam || String(months);
    await ensureBillNoColumn();
    await ensurePayoutColumns();
    // The list joins trainer_bill to expose what each payout was actually
    // billed at; without this the join would fail on a deploy that has not
    // touched the Billing Invoices tab yet.
    await ensureTrainerBillTable();
    // The manual branch selects trainer_unlinked; without this it fails on a
    // deploy whose migration hasn't been applied by hand yet.
    await ensureTrainerUnlinkedColumn();
    const tiers = await loadPayrollTiers();

    // Make the payroll record of every completed class in the window that has none yet
    // (one row per class and trainer). The class trigger makes the same rows when a class's
    // last session ends (lib/payroll/wsqClassCompletedTrigger.ts); this covers older months.
    await createWsqPayoutRows({
      window: monthParam ? { month: monthParam } : { months },
      dryRun: false,
      tiers,
    });

    // A payout stays visible/payable only while its trainer is STILL assigned to
    // the class (course_run_trainer). Payouts are materialized once and frozen, so
    // without this a trainer removed/reassigned off a class keeps their payout,
    // and the new trainer gets a second one. Gating PENDING payouts on the current
    // assignment makes "reassign the trainer on the class" flow through to payroll
    // automatically — no manual cleanup. Already-paid (completed) rows are kept for
    // the record regardless.
    const stillAssignedSql = `(
      tp.status <> 'pending'
      OR EXISTS (
        SELECT 1 FROM course_run_trainer crt2
         WHERE crt2.course_run_id = tp.course_run_id AND crt2.trainer_id = tp.trainer_id
      )
    )`;

    // Return all payout rows (joined) for runs in the window
    const listQuery = `
      SELECT
        tp.id,
        tp.course_run_id,
        cr.course_run_id      AS course_run_code,
        c.title               AS course_title,
        c.course_code         AS course_code,
        cr.start_date::text   AS start_date,
        ${EFFECTIVE_END_DATE}::text AS end_date,
        cr.end_date::text     AS class_end_date,
        tp.end_date_override::text  AS end_date_override,
        tp.trainer_id,
        COALESCE(crt.trainer_name, au.full_name, '') AS trainer_name,
        COALESCE(NULLIF(TRIM(crt.trainer_email), ''), au.email) AS trainer_email,
        tp.num_learners,
        tp.course_fee,
        tp.tier_percent,
        tp.estimated_payout,
        tp.actual_payout,
        tp.status,
        tp.payment_date::text AS payment_date,
        tp.remark,
        tp.bill_no,
        tp.updated_at,
        -- The live billing invoice, if any. At most one row can match: a
        -- partial unique index enforces one non-voided bill per payout.
        tb.amount AS bill_amount,
        tb.status AS bill_status,
        -- Live enrolment count for the class, so the UI can point out a payout
        -- whose pax figure has since gone stale. A payout is materialized once
        -- and then frozen — deliberately, so a paid-out figure can't move under
        -- Payroll — but a learner withdrawing afterwards used to leave the row
        -- quietly out of date with nothing on screen saying so.
        -- The class's actual pax now (actualPaxRule), to flag a pending payout
        -- whose frozen figure no longer matches the e-attendance.
        -- NULL (no flag) for a class with no LMS sessions: no e-attendance data.
        CASE WHEN ${runHasLmsSessionsSql('cr')} THEN ${payrollAttendeesSql('cr')} END AS live_learners,
        -- Compare: SSG enrolled / SSG e-attendance / manual attendance (actualPaxRule).
        ${attendanceComparisonColumnsSql('cr')}
      FROM trainer_payout tp
      JOIN course_run cr ON cr.id = tp.course_run_id
      LEFT JOIN trainer_bill tb ON tb.payout_id = tp.id AND tb.status <> 'voided'
      LEFT JOIN course c ON c.id = cr.course_id
      LEFT JOIN course_run_trainer crt
             ON crt.course_run_id = tp.course_run_id AND crt.trainer_id = tp.trainer_id
      LEFT JOIN app_user au ON au.id = tp.trainer_id
      WHERE ${effectiveDateBoundSql}
        AND (cr.class_status::text = 'Confirmed' OR tp.status = 'completed')
        AND tp.num_learners > 0
        AND ${stillAssignedSql}
      ORDER BY ${EFFECTIVE_END_DATE} DESC, c.course_code ASC
    `;
    const list = await pool.query(listQuery, [dateBoundParam]);

    // Year-to-date overview for the summary cards — independent of the selected
    // window (which only filters the table list). Scoped to classes whose end_date
    // falls in the current calendar year (1 Jan onwards), so the cards reflect
    // "this year" rather than all-time. The lower bound is derived from the DB
    // clock (date_trunc('year', CURRENT_DATE)) so it rolls over automatically.
    //  - total_amount  : outstanding owed — estimated payout of all pending classes.
    //  - completed_amount: actual money already paid out (completed classes).
    const overviewQuery = `
      SELECT
        COUNT(*)::int                                                              AS total_classes,
        COALESCE(SUM(tp.estimated_payout) FILTER (WHERE tp.status = 'pending'), 0)::float8 AS pending_amount,
        COUNT(*) FILTER (WHERE tp.status = 'pending')::int                            AS pending_count,
        COUNT(*) FILTER (WHERE tp.status = 'completed')::int                          AS completed_count,
        COALESCE(SUM(tp.actual_payout) FILTER (WHERE tp.status = 'completed'), 0)::float8 AS completed_amount,
        COUNT(*) FILTER (WHERE tp.status = 'cancelled')::int                          AS cancelled_count
      FROM trainer_payout tp
      JOIN course_run cr ON cr.id = tp.course_run_id
      WHERE ${EFFECTIVE_END_DATE} >= date_trunc('year', CURRENT_DATE)::date
        -- Match the list's visibility rules so the cards never count a class
        -- that isn't listable (e.g. a run cancelled at the class level, or 0 learners,
        -- or a pending payout whose trainer is no longer assigned to the class).
        AND (cr.class_status::text = 'Confirmed' OR tp.status = 'completed')
        AND tp.num_learners > 0
        AND ${stillAssignedSql}
    `;
    const ov = (await pool.query(overviewQuery)).rows[0] || {};
    const overview = {
      totalClasses: Number(ov.total_classes) || 0,
      totalAmount: Number(ov.pending_amount) || 0, // outstanding still to be paid
      pendingCount: Number(ov.pending_count) || 0,
      pendingAmount: Number(ov.pending_amount) || 0,
      completedCount: Number(ov.completed_count) || 0,
      completedAmount: Number(ov.completed_amount) || 0,
      cancelledCount: Number(ov.cancelled_count) || 0,
    };

    // --- Non-WSQ (manual) classes ----------------------------------------
    // Hand-entered non-funded classes live in their own table and are merged
    // into the same list, tagged source:'manual'.
    //
    // These are window-filtered on the SAME month/range as the WSQ rows. They
    // used to be returned unconditionally, which meant a June non-WSQ class sat
    // inside the July view and silently inflated that month's trainer totals and
    // the "Selected window" stats.
    //
    // Two deliberate differences from the WSQ window:
    //  1. UNDATED rows (no end_date and no start_date) always show. The table
    //     allows them, and there is no month to file them under — dropping them
    //     would make a hand-entered class invisible in every single view.
    //  2. No CURRENT_DATE upper cap. For WSQ the cap is free (a run that hasn't
    //     ended yet was never materialized into a payout), but a manual row for
    //     an upcoming class already exists, so capping would hide it from its own
    //     month until the date passed.
    const manualDateExpr = `COALESCE(mc.end_date, mc.start_date)`;
    const manualWindowSql = monthParam
      ? `${manualDateExpr} >= ($1 || '-01')::date
         AND ${manualDateExpr} <= (($1 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')::date`
      : `${manualDateExpr} >= (CURRENT_DATE - ($1 || ' months')::interval)`;
    const manualBoundSql = `(${manualDateExpr} IS NULL OR (${manualWindowSql}))`;

    await ensureClassDatesColumn();
    const manual = await pool.query(
      `
      SELECT
        mc.id,
        mc.class_title,
        mc.course_code,
        -- The ai-mms class code is the class's course run ID. Read through to_jsonb so a
        -- database without the column (migration payroll_ai_mms_class_code.sql) still lists.
        to_jsonb(mc)->>'ai_mms_class_code' AS ai_mms_class_code,
        mc.trainer_id,
        mc.trainer_unlinked,
        mc.trainer_name,
        mc.start_date::text   AS start_date,
        mc.end_date::text     AS end_date,
        mc.class_dates,
        mc.num_learners,
        mc.course_fee,
        mc.tier_percent,
        mc.estimated_payout,
        mc.actual_payout,
        mc.status,
        mc.payment_date::text AS payment_date,
        mc.remark,
        mc.bill_no,
        mc.updated_at,
        tb.amount AS bill_amount,
        tb.status AS bill_status
      FROM payroll_manual_class mc
      LEFT JOIN trainer_bill tb ON tb.manual_class_id = mc.id AND tb.status <> 'voided'
      WHERE ${manualBoundSql}
      ORDER BY mc.end_date DESC NULLS LAST, mc.created_at DESC
    `,
      [dateBoundParam]
    );

    const manualRows = manual.rows.map((m) => ({
      id: m.id,
      source: 'manual' as const,
      course_run_id: m.id, // synthetic per-class key (used by the class filter)
      course_run_code: m.ai_mms_class_code || null, // non-WSQ: the ai-mms class code
      course_title: m.class_title,
      course_code: m.course_code,
      start_date: m.start_date,
      end_date: m.end_date,
      class_dates: m.class_dates,
      trainer_id: m.trainer_id,
      trainer_unlinked: m.trainer_unlinked,
      trainer_name: m.trainer_name,
      num_learners: m.num_learners,
      course_fee: m.course_fee,
      tier_percent: m.tier_percent,
      estimated_payout: m.estimated_payout,
      actual_payout: m.actual_payout,
      status: m.status,
      payment_date: m.payment_date,
      remark: m.remark,
      bill_no: m.bill_no,
      updated_at: m.updated_at,
      bill_amount: m.bill_amount,
      bill_status: m.bill_status,
    }));

    // Combined overview: WSQ (YTD) + non-WSQ, scoped to the SAME year so the two
    // halves of each card are measured the same way. This used to fold in every
    // non-WSQ class ever entered, so the top cards drifted further from the WSQ
    // year-to-date figure with each passing year. Undated rows are kept (they
    // can't be excluded by year, and they are visible in the list).
    const mo = (
      await pool.query(`
        SELECT
          COUNT(*)::int                                                              AS total_classes,
          COALESCE(SUM(estimated_payout) FILTER (WHERE status = 'pending'), 0)::float8 AS pending_amount,
          COUNT(*) FILTER (WHERE status = 'pending')::int                            AS pending_count,
          COUNT(*) FILTER (WHERE status = 'completed')::int                          AS completed_count,
          COALESCE(SUM(actual_payout) FILTER (WHERE status = 'completed'), 0)::float8  AS completed_amount,
          COUNT(*) FILTER (WHERE status = 'cancelled')::int                          AS cancelled_count
        FROM payroll_manual_class mc
        WHERE COALESCE(mc.end_date, mc.start_date) IS NULL
           OR COALESCE(mc.end_date, mc.start_date) >= date_trunc('year', CURRENT_DATE)::date
      `)
    ).rows[0] || {};

    overview.totalClasses += Number(mo.total_classes) || 0;
    overview.pendingCount += Number(mo.pending_count) || 0;
    overview.pendingAmount += Number(mo.pending_amount) || 0;
    overview.completedCount += Number(mo.completed_count) || 0;
    overview.completedAmount += Number(mo.completed_amount) || 0;
    overview.cancelledCount += Number(mo.cancelled_count) || 0;
    overview.totalAmount = overview.pendingAmount; // outstanding = all pending

    // Merge and order by end_date DESC (undated rows last).
    const reviewScores = await loadReviewScores([...new Set(list.rows.map((r) => r.course_run_id as string))]);
    const wsqRows = list.rows.map((r) => ({
      ...r,
      source: 'wsq' as const,
      review_scores: reviewScores.get(r.course_run_id) || [],
    }));
    // Trainer contact for every row (user request, 2026-12-21: name, email and contact on the
    // payroll table): the account's email and the trainer profile's phone, else the learner
    // profile's. A non-WSQ trainer with no account has neither.
    const trainerIds = [...new Set([...wsqRows, ...manualRows].map((r) => r.trainer_id).filter(Boolean))] as string[];
    const contacts = new Map<string, { email: string | null; tel: string | null }>();
    if (trainerIds.length) {
      try {
        const c = await pool.query(
          `SELECT au.id, au.email,
                  COALESCE(NULLIF(TRIM(tp.tel), ''), NULLIF(TRIM(lp.tel), '')) AS tel
             FROM app_user au
             LEFT JOIN trainer_profile tp ON tp.user_id = au.id
             LEFT JOIN learner_profile lp ON lp.user_id = au.id
            WHERE au.id = ANY($1::uuid[])`,
          [trainerIds],
        );
        for (const r of c.rows) contacts.set(r.id, { email: r.email || null, tel: r.tel || null });
      } catch (e) {
        console.warn('payroll/payouts: trainer contact lookup failed', e);
      }
    }
    const withContact = [...wsqRows, ...manualRows].map((r) => {
      const c = r.trainer_id ? contacts.get(r.trainer_id) : undefined;
      return {
        ...r,
        trainer_email: (r as { trainer_email?: string | null }).trainer_email || c?.email || null,
        trainer_contact: c?.tel || null,
      };
    });

    // Latest class first: by end date, then start date (undated rows last).
    const payouts = withContact.sort((a, b) => comparePayrollRowsLatestFirst(a, b));

    return res.status(200).json({
      success: true,
      data: { payouts, tiers, overview },
    });
  } catch (err: any) {
    console.error('payroll/payouts GET failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'Internal error' });
  }
}
