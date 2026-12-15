/**
 * New storefront order → class → SWDA enrolment (user rule, 2026-12-15).
 *
 * When the storefront (ai-mms) takes an order for a funded course (WSQ, CASL and IBF: a TGS-
 * code), the TMS does the rest without staff typing anything twice:
 *
 *   1. The order's class is found by course + start date. A class that is not in the TMS yet is
 *      imported from TPGateway; a class TPGateway does not have is created there (the same
 *      guarded publish as WSQ Schedule Sync) and imported once it exists. Never a second run
 *      for the same course and dates.
 *   2. Self-sponsored: the registrant joins the class (so it shows on the Admin Calendar) and is
 *      emailed the SWDA enrolment form (NRIC, date of birth, nationality …). When the form comes
 *      back, the learner is enrolled on TPGateway into the class's course run.
 *   3. Company-sponsored: the buyer is emailed the company enrolment form, which replaces the
 *      "WSQ Training Grant Application Form - For Employer-Sponsored" Excel: company details,
 *      any number of learners, and the supporting documents. The documents are filed on Google
 *      Drive under <WSQ Supporting Document>/<date> - <company name>, and the learners wait as
 *      company applications until staff verify the documents; then they are enrolled on
 *      TPGateway by the company application pipeline.
 *   4. Every submitted form is emailed to staff (To and Cc from Training Provider → Order
 *      Enrolment Emails, never code), with the supporting documents attached.
 *   5. Google Calendar follows the Admin Calendar, one way: the class's own event gets the
 *      learner as a guest with no Google notification (oneWayCalendarRule.ts).
 *
 * A non-WSQ (C-code) order is the storefront's own to handle and is skipped here.
 *
 * Pure module (no DB import): the tables are in ./orderIntakeSchema.ts, the service in
 * ./orderIntake.ts, the company form in ./companySubmission.ts.
 */
import { isFundedCourseCode } from '../calendar/oneWayCalendarRule';

export const ORDER_INTAKE_TASK_ID = 'process_storefront_orders';
/** Every 10 minutes, 7 AM to 11 PM SGT: the fallback when the storefront does not call at order time. */
export const ORDER_INTAKE_CRON = '*/10 7-23 * * *';
/** `enrollment.raw_data->>'source'` of a learner put on a class by a storefront order. */
export const STOREFRONT_ORDER_SOURCE = 'storefront-order';

export type Sponsorship = 'self' | 'company' | 'unknown';

/**
 *   received        saved, not looked at yet
 *   class_pending   the class is not in the TMS yet (being imported from, or created on, TPGateway)
 *   form_sent       the SWDA / company form was emailed; waiting for it
 *   form_submitted  the form is in: self = being enrolled; company = documents with staff
 *   enrolled        every learner of the order is enrolled on TPGateway
 *   review          needs a person (last_error says why)
 *   cancelled       the order was cancelled on the storefront
 *   skipped         not a funded course: the storefront handles it
 */
export const ORDER_INTAKE_STATES = [
  'received', 'class_pending', 'form_sent', 'form_submitted', 'enrolled', 'review', 'cancelled', 'skipped',
] as const;
export type OrderIntakeState = typeof ORDER_INTAKE_STATES[number];

/** States the sweep still works on. */
export const OPEN_ORDER_STATES: OrderIntakeState[] = ['received', 'class_pending', 'form_sent', 'form_submitted'];

export function orderHandledHere(courseCode: string | null | undefined): boolean {
  return isFundedCourseCode(courseCode);
}

/**
 * The storefront's Sponsorship option ("Self-Sponsored" / "Employer-Sponsored"). An order with
 * no readable choice is 'unknown': it gets the learner's SWDA form, which asks the question.
 */
export function sponsorshipOf(label: unknown): Sponsorship {
  const text = String(label ?? '').trim().toLowerCase();
  if (!text) return 'unknown';
  if (/(employer|company|corporate)/.test(text)) return 'company';
  if (/(self|individual|personal)/.test(text)) return 'self';
  return 'unknown';
}

/** Which form an order gets. */
export function formKindFor(sponsorship: Sponsorship): 'swda' | 'company' {
  return sponsorship === 'company' ? 'company' : 'swda';
}

// ── Storefront order, as received ─────────────────────────────────────────────────────────

