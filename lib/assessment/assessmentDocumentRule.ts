/**
 * Which uploaded files are the learner's assessment paper (user rules, 2026-12-10 and 2026-12-25).
 *
 * A learner may upload anything as part of an assessment: the question-and-answer
 * paper itself, plus images, video, audio, spreadsheets, archives, notebooks or
 * design files as evidence. The assessor grades and signs only the paper: a PDF, Word
 * (DOCX) or Mac Pages file (a Google Doc counts, it is signed as DOCX). ODT left the
 * list on 2026-12-25; one signed before then keeps its tick. Every other
 * file is evidence: it is never stamped, never reported as "unsupported", and it
 * never holds back the AS (Assessor Sign) tick on the grading roster.
 *
 * The roster (`pages/api/trainer/class-students.ts`) counts AS over
 * `assessmentDocumentSql()`, and signing (`lib/assessment/signSubmissions.ts`)
 * uses `isAssessmentDocument()`; any new code that decides whether a learner's
 * assessment is signed must use the same rule.
 *
 * 2026-12-10: Tan Lijuan's two .mp4 evidence videos were reported "Unsupported
 * file type" and kept AS unticked, although both Q&A papers were signed.
 *
 * No imports: the roster API loads this without the stamping libraries.
 */

/** Extensions of a file the assessor signs. */
export const ASSESSMENT_DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'pages'] as const;

const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.google-apps.document',
  'application/x-iwork-pages-sffpages',
  'application/vnd.apple.pages',
]);

function extensionOf(fileName: string | null | undefined): string {
  const m = /\.([A-Za-z0-9]+)$/.exec((fileName || '').trim());
  return m ? m[1].toLowerCase() : '';
}

/** The file name carries an extension that says what it is. */
export function hasFileExtension(fileName: string | null | undefined): boolean {
  return extensionOf(fileName) !== '';
}

/**
 * True for the assessment paper (PDF, DOCX, Pages, Google Doc); false for
 * evidence. The extension decides when there is one, else the MIME type.
 */
export function isAssessmentDocument(fileName: string | null | undefined, mimeType?: string | null): boolean {
  const ext = extensionOf(fileName);
  if (ext) return (ASSESSMENT_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext);
  return DOCUMENT_MIMES.has((mimeType || '').toLowerCase());
}

/**
 * SQL test on a `link_assessment_submission` row: the file is an assessment
 * paper. Uses the learner's original name (a signed Pages file becomes a PDF).
 * A row whose name has no extension is left out: the database does not know
 * its type (signing still checks it on Drive).
 */
export function assessmentDocumentSql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  const name = `COALESCE(${p}original_file_name, ${p}file_name)`;
  return `(${name} ~* '\\.(${ASSESSMENT_DOCUMENT_EXTENSIONS.join('|')})$' OR (${name} ~* '\\.odt$' AND ${p}assessor_signed_at IS NOT NULL))`;
}
