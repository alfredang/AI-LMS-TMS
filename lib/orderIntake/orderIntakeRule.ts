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
 *      Drive under <WSQ Supporting Document>/<Course Run ID>_<company name>, and the learners wait as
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
import {
  cleanSgPhone, companyNameValid, emailValid, learnerDobValid, nricFinValid, nricFitsIdentityType, nricFitsNationality, personNameValid,
  sgMobileValid, sgPhoneValid, uenValid,
} from '../forms/swdaFieldRules';
import { NATIONALITY_OPTIONS } from '../learner/nationality';
import { SFC_MAX_CLAIM, validateEnrolmentDetails, type EnrolmentDetailsInput } from '../learner/enrolmentDetailRules';
import { validateIbfPersonal, type IbfPersonalInfo } from '../forms/ibfFormRule';
import { isFundedCourseCode } from '../calendar/oneWayCalendarRule';
import { orderEscalationLabel } from './orderEscalationRule';
import { formRoute } from '../forms/ibfFormRule';
import { parsePlansSfec } from '../finance/sfecApplyGuideRule';

/**
 * No scheduled job (user rule, 2026-12-17: "instead of scheduling to check, auto trigger from
 * the ai-mms"). The storefront (ai-mms) posts each order to POST /api/external/mms-order with all
 * its details the moment it is placed or cancelled; that call also reads the registration feed,
 * so an order an earlier call missed comes in with the next one. The retired job id stays here
 * so a test can keep it out of the Scheduler.
 */
export const RETIRED_ORDER_INTAKE_TASK_ID = 'process_storefront_orders';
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

/** Why an order waits when its course's SSG funding period ends before the class (shown to staff only). */
export function waitingForRenewalReason(courseCode: string, startDate: string, ended: string, renewal: string | null): string {
  return `Waiting for the SSG renewal of ${courseCode}: its funding period ended on ${ended}, so TPGateway has no class for ${startDate}. `
    + `Renewal status: ${renewal?.trim() || 'not set'}. The order moves on when the class is there.`;
}

/**
 * What a learner or company reads while the class of their order is not ready. The wait can be days
 * (a course whose SSG renewal is processing has no class yet), so it promises the form email, which
 * the order flow sends as soon as the class is found.
 */
export const CLASS_PENDING_TEXT = 'We have received your registration and are getting your class ready. '
  + 'You do not need to do anything now: we will email you this form as soon as the class is ready.';

/**
 * A company order's form opens before its class is in the TMS (user request, 2027-01-02): it is kept and
 * run when the class is there (heldCompanyForm.ts). Needs the course, and a class date not yet past.
 * The Personal Form still waits: its address and its proforma need the class.
 */
export function companyFormOpensBeforeClass(o: {
  sponsorship: string; formKind: string | null; hasClass: boolean; courseKnown: boolean; startDate: string | null; today: string;
}): boolean {
  const company = o.formKind ? o.formKind === 'company' : o.sponsorship === 'company';
  return company && !o.hasClass && o.courseKnown && (!o.startDate || o.startDate.slice(0, 10) >= o.today);
}

/** What the company reads on the form, and after sending it, while its class is not ready. */
export const COMPANY_FORM_CLASS_PENDING_TEXT = 'We are still getting this class ready. You can send the form and the documents now: '
  + 'we keep them and enrol your learners when the class is ready. You do not need to send them again.';

/**
 * The held forms of one order, oldest first. A learner on a later form of the same company is left out of
 * the earlier ones: the later form is the correction, and both would otherwise enrol the learner at once.
 */
export function heldFormsToRun<T extends { uen: string; learners: Array<{ nric: string }> }>(forms: Array<{ id: string; data: T }>): Array<{ id: string; data: T }> {
  const key = (uen: string, nric: string) => `${uen.trim().toUpperCase()}|${nric.trim().toUpperCase()}`;
  return forms.map((f, i) => {
    const later = new Set(forms.slice(i + 1).flatMap((x) => x.data.learners.map((l) => key(x.data.uen, l.nric))));
    return { id: f.id, data: { ...f.data, learners: f.data.learners.filter((l) => !later.has(key(f.data.uen, l.nric))) } };
  });
}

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
  /**
   * Will the company use its $10K Enhanced SFEC (user rules 2026-12-19 and 2026-12-20): true when the buyer
   * chose Enhanced SFEC as the payment option at checkout (paymentMethod 'sfec'; a mixed cart's checkbox,
   * ai-mms facts.enhancedSfec, still counts), false when not, null when the storefront did not say.
   */
  enhancedSfec: boolean | null;
  /** The Funding Options choice at checkout (ai-mms facts.fundingOption): WSQ/CASL or IBF-STS; null when not given. */
  fundingOption: FundingOption | null;
  /**
   * The payment option at checkout (ai-mms facts.paymentMethod, "Payment Options for the Nett Fee after Subsidy"):
   * the storefront's code (sfec, purchaseorder, invoicing, bankpayment, cash, hitpay …); null when not given.
   */
  paymentMethod: string | null;
}

/**
 * The SG storefront's checkout step 3 (ai-mms MMD_FundedPayment, user requests 2026-12-19 and 2026-12-20): a
 * funded (TGS-) cart picks a Funding Option (WSQ/CASL or IBF-STS Funding) and, apart from it, a payment option
 * for the nett fee after subsidy. Enhanced SFEC is one of the payment options (company-sponsored carts), no
 * longer a checkbox. The codes are the storefront's payment method codes.
 */
export type FundingOption = 'wsq' | 'ibf';
export const FUNDING_OPTION_LABEL: Record<FundingOption, string> = { wsq: 'WSQ/CASL Funding', ibf: 'IBF-STS Funding' };
export const STOREFRONT_PAYMENT_LABEL: Record<string, string> = {
  sfec: 'Enhanced SFEC',
  purchaseorder: 'e-Invoice',
  invoicing: 'Company Invoicing',
  bankpayment: 'Bank Transfer',
  cash: 'PayNow',
  hitpay: 'CC, Grab Pay, PayNow (via HitPay)',
  // A mixed cart still pays with its funding option itself.
  cheque: 'WSQ/CASL Funding',
  citrep: 'IBF-STS Funding',
  free: 'Free',
};
/** The payment code of the Enhanced SFEC payment option. */
export const SFEC_PAYMENT_METHOD = 'sfec';

/** The storefront's Funding Option: its payment code (cheque = WSQ/CASL, citrep = IBF-STS) or key; null otherwise. */
export function fundingOptionOf(v: unknown): FundingOption | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'cheque' || s === 'wsq') return 'wsq';
  if (s === 'citrep' || s === 'ibf') return 'ibf';
  return null;
}

/** The storefront's payment method code, lower case; null when missing or not a code. */
export function paymentMethodOf(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase();
  return /^[a-z0-9_]{1,40}$/.test(s) ? s : null;
}

/** The payment option's name as the checkout shows it; the code itself when it is not known here. */
export function paymentMethodLabel(code: string | null | undefined): string {
  const c = paymentMethodOf(code);
  return c ? STOREFRONT_PAYMENT_LABEL[c] || c : '';
}

/**
 * Enhanced SFEC from the order: the payment option Enhanced SFEC says yes; otherwise the storefront's
 * enhancedSfec flag (a mixed cart's checkbox; false when the buyer chose another payment option).
 */
export function orderEnhancedSfec(paymentMethod: string | null, flag: unknown): boolean | null {
  if (paymentMethod === SFEC_PAYMENT_METHOD) return true;
  return enhancedSfecOf(flag);
}

/** The order's checkout choices as staff email / Excel rows (empty values are dropped by the summary). */
export function checkoutChoiceRows(o: { funding_option?: string | null; payment_method?: string | null }): Array<[string, string]> {
  const funding = fundingOptionOf(o.funding_option);
  return [
    ['Funding option (checkout)', funding ? FUNDING_OPTION_LABEL[funding] : ''],
    ['Payment option (checkout)', paymentMethodLabel(o.payment_method)],
  ];
}

/** How the order's Enhanced SFEC reads in a staff email. */
export function enhancedSfecChoiceLabel(o: { enhanced_sfec: boolean | null; payment_method?: string | null }): string {
  if (o.payment_method === SFEC_PAYMENT_METHOD) return 'Chosen as the payment option at checkout';
  if (o.enhanced_sfec === true) return 'Chosen at checkout';
  if (o.enhanced_sfec === false) return 'Not chosen at checkout';
  return 'Not given';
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
  const paymentMethod = paymentMethodOf(facts.paymentMethod ?? raw.paymentMethod);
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
    enhancedSfec: orderEnhancedSfec(paymentMethod, facts.enhancedSfec ?? raw.enhancedSfec),
    // A mixed cart pays with the funding itself (paymentMethod cheque / citrep) and sends no fundingOption.
    fundingOption: fundingOptionOf(facts.fundingOption ?? raw.fundingOption) ?? fundingOptionOf(paymentMethod),
    paymentMethod,
  };
}

/** The storefront's Enhanced SFEC flag: true, false, or null when it is not given. */
export function enhancedSfecOf(v: unknown): boolean | null {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  const s = String(v ?? '').trim().toLowerCase();
  if (['true', 'yes', '1', 'y'].includes(s)) return true;
  if (['false', 'no', '0', 'n'].includes(s)) return false;
  return null;
}

/** A person's name as a key: its words in capitals, sorted ("Soon Heng Goh" = "GOH SOON HENG"). */
const nameKeySql = (expr: string) =>
  `array_to_string(ARRAY(SELECT w FROM unnest(regexp_split_to_array(upper(regexp_replace(COALESCE(${expr}, ''), '[^A-Za-z ]', ' ', 'g')), '\\s+')) w WHERE w <> '' ORDER BY w), ' ')`;

/**
 * A backfilled order (`historical_calendar_only`, the one-time Admin Calendar backfill of storefront
 * bookings placed before the order flow) whose learner is already enrolled for its class: on TPGateway
 * (an SSG enrolment on the run, matched by the buyer's email or name), through a Direct Application, an
 * enrolled SWDA form or a company application. SQL over `oi` (order_intake) and `cr` (its course_run).
 * Every other upcoming backfilled order joins the normal flow (promoteHistoricalOrdersSql): the learner
 * is enrolled from the order's own details or, without them, gets the SWDA / company form, and the
 * invoices follow (user rule, 2026-12-23: "make sure always enrol learners in the future"; Goh Soon Heng,
 * order 100042755, run 1361800, was on the class with no TPGateway enrolment and no invoice).
 */
export const historicalOrderLearnerEnrolledSql = `(
  EXISTS (SELECT 1 FROM ssg_enrolment_record s
           WHERE s.course_run_id = cr.course_run_id::text AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Withdrawn')
             AND (lower(s.learner_email) = lower(oi.buyer_email)
               OR (${nameKeySql('oi.buyer_name')} <> '' AND ${nameKeySql('s.learner_name')} = ${nameKeySql('oi.buyer_name')})
               -- A company order: a learner of that company (the enrolment's employer UEN or contact email).
               OR (NULLIF(oi.company->>'uen', '') IS NOT NULL
                   AND upper(s.raw_data #>> '{enrolment,trainee,employer,uen}') = upper(oi.company->>'uen'))
               OR lower(s.raw_data #>> '{enrolment,trainee,employer,contact,email,full}') = lower(oi.buyer_email)))
  OR EXISTS (SELECT 1 FROM da_application d
           WHERE d.course_run_id::text = cr.course_run_id::text AND lower(d.trainee_email) = lower(oi.buyer_email))
  OR EXISTS (SELECT 1 FROM enrolment_detail_request r
           WHERE r.course_run_uuid = oi.course_run_uuid AND r.status = 'enrolled' AND lower(r.email) = lower(oi.buyer_email))
  OR EXISTS (SELECT 1 FROM company_application ca
           WHERE ca.course_run_id = cr.course_run_id::text
             AND (lower(ca.employer_contact_email) = lower(oi.buyer_email) OR lower(ca.trainee_email) = lower(oi.buyer_email)
               OR (NULLIF(oi.company->>'uen', '') IS NOT NULL AND upper(ca.employer_uen) = upper(oi.company->>'uen'))))
)`;

