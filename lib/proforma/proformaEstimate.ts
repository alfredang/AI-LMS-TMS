import { getLocalYMD } from '../dateHelpers';
import { buildDirectApplicationCourseLine } from '../quickbooks/createDirectApplicationInvoice';
import { buildInvoiceLineText, detectFundingFamily } from '../quickbooks/invoiceLineText';
import {
  qboCreateEstimate,
  qboFetchEstimatePdf,
  qboFindCustomerByName,
  qboFindEstimateByDocNumber,
  qboFindItemByName,
  qboFindItemBySku,
  qboReadEstimate,
  qboResolveInvoiceLineTaxCodeRef,
  qboResolveOosTaxCodeRef,
  qboUpdateEstimate,
  type QboEstimate,
} from '../services/qboInvoiceService';
import { PROFORMA_VALID_DAYS, fundingLevel, proformaAmounts, proformaEstimateBody, proformaGrantItemName, type ProformaAmounts } from './proformaRule';

/**
 * The Proforma Invoice Subflow's QuickBooks Estimate function (user rules, 2026-12-18): it works out the fee
 * (course fee, less the WSQ subsidy for the learner's residency and age, ./proformaRule.ts proformaAmounts),
 * creates the Estimate in the tax invoice's format (course fee, less the WSQ subsidy, GST added by QuickBooks,
 * net fee to pay; everything but the SkillsFuture Credit line) and downloads QuickBooks' PDF of it. The same
 * learner and class keep one Estimate: a second call updates it. Only the SWDA / IBF Personal Form calls it.
 * Nothing is drawn in the TMS; an error here is the caller's to show ("try again"), never a fallback.
 */

/** The customer of every personal invoice and proforma (as createDirectApplicationInvoice.ts). */
const CUSTOMER_NAME = (process.env.QBO_DA_MAIN_CUSTOMER_NAME || 'WSQ Individual (Not for Company)').trim();
let customerId: string | null = null;

async function proformaCustomerId(): Promise<string> {
  if (customerId) return customerId;
  const found = await qboFindCustomerByName(undefined, CUSTOMER_NAME);
  if (!found?.id) throw new Error(`QuickBooks customer "${CUSTOMER_NAME}" not found (QBO_DA_MAIN_CUSTOMER_NAME)`);
  customerId = found.id;
  return customerId;
}

const plusDays = (ymd: string, days: number) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export interface ProformaEstimateRequest {
  /** The proforma number, PF-<yymmdd>-<id>, used as the Estimate's number. */
  number: string;
  proformaId: string;
  existingEstimateId?: string | null;
  learner: { name: string; email: string | null; nric: string | null; nationality?: string | null; dateOfBirth?: string | null };
  course: { title: string; code: string | null; runId: string | null; startDate: string | null; endDate: string | null; ibf: boolean };
  /** The course record's fee facts: fee before GST, its GST rate (else the tenant's), its net fees after funding. */
  fee: { feeExGst: unknown; taxPercent: unknown; tenantGstRate: unknown; afterNormal: unknown; afterMces: unknown };
}

export interface ProformaEstimateResult {
  estimate: QboEstimate;
  pdf: Buffer;
  /** The Estimate's figures; GST and the net fee as QuickBooks worked them out. */
  amounts: ProformaAmounts;
}

