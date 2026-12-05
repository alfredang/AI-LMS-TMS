/**
 * The class folder on Google Drive (user rules, 2026-12-05):
 *
 *   <course folder> / Assessment Records / <class folder>
 *       / Assessment Summary Records   every learner's signed ASR + the combined PDF
 *       / <learner folder>             the learner's uploads and marked copies
 *
 * 1. One course folder per course, named by the course's CURRENT code: a
 *    renewed course carries its new TGS code in `course.new_course_code` and
 *    the original in `course_code`. Learner uploads already used the current
 *    code while the daily class-folder job, the ASR generator and the trainer
 *    uploads used `course_code`, so one class got two folders under two course
 *    folders, and the trainer found the WA/PP files in one and the signed ASR
 *    in the other. 2026-12-05: run 1426482 (Excel Power Query and Power Pivot,
 *    TGS-2024048312 renewed as TGS-2026064177, trainer Ken Hiong).
 * 2. Every class folder has an "Assessment Summary Records" folder, created
 *    with the class folder. It holds each learner's signed ASR and the combined
 *    PDF that is emailed to the trainer and downloaded from the roster, and it
 *    can be viewed by anyone with the link.
 *
 * This file holds the rule only (no Drive or DB access) so it can be tested.
 * `assessmentRecordFolder.ts` applies it.
 */

export const SUMMARY_RECORDS_FOLDER = 'Assessment Summary Records';

/** SQL for a course's current code: the renewed code when there is one. */
export function currentCourseCodeSql(alias = 'c'): string {
  return `COALESCE(NULLIF(btrim(${alias}.new_course_code), ''), ${alias}.course_code)`;
}

/** The same rule in code, for rows that carry both columns. */
export function currentCourseCode(courseCode: string | null | undefined, newCourseCode: string | null | undefined): string {
  const renewed = (newCourseCode || '').trim();
  return renewed || (courseCode || '').trim();
}

const normalise = (name: string | null | undefined) => (name || '').trim().toLowerCase();

/** True for the class's Assessment Summary Records folder (never a learner folder). */
export function isSummaryRecordsFolderName(name: string | null | undefined): boolean {
  return normalise(name) === normalise(SUMMARY_RECORDS_FOLDER);
}