export interface IncomingOrder {
  orderItemId: number;
  orderNumber: string;
  courseCode: string;
  courseTitle: string;
  startDate: string | null; // YYYY-MM-DD
  endDate: string | null;
  dateLabel: string | null;
  externalRunId: string | null;
  cancelled: boolean;
  sponsorship: Sponsorship;
  buyerName: string;
  buyerEmail: string | null;
  buyerPhone: string | null;
  quantity: number;
  company: { name?: string; uen?: string; contactName?: string; contactEmail?: string; contactPhone?: string } | null;
}

const text = (v: unknown, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isoDate = (v: unknown): string | null => {
  const s = text(v, 40);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const isEmail = (v: unknown): boolean => EMAIL_RE.test(String(v ?? '').trim());

/**
 * One storefront registration, from either door: a row of the storefront's registration feed
 * (`MmsCalendarReceipt`) or the body the storefront posts at order time. Returns null when it
 * names no order item or course.
 */
export function normaliseIncomingOrder(raw: any): IncomingOrder | null {
  if (!raw || typeof raw !== 'object') return null;
  const orderItemId = Number(raw.orderItemId ?? raw.order_item_id);
  const courseCode = text(raw.courseCode ?? raw.course_code, 100);
  if (!Number.isSafeInteger(orderItemId) || orderItemId < 1 || !courseCode) return null;
  const facts = raw.facts && typeof raw.facts === 'object' ? raw.facts : {};
  // A transferred booking carries its current class in facts.currentAssignment.
  const current = facts.currentAssignment && typeof facts.currentAssignment === 'object' ? facts.currentAssignment : null;
  const person = raw.person && typeof raw.person === 'object' ? raw.person
    : raw.buyer && typeof raw.buyer === 'object' ? raw.buyer : {};
  const company = raw.company && typeof raw.company === 'object' ? raw.company
    : facts.company && typeof facts.company === 'object' ? facts.company : null;
  const email = text(person.email ?? raw.email, 254).toLowerCase();
  const quantity = Math.max(1, Math.round(Number(facts.quantity ?? raw.quantity) || 1));
  return {
    orderItemId,
    orderNumber: text(raw.registrationNumber ?? raw.orderNumber ?? raw.order_number, 60),
    courseCode,
    courseTitle: text(raw.courseTitle ?? raw.course_title),
    startDate: isoDate(current?.startDate) ?? isoDate(raw.startDate ?? raw.start_date),
    endDate: isoDate(current?.endDate) ?? isoDate(raw.endDate ?? raw.end_date) ?? isoDate(raw.startDate ?? raw.start_date),
    dateLabel: text(facts.courseDateLabel ?? raw.dateLabel, 200) || null,
    externalRunId: text(raw.externalRunId ?? raw.external_run_id ?? raw.courseRunId, 40) || null,
    cancelled: raw.cancelled === true || String(raw.sourceStatus ?? raw.status ?? '').toLowerCase() === 'cancelled',
    sponsorship: sponsorshipOf(raw.sponsorship ?? facts.sponsorship ?? facts.deliveryLabels?.Sponsorship),
    buyerName: text(person.name ?? raw.name, 200),
    buyerEmail: isEmail(email) ? email : null,
    buyerPhone: text(person.phone ?? raw.phone, 40) || null,
    quantity,
    company: company ? {
      name: text(company.name ?? company.company_name, 200) || undefined,
      uen: text(company.uen ?? company.company_reg_no, 20).toUpperCase() || undefined,
      contactName: text(company.contactName ?? company.contact_name, 200) || undefined,
      contactEmail: text(company.contactEmail ?? company.contact_email, 254).toLowerCase() || undefined,
      contactPhone: text(company.contactPhone ?? company.contact_phone, 40) || undefined,
    } : null,
  };
}

// ── Supporting documents on Google Drive ──────────────────────────────────────────────────

export const SUPPORTING_DOCS_FOLDER_NAME = 'WSQ Supporting Document';
export const SUPPORTING_DOC_MAX_FILES = 30;
export const SUPPORTING_DOC_MAX_BYTES = 15 * 1024 * 1024;
/** A staff email carries the documents only while they fit in one message. */
export const STAFF_EMAIL_MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;
const DOC_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'webp', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'zip'];

export function supportingDocAllowed(filename: string): boolean {
  const ext = String(filename || '').toLowerCase().split('.').pop() || '';
  return DOC_EXTENSIONS.includes(ext);
}

/** Folder of one company submission: "<YYYY-MM-DD> - <company name>" (the date it was sent, SGT). */
export function supportingDocFolderName(submittedAt: Date, companyName: string): string {
  const day = submittedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
  const name = String(companyName || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${day} - ${name || 'Company'}`;
}

export function safeFileName(name: string): string {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim();
  return cleaned.slice(-150) || 'document';
}

// ── The company form (replaces the Employer-Sponsored Excel) ──────────────────────────────

export const TRAINEE_IDENTITY_TYPES = ['NRIC', 'FIN', 'Others'] as const;
export const TRAINEE_ID_TYPES = [
  'Singapore Pink Identification Card', 'Singapore Blue Identification Card', 'FIN/Work Permit', 'Foreign Passport', 'Others',
] as const;
export const QUALIFICATIONS = [
  'Primary', 'Lower Secondary', "N' Level or equivalent", "O' Level or equivalent", "A' Level or equivalent",
  'NiTEC / Higher NiTEC', 'Diploma', 'Bachelor Degree', "Master's Degree", 'Doctorate',
] as const;
export const CONTACT_DESIGNATIONS = ['HR', 'Admin', 'Coordinator', 'Supervisor/Manager', 'Director'] as const;
export const COMPANY_FORM_MAX_LEARNERS = 200;

export interface CompanyLearnerInput {
  fullName: string;
  identityType: string;
  idType: string;
  nric: string;
  dateOfBirth: string; // YYYY-MM-DD
  email: string;
  mobile: string;
  qualification: string;
  fundedBefore: 'Yes' | 'No';
}

export interface CompanySubmissionInput {
  companyName: string;
  uen: string;
  contactName: string;
  contactDesignation: string;
  contactPhone: string;
  contactEmail: string;
  consentTerms: boolean;
  declarationTrue: boolean;
  consentMarketing: boolean;
  learners: CompanyLearnerInput[];
}

const NRIC_RE = /^[STFGM]\d{7}[A-Z]$/;
const UEN_RE = /^[0-9A-Z]{9,10}$/;
const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const yes = (v: unknown) => v === true || /^(yes|true|1|on)$/i.test(String(v ?? '').trim());

/** DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD → YYYY-MM-DD; '' when it is not a real date. */
export function parseFormDate(v: unknown): string {
  const s = String(v ?? '').trim();
  let y = '', m = '', d = '';
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (dmy) [, d, m, y] = dmy; else if (ymd) [, y, m, d] = ymd; else return '';
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? '' : iso;
}

/** YYYY-MM-DD → DD-MM-YYYY, the spelling the company application table keeps. */
export function toDmy(iso: string | null | undefined): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

export type CompanyValidation =
  | { ok: true; data: CompanySubmissionInput }
  | { ok: false; errors: Record<string, string> };

/**
 * Clean and check a company form. Error keys are field names; a learner's are
 * `learners.<row>.<field>` (row from 0), so the page can mark the cell.
 */
export function validateCompanySubmission(body: any, today = new Date()): CompanyValidation {
  const errors: Record<string, string> = {};
  const data: CompanySubmissionInput = {
    companyName: text(body?.companyName, 200),
    uen: text(body?.uen, 20).toUpperCase().replace(/\s+/g, ''),
    contactName: text(body?.contactName, 200),
    contactDesignation: text(body?.contactDesignation, 60),
    contactPhone: digits(body?.contactPhone).slice(0, 15),
    contactEmail: text(body?.contactEmail, 254).toLowerCase(),
    consentTerms: yes(body?.consentTerms),
    declarationTrue: yes(body?.declarationTrue),
    consentMarketing: yes(body?.consentMarketing),
    learners: [],
  };
  if (data.companyName.length < 2) errors.companyName = 'Enter the company name';
  if (!UEN_RE.test(data.uen)) errors.uen = 'Enter the company UEN (9 or 10 letters and digits)';
  if (data.contactName.length < 2) errors.contactName = 'Enter the contact person';
  if (!(CONTACT_DESIGNATIONS as readonly string[]).includes(data.contactDesignation)) errors.contactDesignation = 'Choose a designation';
  if (data.contactPhone.length < 8) errors.contactPhone = 'Enter a contact number';
  if (!isEmail(data.contactEmail)) errors.contactEmail = 'Enter a valid email';
  if (!data.consentTerms) errors.consentTerms = 'Consent is needed to apply for the training grant';
  if (!data.declarationTrue) errors.declarationTrue = 'Please confirm the declaration';

  const rows: any[] = Array.isArray(body?.learners) ? body.learners : [];
  if (rows.length === 0) errors.learners = 'Add at least one learner';
  if (rows.length > COMPANY_FORM_MAX_LEARNERS) errors.learners = `At most ${COMPANY_FORM_MAX_LEARNERS} learners in one form`;
  const todayIso = today.toISOString().slice(0, 10);
  const seen = new Set<string>();
  rows.slice(0, COMPANY_FORM_MAX_LEARNERS).forEach((row, i) => {
    const key = (field: string) => `learners.${i}.${field}`;
    const learner: CompanyLearnerInput = {
      fullName: text(row?.fullName, 200),
      identityType: text(row?.identityType, 20),
      idType: text(row?.idType, 60),
      nric: text(row?.nric, 20).toUpperCase().replace(/\s+/g, ''),
      dateOfBirth: parseFormDate(row?.dateOfBirth),
      email: text(row?.email, 254).toLowerCase(),
      mobile: digits(row?.mobile).slice(0, 15),
      qualification: text(row?.qualification, 60),
      fundedBefore: yes(row?.fundedBefore) ? 'Yes' : 'No',
    };
    if (learner.fullName.length < 2) errors[key('fullName')] = 'Enter the full name as on the ID';
    if (!(TRAINEE_IDENTITY_TYPES as readonly string[]).includes(learner.identityType)) errors[key('identityType')] = 'Choose NRIC, FIN or Others';
    if (!(TRAINEE_ID_TYPES as readonly string[]).includes(learner.idType)) errors[key('idType')] = 'Choose the ID type';
    if (learner.identityType === 'Others' ? learner.nric.length < 5 : !NRIC_RE.test(learner.nric)) {
      errors[key('nric')] = 'Enter the full NRIC/FIN, e.g. S1234567A';
    } else if (seen.has(learner.nric)) {
      errors[key('nric')] = 'This NRIC/FIN is on the form twice';
    }
    seen.add(learner.nric);
    if (!learner.dateOfBirth || learner.dateOfBirth >= todayIso || learner.dateOfBirth < '1920-01-01') {
      errors[key('dateOfBirth')] = 'Enter the date of birth (DD-MM-YYYY)';
    }
    if (!isEmail(learner.email)) errors[key('email')] = 'Enter a valid email';
    if (learner.mobile.length < 8) errors[key('mobile')] = 'Enter a mobile number';
    if (!(QUALIFICATIONS as readonly string[]).includes(learner.qualification)) errors[key('qualification')] = 'Choose the highest qualification';
    data.learners.push(learner);
  });
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, data };
}

// ── Emails ────────────────────────────────────────────────────────────────────────────────

export type OrderEmailKey = 'swda_form_request' | 'company_form_request' | 'staff_form_data';

export interface OrderEmailTemplate {
  subject: string;
  body: string;
  /** Comma-separated. The learner and company emails go To the buyer; this is used by the staff email. */
  to: string;
  cc: string;
}

export const ORDER_EMAIL_LABELS: Record<OrderEmailKey, { title: string; sentTo: string; when: string }> = {
  swda_form_request: {
    title: 'SWDA enrolment form (self-sponsored)',
    sentTo: 'The learner who placed the order',
    when: 'When a self-sponsored order for a funded course arrives',
  },
  company_form_request: {
    title: 'Company enrolment form (company-sponsored)',
    sentTo: 'The person who placed the order for the company',
    when: 'When a company-sponsored order for a funded course arrives',
  },
  staff_form_data: {
    title: 'Enrolment form data to staff',
    sentTo: 'The To and Cc addresses below',
    when: 'When a learner or a company submits the form; supporting documents are attached',
  },
};

export const ORDER_EMAIL_VARIABLES: Record<OrderEmailKey, string[]> = {
  swda_form_request: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  company_form_request: ['CONTACT_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  staff_form_data: ['SPONSORSHIP', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_DATA', 'ENROLMENT_RESULT', 'DRIVE_FOLDER_LINK', 'COMPANY_NAME'],
};

/** Shipped wording. Company name, phone and email come from Company Settings through the variables. */
export const DEFAULT_ORDER_EMAIL_TEMPLATES: Record<OrderEmailKey, OrderEmailTemplate> = {
  swda_form_request: {
    subject: 'Action needed: complete your enrolment for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for registering for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>. Your order number is {ORDER_NUMBER}.</p>',
      '<p>This is a SkillsFuture-funded course. To enrol you and apply for your course fee funding, we need a few details as they appear on your NRIC/FIN: full name, NRIC/FIN number, date of birth, nationality and contact number.</p>',
      '<p><a href="{FORM_LINK}" style="display:inline-block;padding:10px 18px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Complete the enrolment form</a></p>',
      '<p>It takes about two minutes. If more than one person is attending under this order, each learner fills in the form once.</p>',
      '<p>If your company is paying for the course, choose <strong>Company sponsored</strong> on the form and give the company details.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  company_form_request: {
    subject: 'Action needed: company and learner details for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {CONTACT_NAME},</p>',
      '<p>Thank you for registering your staff for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>. Your order number is {ORDER_NUMBER}.</p>',
      '<p>For a company-sponsored registration we need the company and learner details to enrol each learner and apply for the training grant:</p>',
      '<ul>',
      '<li>Company name, UEN and an HR contact person</li>',
      '<li>Each learner: full name as on the ID, NRIC/FIN, date of birth, company email, mobile number and highest qualification</li>',
      '<li>Supporting documents showing each learner is a direct employee of the sponsoring company (for example the latest CPF contribution statement or an employment letter)</li>',
      '</ul>',
      '<p><a href="{FORM_LINK}" style="display:inline-block;padding:10px 18px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Open the company enrolment form</a></p>',
      '<p>You can add as many learners as you need and upload several documents. Please send it at least 5 days before the class starts.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  staff_form_data: {
    subject: '[{SPONSORSHIP}] Enrolment form received: {COURSE_TITLE} ({COURSE_DATES}), order {ORDER_NUMBER}',
    body: [
      '<p>Dear team,</p>',
      '<p>An enrolment form was submitted for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), {COURSE_DATES}, course run {COURSE_RUN_ID}. Order number: {ORDER_NUMBER}. Sponsorship: <strong>{SPONSORSHIP}</strong>.</p>',
      '{FORM_DATA}',
      '<p><strong>Enrolment:</strong> {ENROLMENT_RESULT}</p>',
      '<p>Supporting documents: {DRIVE_FOLDER_LINK}</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent automatically by the TMS when a storefront order form is submitted.</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
};

export const escapeHtml = (v: unknown) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Variables whose value is HTML the TMS built itself; every other value is escaped. */
const HTML_VARIABLES = new Set(['FORM_DATA', 'DRIVE_FOLDER_LINK']);

/** Fill {VARIABLES}. An unknown variable is left as typed, so a typo is visible in the preview. */
export function renderOrderEmail(template: Pick<OrderEmailTemplate, 'subject' | 'body'>, vars: Record<string, string>): { subject: string; html: string } {
  const fill = (source: string, html: boolean) => source.replace(/\{([A-Z_]+)\}/g, (whole, name: string) => {
    if (!(name in vars)) return whole;
    const value = vars[name] ?? '';
    return html && !HTML_VARIABLES.has(name) ? escapeHtml(value) : value;
  });
  return {
    subject: fill(template.subject, false).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
    html: fill(template.body, true),
  };
}

/** Comma, semicolon or newline separated addresses → valid ones (lower case, once each) and the rest. */
export function splitAddresses(value: unknown): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const part of String(value ?? '').split(/[,;\n]+/)) {
    const raw = part.trim();
    if (!raw) continue;
    // "Name <a@b.c>" keeps its address.
    const address = (raw.match(/<([^<>]+)>\s*$/)?.[1] ?? raw).trim().toLowerCase();
    if (!isEmail(address)) invalid.push(raw);
    else if (!valid.includes(address)) valid.push(address);
  }
  return { valid, invalid };
}

export function courseDatesLabel(startDate: string | null, endDate: string | null): string {
  const fmt = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (!startDate) return 'date to be confirmed';
  return !endDate || endDate === startDate ? fmt(startDate) : `${fmt(startDate)} to ${fmt(endDate)}`;
}

/** A two-column HTML table of labelled values, for the staff email. Empty values are left out. */
export function htmlFactTable(rows: Array<[string, unknown]>): string {
  const cell = 'border:1px solid #d1d5db;padding:6px 10px;text-align:left;vertical-align:top;font-size:13px;';
  const body = rows.filter(([, v]) => String(v ?? '').trim() !== '')
    .map(([k, v]) => `<tr><th style="${cell}background:#f3f4f6;white-space:nowrap;">${escapeHtml(k)}</th><td style="${cell}">${escapeHtml(v)}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;margin:8px 0;">${body}</table>`;
}

/** A many-row HTML table (the learners of a company form). */
export function htmlRowTable(headers: string[], rows: unknown[][]): string {
  const cell = 'border:1px solid #d1d5db;padding:6px 8px;text-align:left;font-size:12px;';
  const head = headers.map((h) => `<th style="${cell}background:#f3f4f6;">${escapeHtml(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((v) => `<td style="${cell}">${escapeHtml(v)}</td>`).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse;margin:8px 0;"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}
