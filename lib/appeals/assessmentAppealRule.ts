/**
 * Candidate assessment appeals lodged on the storefront (ai-mms, /appeal/; user request
 * 2026-12-20: the Candidate Appeal Form is an internal form, never a Google Form). ai-mms saves the
 * appeal, emails it To the Finance team Cc the Operations team, and POSTs it to
 * /api/external/assessment-appeal, which keeps it here (lib/appeals/assessmentAppeals.ts).
 * DB-free: the shape and checks of one posted appeal.
 */

export interface AssessmentAppeal {
  sourceSite: string;      // storefront store code, e.g. singapore
  sourceId: number;        // the storefront's appeal id (mmd_appeal_lead.id)
  candidateName: string;
  nric: string;
  email: string;
  phone: string;
  courseCode: string;
  courseTitle: string;
  classStartDate: string;  // as the candidate gave it
  classEndDate: string;
  assessmentDate: string;  // YYYY-MM-DD
  assessmentTime: string;  // HH:MM
  assessorName: string;
  reasons: string;
  submittedAt: string | null; // ISO time the candidate submitted, else null
}

const MAX = { short: 200, reasons: 5000 };

const text = (v: unknown, max: number): string =>
  (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, max);

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** One posted appeal → the stored shape, or the first problem found. */
export function normalizeAppeal(input: unknown): { ok: true; appeal: AssessmentAppeal } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'appeal is required' };
  const a = input as Record<string, unknown>;

  const sourceId = Number(a.sourceId);
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0) return { ok: false, error: 'appeal.sourceId must be a positive whole number' };
  const sourceSite = text(a.sourceSite, 40).toLowerCase();
  if (!/^[a-z0-9_]+$/.test(sourceSite)) return { ok: false, error: 'appeal.sourceSite is required' };

  const candidateName = text(a.candidateName, MAX.short);
  const email = text(a.email, MAX.short).toLowerCase();
  const courseTitle = text(a.courseTitle, MAX.short);
  const courseCode = text(a.courseCode, 60).toUpperCase();
  const assessmentDate = text(a.assessmentDate, 10);
  const assessmentTime = text(a.assessmentTime, 5);
  const assessorName = text(a.assessorName, MAX.short);
  // Reasons keep their line breaks.
  const reasons = (typeof a.reasons === 'string' ? a.reasons : '').replace(/\r\n?/g, '\n').trim().slice(0, MAX.reasons);

  if (!candidateName) return { ok: false, error: 'appeal.candidateName is required' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'appeal.email must be an email address' };
  if (!courseTitle && !courseCode) return { ok: false, error: 'appeal.courseTitle or appeal.courseCode is required' };
  if (!isDate(assessmentDate)) return { ok: false, error: 'appeal.assessmentDate must be a date (YYYY-MM-DD)' };
  if (assessmentTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(assessmentTime)) return { ok: false, error: 'appeal.assessmentTime must be HH:MM' };
  if (!assessorName) return { ok: false, error: 'appeal.assessorName is required' };
  if (!reasons) return { ok: false, error: 'appeal.reasons is required' };

  const submitted = text(a.submittedAt, 40);
  const submittedAt = submitted && !Number.isNaN(new Date(submitted).getTime()) ? new Date(submitted).toISOString() : null;

  return {
    ok: true,
    appeal: {
      sourceSite, sourceId, candidateName, nric: text(a.nric, 32).toUpperCase(), email,
      phone: text(a.phone, 40),
      courseCode, courseTitle,
      classStartDate: text(a.classStartDate, 60),
      classEndDate: text(a.classEndDate, 60),
      assessmentDate, assessmentTime, assessorName, reasons, submittedAt,
    },
  };
}
