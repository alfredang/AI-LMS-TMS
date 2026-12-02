import pool from '@/lib/db';
import { callQbProxyData as callQbProxy } from '@/lib/quickbooks/qbProxyClient';
import { realApplicationId } from '@/lib/daApplicationId';
import { verifySfcInvoiceMatch } from './sfcInvoiceVerify';

/**
 * Read-only QuickBooks lookups shared by the Bulk SFC upload (Stage 1), "Sync QB Invoice IDs"
 * and the "Generate SFC Invoice" guard. Nothing here ever writes to QuickBooks.
 *
 * Why this exists (batch 134, 02/12/2026):
 *  - A learner can have more than one DA application for the same enrolment (re-submitted
 *    application). Their SFC-CA invoice may be numbered with ANY of them (Zhan Qiuyun:
 *    application CA-2604-000370 in the LMS, invoice SFC-CA-2604-000422 in QB, paid). Looking
 *    only for `SFC-{current application id}` reported "no SFC invoice" and offered to create a
 *    duplicate.
 *  - Cached invoice ids go stale when an invoice is deleted / re-created in QB ("Object Not
 *    Found"); the doc number has to be searched again instead of giving up.
 *  - SFC payouts were received with either the Payout Request ID OR the Claim ID as the
 *    payment reference; checking only the payout id missed the second kind.
 */

const A = (x: any): any[] => (Array.isArray(x) ? x : x ? [x] : []);

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

function last6(id: string | null | undefined): string {
  const digits = String(id || '').replace(/\D/g, '');
  return digits.length >= 6 ? digits.slice(-6) : '';
}

function lineText(inv: any): string {
  return A(inv?.Line)
    .map((l: any) => String(l?.Description || ''))
    .join(' \n ')
    .toUpperCase();
}

export type QbInvoiceHit = { app: string; id: string; docNumber: string; balance: number; raw: any };

export type SfcLookupCache = {
  invoices: Map<string, Promise<any | null>>;
  paymentsByRef: Map<string, Promise<any[]>>;
};

export function newSfcLookupCache(): SfcLookupCache {
  return { invoices: new Map(), paymentsByRef: new Map() };
}

async function readInvoice(app: string, id: string, cache?: SfcLookupCache): Promise<any | null> {
  const key = `${app}|${id}`;
  const run = async () => {
    try {
      const data = await callQbProxy({ action: 'read', entity: 'invoice', id, app });
      const inv = data?.Invoice ?? data;
      return inv?.Id ? inv : null;
    } catch {
      return null;
    }
  };
  if (!cache) return run();
  if (!cache.invoices.has(key)) cache.invoices.set(key, run());
  return cache.invoices.get(key)!;
}

async function queryInvoicesByDocNumber(app: string, docNumber: string): Promise<any[]> {
  const safe = esc(String(docNumber || '').trim());
  if (!safe) return [];
  try {
    const data = await callQbProxy({
      action: 'query', entity: 'invoice', app,
      query: `SELECT * FROM Invoice WHERE DocNumber = '${safe}' MAXRESULTS 5`,
    });
    return A(data?.QueryResponse?.Invoice);
  } catch {
    return [];
  }
}

function toHit(app: string, inv: any): QbInvoiceHit {
  return {
    app,
    id: String(inv.Id),
    docNumber: String(inv.DocNumber || ''),
    balance: Number(inv.Balance ?? 0),
    raw: inv,
  };
}

/** Every real (non-placeholder) MySkillsFuture application id on this enrolment, `primary` first. */
export async function listEnrolmentApplicationIds(enrolmentId: string, primary?: string | null): Promise<string[]> {
  const out: string[] = [];
  const push = (v: string | null | undefined) => {
    const real = realApplicationId(v);
    if (real && !out.includes(real.toUpperCase())) out.push(real.toUpperCase());
  };
  push(primary);
  if (enrolmentId) {
    const r = await pool.query(
      `SELECT application_id FROM public.da_application
        WHERE LOWER(TRIM(COALESCE(enrolment_id,''))) = LOWER(TRIM($1::text))
        ORDER BY created_at DESC`,
      [enrolmentId]
    );
    for (const row of r.rows) push(row.application_id);
  }
  return out;
}

/** Stored da_application.sfc_invoice_id values for this enrolment (any of its DA rows). */
async function listStoredSfcInvoiceIds(enrolmentId: string): Promise<string[]> {
  if (!enrolmentId) return [];
  const r = await pool.query(
    `SELECT DISTINCT sfc_invoice_id::text AS id FROM public.da_application
      WHERE LOWER(TRIM(COALESCE(enrolment_id,''))) = LOWER(TRIM($1::text))
        AND NULLIF(TRIM(COALESCE(sfc_invoice_id::text,'')), '') IS NOT NULL`,
    [enrolmentId]
  );
  return r.rows.map((x: any) => String(x.id));
}

