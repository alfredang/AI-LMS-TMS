/**
 * Preview of the non-WSQ attendance pull from ai-mms. READ ONLY: nothing is written.
 * Rule: lib/payroll/aiMmsAttendanceRule.ts. Used by POST /api/payroll/ai-mms-attendance-preview.
 *
 * Config (environment, never code): AI_MMS_COMPLETED_CLASSES_KEY (the ai-mms
 * mmd/course_sync/api_key, sent as X-API-Key) and AI_MMS_BASE_URL (default
 * https://www.tertiarycourses.com.sg). Without the key the preview refuses to run.
 */
import pool from '../db';
import {
  AiMmsClass,
  ManualRow,
  MatchOutcome,
  dateOnly,
  matchAiMmsClass,
  nonWsqClasses,
} from './aiMmsAttendanceRule';

const DEFAULT_BASE = 'https://www.tertiarycourses.com.sg';
const PAGE_SIZE = 500;
const MAX_PAGES = 40;

export interface PreviewRow {
  manualId: string;
  classTitle: string;
  courseCode: string | null;
  trainerName: string;
  endDate: string | null;
  oldLearners: number;
  newLearners: number;
  outcome: MatchOutcome['kind'];
}

export interface AiMmsPreview {
  dryRun: true;
  source: { baseUrl: string; fetchedClasses: number; nonWsqClasses: number };
  pendingChecked: number;
  willChange: number;
  ambiguous: { manualId: string; classTitle: string; candidateIds: string[] }[];
  unmatchedPayrollRows: PreviewRow[];
  rows: PreviewRow[];
  ssgNote: string;
  ai_mms_only: { classCode: string; courseCode: string; endDate: string | null; trainerName: string; learnersAttended: number }[];
}

function baseUrl(): string {
  return (process.env.AI_MMS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

/** Read every page of ai-mms's completed-classes export. */
export async function fetchAiMmsCompletedClasses(key: string): Promise<AiMmsClass[]> {
  const all: AiMmsClass[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${baseUrl()}/courses/api_completed_classes?page=${page}&page_size=${PAGE_SIZE}`;
    const res = await fetch(url, {
      headers: { 'X-API-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`ai-mms answered HTTP ${res.status}`);
    const body: any = await res.json();
    if (!body || body.success !== true || !Array.isArray(body.classes)) {
      throw new Error('ai-mms reply was not the completed-classes list');
    }
    for (const c of body.classes) {
      all.push({
        classCode: String(c.class_code ?? ''),
        courseCode: String(c.course_code ?? ''),
        courseTitle: String(c.course_title ?? ''),
        startDate: c.start_date ? dateOnly(String(c.start_date)) : null,
        endDate: c.end_date ? dateOnly(String(c.end_date)) : null,
        trainerName: String(c.trainer_name ?? ''),
        learnersAttended: Number(c.learners_attended) || 0,
      });
    }
    const totalPages = Number(body.total_pages) || 1;
    if (page >= totalPages) break;
  }
  return all;
}

export async function previewAiMmsAttendance(key: string): Promise<AiMmsPreview> {
  // Pending rows only: a completed or cancelled payout is never changed by this pull.
  const pr = await pool.query(
    `SELECT id, class_title, course_code, trainer_name,
            end_date::text AS end_date, num_learners, status
       FROM payroll_manual_class
      WHERE status = 'pending'
      ORDER BY end_date DESC NULLS LAST`,
  );
  const manual: ManualRow[] = pr.rows.map((r) => ({
    id: r.id,
    classTitle: r.class_title,
    courseCode: r.course_code,
    trainerName: r.trainer_name,
    endDate: r.end_date,
    numLearners: Number(r.num_learners) || 0,
    status: r.status,
  }));

  const fetched = await fetchAiMmsCompletedClasses(key);
  const nonWsq = nonWsqClasses(fetched);

  const rows: PreviewRow[] = [];
  const ambiguous: AiMmsPreview['ambiguous'] = [];
  const matchedManual = new Set<string>();

  for (const c of nonWsq) {
    const m = matchAiMmsClass(c, manual);
    if (m.kind === 'matched') {
      matchedManual.add(m.manualId);
      const row = manual.find((r) => r.id === m.manualId)!;
      rows.push({
        manualId: row.id, classTitle: row.classTitle, courseCode: row.courseCode, trainerName: row.trainerName,
        endDate: row.endDate, oldLearners: m.oldLearners, newLearners: m.newLearners, outcome: 'matched',
      });
    } else if (m.kind === 'ambiguous') {
      for (const id of m.candidateIds) matchedManual.add(id);
      const row = manual.find((r) => r.id === m.candidateIds[0]);
      ambiguous.push({ manualId: m.candidateIds[0], classTitle: row?.classTitle || '', candidateIds: m.candidateIds });
    }
  }

  // Payroll rows with no ai-mms class at all: left as they are.
  const unmatchedPayrollRows: PreviewRow[] = manual
    .filter((r) => !matchedManual.has(r.id))
    .map((r) => ({
      manualId: r.id, classTitle: r.classTitle, courseCode: r.courseCode, trainerName: r.trainerName,
      endDate: r.endDate, oldLearners: r.numLearners, newLearners: r.numLearners, outcome: 'no_match' as const,
    }));

  const ai_mms_only = nonWsq
    .filter((c) => {
      const m = matchAiMmsClass(c, manual);
      return m.kind === 'no_match';
    })
    .map((c) => ({
      classCode: c.classCode, courseCode: c.courseCode, endDate: c.endDate,
      trainerName: c.trainerName, learnersAttended: c.learnersAttended,
    }));

  return {
    dryRun: true,
    source: { baseUrl: baseUrl(), fetchedClasses: fetched.length, nonWsqClasses: nonWsq.length },
    pendingChecked: manual.length,
    willChange: rows.filter((r) => r.oldLearners !== r.newLearners).length,
    ambiguous,
    unmatchedPayrollRows,
    rows,
    ssgNote: 'Non-WSQ classes have no SSG e-attendance; the count shown is ai-mms learners_attended (any present mark). ai-mms may over-count and may omit classes; see lib/payroll/aiMmsAttendanceRule.ts.',
    ai_mms_only,
  };
}
