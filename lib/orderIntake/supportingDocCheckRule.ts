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
export interface LearnerDocResult {
  nric: string; fullName: string; status: LearnerDocStatus; foundIn: string[];
  /** The last 4 characters of the NRIC / FIN are in a document that names the learner. */
  nricVisible?: boolean;
}
/** One document as the check read it. `companyNamed` is null when its text could not be read. */
export interface DocResult { name: string; readable: boolean; companyNamed: boolean | null; learners: string[] }

export type DocCheckStatus = 'complete' | 'check' | 'incomplete';
export interface DocCheckResult {
  status: DocCheckStatus;
  documents: number;
  unreadable: string[];
  declarations: boolean;
  learners: LearnerDocResult[];
  summary: string;
  /** Absent on forms checked before 2027-01-02. */
  docs?: DocResult[];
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

const COMPANY_SUFFIXES = new Set(['PTE', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'LLC', 'INC', 'CO', 'COMPANY', 'CORP', 'CORPORATION', 'THE', 'AND', 'OF']);

/** The document names the company: its UEN, or every word of its name but the "Pte Ltd" kind. */
export function documentNamesCompany(text: string, company: { name: string; uen?: string | null }): boolean {
  const t = ` ${norm(text)} `;
  const uen = norm(company.uen || '').replace(/ /g, '');
  if (uen.length >= 8 && t.replace(/ /g, '').includes(uen)) return true;
  const words = norm(company.name).split(' ').filter((w) => w && !COMPANY_SUFFIXES.has(w));
  return words.length > 0 && words.every((w) => t.includes(` ${w} `));
}

const nricTailVisible = (text: string, nric: string): boolean => {
  const tail = nric.toUpperCase().slice(-4);
  return tail.length === 4 && norm(text).replace(/ /g, '').includes(tail);
};

export function checkSupportingDocuments(input: {
  learners: Array<{ fullName: string; nric: string }>;
  /** For the staff summary only: a company name not found never holds back an enrolment. */
  company?: { name: string; uen?: string | null };
  docs: DocForCheck[];
  declarationTrue: boolean;
  declarationDocuments: boolean;
}): DocCheckResult {
  const declarations = input.declarationTrue && input.declarationDocuments;
  const readable = input.docs.filter((d) => d.text && d.text.trim().length > 0);
  const unreadable = input.docs.filter((d) => !d.text || !d.text.trim()).map((d) => d.name);
  const learners: LearnerDocResult[] = input.learners.map((l) => {
    const naming = readable.filter((d) => documentNamesLearner(d.text!, l));
    const foundIn = naming.map((d) => d.name);
    if (foundIn.length) return { nric: l.nric, fullName: l.fullName, status: 'named', foundIn, nricVisible: naming.some((d) => nricTailVisible(d.text!, l.nric)) };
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
  const docs: DocResult[] = input.docs.map((d) => {
    const text = d.text && d.text.trim() ? d.text : null;
    return {
      name: d.name, readable: !!text,
      companyNamed: text && input.company ? documentNamesCompany(text, input.company) : null,
      learners: text ? input.learners.filter((l) => documentNamesLearner(text, l)).map((l) => l.fullName) : [],
    };
  });
  return { status, documents: input.docs.length, unreadable, declarations, learners, summary: parts.join('; '), docs };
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

export type CheckMark = 'pass' | 'check' | 'fail';
export interface CheckLine { label: string; mark: CheckMark; note: string }

/** The checks one by one, as staff read them: what passed, what to look at, what is missing. */
export function docCheckLines(result: DocCheckResult): CheckLine[] {
  const docs = result.docs ?? [];
  const total = result.documents;
  const unread = result.unreadable.length;
  const learners = result.learners.length;
  const names = (list: LearnerDocResult[]) => list.map((l) => l.fullName).join(', ');
  const named = result.learners.filter((l) => l.status === 'named');
  const missing = result.learners.filter((l) => l.status === 'not_named');
  const byHand = result.learners.filter((l) => l.status === 'unreadable');
  const lines: CheckLine[] = [
    { label: 'Supporting documents received', mark: total ? 'pass' : 'fail', note: total ? `${total} file(s)` : 'None yet' },
    { label: 'Declarations ticked', mark: result.declarations ? 'pass' : 'fail', note: result.declarations ? 'Yes' : 'Not both ticked' },
  ];
  if (!total) return lines;
  lines.push({ label: 'Files the system could read', mark: unread ? 'check' : 'pass', note: unread ? `${total - unread} of ${total}; scanned or picture files must be read by hand` : `${total} of ${total}` });
  lines.push({
    label: 'Every learner named', mark: missing.length ? 'fail' : byHand.length ? 'check' : 'pass',
    note: [`${named.length} of ${learners} found`, missing.length ? `not found: ${names(missing)}` : '', byHand.length ? `check by hand: ${names(byHand)}` : ''].filter(Boolean).join('; '),
  });
  if (named.some((l) => l.nricVisible !== undefined)) {
    const hidden = named.filter((l) => !l.nricVisible);
    lines.push({ label: 'Last 4 characters of NRIC / FIN visible', mark: hidden.length || named.length < learners ? 'check' : 'pass', note: hidden.length ? `not seen for: ${names(hidden)}` : `${named.length} of ${learners} seen` });
  }
  const tested = docs.filter((d) => d.companyNamed !== null);
  if (tested.length) {
    const without = tested.filter((d) => !d.companyNamed);
    lines.push({ label: 'Company name visible', mark: without.length ? 'check' : 'pass', note: without.length ? `not seen in: ${without.map((d) => maskNricInName(d.name)).join(', ')}` : `in all ${tested.length} file(s) read` });
  } else if (docs.length) lines.push({ label: 'Company name visible', mark: 'check', note: 'no file could be read: check by hand' });
  return lines;
}

/** What staff do next, in one sentence. */
export function docCheckNextStep(result: DocCheckResult): string {
  if (!result.documents) return 'No document to check yet. When they arrive, check them before you enrol the learners.';
  if (!result.declarations) return 'A declaration is missing: ask the company to confirm it before you enrol the learners.';
  if (result.learners.some((l) => l.status === 'not_named')) return 'Ask the company for a document that names each learner not found. Nobody on this form is enrolled until you release them.';
  if (docCheckLines(result).some((l) => l.mark !== 'pass')) return 'Open the documents marked to check and confirm them by eye.';
  return 'The automatic checks passed. Please still look through the documents.';
}

/** Files are saved as "<NRIC>_<file>" when the company attached them to one learner: only the last 4 show. */
const maskNricInName = (name: string): string => name.replace(/\b[STFGM]\d{4}(\d{3}[A-Z])(?=_|\b)/gi, '****$1');

/** The summary of the document check at the top of the staff email (user request, 2027-01-02; inline styles, email-safe). */
export function docCheckHtml(result: DocCheckResult): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const GREEN = '#166534', AMBER = '#9a3412', RED = '#b91c1c';
  const colour = result.status === 'complete' ? GREEN : result.status === 'check' ? AMBER : RED;
  const cell = (v: string, style = '') => `<td style="padding:4px 8px;border:1px solid #e5e7eb;${style}">${v}</td>`;
  const table = (heads: string[], rows: string) => `<table style="border-collapse:collapse;font-size:13px;margin:0 0 10px;"><tr>`
    + heads.map((h) => `<th style="padding:4px 8px;border:1px solid #e5e7eb;background:#f3f4f6;text-align:left;">${h}</th>`).join('') + `</tr>${rows}</table>`;
  const mark: Record<CheckMark, [string, string]> = { pass: ['&#10003; OK', GREEN], check: ['! Check', AMBER], fail: ['&#10007; Missing', RED] };
  const checks = docCheckLines(result).map((l) => `<tr>${cell(esc(l.label))}${cell(mark[l.mark][0], `color:${mark[l.mark][1]};font-weight:bold;white-space:nowrap;`)}${cell(esc(l.note))}</tr>`).join('');
  const learners = result.learners.map((l) => {
    const c = l.status === 'named' ? GREEN : l.status === 'unreadable' ? AMBER : RED;
    return `<tr>${cell(esc(l.fullName))}${cell(esc(l.nric.slice(-4).padStart(l.nric.length, '•')))}`
      + `${cell(LEARNER_LABEL[l.status], `color:${c};font-weight:bold;`)}${cell(esc(l.foundIn.map(maskNricInName).join(', ') || '-'))}</tr>`;
  }).join('');
  const docs = (result.docs ?? []).map((d) => `<tr>${cell(esc(maskNricInName(d.name)))}`
    + cell(d.readable ? 'Yes' : 'No: check by hand', d.readable ? '' : `color:${AMBER};font-weight:bold;`)
    + cell(d.companyNamed === null ? '-' : d.companyNamed ? 'Yes' : 'Not seen', d.companyNamed === false ? `color:${AMBER};font-weight:bold;` : '')
    + cell(esc(d.learners.join(', ') || '-')) + '</tr>').join('');
  return `<h3 style="margin:16px 0 4px;">Supporting document check (automatic)</h3>`
    + `<p style="margin:0 0 6px;color:${colour};font-weight:bold;">${DOC_CHECK_LABEL[result.status]}</p>`
    + `<p style="margin:0 0 8px;">${esc(result.summary)}. <strong>Next step:</strong> ${esc(docCheckNextStep(result))}</p>`
    + table(['Check', 'Result', 'Details'], checks)
    + (result.documents ? table(['Learner', 'NRIC / FIN', 'Check', 'Found in'], learners) : '')
    + (docs ? table(['Document', 'System could read it', 'Company name seen', 'Learners named in it'], docs) : '');
}
