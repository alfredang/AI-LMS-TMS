/**
 * Client-safe (no DB) form of the trainer clash rule (user rule, 2026-12-14; the
 * database form is public.trainer_run_clashes, lib/trainers/trainerClashRule.ts):
 * a trainer teaches one class at a time, so two of a trainer's classes clash when
 * they meet on the same date at overlapping times (a day class 09:15-18:00 and a
 * night class 19:00-22:00 do not clash). Used by the calendars to mark clashes.
 */

export interface ClassDaySlot {
  /** Identifies the class day, e.g. `${runUuid}|${date}`. */
  key: string;
  runId: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM, '' when unknown
  endTime: string;
  /** Lower-cased trainer identities (emails or names) of the class. */
  trainers: string[];
  /** From sameClassOf(): which class the run belongs to, and its type. */
  sameClass?: string;
  mode?: string;
}

/**
 * One class sold as several runs (Physical, Virtual, Hybrid): same course, same first and
 * last day. The key is '' (never merged) for an External run or when the course or start
 * date is unknown.
 */
export function sameClassOf(c: { courseCode?: string | null; startDate?: string | null; endDate?: string | null; classType?: string | null }): { sameClass: string; mode: string } {
  const code = (c.courseCode || '').trim().toUpperCase();
  const start = (c.startDate || '').slice(0, 10);
  const mode = (c.classType || 'Physical').trim().toLowerCase();
  const known = code && start && mode !== 'external';
  return { sameClass: known ? `${code}|${start}|${(c.endDate || c.startDate || '').slice(0, 10)}` : '', mode };
}

/** Physical with Virtual or Hybrid, or two Hybrids. Two Physical (or two Virtual) runs still clash. */
const taughtTogether = (a: ClassDaySlot, b: ClassDaySlot) =>
  !!a.sameClass && a.sameClass === b.sameClass && (a.mode !== b.mode || a.mode === 'hybrid');

const hhmm = (t: string): string | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec((t || '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

/**
 * For each clashing class day, the run IDs it clashes with. Class days with no
 * times are never marked (nothing to compare).
 */
export function trainerClashes(slots: ClassDaySlot[]): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  const byDate = new Map<string, ClassDaySlot[]>();
  for (const s of slots) {
    const list = byDate.get(s.date);
    if (list) list.push(s); else byDate.set(s.date, [s]);
  }
  for (const list of Array.from(byDate.values())) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.runId === b.runId) continue;
        const [as, ae, bs, be] = [hhmm(a.startTime), hhmm(a.endTime), hhmm(b.startTime), hhmm(b.endTime)];
        if (!as || !ae || !bs || !be) continue;
        if (!(as < be && bs < ae)) continue;
        // The same course at the same hours is taught together (user rule, 2027-01-02).
        if (taughtTogether(a, b) && as === bs && ae === be) continue;
        if (!a.trainers.some((t) => t && b.trainers.includes(t))) continue;
        if (!out.has(a.key)) out.set(a.key, new Set());
        if (!out.has(b.key)) out.set(b.key, new Set());
        out.get(a.key)!.add(b.runId);
        out.get(b.key)!.add(a.runId);
      }
    }
  }
  return new Map(Array.from(out.entries()).map(([k, v]) => [k, Array.from(v)]));
}