export async function upsertProformaEstimate(req: ProformaEstimateRequest): Promise<ProformaEstimateResult> {
  // Work out the fee: course fee, less the WSQ subsidy (none for a foreigner, MCES for a Citizen aged 40+).
  const level = fundingLevel({
    nric: req.learner.nric, nationality: req.learner.nationality, dateOfBirth: req.learner.dateOfBirth, courseStart: req.course.startDate,
  });
  const fee = proformaAmounts({ ...req.fee, level, ibf: req.course.ibf });
  if (!(fee.fee > 0)) throw new Error(`Course ${req.course.code || req.course.title} has no course fee`);
  const notes = [
    `The ${req.course.ibf ? 'IBF-STS' : 'WSQ'} subsidy is an estimate from your residency and age; SSG confirms it when you are enrolled.`,
    'This proforma invoice is for your SkillsFuture Credit claim: submit the claim on MySkillsFuture for this course and class, for up to the net fee to pay.',
    'This is a proforma invoice, not a tax invoice. The tax invoice is issued after enrolment.',
  ];

  const courseItem = await qboFindItemBySku(undefined, req.course.code || '');
  const courseItemId = courseItem?.id ?? process.env.QBO_DEFAULT_ITEM_REF ?? null;
  if (!courseItemId) throw new Error(`QuickBooks has no product with SKU ${req.course.code || '(none)'}`);
  const family = detectFundingFamily(courseItem?.description, courseItem?.name, req.course.title);

  // The course line exactly as on the tax invoice: the product's Description box, filled in.
  const lineText = buildDirectApplicationCourseLine({
    id: req.proformaId, trainee_name: req.learner.name, trainee_email: req.learner.email, trainee_id: req.learner.nric,
    course_title: req.course.title, course_reference_number: req.course.code, course_start_date: req.course.startDate,
    course_end_date: req.course.endDate, course_run_id: req.course.runId, full_course_fee: fee.fee, gst: fee.gst,
    skillsfuture_subsidy: fee.grant, skillsfuture_credit: 0, grant_id: null, application_id: null, qb_customer_ref: null,
    bl_grant_id: null, bl_amount: null, other_grant_id: null, other_scheme_code: null, other_amount: null,
  }, courseItem, family);

  // Less the WSQ subsidy: on the funding product, worded by its own Description box like the invoice.
  let grant: { itemId: string; itemName?: string; lineText?: string | null } | null = null;
  if (fee.grant > 0) {
    const name = proformaGrantItemName(fee.level, family);
    const item = await qboFindItemByName(undefined, name).catch(() => null);
    if (item?.id) {
      const built = buildInvoiceLineText({ productDescription: item.description, fields: [], fallbackHeading: fee.grantLabel || 'Less: WSQ Subsidy' });
      grant = { itemId: item.id, itemName: item.name, lineText: built.text };
    } else {
      console.warn(`[proforma estimate] No QuickBooks product "${name}": the subsidy line goes on the course product.`);
    }
  }

  const txnDate = getLocalYMD(new Date());
  const body = proformaEstimateBody({
    number: req.number,
    txnDate,
    expiryDate: plusDays(txnDate, PROFORMA_VALID_DAYS),
    customerId: await proformaCustomerId(),
    learner: { name: req.learner.name, email: req.learner.email },
    course: { itemId: courseItemId, itemName: courseItem?.name, lineText },
    grant,
    taxGst: await qboResolveInvoiceLineTaxCodeRef(undefined),
    taxOos: await qboResolveOosTaxCodeRef(undefined),
    amounts: fee,
    memo: notes.join('\n'),
    privateNote: `TMS proforma ${req.proformaId} (Proforma Invoice Subflow)`,
  });

  // One Estimate per proforma: the stored one, else one an earlier attempt made but did not record.
  let current: QboEstimate | null = null;
  if (req.existingEstimateId) current = await qboReadEstimate(undefined, req.existingEstimateId).catch(() => null);
  if (!current) current = await qboFindEstimateByDocNumber(undefined, req.number);
  const estimate = current?.id && current.syncToken != null
    ? await qboUpdateEstimate(undefined, current.id, current.syncToken, body)
    : await qboCreateEstimate(undefined, body);
  if (!estimate.id) throw new Error('QuickBooks returned no Estimate id');

  const pdf = await qboFetchEstimatePdf(undefined, estimate.id);
  const netFee = Math.round(estimate.totalAmt * 100) / 100;
  const gst = Math.round(estimate.totalTax * 100) / 100;
  if (Math.abs(netFee - fee.netFee) > 0.05) {
    console.warn(`[proforma estimate] ${req.number}: QuickBooks total ${netFee} differs from the worked-out ${fee.netFee}; the QuickBooks figure is kept.`);
  }
  return { estimate, pdf, amounts: { ...fee, gst: gst || fee.gst, netFee: netFee || fee.netFee } };
}

/** QuickBooks' PDF of a stored Estimate (the link reads it again when the stored copy is missing). */
export function fetchProformaEstimatePdf(estimateId: string): Promise<Buffer> {
  return qboFetchEstimatePdf(undefined, estimateId);
}
