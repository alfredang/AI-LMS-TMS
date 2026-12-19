/**
 * Non-WSQ class attendance from ai-mms, PREVIEW only (user request, 2026-12-18).
 *
 * ai-mms exports ended classes at GET /courses/api_completed_classes with
 * `learners_attended` (distinct learners with a present mark). This rule decides:
 *   - which exported classes are non-WSQ (course code C followed by a digit);
 *   - which payroll_manual_class row an exported class belongs to (course code,
 *     end date and trainer name must all agree; anything else is left for a person);
 *   - what the payout would become if the count were filled.
 *
 * ai-mms gaps (its reply, 2026-12-18): it does not filter non-WSQ itself, it counts
 * every present row (including sessions deleted after a date change and removed
 * learners), and it omits classes whose trainer it does not see. So a preview is
 * shown first; nothing is written here. Pure module: no DB, no network.
 */

export interface AiMmsClass {
  classCode: string;
  courseCode: string;
  courseTitle: string;
  startDate: string | null;
  endDate: string | null;
  trainerName: string;
  learnersAttended: number;
}

export interface ManualRow {
  id: string;
  classTitle: string;
  courseCode: string | null;
  trainerName: string;
  endDate: string | null;
  numLearners: number;
  status: string;
}

export type MatchOutcome =
  | { kind: 'matched'; manualId: string; oldLearners: number; newLearners: number }
  | { kind: 'ambiguous'; candidateIds: string[] }
  | { kind: 'no_match' };

/** A non-WSQ (C-code) course: C followed by a digit, e.g. C138. */
export function isNonWsqCourseCode(code: string | null | undefined): boolean {
  return /^C\d/i.test(String(code || '').trim());
}

export function normCourseCode(code: string | null | undefined): string {
  return String(code || '').trim().toUpperCase();
}

/** Names compared case-, space- and punctuation-insensitively. */
export function normName(name: string | null | undefined): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Only the date part, YYYY-MM-DD. */
export function dateOnly(v: string | null | undefined): string {
  return String(v || '').slice(0, 10);
}

/**
 * Match one ai-mms class to the payroll rows. A row is a candidate when its course code,
 * end date and trainer name all agree. Exactly one candidate is a match; more than one is
 * ambiguous (left for a person); none is no_match.
 */
export function matchAiMmsClass(c: AiMmsClass, rows: ManualRow[]): MatchOutcome {
  const code = normCourseCode(c.courseCode);
  const end = dateOnly(c.endDate);
  const trainer = normName(c.trainerName);
  if (!code || !end || !trainer) return { kind: 'no_match' };
  const candidates = rows.filter(
    (r) =>
      normCourseCode(r.courseCode) === code &&
      dateOnly(r.endDate) === end &&
      normName(r.trainerName) === trainer,
  );
  if (candidates.length === 1) {
    const r = candidates[0];
    return { kind: 'matched', manualId: r.id, oldLearners: r.numLearners, newLearners: c.learnersAttended };
  }
  if (candidates.length > 1) return { kind: 'ambiguous', candidateIds: candidates.map((r) => r.id) };
  return { kind: 'no_match' };
}

/**
 * Keep only non-WSQ classes from the ai-mms export, and drop a duplicate ai-mms class
 * (same class code exported twice across pages).
 */
export function nonWsqClasses(all: AiMmsClass[]): AiMmsClass[] {
  const seen = new Set<string>();
  const out: AiMmsClass[] = [];
  for (const c of all) {
    if (!isNonWsqCourseCode(c.courseCode)) continue;
    const key = c.classCode || `${c.courseCode}|${dateOnly(c.endDate)}|${normName(c.trainerName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}
