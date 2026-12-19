import * as XLSX from 'xlsx';
import { escapeHtml, safeFileName } from './orderIntakeRule';

/**
 * The submitted SWDA / IBF form, as it goes to staff (user rule, 2026-12-19: "for the SWDA and IBF
 * form data sent to the staff (Finance and Operation teams), attach the data in xlsx format as there
 * could be multiple learners, the email body could summarize such as the company info, no of
 * learners, how many learners have enrolled to TPG, how many pending").
 *
 * The email body carries a summary: the company, the number of learners, how many are enrolled on
 * TPGateway and how many are pending. Every learner's details go in one Excel file attached to the
 * email (sheets Summary and Learners), for the Personal and the Company form, SWDA and IBF alike.
 * DB-free, so tests can hold it.
 */

/** Where a learner of a submitted form stands with TPGateway when the staff email goes. */
export type FormLearnerState = 'enrolled' | 'enrolling' | 'waiting' | 'refused';

export const FORM_LEARNER_STATE_LABEL: Record<FormLearnerState, string> = {
  enrolled: 'Enrolled on TPGateway',
  enrolling: 'Pending: being enrolled on TPGateway now',
  waiting: 'Pending: waiting for staff to enrol',
  refused: 'Refused by TPGateway',
};

export interface FormLearner {
  fullName: string | null;
  nric: string | null;
  identityType?: string | null;
  idType?: string | null;
  dateOfBirth?: string | null;
  nationality?: string | null;
  email?: string | null;
  mobile?: string | null;
  qualification?: string | null;
  fundedBefore?: string | null;
  state: FormLearnerState;
  enrolmentId?: string | null;
  grant?: string | null;
  note?: string | null;
  /** Further labelled answers of this learner (IBF-STS answers, SkillsFuture Credit …): extra columns. */
  extra?: Array<[string, unknown]>;
}

export interface FormLearnerCounts {
  learners: number;
  enrolled: number;
  /** Not enrolled yet and not refused: enrolling + waiting. */
  pending: number;
  enrolling: number;
  waiting: number;
  refused: number;
}

export function formLearnerCounts(learners: FormLearner[]): FormLearnerCounts {
  const n = (s: FormLearnerState) => learners.filter((l) => l.state === s).length;
  const enrolling = n('enrolling');
  const waiting = n('waiting');
  return { learners: learners.length, enrolled: n('enrolled'), pending: enrolling + waiting, enrolling, waiting, refused: n('refused') };
}

/** "4 (2 being enrolled now, 2 waiting for staff)": the pending count with its parts. */
export function pendingLabel(c: FormLearnerCounts): string {
  const parts = [c.enrolling ? `${c.enrolling} being enrolled now` : '', c.waiting ? `${c.waiting} waiting for staff to enrol` : ''].filter(Boolean);
  return c.pending ? `${c.pending} (${parts.join(', ')})` : '0';
}

export interface FormSubmissionSummary {
  form: string;
  sponsorship: string;
  courseTitle: string;
  courseCode: string;
  courseDates: string;
  courseRunId: string;
  orderNumber: string;
  /** The company's facts (name, UEN, contact …); empty for a self-sponsored learner with no employer. */
  company: Array<[string, unknown]>;
  learners: FormLearner[];
}

/** The rows of the summary: the course, the company, then the counts. Empty values are left out. */
export function formSummaryRows(s: FormSubmissionSummary): Array<[string, string]> {
  const c = formLearnerCounts(s.learners);
  const rows: Array<[string, unknown]> = [
    ['Form', s.form], ['Sponsorship', s.sponsorship],
    ['Course', s.courseCode ? `${s.courseTitle} (${s.courseCode})` : s.courseTitle], ['Course dates', s.courseDates],
    ['Course run ID', s.courseRunId], ['Order number', s.orderNumber],
    ...s.company,
    ['Number of learners', c.learners],
    ['Enrolled on TPGateway', c.enrolled],
    ['Pending', pendingLabel(c)],
    ['Refused by TPGateway', c.refused ? c.refused : ''],
  ];
  return rows.map(([k, v]) => [k, String(v ?? '').trim()] as [string, string]).filter(([, v]) => v !== '' && v !== '-');
}