/**
 * The backfilled orders that still owe an enrolment: class not started (SGT date $1), not cancelled,
 * not enrolled, learner not found enrolled (historicalOrderLearnerEnrolledSql) and not taken off the
 * class by staff (Admin Removed: Cancel on Upcoming Enrolment, a withdrawal); `$2` (uuid[] or NULL)
 * narrows it to some orders. Selects `oi.id`.
 */
export const historicalOrdersOwedEnrolmentSql = `SELECT oi.id FROM order_intake oi
  LEFT JOIN course_run cr ON cr.id = oi.course_run_uuid
  WHERE oi.historical_calendar_only AND oi.cancelled_at IS NULL
    AND oi.state NOT IN ('cancelled', 'skipped', 'enrolled')
    AND oi.start_date >= $1::date
    AND ($2::uuid[] IS NULL OR oi.id = ANY($2::uuid[]))
    AND NOT ${historicalOrderLearnerEnrolledSql}
    AND NOT EXISTS (SELECT 1 FROM enrollment re LEFT JOIN app_user ru ON ru.id = re.user_id
                     WHERE re.course_run_id = oi.course_run_uuid AND lower(re.enrolment_status::text) = 'admin removed'
                       AND lower(oi.buyer_email) IN (lower(re.email), lower(ru.email)))`;

/**
 * When the order's class is settled in the TMS: the learner on the class (so it shows on the Admin
 * Calendar), its Google Calendar event and the trainer invitation. Two things come first (user rules,
 * 2026-12-17: "The class in TMS should be settled after the enrollment in case there is problem on the
 * enrollment"; "add the learner to a class in TMS admin calendar only after the learner has enrolled to
 * the TPG and the enrolment data is sent to the Finance and Operation teams"): a learner of the order
 * is enrolled on TPGateway, and that enrolment result has been emailed to the Finance and Operations
 * teams. The course run itself is found or created first, because TPGateway enrols on a course run.
 * A historical calendar-only order has no enrolment step.
 */
export function settleClassNow(order: { calendarOnly: boolean; enrolledLearners: number; resultReported: boolean }): boolean {
  return order.calendarOnly || (order.enrolledLearners > 0 && order.resultReported);
}

/**
 * A company order's class comes right after its enrolment (user rule, 2026-12-19, replacing the same-day
 * "class waits for the invoice" rule): the learners are enrolled on TPGateway, the enrolment result goes
 * to Finance and Operations, the learners join the class and the trainer subflow runs, THEN the Enhanced
 * SFEC check and the invoice. Nothing about the SFEC claim or the invoice holds the class
 * (settleClassNow is the only gate). COMPANY_ORDER_STEPS is that order, for the chart and the tests.
 */
export const COMPANY_ORDER_STEPS = ['enrolment', 'result_to_staff', 'class', 'trainer', 'sfec_check', 'invoice', 'invoice_email'] as const;

/** Whole days from `today` to `startDate` (both YYYY-MM-DD); null when either is missing. */
export function daysBetween(today: string, startDate: string | null | undefined): number | null {
  const a = /^\d{4}-\d{2}-\d{2}/.exec(String(today || ''));
  const b = /^\d{4}-\d{2}-\d{2}/.exec(String(startDate || ''));
  if (!a || !b) return null;
  return Math.round((Date.parse(`${b[0]}T00:00:00Z`) - Date.parse(`${a[0]}T00:00:00Z`)) / 86_400_000);
}

/** The Needs attention reason of an order whose learners are enrolled but whose result email did not go. */
export const RESULT_NOT_REPORTED_REASON = 'The learner is enrolled on TPGateway, but the enrolment result could not be emailed to the Finance and Operations teams, so the learner is not on the class yet. Check Company Setting → Teams and the Enrolment Result template, then Retry.';

/**
 * A company invoice group QuickBooks could not make (generateInvoicesForApplications' errors) puts the
 * website order of its learners at Needs attention, escalation E5 "Invoices made?" (user request,
 * 2026-12-17: the system works as the Company Subflow chart draws it). A group held back only because
 * a learner is not SSG-enrolled yet is waiting, not failing. The reason starts "QuickBooks invoice",
 * which orderEscalationKind maps to E5.
 */
export function companyInvoiceReviewReason(err: { error?: string | null; employerOrgName?: string | null; isNotEnrolled?: boolean }): string | null {
  const error = String(err.error || '').trim();
  if (err.isNotEnrolled || !error) return null;
  return `QuickBooks invoice for ${String(err.employerOrgName || '').trim() || 'the company'} not made: ${error}`.slice(0, 500);
}

// ── Supporting documents on Google Drive ──────────────────────────────────────────────────

export const SUPPORTING_DOCS_FOLDER_NAME = 'WSQ Supporting Document';
/** An IBF class's documents go to their own folder beside it (user request, 2026-12-17). */
export const IBF_SUPPORTING_DOCS_FOLDER_NAME = 'IBF Supporting Document';
export function supportingDocsFolderNameFor(ibf: boolean): string {
  return ibf ? IBF_SUPPORTING_DOCS_FOLDER_NAME : SUPPORTING_DOCS_FOLDER_NAME;
}
export const SUPPORTING_DOC_MAX_FILES = 30;
export const SUPPORTING_DOC_MAX_BYTES = 15 * 1024 * 1024;
/** One staff email carries at most this much; what does not fit goes in follow-up emails. */
export const STAFF_EMAIL_MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

/**
 * Every supporting document is attached to the staff email (user rule, 2027-01-02: "Attach all the
 * supporting document in the SWDA email to staff"). Documents too large for one message are spread over
 * several, in their order; `reserved` is what the first email carries besides them (the Excel file). The
 * first group belongs to the form's own email and may be empty. No document is ever left out.
 */
export function staffEmailAttachmentGroups<T extends { content: { length: number } }>(
  files: T[], reserved = 0, limit = STAFF_EMAIL_MAX_ATTACHMENT_BYTES,
): T[][] {
  const groups: T[][] = [[]];
  let used = reserved;
  for (const file of files) {
    if (used + file.content.length > limit && (groups.length === 1 || groups[groups.length - 1].length)) { groups.push([]); used = 0; }
    groups[groups.length - 1].push(file);
    used += file.content.length;
  }
  return groups;
}
/** PDF, DOCX, XLSX and images only (user rule, 2027-01-02), the same list as the website's form (ai-mms MMD_SwdaForm Helper_Data). */
const DOC_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif'];
export const SUPPORTING_DOC_FORMATS = 'PDF, DOCX, XLSX or images (JPG, PNG, HEIC)';
export const SUPPORTING_DOC_ACCEPT = '.pdf,.docx,.xlsx,image/*,.heic,.heif';

export function supportingDocAllowed(filename: string): boolean {
  const ext = String(filename || '').toLowerCase().split('.').pop() || '';
  return DOC_EXTENSIONS.includes(ext);
}

/**
 * Some companies' networks block every file upload ("Uploads Disabled ... corporate policy", a hospital
 * group, 30 Dec 2026), so a company may tick that it will send the documents after the form: into its own
 * Google Drive folder (companyDocsFolder.ts) or by email. The form is then taken without a file, and its learners wait for staff: nobody is enrolled before the documents are
 * checked (documentsCoverEveryLearner needs at least one document). Null when the form may be sent.
 */
export function companyDocumentsError(documents: number, documentsByEmail: unknown): string | null {
  return documents > 0 || yes(documentsByEmail) ? null : 'Upload at least one supporting document, or tick that you will send the documents after this form';
}

/**
 * A company's folder for one class: "<Course Run ID>_<Company Name>" (user rule, 2027-01-02); the course
 * code stands in while the class has no course run ID.
 */