/** Does this SFC-CA (or claim-id-numbered) invoice belong to this enrolment, under any of its applications? */
async function sfcCaBelongsToEnrolment(
  inv: any,
  enrolmentId: string,
  applicationIds: string[],
  claimId: string | null,
  nric: string | null,
  courseRef: string | null
): Promise<boolean> {
  const ids = applicationIds.length > 0 ? applicationIds : [null];
  for (const appId of ids) {
    const v = await verifySfcInvoiceMatch({
      invoiceRaw: inv,
      docNumber: inv?.DocNumber ? String(inv.DocNumber) : null,
      matchedEnrolmentId: enrolmentId,
      excelNric: nric,
      excelCourseRef: courseRef,
      daApplicationId: appId,
      claimId,
    });
    if (v.ok) return true;
  }
  return false;
}

/**
 * The enrolment's existing SFC-CA invoice in QuickBooks, whichever of its application ids it was
 * numbered with. Tries `SFC-{id}` for every real application id on the enrolment, then any stored
 * da_application.sfc_invoice_id. Each candidate must pass verifySfcInvoiceMatch.
 * Returns `ambiguous` (never a guess) when two different invoices verify.
 */
export async function findSfcCaInvoiceForEnrolment(input: {
  apps: string[];
  enrolmentId: string;
  primaryApplicationId?: string | null;
  claimId?: string | null;
  nric?: string | null;
  courseRef?: string | null;
  cache?: SfcLookupCache;
}): Promise<{ hit: QbInvoiceHit | null; ambiguous: QbInvoiceHit[] }> {
  const enrolmentId = String(input.enrolmentId || '').trim();
  const applicationIds = await listEnrolmentApplicationIds(enrolmentId, input.primaryApplicationId);
  const found = new Map<string, QbInvoiceHit>();

  const consider = async (app: string, inv: any) => {
    if (!inv?.Id || found.has(`${app}|${inv.Id}`)) return;
    const doc = String(inv.DocNumber || '');
    if (!/^SFC-CA-/i.test(doc) && doc.toUpperCase() !== String(input.claimId || '').trim().toUpperCase()) return;
    if (await sfcCaBelongsToEnrolment(inv, enrolmentId, applicationIds, input.claimId ?? null, input.nric ?? null, input.courseRef ?? null)) {
      found.set(`${app}|${inv.Id}`, toHit(app, inv));
    }
  };

  for (const app of input.apps) {
    for (const appId of applicationIds) {
      for (const inv of await queryInvoicesByDocNumber(app, `SFC-${appId}`)) await consider(app, inv);
    }
    for (const id of await listStoredSfcInvoiceIds(enrolmentId)) {
      await consider(app, await readInvoice(app, id, input.cache));
    }
    if (found.size > 0) break;
  }

  const list = Array.from(found.values());
  if (list.length === 1) return { hit: list[0], ambiguous: [] };
  return { hit: null, ambiguous: list.length > 1 ? list : [] };
}

/** Re-find an invoice by its DocNumber after its cached id stopped existing in QB. */
export async function findInvoiceByDocNumber(apps: string[], docNumber: string | null | undefined): Promise<QbInvoiceHit | null> {
  const doc = String(docNumber || '').replace(/\s*\(.*\)\s*$/, '').trim();
  if (!doc) return null;
  for (const app of apps) {
    const rows = await queryInvoicesByDocNumber(app, doc);
    if (rows.length === 1) return toHit(app, rows[0]);
    if (rows.length > 1) return null; // duplicate DocNumbers — never guess
  }
  return null;
}

async function paymentsByRef(app: string, ref: string, cache: SfcLookupCache): Promise<any[]> {
  const key = `${app}|${ref}`;
  if (!cache.paymentsByRef.has(key)) {
    cache.paymentsByRef.set(key, (async () => {
      const out: any[] = [];
      try {
        for (let start = 1; ; start += 1000) {
          const data = await callQbProxy({
            action: 'query', entity: 'payment', app,
            query: `SELECT * FROM Payment WHERE PaymentRefNum = '${esc(ref)}' STARTPOSITION ${start} MAXRESULTS 1000`,
          });
          const page = A(data?.QueryResponse?.Payment);
          out.push(...page);
          if (page.length < 1000) break;
        }
      } catch {
        // treat as no payments found for this ref
      }
      return out;
    })());
  }
  return cache.paymentsByRef.get(key)!;
}