/** The email body's summary: company, learners, enrolled, pending; the details are in the attached Excel file. */
export function formSummaryHtml(s: FormSubmissionSummary, fileName: string): string {
  const c = formLearnerCounts(s.learners);
  const cell = 'border:1px solid #d1d5db;padding:6px 10px;text-align:left;vertical-align:top;font-size:13px;';
  const stat = (label: string, value: string, colour: string) =>
    `<td style="border:1px solid #d1d5db;padding:8px 14px;text-align:center;"><div style="font-size:20px;font-weight:700;color:${colour};">${escapeHtml(value)}</div><div style="font-size:12px;color:#4b5563;">${escapeHtml(label)}</div></td>`;
  const company = s.company.filter(([, v]) => String(v ?? '').trim() !== '')
    .map(([k, v]) => `<tr><th style="${cell}background:#f3f4f6;white-space:nowrap;">${escapeHtml(k)}</th><td style="${cell}">${escapeHtml(v)}</td></tr>`).join('');
  return [
    '<p style="margin:12px 0 4px;"><strong>Summary</strong></p>',
    `<table style="border-collapse:collapse;margin:4px 0;"><tr>${[
      stat('Learners', String(c.learners), '#111827'),
      stat('Enrolled on TPGateway', String(c.enrolled), '#047857'),
      stat('Pending', String(c.pending), '#b45309'),
      ...(c.refused ? [stat('Refused by TPGateway', String(c.refused), '#b91c1c')] : []),
    ].join('')}</tr></table>`,
    c.pending && (c.enrolling || c.waiting) ? `<p style="margin:4px 0;font-size:13px;">Pending: ${escapeHtml(pendingLabel(c))}.</p>` : '',
    company ? `<table style="border-collapse:collapse;margin:8px 0;">${company}</table>` : '',
    `<p style="margin:4px 0;font-size:13px;">Every learner's details are in the attached Excel file <strong>${escapeHtml(fileName)}</strong>.</p>`,
  ].filter(Boolean).join('\n');
}

export const FORM_LEARNER_HEADERS = [
  '#', 'Full name', 'NRIC / FIN', 'Identity', 'ID type', 'Date of birth', 'Nationality', 'Email', 'Mobile',
  'Highest qualification', 'SSG funding before', 'TPGateway status', 'Enrolment ID', 'SSG grant', 'Note',
];

/** The Learners sheet: one row per learner, the standard columns then any extra answers. */
export function formLearnerSheetRows(learners: FormLearner[]): { headers: string[]; rows: string[][] } {
  const extraHeaders: string[] = [];
  for (const l of learners) for (const [k] of l.extra || []) if (!extraHeaders.includes(k)) extraHeaders.push(k);
  const text = (v: unknown) => String(v ?? '').trim();
  const rows = learners.map((l, i) => [
    String(i + 1), text(l.fullName), text(l.nric), text(l.identityType), text(l.idType), text(l.dateOfBirth), text(l.nationality),
    text(l.email), text(l.mobile), text(l.qualification), text(l.fundedBefore), FORM_LEARNER_STATE_LABEL[l.state],
    text(l.enrolmentId), text(l.grant), text(l.note),
    ...extraHeaders.map((h) => text((l.extra || []).find(([k]) => k === h)?.[1])),
  ]);
  return { headers: [...FORM_LEARNER_HEADERS, ...extraHeaders], rows };
}

/** The attached file's name: Enrolment_Form_<run>_<company or learner>_<YYYY-MM-DD>.xlsx. */
export function formDataFileName(courseRunId: string, who: string, submittedOn: Date = new Date()): string {
  const day = new Date(submittedOn.getTime() + 8 * 3600_000).toISOString().slice(0, 10); // SGT day
  const part = (v: string) => safeFileName(v).replace(/[\s.]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 60);
  return ['Enrolment_Form', part(courseRunId || ''), part(who || ''), day].filter(Boolean).join('_') + '.xlsx';
}

/** The Excel file: sheet Summary (course, company, counts) and sheet Learners (one row per learner). */
export function formDataWorkbook(s: FormSubmissionSummary): Buffer {
  const book = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet([['Item', 'Value'], ...formSummaryRows(s)]);
  summary['!cols'] = [{ wch: 28 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(book, summary, 'Summary');
  const { headers, rows } = formLearnerSheetRows(s.learners);
  const learners = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  learners['!cols'] = headers.map((h, i) => ({ wch: Math.min(50, Math.max(h.length, ...rows.map((r) => (r[i] || '').length)) + 2) }));
  learners['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) };
  XLSX.utils.book_append_sheet(book, learners, 'Learners');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
