/**
 * Create payroll rows for ended non-WSQ classes from ai-mms (user decisions, 2026-12-18).
 * Rule: lib/payroll/aiMmsAutoCreateRule.ts. Read-only against ai-mms; writes only
 * payroll_manual_class (new rows, status pending, one per ai-mms class code).
 * dryRun defaults to true at the route: nothing is written unless it is false.
 */
import pool from '../db';
import { DEFAULT_PAYOUT_TIERS, PayoutTier, estimatedPayout } from './calculate';
import { fetchAiMmsCompletedClasses } from './aiMmsAttendancePreview';
import { nonWsqClasses, normCourseCode, dateOnly, type AiMmsClass } from './aiMmsAttendanceRule';
import { fetchListPrice } from './aiMmsCoursePrice';
import { acquireBillNoLock, nextBillNo } from './billNo';
import { planAutoCreate, PlanAction, TrainerAccount } from './aiMmsAutoCreateRule';

export interface AutoCreateResult {
  dryRun: boolean;
  classesFromAiMms: number;
  created: number;
  skipped: { classCode: string; reason: string }[];
  rows: PlanAction[];
}

async function loadTiers(): Promise<PayoutTier[]> {
  const r = await pool.query(`SELECT payroll_tiers FROM training_provider ORDER BY id LIMIT 1`);
  const v = r.rows[0]?.payroll_tiers;
  return Array.isArray(v) && v.length > 0 ? (v as PayoutTier[]) : DEFAULT_PAYOUT_TIERS;
}

export async function autoCreateFromAiMms(opts: {
  key: string;
  priceKey: string;
  dryRun: boolean;
  userId: string | null;
}): Promise<AutoCreateResult> {
  const all = nonWsqClasses(await fetchAiMmsCompletedClasses(opts.key));
  return createPayrollRowsFor(all, opts);
}

/**
 * Create rows for the given ai-mms classes (used by the completion push, one class at a
 * time, and by the list pull). Same rules either way.
 */
export async function createPayrollRowsFor(
  input: AiMmsClass[],
  opts: { priceKey: string; dryRun: boolean; userId: string | null },
): Promise<AutoCreateResult> {
  // The ai_mms_class_code column and its unique index come from
  // database/migrations/payroll_ai_mms_class_code.sql, not from this request path.
  const all = nonWsqClasses(input);

  const existing = await pool.query(
    `SELECT ai_mms_class_code FROM payroll_manual_class WHERE ai_mms_class_code IS NOT NULL`,
  );
  const alreadyCreated = new Set<string>(existing.rows.map((r) => r.ai_mms_class_code));

  // One price lookup per course code.
  const prices = new Map<string, number | null>();
  for (const code of new Set(all.map((c) => normCourseCode(c.courseCode)))) {
    prices.set(code, await fetchListPrice(code, opts.priceKey));
  }

  // Trainer ACCOUNTS only (trainer_profile), matched by full name or common name, the same
  // way resolveTrainerId does for hand-entered classes.
  const tr = await pool.query(
    `SELECT au.id, au.full_name, tp.common_name
       FROM trainer_profile tp JOIN app_user au ON au.id = tp.user_id`,
  );
  const trainers: TrainerAccount[] = tr.rows.flatMap((r) => [
    { id: r.id, fullName: r.full_name || '' },
    { id: r.id, fullName: r.common_name || '' },
  ]);

  const plan = planAutoCreate(all, alreadyCreated, prices, trainers);
  const creates = plan.filter((p): p is Extract<PlanAction, { kind: 'create' }> => p.kind === 'create');
  const result: AutoCreateResult = {
    dryRun: opts.dryRun,
    classesFromAiMms: all.length,
    created: 0,
    skipped: plan.filter((p) => p.kind === 'skip').map((p) => ({ classCode: p.classCode, reason: p.reason })),
    rows: plan,
  };
  if (opts.dryRun || creates.length === 0) return result;

  const tiers = await loadTiers();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const c of creates) {
      const fee = c.fee ?? 0;
      const { tier, amount } = estimatedPayout(c.learners, fee, tiers);
      // Bill number at creation, as hand-entered classes get one (same lock and sequence).
      const day = c.startDate ? dateOnly(c.startDate) : null;
      let billNo: string | null = null;
      if (day) {
        await acquireBillNoLock(client, day);
        billNo = await nextBillNo(client, day);
      }
      const ins = await client.query(
        `INSERT INTO payroll_manual_class
           (class_title, course_code, trainer_id, trainer_name, start_date, end_date,
            num_learners, course_fee, tier_percent, estimated_payout, status, remark,
            ai_mms_class_code, created_by, updated_by, bill_no)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13,$13,$14)
         ON CONFLICT (ai_mms_class_code) WHERE ai_mms_class_code IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          c.classTitle, c.courseCode, c.trainerId, c.trainerName,
          day, c.endDate ? dateOnly(c.endDate) : null,
          c.learners, fee, tier?.percent ?? 0, amount, c.remark, c.classCode, opts.userId, billNo,
        ],
      );
      if ((ins.rowCount ?? 0) > 0) result.created++;
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return result;
}
