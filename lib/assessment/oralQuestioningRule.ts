/**
 * Oral Questioning (OQ) graded online by the assessor (user request, 2026-12-21).
 *
 * A course keeps one question set: each question names the Knowledge or Ability
 * it assesses (K1, A2 …) and the question asked. The assessor grades each learner
 * on a form: every question gets C (Competent) or NYC (Not Yet Competent) and a
 * comment, plus an overall comment, then submits. A submitted form ticks OQ on the
 * grading roster (the learner has been assessed by Oral Questioning).
 *
 * Pure: no database. Store: lib/assessment/oralQuestioning.ts.
 */

export type OralKaType = 'K' | 'A';
export type OralQuestionResult = 'C' | 'NYC';

export interface OralQuestion {
  /** Stable id: a grading refers to its question by this id, never by position. */
  id: string;
  /** K or A, with its number: "K1", "A3". */
  ka: string;
  /** The K/A statement, optional (shown to the assessor as a reminder). */
  kaText: string;
  question: string;
}

export interface OralAnswer {
  questionId: string;
  result: OralQuestionResult | null;
  comment: string;
}

export const ORAL_MAX_QUESTIONS = 60;
export const ORAL_MAX_TEXT = 2000;
export const ORAL_MAX_COMMENT = 4000;

const KA_RE = /^([KA])\s*0*(\d{1,3})$/i;

/** "k 01" → "K1"; anything that is not K or A with a number → null. */
export function normaliseKa(raw: unknown): string | null {
  const m = String(raw ?? '').trim().match(KA_RE);
  return m ? `${m[1].toUpperCase()}${Number(m[2])}` : null;
}

export function kaType(ka: string): OralKaType | null {
  const n = normaliseKa(ka);
  return n ? (n[0] as OralKaType) : null;
}

const clip = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

/** K before A, then by number, so the form reads K1, K2 … A1, A2 … whatever order they were typed in. */
export function sortOralQuestions(questions: OralQuestion[]): OralQuestion[] {
  const key = (q: OralQuestion) => {
    const n = normaliseKa(q.ka);
    return n ? [n[0] === 'K' ? 0 : 1, Number(n.slice(1))] : [2, 0];
  };
  return questions
    .map((q, i) => ({ q, i, k: key(q) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.i - b.i)
    .map(x => x.q);
}

/**
 * Checks a question set a trainer saves. Every question needs a K/A code and a
 * question; ids are kept (so gradings already given stay attached) and made up
 * for new rows by `newId`.
 */
export function validateOralQuestions(
  input: unknown,
  newId: () => string,
): { ok: true; questions: OralQuestion[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'questions must be a list' };
  if (input.length === 0) return { ok: false, error: 'Add at least one question' };
  if (input.length > ORAL_MAX_QUESTIONS) return { ok: false, error: `At most ${ORAL_MAX_QUESTIONS} questions` };
  const seen = new Set<string>();
  const out: OralQuestion[] = [];
  for (let i = 0; i < input.length; i++) {
    const row = input[i] as Record<string, unknown>;
    const ka = normaliseKa(row?.ka);
    if (!ka) return { ok: false, error: `Question ${i + 1}: K/A must be K or A with a number, e.g. K1 or A2` };
    const question = clip(row?.question, ORAL_MAX_TEXT);
    if (!question) return { ok: false, error: `Question ${i + 1} (${ka}): type the question` };
    let id = clip(row?.id, 64);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || seen.has(id)) id = newId();
    seen.add(id);
    out.push({ id, ka, kaText: clip(row?.kaText, ORAL_MAX_TEXT), question });
  }
  return { ok: true, questions: sortOralQuestions(out) };
}

/**
 * Checks a submitted grading against the course's question set: every question
 * must be marked C or NYC (a comment is optional). Answers for questions no longer
 * in the set are dropped.
 */
export function validateOralGrading(
  questions: OralQuestion[],
  answersInput: unknown,
  overallCommentInput: unknown,
): { ok: true; answers: OralAnswer[]; overallComment: string; result: 'Competent' | 'Not Yet Competent' } | { ok: false; error: string } {
  if (!questions.length) return { ok: false, error: 'This course has no Oral Questioning questions yet' };
  const byId = new Map<string, Record<string, unknown>>();
  if (Array.isArray(answersInput)) {
    for (const a of answersInput as Record<string, unknown>[]) {
      if (a && typeof a.questionId === 'string') byId.set(a.questionId, a);
    }
  }
  const answers: OralAnswer[] = [];
  for (const q of questions) {
    const a = byId.get(q.id);
    const r = String(a?.result ?? '').toUpperCase();
    if (r !== 'C' && r !== 'NYC') return { ok: false, error: `${q.ka}: mark C or NYC` };
    answers.push({ questionId: q.id, result: r as OralQuestionResult, comment: clip(a?.comment, ORAL_MAX_COMMENT) });
  }
  return {
    ok: true,
    answers,
    overallComment: clip(overallCommentInput, ORAL_MAX_COMMENT),
    result: oralOverallResult(answers),
  };
}

/** Competent only when every question is C. */
export function oralOverallResult(answers: Pick<OralAnswer, 'result'>[]): 'Competent' | 'Not Yet Competent' {
  return answers.length > 0 && answers.every(a => a.result === 'C') ? 'Competent' : 'Not Yet Competent';
}