export type ClaimReceipt = {
  app: string;
  invoiceId: string;
  docNumber: string;
  balance: number;
  paymentId: string;
  paymentDate: string | null;
  paymentRef: string;
};

/**
 * Has TPG's money for this claim already been received on one of THIS learner's invoices?
 * Looks for QB payments whose reference is the claim's Payout Request ID or its Claim ID, with a
 * line of exactly the claim amount, linked to:
 *   - an SFC-CA (or claim-id-numbered) invoice that verifies for this enrolment under any of its
 *     application ids, or
 *   - a TC invoice that verifies strictly (NRIC + course ref + date + run), or whose DocNumber ends
 *     with this enrolment's own 6 digits AND whose text carries this learner's NRIC (last 4) and
 *     the course reference.
 * Returns every distinct receipt found; the caller treats exactly one as "already received" and
 * more than one as something a person must look at (money recorded twice).
 */
export async function findClaimReceipts(input: {
  apps: string[];
  payoutRequestId: string | null;
  claimId: string | null;
  claimAmount: number;
  enrolmentId: string;
  primaryApplicationId?: string | null;
  nric: string | null;
  courseRef: string | null;
  courseStartDateIso: string | null;
  courseRunId: string | null;
  cache: SfcLookupCache;
}): Promise<ClaimReceipt[]> {
  const refs = Array.from(new Set([input.payoutRequestId, input.claimId].map((r) => String(r || '').trim()).filter(Boolean)));
  if (refs.length === 0 || !(input.claimAmount > 0) || !input.enrolmentId) return [];
  const applicationIds = await listEnrolmentApplicationIds(input.enrolmentId, input.primaryApplicationId);
  const enrLast6 = last6(input.enrolmentId);
  const nric4 = String(input.nric || '').trim().toUpperCase().slice(-4);
  const courseRef = String(input.courseRef || '').trim().toUpperCase();

  const hits = new Map<string, ClaimReceipt>();
  for (const app of input.apps) {
    for (const ref of refs) {
      for (const p of await paymentsByRef(app, ref, input.cache)) {
        for (const ln of A(p?.Line)) {
          if (Math.abs(Number(ln?.Amount) - input.claimAmount) > 0.005) continue;
          for (const t of A(ln?.LinkedTxn)) {
            if (String(t?.TxnType || '') !== 'Invoice') continue;
            const inv = await readInvoice(app, String(t.TxnId), input.cache);
            if (!inv) continue;
            const doc = String(inv.DocNumber || '');
            let belongs = false;
            if (/^SFC-CA-/i.test(doc) || (input.claimId && doc.toUpperCase() === String(input.claimId).toUpperCase())) {
              belongs = await sfcCaBelongsToEnrolment(inv, input.enrolmentId, applicationIds, input.claimId, input.nric, input.courseRef);
            } else if (/^TC/i.test(doc)) {
              if (input.courseStartDateIso && input.courseRunId) {
                const strict = await verifySfcInvoiceMatch({
                  invoiceRaw: inv, docNumber: doc, matchedEnrolmentId: input.enrolmentId,
                  excelNric: input.nric, excelCourseRef: input.courseRef,
                  courseStartDateIso: input.courseStartDateIso, courseRunId: input.courseRunId,
                });
                belongs = strict.ok;
              }
              if (!belongs && enrLast6 && last6(doc) === enrLast6 && /^TC\d{2}-\d{4}-\d{6}$/i.test(doc)) {
                const text = lineText(inv);
                belongs = !!nric4 && text.includes(nric4) && !!courseRef && text.includes(courseRef);
              }
            }
            if (!belongs) continue;
            const key = `${app}|${inv.Id}|${p.Id}`;
            if (!hits.has(key)) {
              hits.set(key, {
                app,
                invoiceId: String(inv.Id),
                docNumber: doc,
                balance: Number(inv.Balance ?? 0),
                paymentId: String(p.Id),
                paymentDate: p?.TxnDate ? String(p.TxnDate) : null,
                paymentRef: ref,
              });
            }
          }
        }
      }
    }
    if (hits.size > 0) break;
  }
  return Array.from(hits.values());
}

export function describeReceipt(r: ClaimReceipt, claimAmount: number): string {
  return `${r.docNumber} (QB payment ${r.paymentId}${r.paymentDate ? ` on ${r.paymentDate}` : ''}, ref ${r.paymentRef}, $${claimAmount.toFixed(2)})`;
}
