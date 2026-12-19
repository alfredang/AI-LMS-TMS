/**
 * Decide, for each ended non-WSQ class from ai-mms, whether it becomes a payroll row
 * (user decisions, 2026-12-18):
 *  - fee = the website list price for the course code (ai-mms course endpoint, list_price_raw);
 *  - a class with 0 attended is held for a person to check, never paid;
 *  - a trainer that does not match a TMS account is still created, flagged "trainer not linked";
 *  - Payroll still marks each payout paid by hand (that is what creates the QuickBooks bill).
 * Pure module: no DB, no network. Used by lib/payroll/aiMmsAutoCreate.ts.
 */
import type { AiMmsClass } from './aiMmsAttendanceRule';
import { normName } from './aiMmsAttendanceRule';

export type PlanAction =
  | { kind: 'create'; classCode: string; courseCode: string; classTitle: string; trainerName: string;
      trainerId: string | null; startDate: string | null; endDate: string | null; learners: number;
      fee: number | null; remark: string }
  | { kind: 'skip'; classCode: string; courseCode: string; reason: string };

export interface TrainerAccount { id: string; fullName: string }

/** Turn the ai-mms classes into the plan. `prices` maps course code to list price (null = not found). */
export function planAutoCreate(
  classes: AiMmsClass[],
  alreadyCreated: Set<string>,
  prices: Map<string, number | null>,
  trainers: TrainerAccount[],
): PlanAction[] {
  // A name that matches more than one TMS account is not linked (never guess a person).
  const byName = new Map<string, string[]>();
  for (const t of trainers) {
    const k = normName(t.fullName);
    if (!k) continue;
    const ids = byName.get(k) || [];
    if (!ids.includes(t.id)) byName.set(k, [...ids, t.id]); // one person counts once
  }

  const out: PlanAction[] = [];
  for (const c of classes) {
    const base = { classCode: c.classCode, courseCode: c.courseCode };
    if (!c.classCode || !c.courseCode) { out.push({ kind: 'skip', ...base, reason: 'no class code or course code' }); continue; }
    if (!normName(c.trainerName)) { out.push({ kind: 'skip', ...base, reason: 'no trainer on the ai-mms class' }); continue; }
    if (alreadyCreated.has(c.classCode)) { out.push({ kind: 'skip', ...base, reason: 'already in payroll' }); continue; }
    if (c.learnersAttended <= 0) { out.push({ kind: 'skip', ...base, reason: 'no attendance: held for a person to check' }); continue; }

    const fee = prices.get(c.courseCode) ?? null;
    const ids = byName.get(normName(c.trainerName)) || [];
    const trainerId = ids.length === 1 ? ids[0] : null;

    const notes: string[] = [`Created from ai-mms ${c.classCode}`];
    if (fee === null) notes.push('course price not found: fee set to 0, check before paying');
    if (trainerId === null) notes.push(ids.length > 1 ? 'trainer name matches more than one TMS account: trainer not linked' : 'trainer not linked to a TMS account');

    out.push({
      kind: 'create',
      classCode: c.classCode,
      courseCode: c.courseCode,
      classTitle: c.courseTitle || c.courseCode,
      trainerName: c.trainerName,
      trainerId,
      startDate: c.startDate,
      endDate: c.endDate,
      learners: c.learnersAttended,
      fee,
      remark: notes.join('; '),
    });
  }
  return out;
}