export function supportingDocFolderName(courseRunId: string | null | undefined, companyName: string, courseCode?: string | null): string {
  const clean = (v: unknown) => String(v ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${clean(courseRunId) || clean(courseCode) || 'Class'}_${clean(companyName) || 'Company'}`;
}

/**
 * The page a staff member opens from the submitted-form email to download every supporting
 * document of one company form as a single ZIP (user rule, 2026-12-16). The page needs a staff
 * sign-in: the documents are personal (CPF statements, payslips), so the link is never the key.
 */
export function supportingDocsDownloadPath(submissionId: string): string {
  return `/supporting-documents/${encodeURIComponent(submissionId)}`;
}

/** The {DOWNLOAD_ALL_LINK} of the submitted-form email. */
export function downloadAllLinkHtml(url?: string | null): string {
  return url
    ? `<a href="${escapeHtml(url)}">Review the completed form and download all supporting documents (ZIP)</a> (TMS sign-in needed)`
    : 'no documents uploaded';
}

/**
 * A template saved before {DOWNLOAD_ALL_LINK} existed still gets the link: the line is added
 * after the email body, so staff always receive it.
 */
export function staffEmailWithDownloadLink(templateBody: string, html: string, url?: string | null): string {
  if (!url || templateBody.includes('{DOWNLOAD_ALL_LINK}')) return html;
  return `${html}\n<p>Download all supporting documents: ${downloadAllLinkHtml(url)}</p>`;
}

/**
 * Who may open the review page of a submitted company form (user rule, 2026-12-16).
 * View and download: staff roles, and every member of the Finance or Operations team whatever
 * their role, so the two teams can always review the form and its documents.
 * Enrol all learners: Admin, Training Provider or Developer only (the roles that verify documents).
 */
export const REVIEW_VIEW_ROLES = ['admin', 'trainingProvider', 'finance', 'developer'];
export const REVIEW_ENROL_ROLES = ['admin', 'trainingProvider', 'developer'];
export function submissionReviewAccess(roles: Iterable<string>, isTeamMember: boolean, isService = false): { view: boolean; enrol: boolean } {
  const held = new Set(roles);
  const enrol = isService || REVIEW_ENROL_ROLES.some((r) => held.has(r));
  return { view: enrol || isTeamMember || REVIEW_VIEW_ROLES.some((r) => held.has(r)), enrol };
}

export interface ReviewLearner {
  id: string; fullName: string; nric: string; dateOfBirth: string; email: string; mobile: string; qualification: string;
  documentStatus: string | null; autoEnrolStatus: string | null; autoEnrolError: string | null; enrolmentId: string | null; cancelled: boolean;
}
export type LearnerEnrolState = 'waiting' | 'in_progress' | 'enrolled' | 'failed' | 'cancelled';

/** Where one learner of a company form stands. Only a waiting learner is started by Enrol all. */
export function learnerEnrolState(l: Pick<ReviewLearner, 'autoEnrolStatus' | 'enrolmentId' | 'cancelled'>): LearnerEnrolState {
  if (l.cancelled) return 'cancelled';
  if (l.enrolmentId) return 'enrolled';
  if (l.autoEnrolStatus === 'awaiting_verification') return 'waiting';
  if (l.autoEnrolStatus === 'failed') return 'failed';
  return 'in_progress';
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

/**
 * The supporting document for the grant application (user rule, 2026-12-21). The company ticks which
 * of these it is uploading (at least one; the list is "not limited to", so Other is a choice) and
 * confirms the three facts SSG must be able to read after the sensitive information is masked.
 */
export const SUPPORTING_DOC_TYPES = [
  { key: 'cpf90', label: 'Latest company CPF90 report' },
  { key: 'cpf_contribution', label: 'Trainee\'s latest CPF contribution report' },
  { key: 'payslip', label: 'Trainee\'s payslip' },
  { key: 'employment_letter', label: 'Letter of employment indicating the trainee\'s employer UEN, company / organisation name, employment start date, current job role, and department' },
  { key: 'other', label: 'Another document that shows the trainee is employed by the company' },
] as const;
export const SUPPORTING_DOC_MUST_SHOW = [
  'Company / organisation name',
  'Trainee\'s name (as per NRIC)',
  'The last 4 characters of the trainee\'s NRIC',
] as const;
/** The ticked document kinds as words, for the staff email and the Excel. */
export function supportingDocTypeLabels(keys: readonly string[] | null | undefined): string {
  const short: Record<string, string> = { cpf90: 'Company CPF90 report', cpf_contribution: 'CPF contribution report', payslip: 'Payslip', employment_letter: 'Letter of employment', other: 'Other document' };
  return (keys || []).map((k) => short[k]).filter(Boolean).join(', ') || 'Not stated';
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
  /** The supporting documents show every learner is employed by the company (user rule, 2026-12-17). */
  declarationDocuments: boolean;
  /** Which supporting documents the company says it is uploading (SUPPORTING_DOC_TYPES keys). */
  documentTypes: string[];
  /** Company name, trainee's name and the last 4 NRIC characters are clearly visible on the documents. */
  declarationVisible: boolean;
  /** The company's network blocks uploads: it emails the documents instead (companyDocumentsError). */
  documentsByEmail: boolean;
  consentMarketing: boolean;
  /** "Will the company use the Enhanced SFEC for this course?" (lib/finance/sfecApplyGuideRule.ts); null = not answered. */
  plansSfec: boolean | null;
  learners: CompanyLearnerInput[];
}

const NRIC_RE = /^[STFGM]\d{7}[A-Z]$/;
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
    contactPhone: cleanSgPhone(body?.contactPhone).slice(0, 15),
    contactEmail: text(body?.contactEmail, 254).toLowerCase(),
    consentTerms: yes(body?.consentTerms),
    declarationTrue: yes(body?.declarationTrue),
    declarationDocuments: yes(body?.declarationDocuments),
    documentTypes: SUPPORTING_DOC_TYPES.map((t) => t.key as string)
      .filter((k) => (Array.isArray(body?.documentTypes) ? body.documentTypes : []).includes(k)),
    declarationVisible: yes(body?.declarationVisible),
    documentsByEmail: yes(body?.documentsByEmail),
    consentMarketing: yes(body?.consentMarketing),
    // A switch, Off by default (user rule, 2026-12-19): not answered = No.
    plansSfec: parsePlansSfec(body?.plansSfec) ?? false,
    learners: [],
  };
  if (!companyNameValid(data.companyName)) errors.companyName = 'Enter the company name';
  if (!uenValid(data.uen)) errors.uen = 'Enter the company UEN as registered with ACRA, e.g. 201200696W';
  if (!personNameValid(data.contactName)) errors.contactName = 'Enter the contact person (letters only)';
  if (!(CONTACT_DESIGNATIONS as readonly string[]).includes(data.contactDesignation)) errors.contactDesignation = 'Choose a designation';
  if (!sgPhoneValid(data.contactPhone)) errors.contactPhone = 'Enter an 8-digit Singapore number';
  if (!emailValid(data.contactEmail)) errors.contactEmail = 'Enter a valid email';
  if (!data.consentTerms) errors.consentTerms = 'Consent is needed to apply for the training grant';
  if (!data.declarationTrue) errors.declarationTrue = 'Please confirm the declaration';
  if (!data.declarationDocuments) errors.declarationDocuments = 'Please confirm the supporting documents cover every learner';
  if (!data.documentTypes.length) errors.documentTypes = 'Tick the supporting document(s) you are sending';
  if (!data.declarationVisible) errors.declarationVisible = 'Please confirm the company name, the trainee\'s name and the last 4 characters of the NRIC are clearly visible';

  const rows: any[] = Array.isArray(body?.learners) ? body.learners : [];
  if (rows.length === 0) errors.learners = 'Add at least one learner';
  if (rows.length > COMPANY_FORM_MAX_LEARNERS) errors.learners = `At most ${COMPANY_FORM_MAX_LEARNERS} learners in one form`;
  const todayIso = today.toISOString().slice(0, 10);
  const seen = new Set<string>();
  const seenEmail = new Set<string>();
  rows.slice(0, COMPANY_FORM_MAX_LEARNERS).forEach((row, i) => {
    const key = (field: string) => `learners.${i}.${field}`;
    const learner: CompanyLearnerInput = {
      fullName: text(row?.fullName, 200),
      identityType: text(row?.identityType, 20),
      idType: text(row?.idType, 60),
      nric: text(row?.nric, 20).toUpperCase().replace(/\s+/g, ''),
      dateOfBirth: parseFormDate(row?.dateOfBirth),
      email: text(row?.email, 254).toLowerCase(),
      mobile: cleanSgPhone(row?.mobile).slice(0, 15),
      qualification: text(row?.qualification, 60),
      fundedBefore: yes(row?.fundedBefore) ? 'Yes' : 'No',
    };
    if (!personNameValid(learner.fullName)) errors[key('fullName')] = 'Enter the full name as on the ID (letters only)';
    if (!(TRAINEE_IDENTITY_TYPES as readonly string[]).includes(learner.identityType)) errors[key('identityType')] = 'Choose NRIC, FIN or Others';
    if (!(TRAINEE_ID_TYPES as readonly string[]).includes(learner.idType)) errors[key('idType')] = 'Choose the ID type';
    if (learner.identityType === 'Others' ? !/^[A-Z0-9]{5,20}$/.test(learner.nric) : !NRIC_RE.test(learner.nric)) {
      errors[key('nric')] = 'Enter the full NRIC/FIN, e.g. S1234567D';
    } else if (learner.identityType !== 'Others' && !nricFinValid(learner.nric)) {
      errors[key('nric')] = 'This NRIC/FIN is not valid: check the letters and digits';
    } else if (!nricFitsIdentityType(learner.nric, learner.identityType)) {
      errors[key('nric')] = learner.identityType === 'FIN' ? 'A FIN starts with F, G or M' : 'An NRIC starts with S or T';
    } else if (seen.has(learner.nric)) {
      errors[key('nric')] = 'This NRIC/FIN is on the form twice';
    }
    seen.add(learner.nric);
    if (!learner.dateOfBirth || learner.dateOfBirth >= todayIso || !learnerDobValid(learner.dateOfBirth, today)) {
      errors[key('dateOfBirth')] = 'Enter the date of birth (DD-MM-YYYY)';
    }
    if (!emailValid(learner.email)) errors[key('email')] = 'Enter a valid email';
    else if (seenEmail.has(learner.email)) errors[key('email')] = 'Each learner needs their own email';
    seenEmail.add(learner.email);
    if (!sgMobileValid(learner.mobile)) errors[key('mobile')] = 'Enter an 8-digit Singapore mobile number starting with 8 or 9';
    if (!(QUALIFICATIONS as readonly string[]).includes(learner.qualification)) errors[key('qualification')] = 'Choose the highest qualification';
    data.learners.push(learner);
  });
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, data };
}

// ── Emails ────────────────────────────────────────────────────────────────────────────────

export type OrderEmailKey = 'swda_form_request' | 'company_form_request' | 'ibf_form_request' | 'ibf_company_form_request' | 'staff_form_data' | 'order_enrolment_result' | 'order_review_alert'
  | 'da_swda_form_request' | 'da_escalation_alert' | 'da_flow_stopped' | 'da_cancellation_finance'
  | 'da_invoice_learner' | 'da_invoice_finance' | 'workflow_stopped'
  | 'ca_sfec_invoice_company' | 'ca_sfec_invoice_finance' | 'order_invoice_learner' | 'order_invoice_finance'
  | 'da_enrolment_result' | 'ca_sfec_apply_guide' | 'ca_sfec_claim_staff' | 'attendance_tally_followup' | 'asr_signature_reminder' | 'order_sfc_proforma'
  | 'withdrawal_sfc_cancelled' | 'enrolment_cancelled_finance' | 'payment_receipt_learner' | 'certificate_request_review' | 'learner_cancellation' | 'learner_withdrawal' | 'calendar_update_failed' | 'company_docs_folder';

/** Which flow an email belongs to: the website order flow, the Direct Application flow, or every SOP workflow. */
export const ORDER_EMAIL_GROUP: Record<OrderEmailKey, 'order' | 'da' | 'all'> = {
  swda_form_request: 'order', company_form_request: 'order', ibf_form_request: 'order', ibf_company_form_request: 'order', staff_form_data: 'order', order_enrolment_result: 'order', order_review_alert: 'order', company_docs_folder: 'order',
  da_swda_form_request: 'da', da_escalation_alert: 'da', da_flow_stopped: 'da', da_cancellation_finance: 'da',
  da_invoice_learner: 'da', da_invoice_finance: 'da', workflow_stopped: 'all',
  ca_sfec_invoice_company: 'order', ca_sfec_invoice_finance: 'order',
  order_invoice_learner: 'order', order_invoice_finance: 'order', order_sfc_proforma: 'order',
  da_enrolment_result: 'da', ca_sfec_apply_guide: 'order', ca_sfec_claim_staff: 'order',
  attendance_tally_followup: 'all',
  asr_signature_reminder: 'all',
  withdrawal_sfc_cancelled: 'order',
  enrolment_cancelled_finance: 'all',
  payment_receipt_learner: 'all',
  certificate_request_review: 'all',
  learner_cancellation: 'all',
  learner_withdrawal: 'all',
  calendar_update_failed: 'all',
};

/** Emails that go to staff: their To list is the template's (the others go To the learner or buyer). */
export const ORDER_EMAIL_STAFF_KEYS: OrderEmailKey[] = ['staff_form_data', 'order_enrolment_result', 'order_review_alert', 'da_escalation_alert', 'da_flow_stopped', 'da_cancellation_finance', 'da_invoice_finance', 'workflow_stopped', 'ca_sfec_invoice_finance', 'order_invoice_finance', 'da_enrolment_result', 'ca_sfec_claim_staff', 'enrolment_cancelled_finance', 'certificate_request_review', 'calendar_update_failed'];

/** The variable a template cannot do without. */
export const ORDER_EMAIL_REQUIRED_VARIABLE: Partial<Record<OrderEmailKey, { name: string; why: string }>> = {
  swda_form_request: { name: 'FORM_LINK', why: 'or the recipient has no way to open the form' },
  company_form_request: { name: 'FORM_LINK', why: 'or the recipient has no way to open the form' },
  ibf_form_request: { name: 'FORM_LINK', why: 'or the recipient has no way to open the form' },
  ibf_company_form_request: { name: 'FORM_LINK', why: 'or the recipient has no way to open the form' },
  da_swda_form_request: { name: 'FORM_LINK', why: 'or the recipient has no way to open the form' },
  company_docs_folder: { name: 'FOLDER_LINK', why: 'or the company has no way to open its folder' },
  order_enrolment_result: { name: 'ITEMS', why: 'or the email does not list the learners and their enrolment' },
  order_review_alert: { name: 'ITEMS', why: 'or the email does not list the orders that stopped' },
  da_escalation_alert: { name: 'ITEMS', why: 'or the email does not list what needs an admin' },
  da_flow_stopped: { name: 'REASON', why: 'or the email does not say why the flow stopped' },
  da_cancellation_finance: { name: 'ITEMS', why: 'or the email does not list the invoices' },
  enrolment_cancelled_finance: { name: 'ITEMS', why: 'or the email does not list what was cancelled' },
  learner_withdrawal: { name: 'CANCELLED_ITEMS', why: 'or the learner is not told what was cancelled and its numbers' },
  learner_cancellation: { name: 'NEW_DATES', why: 'or the email does not suggest other dates to the learner' },
  certificate_request_review: { name: 'ITEMS', why: 'or the email does not show the request and why it was not sent' },
  da_invoice_learner: { name: 'INVOICE_DETAILS', why: 'or the email does not show the invoice number, the SSG IDs and the net fee' },
  da_invoice_finance: { name: 'ITEMS', why: 'or the email does not list the invoices' },
  calendar_update_failed: { name: 'ITEMS', why: 'or the email does not list the classes' },
  workflow_stopped: { name: 'REASON', why: 'or the email does not say why the workflow stopped' },
  ca_sfec_invoice_company: { name: 'NET_FEE', why: 'or the email does not say what the company still has to pay' },
  ca_sfec_invoice_finance: { name: 'ITEMS', why: 'or the email does not list the invoices' },
  order_invoice_learner: { name: 'INVOICE_DETAILS', why: 'or the email does not show the invoice number, the SSG IDs and the net fee' },
  order_invoice_finance: { name: 'ITEMS', why: 'or the email does not list the invoices' },
  order_sfc_proforma: { name: 'SFC_STEPS', why: 'or the email does not tell the learner how to submit the SkillsFuture Credit claim' },
  da_enrolment_result: { name: 'RESULT', why: 'or the email does not say whether TPGateway enrolled the learner' },
  ca_sfec_apply_guide: { name: 'SFEC_STEPS', why: 'or the email does not show the company how to claim the Enhanced SFEC' },
  ca_sfec_claim_staff: { name: 'ITEMS', why: 'or the email does not show the claim ID and each learner\'s amount' },
  attendance_tally_followup: { name: 'ITEMS', why: 'or the email does not show the three attendance figures' },
  asr_signature_reminder: { name: 'ITEMS', why: 'or the email does not show who has not signed' },
  withdrawal_sfc_cancelled: { name: 'SFC_CLAIM_ID', why: 'or the learner is not told which SkillsFuture Credit claim was cancelled' },
  payment_receipt_learner: { name: 'RECEIPT_DETAILS', why: 'or the email does not show the receipt, the invoice it pays and the amount received' },
};

export interface OrderEmailTemplate {
  subject: string;
  body: string;
  /** Comma-separated. The learner and company emails go To the buyer; this is used by the staff email. */
  to: string;
  cc: string;
}

export const ORDER_EMAIL_LABELS: Record<OrderEmailKey, { title: string; sentTo: string; when: string }> = {
  payment_receipt_learner: {
    title: 'Payment receipt, to the learner',
    sentTo: 'The learner (the email on the invoice), Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'When a learner\'s invoice is paid: QuickBooks holds a payment on it (the scheduled check Check Invoice Payments and Send Receipts) or staff press Paid on Finance → Invoices → Receipt. QuickBooks\' receipt PDF is attached; once per payment',
  },
  swda_form_request: {
    title: 'SWDA Personal form (self-sponsored website order)',
    sentTo: 'The learner who placed the order',
    when: 'When a self-sponsored order for a funded course arrives',
  },
  company_form_request: {
    title: 'Company SWDA form (corporate application: UEN and supporting documents)',
    sentTo: 'The person who placed the order for the company',
    when: 'When a company-sponsored order for a funded course arrives',
  },
  ibf_form_request: {
    title: 'IBF Personal Form (self-sponsored website order for an IBF course)',
    sentTo: 'The learner who placed the order',
    when: 'When a self-sponsored order for an IBF course arrives: in place of the SWDA Personal form',
  },
  ibf_company_form_request: {
    title: 'IBF Company Form (corporate application for an IBF course: UEN and supporting documents)',
    sentTo: 'The person who placed the order for the company',
    when: 'When a company-sponsored order for an IBF course arrives: in place of the Company SWDA form',
  },
  staff_form_data: {
    title: 'Enrolment form data to staff',
    sentTo: 'The To and Cc addresses below',
    when: 'When a learner or a company submits the form, before a company\'s learners are enrolled: a summary (company, learners, enrolled on TPGateway, enrolling, waiting) in the body, the form data as an Excel file and the supporting documents attached',
  },
  company_docs_folder: {
    title: 'Supporting documents folder, to the company',
    sentTo: 'The company contact on the Company SWDA / IBF Company Form, Cc the Cc addresses below',
    when: 'When a company form came without its supporting documents, or they do not cover every learner: the link of the company\'s own Google Drive folder, <Course Run ID>_<Company Name>, where anyone with the link can add files',
  },
  order_enrolment_result: {
    title: 'Enrolment result to Finance',
    sentTo: 'The Finance team (Cc the Operations team), plus the To and Cc addresses below',
    when: 'Once every learner of an order is enrolled or refused on TPGateway; again only if the result changes',
  },
  order_review_alert: {
    title: 'Order needs attention alert',
    sentTo: 'The To and Cc addresses below; when To is empty, the Escalation Recipients of the Direct Application job in Scheduler',
    when: 'After every run of the order flow: sent when an order stops at Needs attention, once a day for each order until it is fixed',
  },
  da_swda_form_request: {
    title: 'SWDA Personal form (Direct Application, no NRIC)',
    sentTo: 'The learner of a confirmed Direct Application that has no NRIC / ID. Cc: the list below, plus the Finance team and the Operations team (Company Setting → Teams)',
    when: 'After a Fetch & Enrol Direct Applications run, and once more two days later if the form is not in',
  },
  da_escalation_alert: {
    title: 'Escalation alert (Direct Application decision points)',
    sentTo: 'The To and Cc addresses below; when To is empty, the Escalation Recipients of the Scheduler job',
    when: 'After every Fetch & Enrol Direct Applications run that leaves an item for an admin; each open item at most once a day',
  },
  da_flow_stopped: {
    title: 'Flow stopped alert (Direct Application)',
    sentTo: 'The To and Cc addresses below; when To is empty, the Escalation Recipients of the Scheduler job',
    when: 'Checked every hour: sent when the flow is Stopped, once a day for the same cause',
  },
  da_cancellation_finance: {
    title: 'Cancelled application: invoices to Finance',
    sentTo: 'The To and Cc addresses below; when To is empty, the Finance team of Company Setting → Teams',
    when: 'When a Direct Application with QuickBooks invoices is cancelled (on TPGateway or by staff): once the invoices are removed, and again if one could not be removed',
  },
  enrolment_cancelled_finance: {
    title: 'Enrolment cancelled, to Finance',
    sentTo: 'The To address below; when it is empty, the Finance team of Company Setting → Teams. Always Cc the Operations team and the Cc addresses below',
    when: 'Each time staff cancel a learner\'s enrolment on Upcoming Enrolment or Company Applications: one email per learner, also when several are cancelled together. The learner is told by the Learner Cancellation email',
  },
  learner_withdrawal: {
    title: 'Withdrawn, to the learner',
    sentTo: 'The learner (the email on the Withdrawal Form). Always Cc the Finance and Operations teams of Company Setting → Teams and the Cc addresses below; while that Cc list is empty, the Cc list of Cancellation to the Learner is used',
    when: 'Also sent by the Learner Cancellation job when only this learner\'s enrolment is cancelled, on TPGateway or in the TMS. A few minutes after a learner of a funded class is withdrawn by the website\'s Withdrawal Form, once the claim and the invoices are settled: one email with everything that was cancelled and its number, the refund asked, other dates and the course link. It replaces the website\'s short confirmation',
  },
  learner_cancellation: {
    title: 'Class or enrolment cancelled, to the learner',
    sentTo: 'The learner whose class or enrolment is cancelled. Always Cc the Operations team of Company Setting → Teams and the Cc addresses below. While the Cc list below is empty, the workflow stops and no email is sent',
    when: 'About 15 to 30 minutes after a class or a learner\'s enrolment is cancelled, in the TMS or on TPGateway, once the clean-up is done: one email per learner, with an apology, what was cancelled, other dates and the course link. Never sent without other dates. Needs the Scheduler job Learner Cancellation',
  },
  certificate_request_review: {
    title: 'Certificate request to follow up',
    sentTo: 'The To address below; when it is empty, the Operations team of Company Setting → Teams. The Operations team is always copied',
    when: 'When a Certificate Request form cannot be answered by itself: no matching enrolment, attendance below the minimum, or the certificate or its email failed. Once per request, and again only when the reason changes. The learner is not emailed',
  },
  da_invoice_learner: {
    title: 'Invoice to the learner',
    sentTo: 'The learner, Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'After each Fetch & Enrol run, once per invoice: when the application has its SSG enrolment ID, its QuickBooks invoice and, if it uses SkillsFuture Credit, the claim ID. The invoice PDF is attached',
  },
  da_invoice_finance: {
    title: 'Grant and SkillsFuture Credit invoices to Finance',
    sentTo: 'The To and Cc addresses below; when To is empty, the Finance team of Company Setting → Teams',
    when: 'At the same time as the learner\'s invoice email: one email with the SWDA grant invoice and the SkillsFuture Credit invoice attached',
  },
  attendance_tally_followup: {
    title: 'Attendance does not tally: follow-up to the trainer',
    sentTo: 'The class trainer(s), Cc the Operations team of Company Setting → Teams and the Cc addresses below; a class with no trainer goes To the Operations team',
    when: 'Daily at 11 AM, for a funded class whose sessions started today: when SSG enrolment, SSG e-attendance and manual attendance do not match. Once per class per day',
  },
  asr_signature_reminder: {
    title: 'Assessment Summary Record not signed: reminder to the trainer',
    sentTo: 'The class trainer(s), Cc the Operations team of Company Setting → Teams and the Cc addresses below; a class with no trainer goes To the Operations team',
    when: 'On the last day of a funded class, at 5 PM (9 PM for an evening class): when a learner who attended, or the assessor for them, has not signed the Assessment Summary Record. Once per class per day',
  },
  calendar_update_failed: {
    title: 'Google Calendar not updated alert',
    sentTo: 'The To and Cc addresses below; when To is empty, the Escalation Recipients of the Direct Application job in Scheduler. The Operations team of Company Setting → Teams is always added',
    when: 'Checked every 10 minutes: sent when a class change on the Admin Calendar could not be written to Google Calendar after 4 tries, once a day for each class',
  },
  workflow_stopped: {
    title: 'Workflow stopped alert (every agentic workflow)',
    sentTo: 'The To and Cc addresses below; when To is empty, the Escalation Recipients of the Direct Application job in Scheduler',
    when: 'Checked every hour: sent when a workflow is Stopped (a scheduled job failed or hung), once a day for the same cause',
  },
  ca_sfec_invoice_company: {
    title: 'Enhanced SFEC: net fee invoice to the company',
    sentTo: 'The company contact of the application, Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'Once per SFEC claim, when its Enhanced SFEC invoice is made and the SFEC offset is on the company\'s invoice. The updated invoice PDF is attached',
  },
  ca_sfec_invoice_finance: {
    title: 'Enhanced SFEC invoice to Finance',
    sentTo: 'The To and Cc addresses below; when To is empty, the Finance team of Company Setting → Teams',
    when: 'Once per SFEC claim, when its Enhanced SFEC invoice is made in QuickBooks. The invoice PDF is attached',
  },
  order_invoice_learner: {
    title: 'Invoice to the learner (self-sponsored website order)',
    sentTo: 'The learner of the SWDA Personal form, Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'Once per invoice, after the learner is enrolled on TPGateway and their QuickBooks invoice is made; a learner using SkillsFuture Credit waits for the claim ID. The invoice PDF is attached',
  },
  order_invoice_finance: {
    title: 'Grant and SkillsFuture Credit invoices to Finance (website order)',
    sentTo: 'The To and Cc addresses below; when To is empty, the Finance team of Company Setting → Teams',
    when: 'At the same time as the learner\'s invoice email: one email with the SWDA grant invoice and the SkillsFuture Credit invoice attached',
  },
  order_sfc_proforma: {
    title: 'Proforma invoice to the learner, for the SkillsFuture Credit claim (website order)',
    sentTo: 'The learner of a self-sponsored website order, Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'Once per learner, when the order came with every learner detail, Yes to SkillsFuture Credit and the amount to claim: the Personal Form is skipped and the proforma (QuickBooks Estimate, PDF attached) is emailed instead. The learner is enrolled on TPGateway and joins the class at once; nothing waits for the claim',
  },
  da_enrolment_result: {
    title: 'Enrolment result to Finance (Direct Application)',
    sentTo: 'The To and Cc addresses below; when To is empty, the Finance team of Company Setting → Teams. The Operations team is always copied',
    when: 'Every time TPGateway answers a Direct Application\'s enrolment: enrolled (with the enrolment ID) or refused (with the reason); once per application and result',
  },
  ca_sfec_apply_guide: {
    title: 'Enhanced SFEC: how to claim, to the company',
    sentTo: 'The company contact on the Company SWDA / IBF Company Form, Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'When the company will use the Enhanced SFEC (Enhanced SFEC chosen as the payment option at checkout, or the switch on its form): once per form, after the enrolment result has gone to Finance and Operations. Its last step carries the QR code and link of the Enhanced SFEC Claim form',
  },
  ca_sfec_claim_staff: {
    title: 'Enhanced SFEC: claim from the company, to Finance',
    sentTo: 'The Finance team of Company Setting → Teams and the To addresses below, Cc the Operations team and the Cc addresses below',
    when: 'When a company sends its Enhanced SFEC claim ID on the Enhanced SFEC Claim form (/sfec-claim/<order>): the claim ID, each learner\'s amount and the screenshot, attached. The invoice at the net fee less the SFEC follows',
  },
  withdrawal_sfc_cancelled: {
    title: 'SkillsFuture Credit claim cancelled, to the learner (class withdrawal)',
    sentTo: 'The learner who withdrew (the email on the Withdrawal Form), Cc the Finance team of Company Setting → Teams and the Cc addresses below',
    when: 'When the Withdrawal Subflow has taken a learner off a class and cancelled their SkillsFuture Credit claim on SSG: once per claim. No email when there was no claim, when it was already cancelled, or when SSG did not cancel it (Finance is told in What happened)',
  },
};

export const ORDER_EMAIL_VARIABLES: Record<OrderEmailKey, string[]> = {
  payment_receipt_learner: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'RECEIPT_NUMBER', 'INVOICE_NUMBER', 'ENROLMENT_ID', 'AMOUNT_PAID', 'PAYMENT_DATE', 'RECEIPT_DETAILS', 'RECEIPT_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  swda_form_request: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_QR', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  company_form_request: ['CONTACT_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_QR', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  ibf_form_request: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_QR', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  ibf_company_form_request: ['CONTACT_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_QR', 'FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  staff_form_data: ['SPONSORSHIP', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FORM_DATA', 'ENROLMENT_RESULT', 'DRIVE_FOLDER_LINK', 'DOWNLOAD_ALL_LINK', 'COMPANY_NAME'],
  company_docs_folder: ['CONTACT_NAME', 'EMPLOYER_NAME', 'LEARNER_NAMES', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'FOLDER_LINK', 'FOLDER_NAME', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  order_enrolment_result: ['SUMMARY', 'SPONSORSHIP', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'ITEMS', 'ORDERS_LINK', 'COMPANY_NAME'],
  order_review_alert: ['SUMMARY', 'OPEN_COUNT', 'ITEMS', 'ORDERS_LINK', 'SITE_LINK', 'COMPANY_NAME'],
  da_swda_form_request: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'APPLICATION_ID', 'FORM_LINK', 'FORM_QR', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  da_escalation_alert: ['SUMMARY', 'OPEN_COUNT', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  da_flow_stopped: ['REASON', 'LAST_RUN', 'FLOW_LINK', 'SITE_LINK', 'COMPANY_NAME'],
  da_cancellation_finance: ['SUMMARY', 'APPLICATION_ID', 'LEARNER_NAME', 'COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  enrolment_cancelled_finance: ['SUMMARY', 'LEARNER_NAME', 'LEARNER_EMAIL', 'ENROLMENT_ID', 'SPONSORSHIP', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_RUN_ID', 'COURSE_DATES', 'CLASS_MODE', 'CLASS_VENUE', 'TRAINER_NAME', 'ITEMS', 'CANCELLED_BY', 'COMPANY_NAME'],
  certificate_request_review: ['LEARNER_NAME', 'LEARNER_EMAIL', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'REASON', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  da_invoice_learner: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'APPLICATION_ID', 'INVOICE_NUMBER', 'ENROLMENT_ID', 'GRANT_ID', 'SFC_CLAIM_ID', 'NET_FEE', 'PAYMENT_NOTE', 'INVOICE_DETAILS', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  da_invoice_finance: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'APPLICATION_ID', 'ENROLMENT_ID', 'LEARNER_INVOICE_NUMBER', 'NET_FEE', 'PAYMENT_NOTE', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  calendar_update_failed: ['SUMMARY', 'OPEN_COUNT', 'ITEMS', 'CALENDAR_LINK', 'SITE_LINK', 'COMPANY_NAME'],
  workflow_stopped: ['WORKFLOW', 'REASON', 'LAST_RUN', 'FLOW_LINK', 'SITE_LINK', 'COMPANY_NAME'],
  attendance_tally_followup: ['TRAINER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_RUN_ID', 'COURSE_DATES', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  asr_signature_reminder: ['TRAINER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_RUN_ID', 'COURSE_DATES', 'SIGNED_SUMMARY', 'ITEMS', 'LEARNER_LINK', 'SITE_LINK', 'COMPANY_NAME'],
  ca_sfec_invoice_company: ['CONTACT_NAME', 'EMPLOYER_NAME', 'LEARNER_NAMES', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'INVOICE_NUMBER', 'SFEC_CLAIM_ID', 'SFEC_AMOUNT', 'GST_AMOUNT', 'NET_FEE', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  ca_sfec_invoice_finance: ['EMPLOYER_NAME', 'LEARNER_NAMES', 'COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'SFEC_CLAIM_ID', 'SFEC_AMOUNT', 'COMPANY_INVOICE_NUMBER', 'NET_FEE', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  order_invoice_learner: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'INVOICE_NUMBER', 'ENROLMENT_ID', 'GRANT_ID', 'SFC_CLAIM_ID', 'NET_FEE', 'PAYMENT_NOTE', 'INVOICE_DETAILS', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  order_invoice_finance: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'ORDER_NUMBER', 'ENROLMENT_ID', 'LEARNER_INVOICE_NUMBER', 'NET_FEE', 'PAYMENT_NOTE', 'ITEMS', 'SITE_LINK', 'COMPANY_NAME'],
  order_sfc_proforma: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'PROFORMA_NUMBER', 'NET_FEE', 'SFC_AMOUNT', 'SFC_STEPS', 'PROFORMA_LINK', 'MYSKILLSFUTURE_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  da_enrolment_result: ['SUMMARY', 'RESULT', 'LEARNER_NAME', 'APPLICATION_ID', 'ENROLMENT_ID', 'COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'SITE_LINK', 'COMPANY_NAME'],
  ca_sfec_apply_guide: ['CONTACT_NAME', 'EMPLOYER_NAME', 'LEARNER_NAMES', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'SFEC_STEPS', 'SFEC_FORM_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  ca_sfec_claim_staff: ['EMPLOYER_NAME', 'UEN', 'CONTACT_NAME', 'CONTACT_EMAIL', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'ORDER_NUMBER', 'SFEC_CLAIM_ID', 'SFEC_AMOUNT', 'ITEMS', 'SCREENSHOT', 'NEXT_STEP', 'CLAIMS_LINK', 'COMPANY_NAME'],
  learner_withdrawal: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_RUN_ID', 'COURSE_DATES', 'HOW_WITHDRAWN', 'ENROLMENT_ID', 'CANCELLED_ITEMS', 'CLAIM_NOTE', 'REFUND_DETAILS', 'OTHER_DATES', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  learner_cancellation: ['LEARNER_NAME', 'WHAT_CANCELLED', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_RUN_ID', 'COURSE_DATES', 'ENROLMENT_ID', 'CANCELLED_ITEMS', 'NEW_DATES', 'COURSE_LINK', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
  withdrawal_sfc_cancelled: ['LEARNER_NAME', 'COURSE_TITLE', 'COURSE_CODE', 'COURSE_DATES', 'COURSE_RUN_ID', 'SFC_CLAIM_ID', 'COMPANY_NAME', 'COMPANY_EMAIL', 'COMPANY_PHONE'],
};

/**
 * The SWDA form emails offer the QR code first and the website link second (user rule, 2026-12-17:
 * "QR code as first option and website link as 2nd option"), for the Personal and the Company form alike.
 */
const FORM_LINK_BUTTON = (label: string) =>
  `<p><a href="{FORM_LINK}" style="display:inline-block;padding:10px 18px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">${label}</a></p>`;
export function formQrOptionLines(label: string): string[] {
  return [
    '<p>There are two ways to open the form. Use either one.</p>',
    '<p style="margin-bottom:6px;"><strong>Option 1: scan the QR code.</strong> Point your phone camera at the code below, fill in the form on your phone and submit it.</p>',
    '{FORM_QR}',
    '<p style="margin-top:18px;margin-bottom:6px;"><strong>Option 2: open the website link.</strong> Fill in the same form on a computer or a phone and submit it.</p>',
    FORM_LINK_BUTTON(label),
    '<p style="font-size:12px;color:#6b7280;">If the button does not open, copy this link into your browser:<br>{FORM_LINK}</p>',
  ];
}

/**
 * A form email saved before {FORM_QR} existed still leads with the QR code: the QR block goes in
 * front of the first paragraph that holds {FORM_LINK} (else at the end), and that link becomes Option 2.
 */
export function withFormQrFirst(body: string): string {
  if (body.includes('{FORM_QR}')) return body;
  const qr = [
    '<p style="margin-bottom:6px;"><strong>Option 1: scan the QR code.</strong> Point your phone camera at the code below, fill in the form on your phone and submit it.</p>',
    '{FORM_QR}',
    '<p style="margin-top:18px;margin-bottom:6px;"><strong>Option 2: open the website link.</strong></p>',
  ].join('\n');
  const at = body.indexOf('{FORM_LINK}');
  if (at < 0) return `${body}\n${qr}\n${FORM_LINK_BUTTON('Open the form')}`;
  const start = body.lastIndexOf('<p', at);
  return start < 0 ? `${qr}\n${body}` : `${body.slice(0, start)}${qr}\n${body.slice(start)}`;
}

/** The {FORM_QR} block: the QR picture, linked to the form. */
export function formQrHtml(link: string, qrUrl: string): string {
  const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<a href="${attr(link)}"><img src="${attr(qrUrl)}" width="200" height="200" alt="QR code: scan to open the enrolment form" style="display:block;border:1px solid #d1d5db;border-radius:8px;"></a>`;
}

export type OrderFormKind = 'personal' | 'company';
/** The QR picture's address: drawn only for a token the TMS issued (pages/api/public/order-form-qr.ts). */
export function orderFormQrUrl(site: string, token: string, kind: OrderFormKind): string {
  return `${site.replace(/\/+$/, '')}/api/public/order-form-qr?t=${encodeURIComponent(token)}&k=${kind}`;
}
/** The form a token opens: the Company SWDA form, or the SWDA Personal form of the order's class. */
export function orderFormLink(site: string, token: string, kind: OrderFormKind, runUuid: string | null, ibf = false): string | null {
  const base = site.replace(/\/+$/, '');
  if (kind === 'company') return `${base}${formRoute('company', ibf)}/${token}`;
  return runUuid ? `${base}${formRoute('personal', ibf)}/${runUuid}?order=${encodeURIComponent(token)}` : null;
}

/** Shipped wording. Company name, phone and email come from Company Settings through the variables. */
export const DEFAULT_ORDER_EMAIL_TEMPLATES: Record<OrderEmailKey, OrderEmailTemplate> = {
  payment_receipt_learner: {
    subject: 'Payment received: receipt for invoice {INVOICE_NUMBER}, {COURSE_TITLE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you. We have received your payment for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}.</p>',
      '{RECEIPT_DETAILS}',
      '<p>Your receipt is attached as a PDF. You can also download it at any time from Billing History on the TMS, beside your invoice.</p>',
      '<p>Questions? Reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  swda_form_request: {
    subject: 'Action needed: complete your enrolment for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for registering for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>. Your order number is {ORDER_NUMBER}.</p>',
      '<p>This is a SkillsFuture-funded course. To enrol you and apply for your course fee funding, we need a few details as they appear on your NRIC/FIN: full name, NRIC/FIN number, date of birth, nationality and contact number.</p>',
      ...formQrOptionLines('Open the enrolment form'),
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
      '<li>A supporting document for the grant application for each learner: the latest company CPF90 report, the trainee\'s latest CPF contribution report (best), the trainee\'s payslip, or a letter of employment (employer UEN, company name, employment start date, job role, department). Mask sensitive information, but keep the company name, the trainee\'s name (as per NRIC) and the last 4 characters of the NRIC clearly visible</li>',
      '</ul>',
      ...formQrOptionLines('Open the company enrolment form'),
      '<p>You can add as many learners as you need and upload several documents. Please send it at least 5 days before the class starts.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  company_docs_folder: {
    subject: 'Supporting documents for {COURSE_TITLE} ({COURSE_DATES}), {EMPLOYER_NAME}',
    body: [
      '<p>Dear {CONTACT_NAME},</p>',
      '<p>Thank you. We have received the enrolment form of {EMPLOYER_NAME} for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), Course Run ID {COURSE_RUN_ID}, {COURSE_DATES}: {LEARNER_NAMES}.</p>',
      '<p>To apply for the training grant we still need a supporting document for every learner: a company CPF90 report, the learner\'s CPF contribution report (best), a payslip, or a letter of employment. Mask sensitive information, but keep the company name, the learner\'s name as per NRIC and the last 4 characters of the NRIC clearly visible.</p>',
      '<p><strong>Option 1: add them to your Google Drive folder</strong><br><a href="{FOLDER_LINK}">{FOLDER_LINK}</a><br>Folder: {FOLDER_NAME}. Accepted files: PDF, DOCX, XLSX or images (JPG, PNG, HEIC). Sign in to any Google account to add files. Anyone who has this link can open and change the folder, so share it only with colleagues who need it.</p>',
      '<p><strong>Option 2: email them</strong><br>Reply to this email with the documents attached. Use this if your company network blocks uploads.</p>',
      '<p>If you use the folder, please reply to this email when the documents are in, so that we check them and enrol your learners.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ibf_form_request: {
    subject: 'Action needed: complete your IBF enrolment for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for registering for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>. Your order number is {ORDER_NUMBER}.</p>',
      '<p>This is an IBF-accredited course, eligible for IBF Standards Training Scheme (IBF-STS) funding. To enrol you and apply for the funding, we need a few details as they appear on your NRIC/FIN (full name, NRIC/FIN number, date of birth, nationality and contact number) and a few questions on your employment for IBF-STS.</p>',
      ...formQrOptionLines('Open the IBF enrolment form'),
      '<p>It takes about two minutes. If more than one person is attending under this order, each learner fills in the form once.</p>',
      '<p>If your company is paying for the course, choose <strong>Company sponsored</strong> on the form and give the company details.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ibf_company_form_request: {
    subject: 'Action needed: company and learner details for the IBF course {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {CONTACT_NAME},</p>',
      '<p>Thank you for registering your staff for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>. Your order number is {ORDER_NUMBER}.</p>',
      '<p>This is an IBF-accredited course, eligible for IBF Standards Training Scheme (IBF-STS) funding. To enrol each learner and apply for the funding we need:</p>',
      '<ul>',
      '<li>Company name, UEN, the type of organisation (for IBF-STS) and an HR contact person</li>',
      '<li>Each learner: full name as on the ID, NRIC/FIN, date of birth, company email, mobile number and highest qualification</li>',
      '<li>A supporting document for the grant application for each learner: the latest company CPF90 report, the trainee\'s latest CPF contribution report (best), the trainee\'s payslip, or a letter of employment (employer UEN, company name, employment start date, job role, department). Mask sensitive information, but keep the company name, the trainee\'s name (as per NRIC) and the last 4 characters of the NRIC clearly visible</li>',
      '</ul>',
      ...formQrOptionLines('Open the IBF company enrolment form'),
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
      '<p>Download all supporting documents: {DOWNLOAD_ALL_LINK}</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent automatically by the TMS when a storefront order form is submitted.</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_swda_form_request: {
    subject: 'Action needed: your details for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for applying for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}) on <strong>{COURSE_DATES}</strong>.</p>',
      '<p>To complete your enrolment and apply for your course fee funding, we need a few details as they appear on your NRIC/FIN: full name, NRIC/FIN number, date of birth, nationality and contact number.</p>',
      '<p>There are two ways to fill in the form. Use either one; it takes about two minutes.</p>',
      '<p style="margin-bottom:6px;"><strong>Option 1: scan the QR code.</strong> Point your phone camera at the code below, fill in the form on your phone and submit it.</p>',
      '{FORM_QR}',
      '<p style="margin-top:18px;margin-bottom:6px;"><strong>Option 2: open the website link.</strong> Fill in the same form on a computer or a phone and submit it.</p>',
      '<p><a href="{FORM_LINK}" style="display:inline-block;padding:10px 18px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Open the enrolment form</a></p>',
      '<p style="font-size:12px;color:#6b7280;">If the button does not open, copy this link into your browser:<br>{FORM_LINK}</p>',
      '<p>Your place is confirmed once the form is in.</p>',
      '<p>Questions? Reply to this email or call {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  order_enrolment_result: {
    subject: '[{SPONSORSHIP}] Enrolment result: {SUMMARY}, {COURSE_TITLE} ({COURSE_DATES}), order {ORDER_NUMBER}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear team,</p>',
      '<p>The TPGateway enrolment of order {ORDER_NUMBER} is done: <strong>{SUMMARY}</strong>.</p>',
      '<p><strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), {COURSE_DATES}, course run {COURSE_RUN_ID}. Sponsorship: {SPONSORSHIP}.</p>',
      '{ITEMS}',
      '<p>A learner TPGateway did not enrol puts the order at <strong>Needs attention</strong>, and the escalation team is alerted. Recent orders: <a href="{ORDERS_LINK}">{ORDERS_LINK}</a></p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS once the order\'s learners are enrolled or refused on TPGateway, and again only if the result changes.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  order_review_alert: {
    subject: 'Website orders need attention: {SUMMARY}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello,</p>',
      '<p>The website order flow could not finish the orders below by itself. Each one is waiting at <strong>Needs attention</strong> for the reason in the last column. A reason that starts with "QuickBooks invoice" means the learner is enrolled and only the invoice is waiting; for any other reason the buyer may not be enrolled yet.</p>',
      '{ITEMS}',
      '<p style="margin-top:18px;"><strong>What to do:</strong> fix the cause, then open Training Provider, Templates, Order Enrolment Emails, Recent orders and press <strong>Retry</strong> on the order: <a href="{ORDERS_LINK}">{ORDERS_LINK}</a></p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS after the order flow runs. Each order is sent at most once a day until it leaves Needs attention.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_escalation_alert: {
    subject: 'Direct Applications need action: {SUMMARY}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello,</p>',
      '<p>The Direct Application automation could not finish the items below by itself. Each one needs an admin.</p>',
      '{ITEMS}',
      '<p style="margin-top:18px;">Open Direct Applications on the TMS: <a href="{SITE_LINK}">{SITE_LINK}</a>. An item leaves this list once it is fixed.</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS after the Fetch &amp; Enrol Direct Applications job (9 AM, noon, 3 PM and 6 PM). Each open item is sent at most once a day.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_flow_stopped: {
    subject: 'Direct Application flow STOPPED',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello,</p>',
      '<p>The Direct Application flow (TPGateway to TMS enrolment) is <strong>Stopped</strong>.</p>',
      '<p><strong>Why:</strong> {REASON}</p>',
      '<p><strong>Last run started:</strong> {LAST_RUN}</p>',
      '<p><strong>What to do:</strong> open Admin, Direct Applications, Retrieve Direct Application, read the run report and run it again. When TPGateway cannot be read, check the SSG certificate and keys in Company Settings.</p>',
      '<p><a href="{FLOW_LINK}">Open the Direct Application flow chart</a></p>',
      '<p style="color:#6b7280;font-size:12px;">Checked every hour. This alert is sent once a day for the same cause until the flow is Active again.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_cancellation_finance: {
    subject: 'Direct Application cancelled: {SUMMARY} ({LEARNER_NAME}, {COURSE_RUN_ID})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>A Direct Application was cancelled, and the TMS cancelled its invoices in QuickBooks.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAME}<br><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course run:</strong> {COURSE_RUN_ID} ({COURSE_DATES})<br><strong>Application ID:</strong> {APPLICATION_ID}</p>',
      '{ITEMS}',
      '<p style="margin-top:18px;"><strong>What to do:</strong> an invoice marked <strong>Not cancelled</strong> is still in QuickBooks, usually because a payment is applied to it. Refund or unapply the payment, then void the invoice in QuickBooks. Nothing is needed for an invoice marked Cancelled.</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS when a Direct Application with invoices is cancelled.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  enrolment_cancelled_finance: {
    subject: 'Enrolment cancelled: {LEARNER_NAME}, {COURSE_TITLE} ({COURSE_RUN_ID})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>The enrolment of <strong>{LEARNER_NAME}</strong> has been cancelled. Result: {SUMMARY}.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAME} ({LEARNER_EMAIL})<br><strong>Enrolment ID:</strong> {ENROLMENT_ID}<br><strong>Sponsorship:</strong> {SPONSORSHIP}</p>',
      '<p><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course code:</strong> {COURSE_CODE}<br><strong>Course Run ID:</strong> {COURSE_RUN_ID}<br><strong>Class dates:</strong> {COURSE_DATES}<br><strong>Mode:</strong> {CLASS_MODE}<br><strong>Venue:</strong> {CLASS_VENUE}<br><strong>Trainer:</strong> {TRAINER_NAME}</p>',
      '{ITEMS}',
      '<p style="margin-top:18px;"><strong>What to do:</strong> only an item marked <strong>To check</strong> needs you; its detail says why it was not cancelled. An invoice with a payment is kept: refund or unapply the payment, then void it in QuickBooks.</p>',
      '<p style="color:#6b7280;font-size:12px;">Cancelled by {CANCELLED_BY}. The learner is told by the Learner Cancellation workflow.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  certificate_request_review: {
    subject: 'Certificate request to follow up: {LEARNER_NAME}, {COURSE_CODE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Operations team,</p>',
      '<p>A learner asked for a certificate on the website, and the TMS could not send it by itself.</p>',
      '{ITEMS}',
      '<p style="margin-top:18px;"><strong>What to do:</strong> check that the learner attended, correct the enrolment or the attendance on the TMS, then send the certificate from the class page. A corrected request is also tried again every evening after 6:30 PM.</p>',
      '<p style="color:#6b7280;font-size:12px;">The details above are as typed on the form. The learner has not been emailed about this. Requests: {SITE_LINK}, Agentic Workflows, Certificate Request, Execution.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_invoice_learner: {
    subject: 'Your invoice {INVOICE_NUMBER}: {COURSE_TITLE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for enrolling in <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}. Your enrolment with SkillsFuture Singapore is confirmed, and your invoice is attached.</p>',
      '{INVOICE_DETAILS}',
      '<p style="margin-top:14px;"><strong>{PAYMENT_NOTE}</strong></p>',
      '<p>If anything on the invoice is not right, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_invoice_finance: {
    subject: 'Grant and SkillsFuture Credit invoices: {LEARNER_NAME}, run {COURSE_RUN_ID}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>The TMS enrolled a Direct Application learner on SSG and made the invoices below in QuickBooks. They are attached.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAME}<br><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course run:</strong> {COURSE_RUN_ID} ({COURSE_DATES})<br><strong>Application ID:</strong> {APPLICATION_ID}<br><strong>SSG enrolment ID:</strong> {ENROLMENT_ID}<br><strong>Learner invoice:</strong> {LEARNER_INVOICE_NUMBER}, net fee {NET_FEE}, emailed to the learner<br><strong>Learner payment:</strong> {PAYMENT_NOTE}</p>',
      '{ITEMS}',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS once per invoice, when a Direct Application has its SSG enrolment ID, grant ID and SkillsFuture Credit claim ID.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  attendance_tally_followup: {
    subject: 'Please follow up: attendance does not tally for {COURSE_TITLE} ({COURSE_RUN_ID})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {TRAINER_NAME},</p>',
      '<p>For <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}, the attendance of today\'s session does not tally yet:</p>',
      '{ITEMS}',
      '<p><strong>Please follow up before the session ends:</strong></p>',
      '<ul><li>Ask every learner who has not taken the SSG e-attendance to sign in with Singpass on the SSG QR.</li>',
      '<li>Ask every learner who has not checked in to scan the Manual Attendance QR and sign.</li>',
      '<li>A learner who is not on the SSG enrolment, or SSG e-attendance that is not working: tell the Operations team (copied here).</li></ul>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS at 11 AM when SSG enrolment, SSG e-attendance and manual attendance do not match; once per class per day.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  asr_signature_reminder: {
    subject: 'Before the class ends: Assessment Summary Records not signed for {COURSE_TITLE} ({COURSE_RUN_ID})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {TRAINER_NAME},</p>',
      '<p>Today is the last day of <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}. {SIGNED_SUMMARY}. These are not complete yet:</p>',
      '{ITEMS}',
      '<p><strong>Please get them signed before the learners leave:</strong></p>',
      '<ol><li>Learners: open the class page on the <a href="{SITE_LINK}">TMS</a>, Assessment Summary Record section, and show the Learner QR. Learners online can sign at <a href="{LEARNER_LINK}">this link</a>. Each learner signs their own record after the assessment.</li>',
      '<li>Assessor: in the same section, press Sign beside each learner you assessed.</li></ol>',
      '<p>A learner who did not take the assessment does not sign: reply to this email and tell us who.</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS once, on the last day of the class, when a record is not signed by both the learner and the assessor.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  calendar_update_failed: {
    subject: 'Google Calendar not updated: {SUMMARY}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello,</p>',
      '<p>The Admin Calendar could not update Google Calendar for <strong>{SUMMARY}</strong>, after 4 tries. Learners and trainers may see old class details, or no event.</p>',
      '{ITEMS}',
      '<p><strong>What to do:</strong> <a href="{CALENDAR_LINK}">open the Admin Calendar</a>, click the class and press <strong>Check Google Calendar</strong>. When it fails again, tell the developer the reason shown.</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent once a day for each class until it is updated or the class has ended.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  workflow_stopped: {
    subject: 'Workflow STOPPED: {WORKFLOW}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello,</p>',
      '<p>The workflow <strong>{WORKFLOW}</strong> is <strong>Stopped</strong>.</p>',
      '<p><strong>Why:</strong> {REASON}</p>',
      '<p><strong>Last run:</strong> {LAST_RUN}</p>',
      '<p><strong>What to do:</strong> open Scheduler, read the job\'s last status and run it again. Tell the developer when it fails a second time.</p>',
      '<p><a href="{FLOW_LINK}">Open the workflow</a></p>',
      '<p style="color:#6b7280;font-size:12px;">Checked every hour. This alert is sent once a day for the same cause until the workflow is Active again.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ca_sfec_invoice_company: {
    subject: 'Updated invoice {INVOICE_NUMBER}: {COURSE_TITLE} (Enhanced SFEC applied)',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {CONTACT_NAME},</p>',
      '<p>Your SkillsFuture Enterprise Credit (SFEC) claim <strong>{SFEC_CLAIM_ID}</strong> has been applied to invoice <strong>{INVOICE_NUMBER}</strong> for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}. The updated invoice is attached.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAMES}<br><strong>SFEC offset:</strong> {SFEC_AMOUNT}<br><strong>Net fee payable by {EMPLOYER_NAME}:</strong> {NET_FEE}</p>',
      '<p>Please note that SFEC cannot be used to pay GST. The GST of {GST_AMOUNT} is included in the net fee and remains payable by the company.</p>',
      '<p>If anything on the invoice is not right, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ca_sfec_invoice_finance: {
    subject: 'Enhanced SFEC invoice {SFEC_CLAIM_ID}: {EMPLOYER_NAME}, run {COURSE_RUN_ID}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>The TMS made the Enhanced SFEC invoice below in QuickBooks. It is attached.</p>',
      '<p><strong>Company:</strong> {EMPLOYER_NAME}<br><strong>Learner:</strong> {LEARNER_NAMES}<br><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course run:</strong> {COURSE_RUN_ID} ({COURSE_DATES})<br><strong>SFEC claim ID:</strong> {SFEC_CLAIM_ID}<br><strong>SFEC offset:</strong> {SFEC_AMOUNT}<br><strong>Company invoice:</strong> {COMPANY_INVOICE_NUMBER}, net fee {NET_FEE}</p>',
      '{ITEMS}',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS once per SFEC claim. SFEC does not pay GST: the company invoice keeps its GST.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  order_sfc_proforma: {
    subject: 'Your proforma invoice {PROFORMA_NUMBER} for your SkillsFuture Credit claim: {COURSE_TITLE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for registering for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES} (order {ORDER_NUMBER}). We have your details, so there is no form to fill in: we are enrolling you with SkillsFuture Singapore now, and your place in the class does not wait for your claim.</p>',
      '<p>You told us you will use SkillsFuture Credit. Your proforma invoice <strong>{PROFORMA_NUMBER}</strong> is attached: net fee to pay {NET_FEE}, SkillsFuture Credit to claim {SFC_AMOUNT}.</p>',
      '{SFC_STEPS}',
      '<p>If anything is not right, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  order_invoice_learner: {
    subject: 'Your invoice {INVOICE_NUMBER}: {COURSE_TITLE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>Thank you for registering for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES} (order {ORDER_NUMBER}). Your enrolment with SkillsFuture Singapore is confirmed, and your invoice is attached.</p>',
      '{INVOICE_DETAILS}',
      '<p style="margin-top:14px;"><strong>{PAYMENT_NOTE}</strong></p>',
      '<p>If anything on the invoice is not right, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  order_invoice_finance: {
    subject: 'Grant and SkillsFuture Credit invoices: {LEARNER_NAME}, run {COURSE_RUN_ID} (website order {ORDER_NUMBER})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>The TMS enrolled a self-sponsored website order learner on SSG and made the invoices below in QuickBooks. They are attached.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAME}<br><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course run:</strong> {COURSE_RUN_ID} ({COURSE_DATES})<br><strong>Website order:</strong> {ORDER_NUMBER}<br><strong>SSG enrolment ID:</strong> {ENROLMENT_ID}<br><strong>Learner invoice:</strong> {LEARNER_INVOICE_NUMBER}, net fee {NET_FEE}, emailed to the learner<br><strong>Learner payment:</strong> {PAYMENT_NOTE}</p>',
      '{ITEMS}',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS once per invoice, when a website order learner has their SSG enrolment ID, grant ID and, when they use SkillsFuture Credit, the claim ID.</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  da_enrolment_result: {
    subject: 'Direct Application enrolment result: {SUMMARY} ({LEARNER_NAME}, {COURSE_RUN_ID})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Hello Finance team,</p>',
      '<p>TPGateway has answered the enrolment of a Direct Application: <strong>{SUMMARY}</strong>.</p>',
      '<p><strong>Learner:</strong> {LEARNER_NAME}<br><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course run:</strong> {COURSE_RUN_ID} ({COURSE_DATES})<br><strong>Application ID:</strong> {APPLICATION_ID}<br><strong>Enrolment ID:</strong> {ENROLMENT_ID}</p>',
      '{RESULT}',
      '<p>Please check the enrolment against the application and the invoices. A refused enrolment is also escalated to the admin.</p>',
      '<p style="color:#6b7280;font-size:12px;">Sent by the TMS every time TPGateway enrols or refuses a Direct Application, once per result. {SITE_LINK}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ca_sfec_apply_guide: {
    subject: 'Enhanced SFEC: how to claim for {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {CONTACT_NAME},</p>',
      '<p>Thank you for registering {LEARNER_NAMES} for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}. You told us {EMPLOYER_NAME} will use the <strong>Enhanced SkillsFuture Enterprise Credit (SFEC)</strong> for it. These are the four steps:</p>',
      '{SFEC_STEPS}',
      '<p>Once we have the claim ID, we send you the invoice at the net fee: the course fee less the SkillsFuture grant and the Enhanced SFEC, with GST (the SFEC does not pay the GST).</p>',
      '<p>Questions? Reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  ca_sfec_claim_staff: {
    subject: 'Enhanced SFEC claim {SFEC_CLAIM_ID}: {EMPLOYER_NAME}, {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>{EMPLOYER_NAME} (UEN {UEN}) has sent its Enhanced SFEC claim for <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}, order {ORDER_NUMBER}.</p>',
      '<p><strong>Claim ID:</strong> {SFEC_CLAIM_ID}<br><strong>Total claimed:</strong> {SFEC_AMOUNT}<br><strong>Sent by:</strong> {CONTACT_NAME} ({CONTACT_EMAIL})</p>',
      '{ITEMS}',
      '<p><strong>Screenshot:</strong> {SCREENSHOT}</p>',
      '<p><strong>Next:</strong> {NEXT_STEP}</p>',
      '<p>Check the claim on the SkillsFuture Enterprise Credit portal. To correct it, open Finance → Claim Management → Enhanced SFEC Claim: {CLAIMS_LINK}</p>',
      '<p>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  learner_cancellation: {
    subject: 'We are sorry: your enrolment in {COURSE_TITLE} ({COURSE_DATES}) is cancelled',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>We are sorry to tell you that {WHAT_CANCELLED} has been cancelled due to unforeseen circumstances. We sincerely apologise for the inconvenience this causes you.</p>',
      '<p><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course code:</strong> {COURSE_CODE}<br><strong>Course Run ID:</strong> {COURSE_RUN_ID}<br><strong>Class dates:</strong> {COURSE_DATES}</p>',
      '<p><strong>What has been cancelled</strong></p>',
      '{CANCELLED_ITEMS}',
      '<p><strong>Please join us on another date</strong></p>',
      '<p>We would still love to have you in class. These are the next dates for this course:</p>',
      '{NEW_DATES}',
      '<p>To sign up again, open the course page and choose the date that suits you:</p>',
      '{COURSE_LINK}',
      '<p>If you are using SkillsFuture Credit, please submit a new claim for your new class: a cancelled claim cannot be used again.</p>',
      '<p>If you have already paid, or need any help choosing a date, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE} and we will help you.</p>',
      '<p>Once again, we are sorry, and we thank you for your understanding.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  learner_withdrawal: {
    subject: 'Your withdrawal is done: {COURSE_TITLE} ({COURSE_DATES})',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>{HOW_WITHDRAWN}, you have been withdrawn from the class below.</p>',
      '<p><strong>Course:</strong> {COURSE_TITLE}<br><strong>Course code:</strong> {COURSE_CODE}<br><strong>Course Run ID:</strong> {COURSE_RUN_ID}<br><strong>Class dates:</strong> {COURSE_DATES}</p>',
      '<p><strong>What has been cancelled</strong></p>',
      '{CANCELLED_ITEMS}',
      '{CLAIM_NOTE}',
      '<p><strong>Your payment</strong></p>',
      '{REFUND_DETAILS}',
      '{OTHER_DATES}',
      '<p>If this is not what you asked for, or you have a question, reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE} and we will help you.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
  withdrawal_sfc_cancelled: {
    subject: 'Your SkillsFuture Credit claim {SFC_CLAIM_ID} has been cancelled: {COURSE_TITLE}',
    body: [
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">',
      '<p>Dear {LEARNER_NAME},</p>',
      '<p>As you asked on the Withdrawal Form, you have been withdrawn from <strong>{COURSE_TITLE}</strong> ({COURSE_CODE}), course run {COURSE_RUN_ID}, {COURSE_DATES}.</p>',
      '<p>You had a SkillsFuture Credit claim for this course. Because you are no longer enrolled, we have cancelled it with SkillsFuture Singapore:</p>',
      '<p><strong>SkillsFuture Credit claim ID:</strong> {SFC_CLAIM_ID}<br><strong>Status:</strong> Cancelled</p>',
      '<p>You do not need to cancel it yourself. You can see the claim and your SkillsFuture Credit balance in your MySkillsFuture account. If you join another class later, please submit a new SkillsFuture Credit claim for that class: this claim ID can no longer be used.</p>',
      '<p>Questions? Reply to this email or contact us at {COMPANY_EMAIL} or {COMPANY_PHONE}.</p>',
      '<p>Regards,<br>{COMPANY_NAME}</p>',
      '</div>',
    ].join('\n'),
    to: '',
    cc: '',
  },
};

export const escapeHtml = (v: unknown) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Variables whose value is HTML the TMS built itself; every other value is escaped. A new HTML block must be
 * added here, or the email shows its tags as text (2026-12-25: RESULT of the Direct Application enrolment result).
 */
const HTML_VARIABLES = new Set([
  'FORM_DATA', 'DRIVE_FOLDER_LINK', 'DOWNLOAD_ALL_LINK', 'FORM_QR', 'ITEMS', 'INVOICE_DETAILS',
  'RESULT', 'SFC_STEPS', 'SFEC_STEPS', 'SCREENSHOT', 'RECEIPT_DETAILS',
  'CANCELLED_ITEMS', 'NEW_DATES', 'COURSE_LINK', 'CLAIM_NOTE', 'REFUND_DETAILS', 'OTHER_DATES',
]);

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

// ── Orders that stopped at Needs attention (state 'review') ───────────────────────────────

export interface OrderReviewItem {
  id: string;
  orderNumber: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  courseCode: string;
  courseTitle: string | null;
  startDate: string | null;
  sponsorship: string;
  reason: string | null;
  /** ISO time the order last changed, which is when it stopped. */
  stoppedAt: string | null;
}

/** One alert per order per day, for as long as it waits. */
export const orderReviewAlertKey = (id: string) => `order_review:${id}`;

/** The orders the alert may carry now: those not emailed today (a preview carries them all). */
export function orderReviewItemsToSend(open: OrderReviewItem[], sentToday: Iterable<string>, everything = false): OrderReviewItem[] {
  if (everything) return open;
  const sent = new Set(sentToday);
  return open.filter((item) => !sent.has(orderReviewAlertKey(item.id)));
}

export const orderReviewSummary = (count: number) => `${count} order${count === 1 ? '' : 's'} stopped`;

/** The {ITEMS} table. Built here, so every value is escaped once. */
export function orderReviewItemsHtml(items: OrderReviewItem[]): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;vertical-align:top;';
  const head = ['Checkpoint', 'Order', 'Buyer', 'Course', 'Class date', 'Who pays', 'Why it stopped']
    .map((h) => `<th style="${cell}background:#f3f4f6;text-align:left;">${h}</th>`).join('');
  const rows = items.map((i) => `<tr>${[
    orderEscalationLabel(i.reason) || 'Needs attention',
    i.orderNumber || '(no order number)',
    [i.buyerName, i.buyerEmail].filter(Boolean).join(', ') || '(not given)',
    [i.courseTitle, i.courseCode].filter(Boolean).join(' / '),
    i.startDate || '(no date)',
    i.sponsorship === 'company' ? 'Company' : i.sponsorship === 'self' ? 'Self' : 'Not known',
    i.reason || 'No reason recorded',
  ].map((v) => `<td style="${cell}">${escapeHtml(v)}</td>`).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** The SWDA/IBF Personal Form fields a storefront order can start with (beyond name, email, phone). */
export interface OrderLearnerPrefill {
  nric?: string; dateOfBirth?: string; nationality?: string; usesSfc?: 'yes';
  /** With usesSfc: the SkillsFuture Credit amount the learner said at checkout they will claim (S$). */
  sfcAmount?: number;
}

/**
 * A self-sponsored learner's TPG details from the storefront checkout (ai-mms SG checkout step 2,
 * user request 2026-12-19), kept in the order's receipt as `learner` {nric, dateOfBirth, nationality,
 * educationLevel, usesSfc, sfcAmount}. Only values that pass the Personal Form's own checks are returned, and the NRIC
 * only when it fits the nationality, so the form never starts with something it would refuse.
 */
export function orderLearnerPrefill(payload: unknown): OrderLearnerPrefill {
  const learner = payload && typeof payload === 'object' ? (payload as any).learner : null;
  if (!learner || typeof learner !== 'object') return {};
  const out: OrderLearnerPrefill = {};
  const nationality = String(learner.nationality ?? '').trim();
  if ((NATIONALITY_OPTIONS as readonly string[]).includes(nationality)) out.nationality = nationality;
  const nric = String(learner.nric ?? '').trim().toUpperCase();
  if (nricFinValid(nric) && (!out.nationality || nricFitsNationality(nric, out.nationality))) out.nric = nric;
  const dob = String(learner.dateOfBirth ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dob) && learnerDobValid(dob)) out.dateOfBirth = dob;
  // "Will you use SkillsFuture Credit?" Yes at checkout (2026-12-20): the form opens on its claim step's
  // switch already on. The learner can still change it.
  if (learner.usesSfc === true) {
    out.usesSfc = 'yes';
    // The amount they said they will claim (checkout, 2026-12-20): what the learner declared, used for the
    // invoice and staff emails until SSG gives the claim's own amount.
    const amount = Math.round(Number(learner.sfcAmount) * 100) / 100;
    if (Number.isFinite(amount) && amount > 0 && amount <= SFC_MAX_CLAIM) out.sfcAmount = amount;
  }
  return out;
}

/**
 * Skip the Personal Form when the storefront already sent everything (user rule, 2026-12-19: "if the
 * ai-lms-tms receive all the self-sponsored individual learner info from the ai-mms system, then skip the
 * SWDA Personal Form subflow, and directly enrol the learner; if the info is not complete, then trigger
 * the SWDA Personal form subflow; same for IBF Personal"). Complete = the order's own details pass the
 * very checks the form makes on submit (validateEnrolmentDetails; an IBF class also its IBF-STS answers,
 * validateIbfPersonal), so nothing is enrolled that the form would have refused. The form is still sent,
 * with the reason, when:
 * - the sponsorship is not known to be Self (the form asks who pays);
 * - the order is for more than one seat (the checkout describes one learner);
 * - the learner will use SkillsFuture Credit but the order gives no amount to claim (the form's claim step asks);
 * - any detail is missing or would fail the form's check.
 *
 * SkillsFuture Credit = Yes with its amount (ai-mms checkout, `learner.usesSfc` + `learner.sfcAmount`) skips the
 * form too (user rule, 2026-12-20: "skip to the proforma invoice subflow to send the proforma invoice to learner
 * to apply for SFC ... regardless of the outcome of SkillsFuture Claim submission, always enrolled the learners
 * to TPG and the class first"): `details.usesSfc` is true and `details.sfcAmount` the amount, the flow emails
 * the proforma (lib/orderIntake/orderSfcProforma.ts) and enrols at once; nothing waits for the claim.
 * Pure.
 */
export type OrderDirectEnrol =
  | { direct: true; details: EnrolmentDetailsInput; ibfInfo: IbfPersonalInfo | null }
  | { direct: false; reason: string };
export function orderDirectEnrol(
  order: { sponsorship: Sponsorship; quantity: number; buyerName: string | null; buyerEmail: string | null; buyerPhone: string | null },
  payload: unknown, opts: { ibf: boolean },
): OrderDirectEnrol {
  if (order.sponsorship !== 'self') return { direct: false, reason: 'the order does not say Self-Sponsored' };
  if (Number(order.quantity) !== 1) return { direct: false, reason: 'the order is for more than one learner' };
  const learner = payload && typeof payload === 'object' && (payload as any).learner && typeof (payload as any).learner === 'object'
    ? (payload as any).learner : null;
  if (!learner) return { direct: false, reason: 'the website sent no learner details' };
  const usesSfc = orderLearnerUsesSfc(learner);
  const sfcAmount = usesSfc ? orderLearnerSfcAmount(learner) : null;
  if (usesSfc && sfcAmount === null) {
    return { direct: false, reason: 'the learner will use SkillsFuture Credit but the order gives no amount to claim' };
  }
  const v = validateEnrolmentDetails({
    traineeName: learner.name ?? order.buyerName, nric: learner.nric, dateOfBirth: learner.dateOfBirth, nationality: learner.nationality,
    contactNumber: learner.phone ?? learner.contactNumber ?? order.buyerPhone, email: learner.email ?? order.buyerEmail,
    sponsorshipType: 'Individual', usesSfc: false,
  });
  if (!v.ok) return { direct: false, reason: `not complete: ${Object.keys(v.errors).join(', ')}` };
  let ibfInfo: IbfPersonalInfo | null = null;
  if (opts.ibf) {
    const i = validateIbfPersonal(learner.ibf && typeof learner.ibf === 'object' ? learner.ibf : learner);
    if (!i.ok) return { direct: false, reason: `IBF-STS answers not complete: ${Object.keys(i.errors).join(', ')}` };
    ibfInfo = i.data;
  }
  return { direct: true, details: usesSfc ? { ...v.data, usesSfc: true, sfcAmount } : v.data, ibfInfo };
}

/** "Will you use SkillsFuture Credit?" as the storefront's receipt gives it (`learner.usesSfc`; true or "Yes"). */
export function orderLearnerUsesSfc(learner: any): boolean {
  if (!learner || typeof learner !== 'object') return false;
  const sfc = String(learner.usesSfc ?? learner.skillsFutureCredit ?? '').trim().toLowerCase();
  return learner.usesSfc === true || learner.skillsFutureCredit === true || sfc === 'yes' || sfc === 'true';
}

/** The SkillsFuture Credit amount the learner will claim (`learner.sfcAmount`), in dollars and cents; null when none. */
export function orderLearnerSfcAmount(learner: any): number | null {
  const n = Number(learner && typeof learner === 'object' ? learner.sfcAmount : NaN);
  const amount = Math.round(n * 100) / 100;
  return Number.isFinite(amount) && amount > 0 && amount <= SFC_MAX_CLAIM ? amount : null;
}

/**
 * Is the proforma email owed to this learner of a website order? Only the learner whose Personal Form was
 * skipped: they use SkillsFuture Credit, no Claim ID is on record (a learner of the form typed theirs on its
 * claim step) and the email has not gone yet. Pure.
 */
export function orderSfcProformaDue(r: {
  sponsorship_type?: string | null; uses_sfc?: boolean | null; sfc_claim_id?: string | null; sfc_proforma_sent_at?: unknown; status?: string | null;
}): boolean {
  return r.sponsorship_type === 'Individual' && r.uses_sfc === true && !String(r.sfc_claim_id || '').trim()
    && !r.sfc_proforma_sent_at && r.status !== 'dismissed';
}

/** What the learner is asked to claim: the amount chosen at checkout, never more than the proforma's net fee. */
export function sfcAmountToClaim(declared: unknown, netFee: unknown): number {
  const d = Number(declared), n = Number(netFee);
  const amount = Number.isFinite(d) && d > 0 ? d : (Number.isFinite(n) ? n : 0);
  return Math.round((Number.isFinite(n) && n > 0 ? Math.min(amount, n) : amount) * 100) / 100;
}

/**
 * {SFC_STEPS} of the proforma email (template order_sfc_proforma): how the learner of a skipped Personal Form
 * submits the SkillsFuture Credit claim. The class place never depends on it (user rule, 2026-12-20). Pure.
 */
export function orderSfcStepsHtml(input: { mySkillsFutureLink: string; proformaLink?: string | null; amount: string; companyName?: string | null }): string {
  const link = (url: string, text: string) => `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`;
  const steps = [
    `Open ${link(input.mySkillsFutureLink, 'the course on MySkillsFuture')} and sign in with Singpass.`,
    `Submit a SkillsFuture Credit claim for <strong>${escapeHtml(input.amount)}</strong>, with the attached proforma invoice as the supporting document${input.proformaLink ? ` (${link(input.proformaLink, 'download it here')} too)` : ''}.`,
    'Reply to this email with your Claim ID. Your tax invoice then shows the claim taken off the net fee.',
  ];
  return [
    '<p style="margin:14px 0 4px;"><strong>How to submit your SkillsFuture Credit claim</strong></p>',
    `<ol style="margin:0 0 10px 18px;padding:0;">${steps.map((s) => `<li style="margin-bottom:4px;">${s}</li>`).join('')}</ol>`,
    `<p style="margin:0 0 10px;color:#4b5563;font-size:13px;">Check that your SkillsFuture Credit balance covers the amount; this course is not eligible for the $4,000 SkillsFuture Credit (Mid-Career) top-up. Your enrolment and your place in the class do not wait for the claim: if it is not approved, you pay that amount to ${escapeHtml(input.companyName || 'us')} instead.</p>`,
  ].join('\n');
}
