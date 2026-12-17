/**
 * The automatic supporting-document check of a Company SWDA Form (user rule, 2026-12-17: "The system
 * will auto check if the company has submitted all the necessary supporting document and declare in
 * the SWDA form").
 *
 * Blocking, at submit (validateCompanySubmission + the API): at least one document, and both
 * declarations ticked (the information is true; the documents show every learner is employed by
 * the company).
 *
 * Advisory, after submit (this rule): each learner is looked for in the text of the documents (a CPF
 * contribution statement or payslip names the employee and shows part of the NRIC). The result goes
 * to the Finance team with the form, so Finance validates against it. When every learner is covered
 * (documentsCoverEveryLearner) the learners are enrolled at once; otherwise they wait for staff. A scanned picture has no text to read, so a learner covered only by one is
 * "check by hand", never a pass. Pure: no database, no Drive.
 */

export interface DocForCheck {
  name: string;
  /** The learner the company attached the file to, when it did. */
  learnerNric?: string | null;
  /** The document's text; null when it could not be read (a picture or a scan). */
  text: string | null;
}

export type LearnerDocStatus = 'named' | 'not_named' | 'unreadable';
export interface LearnerDocResult { nric: string; fullName: string; status: LearnerDocStatus; foundIn: string[] }

export type DocCheckStatus = 'complete' | 'check' | 'incomplete';
export interface DocCheckResult {
  status: DocCheckStatus;
  documents: number;
  unreadable: string[];
  declarations: boolean;
  learners: LearnerDocResult[];
  summary: string;
}

const norm = (v: string) => v.toUpperCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Name words of two or more letters; "Tan Wei Ming" → TAN, WEI, MING. */
function nameWords(fullName: string): string[] {
  return norm(fullName).split(' ').filter((w) => w.length >= 2 && !/^\d+$/.test(w));
}

/**
 * The document names the learner: their full NRIC/FIN, or every word of their name, or the last four
 * of the NRIC (as masked on a CPF statement, e.g. SXXXX567D) with at least one name word.
 */
export function documentNamesLearner(text: string, learner: { fullName: string; nric: string }): boolean {
  const t = ` ${norm(text)} `;
  const compact = t.replace(/ /g, '');
  const nric = learner.nric.toUpperCase();
  if (nric.length >= 5 && compact.includes(nric)) return true;
  const words = nameWords(learner.fullName);
  const has = (w: string) => t.includes(` ${w} `);
  if (words.length && words.every(has)) return true;
  const tail = nric.slice(-4);
  return tail.length === 4 && /\d{3}[A-Z]$/.test(tail) && compact.includes(tail) && words.some(has);
}

export function checkSupportingDocuments(input: {
  learners: Array<{ fullName: string; nric: string }>;
  docs: DocForCheck[];
  declarationTrue: boolean;
  declarationDocuments: boolean;
}): DocCheckResult {
  const declarations = input.declarationTrue && input.declarationDocuments;
  const readable = input.docs.filter((d) => d.text && d.text.trim().length > 0);
  const unreadable = input.docs.filter((d) => !d.text || !d.text.trim()).map((d) => d.name);
  const learners: LearnerDocResult[] = input.learners.map((l) => {
    const foundIn = readable.filter((d) => documentNamesLearner(d.text!, l)).map((d) => d.name);
    if (foundIn.length) return { nric: l.nric, fullName: l.fullName, status: 'named', foundIn };
    // Not in any readable text: a picture or scan the learner could be on still needs a look.
    const ownOrGeneralUnreadable = input.docs.some((d) => (!d.text || !d.text.trim()) && (!d.learnerNric || d.learnerNric === l.nric));
    return { nric: l.nric, fullName: l.fullName, status: ownOrGeneralUnreadable ? 'unreadable' : 'not_named', foundIn: [] };
  });
  const named = learners.filter((l) => l.status === 'named').length;
  let status: DocCheckStatus;
  if (!input.docs.length || !declarations) status = 'incomplete';
  else status = named === learners.length ? 'complete' : 'check';
  const parts = [`${input.docs.length} document${input.docs.length === 1 ? '' : 's'}`,
    `${named} of ${learners.length} learner${learners.length === 1 ? '' : 's'} named in them`];
  if (unreadable.length) parts.push(`${unreadable.length} scanned or picture file${unreadable.length === 1 ? '' : 's'} to check by hand`);
  if (!declarations) parts.push('declaration not confirmed');
  return { status, documents: input.docs.length, unreadable, declarations, learners, summary: parts.join('; ') };
}

/**
 * All the supporting documents are in, so the company's learners are enrolled at once (user rule,
 * 2026-12-17: "company should be auto enrolled once all the supporting document is received and send
 * the enrollment result to finance team to check"): at least one document, both declarations, and
 * every learner covered by a document: named in a readable one, or with a scanned or picture file of
 * their own or of the company's. A learner whose readable documents never name them waits for staff
 * (Check Supporting Document or Enrol all learners). Finance checks the documents against the
 * enrolment result it is sent afterwards.
 */
export function documentsCoverEveryLearner(result: DocCheckResult): boolean {
  return result.documents > 0 && result.declarations && result.learners.length > 0
    && result.learners.every((l) => l.status !== 'not_named');
}

/** Who released the learners, in company_application.supporting_doc_verified_by. */
export const AUTO_DOC_CHECK_VERIFIER = 'Automatic document check';

export const DOC_CHECK_LABEL: Record<DocCheckStatus, string> = {
  complete: 'Complete: every learner is named in the documents',
  check: 'Check needed: some learners are not found in the documents',
  incomplete: 'Incomplete: documents or declaration missing',
};
const LEARNER_LABEL: Record<LearnerDocStatus, string> = {
  named: 'Named in the documents',
  not_named: 'NOT found in the documents',
  unreadable: 'Scanned or picture file: check by hand',
};

/** The check as an HTML block for the Finance email (inline styles, email-safe). */
export function docCheckHtml(result: DocCheckResult): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const colour = result.status === 'complete' ? '#166534' : result.status === 'check' ? '#9a3412' : '#b91c1c';
  const rows = result.learners.map((l) => {
    const c = l.status === 'named' ? '#166534' : l.status === 'unreadable' ? '#9a3412' : '#b91c1c';
    return `<tr><td style="padding:4px 8px;border:1px solid #e5e7eb;">${esc(l.fullName)}</td>`
      + `<td style="padding:4px 8px;border:1px solid #e5e7eb;">${esc(l.nric.slice(-4).padStart(l.nric.length, '•'))}</td>`
      + `<td style="padding:4px 8px;border:1px solid #e5e7eb;color:${c};font-weight:bold;">${LEARNER_LABEL[l.status]}</td>`
      + `<td style="padding:4px 8px;border:1px solid #e5e7eb;">${esc(l.foundIn.join(', ') || '-')}</td></tr>`;
  }).join('');
  return `<h3 style="margin:16px 0 4px;">Supporting document check (automatic)</h3>`
    + `<p style="margin:0 0 6px;color:${colour};font-weight:bold;">${DOC_CHECK_LABEL[result.status]}</p>`
    + `<p style="margin:0 0 8px;">${esc(result.summary)}. Please validate the documents and confirm each learner.</p>`
    + `<table style="border-collapse:collapse;font-size:13px;"><tr>`
    + ['Learner', 'NRIC / FIN', 'Check', 'Found in'].map((h) => `<th style="padding:4px 8px;border:1px solid #e5e7eb;background:#f3f4f6;text-align:left;">${h}</th>`).join('')
    + `</tr>${rows}</table>`;
}
