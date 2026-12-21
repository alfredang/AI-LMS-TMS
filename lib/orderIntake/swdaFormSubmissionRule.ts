import { createHash } from 'node:crypto';
import { orderHandledHere, parseFormDate } from './orderIntakeRule';

/**
 * The website's own SWDA forms (user request, 2026-12-21): the SWDA Personal Form and the SWDA Company
 * Form on the storefront (ai-mms /swda-personal-form/ and /swda-company-form/) send what was typed to
 * POST /api/external/swda-form-submission, and the form then runs the Website Registration - Personal or
 * - Company flow, exactly as the form the TMS emails for a website order does.
 *
 * A form is held as one order_intake row, so every later step (class, TPGateway enrolment, the result to
 * Finance and Operations, the class and its trainer, proforma, Enhanced SFEC, invoices) is the order
 * flow's own code. The row is the website order's when the form names one; otherwise it is the form's
 * own row, with source SWDA_FORM_SOURCE and a number made from what identifies the form, so the same
 * form sent twice is the same row. Pure.
 */
export const SWDA_FORM_SOURCE = 'swda-form';

export type SwdaFormKind = 'personal' | 'company';

export interface SwdaFormCourse {
  courseCode: string;
  courseTitle: string;
  startDate: string;
  orderNumber: string;
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The course part of either form: a funded course code, the class start date and an optional order number. */
export function swdaFormCourse(body: any): { ok: true; data: SwdaFormCourse } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const data: SwdaFormCourse = {
    courseCode: clean(body?.courseCode, 40).toUpperCase(),
    courseTitle: clean(body?.courseTitle, 300),
    startDate: parseFormDate(body?.startDate),
    orderNumber: clean(body?.orderNumber, 30),
  };
  if (!orderHandledHere(data.courseCode)) errors.courseCode = 'Choose the course.';
  if (!data.startDate) errors.startDate = 'Enter the course start date.';
  if (data.orderNumber && !/^[A-Za-z0-9-]{3,30}$/.test(data.orderNumber)) {
    errors.orderNumber = 'Enter the order number as in your registration email, or leave it blank.';
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, data };
}

/**
 * The order_item_id of a form's own row: 48 bits of a hash of the form kind, the class and who it is for
 * (a learner's NRIC, or a company's UEN and contact email). Always a positive safe integer.
 */
export function swdaFormItemId(kind: SwdaFormKind, courseCode: string, startDate: string, who: string): number {
  const key = [kind, courseCode.trim().toUpperCase(), startDate.trim(), who.trim().toUpperCase()].join('|');
  return Number.parseInt(createHash('sha256').update(key).digest('hex').slice(0, 12), 16) + 1;
}

/** What staff and the person who sent the form see in place of an order number. */
export function swdaFormReference(itemId: number): string {
  return `FORM-${String(itemId).padStart(6, '0').slice(-6)}`;
}

/** The sponsorships of a website order a form may answer: a Personal Form never answers a company order. */
export function swdaFormOrderSponsorships(kind: SwdaFormKind): string[] {
  return kind === 'company' ? ['company'] : ['self', 'unknown'];
}

/**
 * What the row keeps of a Personal Form (order_intake.source_payload), in the shape of a website order's
 * receipt: when the class is not in the TMS yet, the order flow reads `learner` once the class is there
 * and enrols the learner without asking again (orderDirectEnrol), or emails the TMS's own form.
 */
export function swdaPersonalPayload(course: SwdaFormCourse, d: {
  traineeName: string; nric: string; dateOfBirth: string; nationality: string; email: string; contactNumber: string;
  sponsorshipType: string; usesSfc?: boolean | null;
}): Record<string, unknown> {
  return {
    swdaForm: 'personal', orderNumberGiven: course.orderNumber || null,
    learner: {
      name: d.traineeName, nric: d.nric, dateOfBirth: d.dateOfBirth, nationality: d.nationality, email: d.email,
      phone: d.contactNumber, usesSfc: d.sponsorshipType === 'Individual' && d.usesSfc === true,
    },
  };
}

/** Why a form the TMS did not take goes to staff by email, in words for that email. */
export const SWDA_FORM_FLOW_OFF = 'The order enrolment flow is off in the LMS (Training Provider → Order Enrolment Emails).';
export const SWDA_FORM_NO_DRIVE = 'The supporting documents folder is not set in the LMS (Training Provider → Order Enrolment Emails).';

/** Needs-attention reason of a Company Form whose class the TMS could not find at once. */
export function swdaCompanyHeldReason(company: string, learners: number, why: string): string {
  return `SWDA Company Form from the website (${company}, ${learners} learner${learners === 1 ? '' : 's'}): ${why} `
    + 'The website emailed the form and its documents to the Finance and Operations teams. Enrol the learners from that email, '
    + 'or press Retry once the class is in the LMS: the company is then emailed the company form.';
}
