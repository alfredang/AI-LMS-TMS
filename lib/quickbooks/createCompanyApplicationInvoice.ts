/**
 * Build + POST a QuickBooks invoice for a Company Application group.
 *
 * One invoice per (employer, course) group. Lines:
 *   1. Course fee — qty = N learners, rate = per-learner fee, participant
 *      names listed in description. GST 9% SR.
 *   2..N+1. One negative line per grant scheme (Baseline / MCES / SMEs / etc.)
 *      with grant refs listed in description. Out of Scope.
 *
 * Customer is resolved by `DisplayName = employer_org_name`. If the employer
 * genuinely isn't in QuickBooks yet (after alias / exact / UEN / fuzzy lookup),
 * we AUTO-CREATE the customer — richly populated from the application's employer
 * details (company name / contact / email / phone) so it isn't a bare shell —
 * and persist a UEN→DisplayName alias so future runs match instantly. An
 * *ambiguous* fuzzy match still throws (we won't risk creating a duplicate).
 *
 * Terms depend on prior QBO invoice history with this employer:
 *   - returning customer (≥1 prior invoice) → 30 Days Term
 *   - brand-new customer (no prior invoices) → 14 Days Term
 * BillEmail is the employer's contact email from the Excel (not whatever's
 * stored on the QBO customer record).
 *
 * QBO auto-assigns the DocNumber; we store whatever comes back.
 */

import pool from '../db';
import { escapeQboQueryLiteral } from './qboQueryLiteral';
import { assertGrantFeeConsistency } from './assertGrantFeeConsistency';
import { callQbProxy } from './qbProxyClient';
import { appendPipelineWarning } from '../companyApplicationsTable';
import { findEmployerQboDisplayNameByUen, upsertEmployerQboAlias } from '../employerQboAliasTable';
import { refreshGrantsForEnrolments } from '../services/billingSync';
import {
  buildCaGrantInvoicePdfFileName,
  createCompanyApplicationGrantInvoice,
} from './createCompanyApplicationGrantInvoice';
import { processSfecInvoicesForGroup } from './createCompanyApplicationSfecInvoice';
import { driveFileExists, uploadInvoicePdfToDrive } from '../services/invoiceDriveUpload';
import { lookupAcraEntity, acraAddressFields } from '../services/acraEntityLookup';
import { findEnrolmentsAwaitingGrants } from '../services/caExistingInvoice';
import { deleteQboInvoice, readQboInvoiceLifecycle } from './voidCompanyApplicationInvoice';
import { caInvoiceBelongsTo } from './invoiceOwnership';
import {
  buildInvoiceLineText,
  COURSE_LINE_HEADING_PREFIX,
  detectFundingFamily,
  resolveFundingItemName,
  type FundingFamily,
} from './invoiceLineText';
import {
  qboFetchInvoicePdf,
  qboFindCustomerByName,
  qboFindInvoiceByDocNumber,
  qboFindInvoiceByDocNumberLike,
  qboFindItemByName,
  qboFindItemBySku,
  qboFindOrCreateCompanyCustomer,
  qboFindTermByName,
  qboGetDefaultInvoiceEmailFields,
  qboQuery,
  qboResolveInvoiceLineTaxCodeRef,
  qboResolveOosTaxCodeRef,
} from '../services/qboInvoiceService';

// Term rule for the main tax invoice:
//   - returning employer (any prior QBO invoice) → "30 Days Term" (DueDate = +30d)
//   - brand-new employer (no prior invoices)     → "14 Days Term" (DueDate = +14d)
// Both term names must exist as Sales Terms in QuickBooks (Lists → All Lists →
// Terms). Invoice generation throws with a clear "Term not found" error if
// either is missing.
const CA_TERM_NAME_EXISTING = '30 Days Term';
const CA_TERM_NAME_NEW = '14 Days Term';
const CA_DUE_DAYS_EXISTING = 30;
const CA_DUE_DAYS_NEW = 14;

function buildCaInvoicePdfFileName(docNumber: string | null | undefined, invoiceId: string): string {
  const raw = String(docNumber || invoiceId || '').trim() || 'invoice';
  return `CA_QB_invoice_${raw}`;
}

/**
 * Returns true if the QBO customer already has at least one invoice (any
 * status, any date). Used to pick the term + due-date rule:
 *   - has prior invoice → returning customer → 30 Days Term
 *   - no prior invoice  → brand-new customer  → 14 Days Term
 * Errors are treated as "has history" so a transient QBO probe failure
 * doesn't hand a returning customer the tighter 14-day window.
 */
async function customerHasPriorQboInvoices(customerId: string): Promise<boolean> {
  const safe = escapeQboQueryLiteral(String(customerId || '').trim());
  if (!safe) return true;
  try {
    const data = await qboQuery(
      undefined,
      `SELECT Id FROM Invoice WHERE CustomerRef = '${safe}' MAXRESULTS 1`
    );
    const inv = data?.QueryResponse?.Invoice;
    const rows = Array.isArray(inv) ? inv : inv ? [inv] : [];
    return rows.length > 0;
  } catch (err) {
    console.warn('[ca-invoice] Failed to check customer invoice history (assuming existing):', err instanceof Error ? err.message : err);
    return true;
  }
}

/**
 * QBO "ValidationFault / Error code 610 / Object Not Found" → the entity we
 * referenced has been deleted or made inactive. Used to distinguish a stale-
 * id situation (clear + regenerate) from a transient failure (skip + retry).
 */
function isQboObjectNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err || '');
  return /\bObject Not Found\b/i.test(message) || /\(code 610\)/i.test(message) || /\berror 610\b/i.test(message);
}

/**
 * Per-group invoice DocNumber, mirroring the DA format `TC{yy}-{mmdd}-{last6}`.
 * The suffix is the last 6 chars of the alphabetically smallest enrolment_id in
 * the group — stable across re-runs (sort is deterministic) and unique per
 * (employer, course-run) because each group has distinct ENR- references.
 */
function buildCaDocNumber(enrolmentIds: string[], now: Date = new Date()): { docNumber: string; suffix: string } {
  const sorted = enrolmentIds
    .map(s => String(s || '').trim())
    .filter(s => /^ENR-/i.test(s))
    .sort();
  if (sorted.length === 0) {
    throw new Error('Cannot build CA DocNumber: no valid ENR- enrolment IDs in group');
  }
  const suffix = sorted[0].slice(-6).toUpperCase();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return { docNumber: `TC${yy}-${mm}${dd}-${suffix}`, suffix };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Which funding product a scheme bills against, for this course's family.
 *
 * Was hardcoded to the WSQ products, so a company invoice for a renewed CASL
 * course deducted against `WSQ Funding (Baseline)` and read "WSQ" throughout.
 * Now shares resolveFundingItemName with the Direct Application path, which
 * only ever returns one of the six products that exist in the realm.
 */
function resolveGrantItemName(opts: {
  family: FundingFamily;
  fundingSchemeCode?: string | null;
  fundingSchemeDescription?: string | null;
}): string {
  return resolveFundingItemName(opts);
}

function resolveSchemeLabel(opts: {
  fundingSchemeCode?: string | null;
  fundingSchemeDescription?: string | null;
}): string {
  const haystack = `${opts.fundingSchemeCode || ''} ${opts.fundingSchemeDescription || ''}`.toLowerCase();
  if (/baseline|\bbl\b/.test(haystack)) return 'Baseline';
  const desc = (opts.fundingSchemeDescription || '').trim();
  if (desc) return desc;
  return 'Enhanced Training Support for SMEs';
}

function maskNric(value: string | null | undefined): string {
  const raw = String(value || '').trim();
  if (!raw) return '-';
  if (raw.length <= 4) return raw;
  return 'X'.repeat(raw.length - 4) + raw.slice(-4);
}

function parseIsoDateUtc(s: string | Date | null | undefined): { d: number; m: number; y: number } | null {
  if (!s) return null;
  const date = s instanceof Date ? s : new Date(s);
  if (Number.isNaN(date.getTime())) return null;
  return {
    d: date.getUTCDate(),
    m: date.getUTCMonth(),
    y: date.getUTCFullYear(),
  };
}

function formatCourseDateRange(
  startStr: string | Date | null | undefined,
  endStr: string | Date | null | undefined
): string {
  const start = parseIsoDateUtc(startStr);
  if (!start) return '';
  const end = parseIsoDateUtc(endStr);

  if (!end || (end.d === start.d && end.m === start.m && end.y === start.y)) {
    return `${start.d} ${SHORT_MONTHS[start.m]} ${start.y}`;
  }
  if (start.m === end.m && start.y === end.y) {
    return `${start.d}-${end.d} ${SHORT_MONTHS[start.m]} ${start.y}`;
  }
  if (start.y === end.y) {
    return `${start.d} ${SHORT_MONTHS[start.m]} - ${end.d} ${SHORT_MONTHS[end.m]} ${start.y}`;
  }
  return `${start.d} ${SHORT_MONTHS[start.m]} ${start.y} - ${end.d} ${SHORT_MONTHS[end.m]} ${end.y}`;
}

function escapeQboLiteral(value: string): string {
  return escapeQboQueryLiteral(value);
}

// ─── Fuzzy QBO customer matcher ──────────────────────────────────────────────
// Used when the Excel name doesn't match any QBO customer exactly. Pulls the
// full customer list once (in-memory cache, 15min TTL), scores each candidate,
// and accepts the top hit only when it has a clear lead. Successful matches
// are auto-persisted to employer_qbo_alias so the next invoice for the same
// UEN skips the scan.

interface QboCustomerSummary {
  id: string;
  displayName: string;
  companyName: string;
  printOnCheckName: string;
  fullyQualifiedName: string;
  notes: string;
  addressLines: string;
}

let cachedQboCustomers: { rows: QboCustomerSummary[]; fetchedAt: number } | null = null;
const QBO_CUSTOMER_CACHE_TTL_MS = 15 * 60 * 1000;
const QBO_CUSTOMER_PAGE_SIZE = 1000;
const QBO_CUSTOMER_HARD_CAP = 10000;

// Tokens we strip before acronym / distinctive-token matching — too common to
// be discriminating across Singapore company names.
const COMPANY_NAME_STOPWORDS = new Set([
  'pte', 'ltd', 'limited', 'company', 'co', 'corp', 'corporation', 'inc',
  'and', 'the', 'of', 'for', 'in', 'at', 'by', 'to', 'sg', 'singapore', 'group',
  'holdings', 'services', 'service', 'global', 'international',
]);

// Score thresholds. Tuned conservatively because a wrong match invoices the
// wrong customer; we'd rather fall through to the error path than guess.
const FUZZY_MIN_SCORE = 50;
const FUZZY_MIN_LEAD = 20;

async function fetchAllQboCustomers(): Promise<QboCustomerSummary[]> {
  if (cachedQboCustomers && Date.now() - cachedQboCustomers.fetchedAt < QBO_CUSTOMER_CACHE_TTL_MS) {
    return cachedQboCustomers.rows;
  }

  const all: QboCustomerSummary[] = [];
  let position = 1;
  while (position <= QBO_CUSTOMER_HARD_CAP) {
    const data = await qboQuery(
      undefined,
      `SELECT * FROM Customer STARTPOSITION ${position} MAXRESULTS ${QBO_CUSTOMER_PAGE_SIZE}`
    );
    const raw = data?.QueryResponse?.Customer;
    const rows = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (rows.length === 0) break;
    for (const c of rows) {
      if (!c?.Id) continue;
      const billAddr = c.BillAddr || {};
      const shipAddr = c.ShipAddr || {};
      const addressParts: string[] = [];
      for (const a of [billAddr, shipAddr]) {
        for (const k of ['Line1', 'Line2', 'Line3', 'Line4', 'Line5', 'City', 'PostalCode', 'CountrySubDivisionCode']) {
          if (a?.[k]) addressParts.push(String(a[k]));
        }
      }
      all.push({
        id: String(c.Id),
        displayName: String(c.DisplayName || ''),
        companyName: String(c.CompanyName || ''),
        printOnCheckName: String(c.PrintOnCheckName || ''),
        fullyQualifiedName: String(c.FullyQualifiedName || ''),
        notes: String(c.Notes || ''),
        addressLines: addressParts.join(' '),
      });
    }
    if (rows.length < QBO_CUSTOMER_PAGE_SIZE) break;
    position += rows.length;
  }

  if (position > QBO_CUSTOMER_HARD_CAP) {
    console.warn(`[ca-invoice] QBO customer scan hit ${QBO_CUSTOMER_HARD_CAP}-customer cap — fuzzy matcher may miss beyond this`);
  }

  cachedQboCustomers = { rows: all, fetchedAt: Date.now() };
  return all;
}

function tokenize(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
}

function meaningfulTokens(s: string): string[] {
  return tokenize(s).filter(t => t.length >= 4 && !COMPANY_NAME_STOPWORDS.has(t));
}

function acronymOf(name: string): string {
  return tokenize(name)
    .filter(t => !COMPANY_NAME_STOPWORDS.has(t))
    .map(t => t.charAt(0))
    .join('')
    .toUpperCase();
}

function looksLikeAcronym(s: string): boolean {
  const trimmed = s.trim();
  return trimmed.length >= 2 && trimmed.length <= 6 && /^[A-Z]+$/.test(trimmed);
}

function scoreCustomerMatch(excelName: string, uen: string, c: QboCustomerSummary): number {
  let score = 0;

  // UEN substring — UENs are unique, so any hit is decisive. Search every
  // visible string field, including Notes and address lines where admins
  // commonly stash UENs that aren't surfaced in DisplayName.
  if (uen) {
    const uenLower = uen.toLowerCase();
    const uenHaystack = [
      c.displayName, c.companyName, c.printOnCheckName,
      c.fullyQualifiedName, c.notes, c.addressLines,
    ].join(' ').toLowerCase();
    if (uenHaystack.includes(uenLower)) {
      score += 100;
    }
  }

  // Acronym-style match — "NUP" against (a) initials of multi-word names like
  // "National University Polyclinics", (b) names where "NUP" appears as a
  // whole token like "NUP Pte Ltd" / "NUP - Choa Chu Kang", or (c) names
  // where "NUP" is a substring anywhere in DisplayName/CompanyName/FQN/Notes.
  if (looksLikeAcronym(excelName)) {
    const target = excelName.trim().toUpperCase();
    const lower = target.toLowerCase();
    let acronymHit = 0;

    if (acronymOf(c.displayName) === target) acronymHit = 60;
    else if (c.companyName && acronymOf(c.companyName) === target) acronymHit = 60;
    else if (c.fullyQualifiedName && acronymOf(c.fullyQualifiedName) === target) acronymHit = 60;

    if (acronymHit === 0) {
      const allTokens = new Set([
        ...tokenize(c.displayName),
        ...tokenize(c.companyName),
        ...tokenize(c.fullyQualifiedName),
        ...tokenize(c.notes),
      ]);
      if (allTokens.has(lower)) acronymHit = 60;
    }

    if (acronymHit === 0) {
      const nameHaystack = `${c.displayName} ${c.companyName} ${c.fullyQualifiedName} ${c.notes}`.toLowerCase();
      if (nameHaystack.includes(lower)) acronymHit = 30;
    }

    score += acronymHit;
  }

  // Distinctive token containment — every ≥4-char non-stopword from the Excel
  // appears in the customer name. Full coverage scores higher than partial.
  const excelTokens = meaningfulTokens(excelName);
  if (excelTokens.length > 0) {
    const haystack = `${c.displayName} ${c.companyName} ${c.fullyQualifiedName} ${c.notes}`.toLowerCase();
    const hits = excelTokens.filter(t => haystack.includes(t)).length;
    if (hits === excelTokens.length) score += 30 * hits;
    else if (hits > 0) score += 15 * hits;
  }

  // Plain substring fallback for longer non-acronym names (≥4 chars to avoid
  // noise; short acronyms are already handled above).
  const excelLower = excelName.trim().toLowerCase();
  if (excelLower.length >= 4 && !looksLikeAcronym(excelName)) {
    const nameHaystack = `${c.displayName} ${c.companyName} ${c.fullyQualifiedName}`.toLowerCase();
    if (nameHaystack.includes(excelLower)) score += 25;
  }

  return score;
}

type FuzzyResult =
  | { kind: 'match'; id: string; displayName: string; score: number }
  | { kind: 'ambiguous'; candidates: Array<{ displayName: string; score: number }> }
  | { kind: 'none'; topCandidates: Array<{ displayName: string; score: number }> };

async function fuzzyResolveQboCustomer(opts: {
  employerOrgName: string;
  employerUen: string;
}): Promise<FuzzyResult> {
  const name = (opts.employerOrgName || '').trim();
  const uen = (opts.employerUen || '').trim();
  if (!name && !uen) return { kind: 'none', topCandidates: [] };

  let customers: QboCustomerSummary[];
  try {
    customers = await fetchAllQboCustomers();
  } catch (err) {
    console.warn('[ca-invoice] Fuzzy match: failed to list QBO customers:', err instanceof Error ? err.message : err);
    return { kind: 'none', topCandidates: [] };
  }
  if (customers.length === 0) return { kind: 'none', topCandidates: [] };

  const allScored = customers
    .map(c => ({ id: c.id, displayName: c.displayName, score: scoreCustomerMatch(name, uen, c) }))
    .filter(c => c.score > 0)
    .sort((a, b) => b.score - a.score);

  // Always log the top 5 — invaluable when matching fails and the admin needs
  // to see what's actually in QBO for this employer.
  const topForLog = allScored.slice(0, 5).map(c => `"${c.displayName}"=${c.score}`).join(', ');
  console.log(`[ca-invoice] Fuzzy scan for "${name}" (UEN ${uen}) — ${customers.length} customers scanned. Top scores: ${topForLog || '(none scored)'}`);

  const scored = allScored.filter(c => c.score >= FUZZY_MIN_SCORE);

  if (scored.length === 0) {
    return {
      kind: 'none',
      topCandidates: allScored.slice(0, 5).map(c => ({ displayName: c.displayName, score: c.score })),
    };
  }

  const best = scored[0];
  const runnerUp = scored[1]?.score ?? 0;

  if (best.score - runnerUp < FUZZY_MIN_LEAD) {
    return {
      kind: 'ambiguous',
      candidates: scored.slice(0, 3).map(c => ({ displayName: c.displayName, score: c.score })),
    };
  }

  return { kind: 'match', id: best.id, displayName: best.displayName, score: best.score };
}

async function searchQboCustomer(query: string): Promise<{ id: string; displayName: string } | null> {
  try {
    const data = await qboQuery(undefined, query);
    const raw = data?.QueryResponse?.Customer;
    const c = Array.isArray(raw) ? raw[0] : raw;
    if (!c?.Id) return null;
    return { id: String(c.Id), displayName: String(c.DisplayName || '') };
  } catch (err) {
    // Some realms / fields disallow LIKE — log and move on rather than fail
    // the whole invoice generation on a fallback miss.
    console.warn(`[ca-invoice] QBO customer search failed (continuing): ${query}`, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Resolve the QBO customer for a Company Application employer. The Excel may
 * use a short name like "NUP" while the QBO customer is "National University
 * Polyclinics" — so we widen the search beyond exact DisplayName.
 *
 * Order of attempts:
 *   1. Exact DisplayName match (the common case).
 *   2. Exact CompanyName match.
 *   3. UEN substring match across DisplayName, CompanyName, PrintOnCheckName,
 *      then Notes — UENs are unique enough that LIKE '%UEN%' is safe.
 *
 * Throws with a clear error pointing at the data fix if nothing matches.
 */
async function resolveEmployerCustomerRef(opts: {
  employerOrgName: string;
  employerUen: string;
  employerContactEmail?: string;
  employerContactName?: string;
  employerContactPhone?: string;
}): Promise<string> {
  const name = (opts.employerOrgName || '').trim();
  const uen = (opts.employerUen || '').trim();

  // 0. Admin-curated alias by UEN — bypass QBO search entirely when the Excel's
  //    short name (e.g. "NUP") can't be matched in QBO any other way. One row
  //    in employer_qbo_alias per awkward employer is all it takes.
  if (uen) {
    const aliasDisplayName = await findEmployerQboDisplayNameByUen(uen);
    if (aliasDisplayName) {
      const byAlias = await qboFindCustomerByName(undefined, aliasDisplayName);
      if (byAlias?.id) {
        console.log(`[ca-invoice] Matched employer via alias: UEN ${uen} → "${aliasDisplayName}"`);
        return byAlias.id;
      }
      console.warn(`[ca-invoice] Alias for UEN ${uen} points to "${aliasDisplayName}" but no such customer exists in QBO — falling through.`);
    }
  }

  if (name) {
    const byDisplay = await qboFindCustomerByName(undefined, name);
    if (byDisplay?.id) return byDisplay.id;

    const safeName = escapeQboLiteral(name);
    const byCompany = await searchQboCustomer(
      `SELECT * FROM Customer WHERE CompanyName = '${safeName}' MAXRESULTS 1`
    );
    if (byCompany?.id) return byCompany.id;
  }

  if (uen) {
    const safeUen = escapeQboLiteral(uen);
    // Notes intentionally excluded — QBO rejects it with QueryValidationError 4001
    // ("property 'Notes' is not queryable") so it'd burn an API call every time.
    const uenFields = ['DisplayName', 'CompanyName', 'PrintOnCheckName'];
    for (const field of uenFields) {
      const match = await searchQboCustomer(
        `SELECT * FROM Customer WHERE ${field} LIKE '%${safeUen}%' MAXRESULTS 1`
      );
      if (match?.id) {
        console.log(`[ca-invoice] Matched employer via UEN substring on ${field}: "${match.displayName}" (UEN ${uen})`);
        return match.id;
      }
    }
  }

  // Fuzzy fallback — scan all QBO customers and score by acronym / distinctive
  // tokens / substring. Auto-persists confident matches into employer_qbo_alias
  // so the next invoice for the same UEN hits the alias map (step 0) and skips
  // the scan entirely.
  const fuzzy = await fuzzyResolveQboCustomer({ employerOrgName: name, employerUen: uen });

  if (fuzzy.kind === 'match') {
    console.log(`[ca-invoice] Fuzzy-matched employer "${name}" (UEN ${uen}) → "${fuzzy.displayName}" (score ${fuzzy.score})`);
    if (uen) {
      try {
        await upsertEmployerQboAlias({
          employerUen: uen,
          qboDisplayName: fuzzy.displayName,
          note: `Auto-resolved from Excel name "${name}" (score ${fuzzy.score})`,
        });
      } catch (err) {
        console.warn('[ca-invoice] Failed to persist auto-resolved alias (non-fatal):', err instanceof Error ? err.message : err);
      }
    }
    return fuzzy.id;
  }

  if (fuzzy.kind === 'ambiguous') {
    const list = fuzzy.candidates.map((c, i) => `${i + 1}. "${c.displayName}" (score ${c.score})`).join('; ');
    throw new Error(
      `QuickBooks customer ambiguous for employer "${name || '?'}" (UEN ${uen || '?'}). Top candidates: ${list}. Resolve by renaming one to match "${name}" exactly, or appending UEN "${uen}" to its DisplayName/CompanyName in QBO.`
    );
  }

  // fuzzy.kind === 'none' — the employer genuinely isn't in QuickBooks yet.
  // Auto-create the customer so the consolidated invoice can still be generated
  // instead of failing. Populated richly from the application's employer details
  // (company name / contact / email / phone) so it isn't a bare shell. A UEN
  // alias is persisted so the next run for this employer matches via step 0.
  //
  // NOTE: this reverses the old "throw rather than auto-create" behaviour — see
  // the file header. We only reach here after exhaustive lookup AND a non-
  // ambiguous fuzzy result, so the risk of creating a duplicate is low; a
  // typo'd employer name would still create a slightly-wrong customer, which is
  // the accepted trade-off for auto-generating the invoice.
  if (name) {
    try {
      // A brand-new customer is created with whatever we know, and until now
      // that did not include an address — so its invoices printed a company
      // name over empty space. ACRA's open register turns the UEN we already
      // hold into a street and postal code. Best effort throughout: a failed
      // or unknown lookup simply creates the customer as before.
      let billAddr: Record<string, string> | null = null;
      if (uen) {
        const entity = await lookupAcraEntity(uen);
        billAddr = acraAddressFields(entity);
        if (entity && entity.status && !/^registered$/i.test(entity.status)) {
          console.warn(
            `[ca-invoice] ACRA reports "${entity.entityName}" (UEN ${uen}) as "${entity.status}" — invoicing an employer that is no longer registered.`
          );
        }
        if (billAddr) {
          console.log(`[ca-invoice] Address for UEN ${uen} from ACRA: ${billAddr.Line2 || ''} ${billAddr.PostalCode || ''}`.trim());
        }
      }

      const newCustomerId = await qboFindOrCreateCompanyCustomer(undefined, {
        displayName: name,
        companyName: name,
        email: opts.employerContactEmail,
        phone: opts.employerContactPhone,
        contactName: opts.employerContactName,
        billAddr,
      });
      console.log(`[ca-invoice] Auto-created QBO customer for new employer "${name}" (UEN ${uen || '—'}) → id ${newCustomerId}`);
      if (uen) {
        try {
          await upsertEmployerQboAlias({
            employerUen: uen,
            qboDisplayName: name,
            note: `Auto-created QBO customer from CA enrolment for "${name}"`,
          });
        } catch (err) {
          console.warn('[ca-invoice] Failed to persist alias after auto-create (non-fatal):', err instanceof Error ? err.message : err);
        }
      }
      return newCustomerId;
    } catch (createErr) {
      console.error('[ca-invoice] Auto-create of QBO customer failed — falling back to not-found error:', createErr instanceof Error ? createErr.message : createErr);
      // fall through to the not-found throw so the group is surfaced for rescue
    }
  }

  // Auto-create unavailable (no employer name) or failed — surface the original
  // not-found error with the top weak candidates so the admin can act.
  const hints = fuzzy.topCandidates.length > 0
    ? ` Closest names in QBO (all below confidence threshold): ${fuzzy.topCandidates.map((c, i) => `${i + 1}. "${c.displayName}" (score ${c.score})`).join('; ')}.`
    : '';
  throw new Error(
    `QuickBooks customer not found for employer "${name || '?'}" (UEN ${uen || '?'}). Tried alias map, exact DisplayName/CompanyName, UEN substring, and fuzzy scoring against all QBO customers.${hints} Fix: rename the matching QBO customer to "${name}" exactly, or append UEN "${uen}" to its DisplayName / CompanyName.`
  );
}

/**
 * Build the invoice's BILL TO block for a Company Application.
 *
 * QBO customers for employers are often auto-created (or were created by hand)
 * with the contact person's name as the first billing-address line, so the
 * printed invoice read "Kenneth Ong / MacDermid Performance Solutions". For a
 * company invoice the employer's organisation must be the name being billed, so
 * we compose BillAddr ourselves:
 *
 *   Line1 = employer organisation name (always)
 *   Line2+ = the customer's existing address lines, minus any line that is just
 *            the contact person's name or a repeat of the company name
 *
 * The street/city/postal fields are carried over untouched — this only changes
 * WHO is billed, not WHERE. If the customer can't be read we still force the
 * company name onto Line1 and blank the rest rather than let a person's name
 * print. Line2–5 are always sent (blank when unused) so QBO doesn't merge in
 * stale lines from the customer record.
 */
const BILL_ADDR_LINE_KEYS = ['Line1', 'Line2', 'Line3', 'Line4', 'Line5'] as const;
const BILL_ADDR_PLACE_KEYS = ['City', 'CountrySubDivisionCode', 'PostalCode', 'Country'] as const;

function normaliseAddrLine(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * The BILL TO for a Company Application invoice.
 *
 * Name: the registered name from ACRA, by UEN. If ACRA has none, the QuickBooks
 * customer linked to the UEN is used. The application's employer name is never
 * printed, so a stale or differently-worded name on the application cannot reach
 * the learner's invoice.
 *
 * Address: the registered address from ACRA, by UEN. Only if ACRA has no address
 * for the UEN do we fall back to the customer's own stored address, and we log it.
 */
export async function buildEmployerBillAddr(opts: {
  customerRef: string;
  employerUen: string;
  employerContactName?: string;
}): Promise<Record<string, string>> {
  const addr: Record<string, string> = { Line1: '', Line2: '', Line3: '', Line4: '', Line5: '' };

  let customer: any = null;
  try {
    const safeId = escapeQboLiteral(String(opts.customerRef || ''));
    const data = await qboQuery(undefined, `SELECT * FROM Customer WHERE Id = '${safeId}' MAXRESULTS 1`);
    const raw = data?.QueryResponse?.Customer;
    customer = (Array.isArray(raw) ? raw[0] : raw) || null;
  } catch (err) {
    console.warn(
      `[ca-invoice] Could not read QBO customer ${opts.customerRef} for BillAddr:`,
      err instanceof Error ? err.message : err
    );
  }

  const uen = String(opts.employerUen || '').trim();
  const entity = uen ? await lookupAcraEntity(uen) : null;
  const acra = acraAddressFields(entity);

  // The registered name from ACRA. If ACRA has no name for the UEN, fall back to
  // the QuickBooks customer linked to it. Never the application's employer name.
  const acraName = String(entity?.entityName || '').trim();
  const company = acraName || String(customer?.CompanyName || customer?.DisplayName || '').trim();
  if (!company) {
    throw new Error(
      `Cannot generate CA invoice: no company name for UEN ${uen || '?'} from ACRA or QuickBooks. ` +
        'Check the UEN, or set the CompanyName on the QuickBooks customer, then Generate Invoice again.'
    );
  }

  let placeFields: Record<string, string> = {};
  let streetLines: string[] = [];
  if (acra) {
    placeFields = acra;
    if (acra.Line2) streetLines = [acra.Line2];
  } else {
    console.warn(
      `[ca-invoice] No ACRA address for UEN ${uen || '—'}; using the QBO customer's address for BillAddr.`
    );
    // Fallback only: keep the customer's address lines, minus any line that is the
    // company or a person's name, so no contact person prints as the bill-to.
    const src = customer?.BillAddr || {};
    const personKeys = new Set<string>();
    const addPerson = (v: string) => {
      const k = normaliseAddrLine(v);
      if (k) personKeys.add(k);
    };
    addPerson(String(opts.employerContactName || ''));
    addPerson([customer?.GivenName, customer?.MiddleName, customer?.FamilyName].filter(Boolean).join(' '));
    const companyKey = normaliseAddrLine(company);
    for (const key of BILL_ADDR_LINE_KEYS.slice(1)) {
      const value = String(src?.[key] || '').trim();
      if (!value) continue;
      const norm = normaliseAddrLine(value);
      if (norm === companyKey || personKeys.has(norm)) continue;
      streetLines.push(value);
    }
    for (const key of BILL_ADDR_PLACE_KEYS) {
      const value = String(src?.[key] || '').trim();
      if (value) placeFields[key] = value;
    }
  }

  addr.Line1 = company;
  streetLines.slice(0, BILL_ADDR_LINE_KEYS.length - 1).forEach((value, i) => {
    addr[BILL_ADDR_LINE_KEYS[i + 1]] = value;
  });
  for (const key of BILL_ADDR_PLACE_KEYS) {
    const value = String(placeFields[key] || '').trim();
    if (value) addr[key] = value;
  }

  return addr;
}

export interface CaInvoiceLearner {
  applicationId: string;
  fullName: string;
  nric: string;
  enrolmentId: string;
}

export interface CreateCaInvoiceInput {
  employerOrgName: string;
  employerUen: string;
  employerContactEmail: string;
  // Used only to richly populate a NEW QBO customer when the employer isn't in
  // QuickBooks yet (auto-create path). Ignored when the customer already exists.
  employerContactName?: string;
  employerContactPhone?: string;

  courseTitle: string;
  courseReferenceNumber: string;
  courseRunId: string;
  courseStartDate: string | Date | null;
  courseEndDate: string | Date | null;
  courseFee: number;

  learners: CaInvoiceLearner[];
}

export interface CreatedCaInvoice {
  invoiceId: string;
  docNumber: string;
  customerRef: string;
  subtotal: number;
  total: number;
}

export interface SchemeAggregate {
  itemName: string;
  schemeLabel: string;
  totalAmount: number;
  qty: number;
  grantRefs: string[];
}

async function fetchLearnerGrantTotals(
  enrolmentIds: string[]
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (enrolmentIds.length === 0) return totals;

  const normalisedIds = enrolmentIds.map(id => id.toLowerCase().trim());
  const result = await pool.query(
    `SELECT
       LOWER(TRIM(enrollment_id)) AS enrolment_key,
       SUM(CASE
         WHEN COALESCE(approved_grant_amount, 0) > 0 THEN approved_grant_amount
         ELSE COALESCE(estimated_grant_amount, 0)
       END)::float AS total_amt
     FROM public.ssg_grants
     WHERE LOWER(TRIM(enrollment_id)) = ANY($1::text[])
       AND COALESCE(status, '') <> 'Cancelled'
     GROUP BY LOWER(TRIM(enrollment_id))`,
    [normalisedIds]
  );
  for (const row of result.rows) {
    totals.set(String(row.enrolment_key), Number(row.total_amt) || 0);
  }
  return totals;
}

async function aggregateGrantsByScheme(
  enrolmentIds: string[],
  family: FundingFamily,
  courseFee: number
): Promise<SchemeAggregate[]> {
  if (enrolmentIds.length === 0) return [];

  // Pull the latest grants from SSG before reading — non-blocking on failure.
  try {
    await refreshGrantsForEnrolments(enrolmentIds);
  } catch (e) {
    console.warn('[createCompanyApplicationInvoice] Grant refresh failed (continuing with DB):', e);
  }

  const normalisedIds = enrolmentIds.map(id => id.toLowerCase().trim());

  const result = await pool.query(
    `SELECT
       enrollment_id,
       grant_id,
       (CASE
         WHEN COALESCE(approved_grant_amount, 0) > 0 THEN approved_grant_amount
         ELSE COALESCE(estimated_grant_amount, 0)
       END)::float AS amt,
       funding_scheme_code,
       funding_scheme_description,
       status
     FROM public.ssg_grants
     WHERE LOWER(TRIM(enrollment_id)) = ANY($1::text[])
       AND COALESCE(status, '') <> 'Cancelled'`,
    [normalisedIds]
  );

  // Bucket grants by enrolment_id so we can iterate in participant order
  // below. The SQL no longer carries ORDER BY because the next loop imposes
  // the order we actually want — the input enrolmentIds array. Caller
  // (createCompanyApplicationInvoice) pre-sorts that array by total grant
  // funding DESC with upload order as tiebreaker, so the grantRefs we emit
  // here naturally line up with the reordered Participant Name list.
  const grantsByEnrolment = new Map<string, typeof result.rows>();
  for (const row of result.rows) {
    const key = String(row.enrollment_id || '').toLowerCase().trim();
    if (!grantsByEnrolment.has(key)) grantsByEnrolment.set(key, []);
    grantsByEnrolment.get(key)!.push(row);
  }

  const byScheme = new Map<string, SchemeAggregate>();

  // Walk participants in their input (Excel) order. For each, push their
  // grants into the matching scheme aggregate. Result: grantRefs[N] in any
  // scheme block belongs to participant N from the Participant Name list —
  // a true 1↔1 mapping between the two numbered blocks on the invoice PDF.
  // (Caveat: a learner explicitly marked grant_ineligible contributes nothing
  // to any scheme, so the grant list packs up — there's no gap to preserve
  // strict positional alignment in mixed-eligibility groups. The
  // awaiting-grants guard upstream blocks mixed cases unless an admin has
  // explicitly opted in.)
  for (const enrolmentId of enrolmentIds) {
    const key = enrolmentId.toLowerCase().trim();
    const grants = grantsByEnrolment.get(key) || [];

    const lines = grants.flatMap(row => {
      const amt = Number(row.amt);
      if (!Number.isFinite(amt) || amt <= 0) return [];

      const itemName = resolveGrantItemName({
        family,
        fundingSchemeCode: row.funding_scheme_code,
        fundingSchemeDescription: row.funding_scheme_description,
      });
      return [{ row, amount: amt, itemName }];
    });
    assertGrantFeeConsistency(courseFee, enrolmentId, lines);

    for (const { row, amount, itemName } of lines) {
      const schemeLabel = resolveSchemeLabel({
        fundingSchemeCode: row.funding_scheme_code,
        fundingSchemeDescription: row.funding_scheme_description,
      });

      if (!byScheme.has(itemName)) {
        byScheme.set(itemName, {
          itemName,
          schemeLabel,
          totalAmount: 0,
          qty: 0,
          grantRefs: [],
        });
      }

      const agg = byScheme.get(itemName)!;
      agg.qty++;
      agg.totalAmount += amount;
      agg.grantRefs.push(String(row.grant_id || '-'));
    }
  }

  // Baseline must always render first on the invoice, then any other schemes
  // (ETSS/MCES/IBF STS). Map-insertion order is whichever scheme the first
  // participant happened to have first, which is not stable — sort explicitly.
  return Array.from(byScheme.values()).sort((a, b) => {
    // Match on the scheme, not a literal product name: the name is now
    // "WSQ Funding (Baseline)" or "CASL Funding (Baseline)" depending on the
    // course, and comparing against one of them silently stopped sorting.
    const aBaseline = /\(baseline\)/i.test(a.itemName) ? 0 : 1;
    const bBaseline = /\(baseline\)/i.test(b.itemName) ? 0 : 1;
    return aBaseline - bBaseline;
  });
}

/**
 * The course line, worded by the QuickBooks product.
 *
 * The title, its course code and the participant label all come from the
 * product's Description box; only the learner list, dates and run id are ours.
 * This is what makes a renewed course read "CASL - ..." without a deploy — the
 * hardcoded `WSQ - ` prefix it replaces was the reason company invoices for
 * CASL courses were labelled WSQ.
 *
 * Participants stay on one line each ("1. NAME (XXXXX123A)"), which keeps the
 * description compact for large groups.
 */
export function buildCourseLineDescription(
  input: CreateCaInvoiceInput,
  courseItem: { name?: string; description?: string | null } | null,
  family: FundingFamily
): string {
  const participants = input.learners
    .map((learner, i) => `${i + 1}. ${learner.fullName || '-'} (${maskNric(learner.nric)})`)
    .join('\n');
  const dateRange = formatCourseDateRange(input.courseStartDate, input.courseEndDate);

  const title = String(input.courseTitle || '').trim();
  const fallbackTitle = title.replace(/^(WSQ|CASL|IBF|Non-WSQ)\s*[-–]\s*/i, '');
  const fallbackHeading = input.courseReferenceNumber
    ? `${family} - ${fallbackTitle} (${input.courseReferenceNumber})`
    : `${family} - ${fallbackTitle}`;

  const built = buildInvoiceLineText({
    productDescription: courseItem?.description,
    fields: [
      { key: 'name', label: 'Participant Name', value: participants, block: true },
      { key: 'date', label: 'Course Date', value: dateRange },
      { key: 'run', label: 'Course Run', value: String(input.courseRunId || '') },
    ],
    fallbackHeading,
    expectedCode: input.courseReferenceNumber,
    headingPrefix: COURSE_LINE_HEADING_PREFIX,
  });

  if (built.source === 'fallback') {
    console.warn(
      `[ca-invoice] Course line built from LMS data for ${input.courseReferenceNumber}: ${built.reason}. ` +
        `Fix the Description on the QuickBooks product to control this wording.`
    );
  }
  return built.text;
}

/**
 * A funding deduction line, worded by its own QuickBooks product.
 *
 * The refs stay a numbered list under the product's own "Grant Ref #:" label,
 * positionally aligned with the participant list in the course line (grant 1
 * matches participant 1) as long as the group shares one scheme. Across-scheme
 * groups list per scheme, so alignment holds within each block.
 */
export function buildGrantLineDescription(
  scheme: SchemeAggregate,
  grantItem: { description?: string | null } | null,
  family: FundingFamily
): string {
  const refs = scheme.grantRefs.map((ref, i) => `${i + 1}. ${ref}`).join('\n');
  const built = buildInvoiceLineText({
    productDescription: grantItem?.description,
    fields: [{ key: 'grantRef', label: 'Grant Ref #', value: refs, block: true }],
    fallbackHeading: `Less: ${family} funding (${scheme.schemeLabel})`,
  });
  if (built.source === 'fallback') {
    console.warn(`[ca-invoice] Funding line built from LMS data for "${scheme.itemName}": ${built.reason}.`);
  }
  return built.text;
}

export async function createCompanyApplicationInvoice(
  input: CreateCaInvoiceInput
): Promise<CreatedCaInvoice> {
  if (!input.learners.length) {
    throw new Error('Cannot generate CA invoice: no learners in group');
  }
  if (!input.courseFee || input.courseFee <= 0) {
    throw new Error(
      `Cannot generate CA invoice: course fee is not set (got ${input.courseFee}). Configure course_fee on the course record.`
    );
  }
  if (!input.employerOrgName) {
    throw new Error('Cannot generate CA invoice: employer organization name missing');
  }
  if (!input.employerContactEmail) {
    throw new Error('Cannot generate CA invoice: employer contact email missing');
  }
  if (!input.courseReferenceNumber) {
    throw new Error('Cannot generate CA invoice: course reference number (TGS code) missing');
  }

  for (const l of input.learners) {
    if (!/^ENR-/i.test(l.enrolmentId || '')) {
      throw new Error(
        `Cannot generate CA invoice: learner "${l.fullName || l.applicationId}" is missing a real SSG enrolment ID (got "${l.enrolmentId || 'empty'}"). Enrol with SSG first.`
      );
    }
  }

  // Reorder participants so learners receiving more grant funding appear
  // first on the invoice (1. = top-funded, then descending). Tiebreaker
  // preserves the original upload order so two learners with identical
  // totals stay in their company_application created_at sequence. Doing
  // this BEFORE aggregateGrantsByScheme means the Grant Ref# list stays
  // positionally aligned with the new Participant Name list (since
  // aggregateGrantsByScheme walks enrolmentIds in the order it receives).
  const learnerGrantTotals = await fetchLearnerGrantTotals(
    input.learners.map(l => l.enrolmentId)
  );
  const learnersWithOrder = input.learners.map((learner, originalIdx) => ({
    learner,
    originalIdx,
    grantTotal: learnerGrantTotals.get(learner.enrolmentId.toLowerCase().trim()) ?? 0,
  }));
  learnersWithOrder.sort((a, b) => {
    if (b.grantTotal !== a.grantTotal) return b.grantTotal - a.grantTotal;
    return a.originalIdx - b.originalIdx;
  });
  input.learners = learnersWithOrder.map(x => x.learner);

  // The course product comes first. Besides pricing the line it decides the
  // FUNDING FAMILY — whether this group's grants bill against the WSQ or the
  // CASL products — read from the product's own title rather than our course
  // table, so a course renewed with SSG takes effect as soon as QuickBooks is
  // right. (The lookup used to sit further down; it is only moved, not changed.)
  const courseItem = await qboFindItemBySku(undefined, input.courseReferenceNumber);
  if (!courseItem?.id) {
    throw new Error(
      `QBO item not found for SKU: ${input.courseReferenceNumber}. Create the product/service in QuickBooks first.`
    );
  }

  // The course line is priced from the LMS course record, but SSG works the
  // grant out from its own fee. When the LMS fee and the QuickBooks product
  // disagree, one of them is stale and the invoice would bill the wrong net —
  // TGS-2026065048 went out at $700 against SSG's $720, and TGS-2026064175 is
  // $350 in the LMS against $720. Stop before anything is created and say which
  // two numbers disagree; a product with no price set is not a disagreement.
  const productPrice = Number(courseItem.unitPrice || 0);
  if (productPrice > 0 && Math.abs(productPrice - input.courseFee) > 0.005) {
    throw new Error(
      `Course fee mismatch for ${input.courseReferenceNumber}: the LMS course fee is $${input.courseFee.toFixed(2)} ` +
      `but the QuickBooks product price is $${productPrice.toFixed(2)}. Check the fee on SSG, correct whichever ` +
      `is wrong, then Generate Invoice again.`
    );
  }

  const family: FundingFamily = detectFundingFamily(
    courseItem.description,
    courseItem.name,
    input.courseTitle
  );

  const enrolmentIds = input.learners.map(l => l.enrolmentId);
  const schemes = await aggregateGrantsByScheme(enrolmentIds, family, input.courseFee);

  const customerRef = await resolveEmployerCustomerRef({
    employerOrgName: input.employerOrgName,
    employerUen: input.employerUen,
    employerContactEmail: input.employerContactEmail,
    employerContactName: input.employerContactName,
    employerContactPhone: input.employerContactPhone,
  });

  // Pick the term based on whether this employer has any prior QBO invoice.
  //   - has history → 30 Days Term
  //   - first-ever invoice for this customer → 14 Days Term
  const hasPriorInvoices = await customerHasPriorQboInvoices(customerRef);
  const termName = hasPriorInvoices ? CA_TERM_NAME_EXISTING : CA_TERM_NAME_NEW;
  const dueDays = hasPriorInvoices ? CA_DUE_DAYS_EXISTING : CA_DUE_DAYS_NEW;
  const term = await qboFindTermByName(undefined, termName);
  if (!term?.id) {
    throw new Error(
      `QuickBooks Term "${termName}" not found. Create it in QBO (Lists → All Lists → Terms).`
    );
  }
  console.log(`[ca-invoice] Customer ${customerRef} → ${hasPriorInvoices ? 'has prior invoices' : 'no prior invoices (new)'} → using term "${termName}"`);

  const taxGst = await qboResolveInvoiceLineTaxCodeRef(undefined);
  const taxOos = await qboResolveOosTaxCodeRef(undefined);
  const defaultEmailFields = await qboGetDefaultInvoiceEmailFields(undefined);

  const qty = input.learners.length;
  const courseTotal = Number((qty * input.courseFee).toFixed(2));

  const lines: any[] = [];

  // Line 1 — course fee with participant breakdown in description.
  lines.push({
    DetailType: 'SalesItemLineDetail',
    Amount: courseTotal,
    Description: buildCourseLineDescription(input, courseItem, family),
    SalesItemLineDetail: {
      ItemRef: { value: courseItem.id, name: courseItem.name },
      Qty: qty,
      UnitPrice: input.courseFee,
      TaxCodeRef: { value: taxGst },
    },
  });

  // Lines 2+ — one per grant scheme aggregated across learners.
  for (const scheme of schemes) {
    const unitAmount = scheme.totalAmount / scheme.qty;
    const grantItem = await qboFindItemByName(undefined, scheme.itemName);
    const itemRef = grantItem?.id
      ? { value: grantItem.id, name: grantItem.name }
      : { value: courseItem.id, name: courseItem.name };

    lines.push({
      DetailType: 'SalesItemLineDetail',
      Amount: -Number(scheme.totalAmount.toFixed(2)),
      Description: buildGrantLineDescription(scheme, grantItem, family),
      SalesItemLineDetail: {
        ItemRef: itemRef,
        Qty: scheme.qty,
        UnitPrice: -Number(unitAmount.toFixed(2)),
        TaxCodeRef: { value: taxOos },
      },
    });
  }

  // Singapore calendar date, not UTC: the server runs in UTC, so an invoice
  // raised between 00:00 and 08:00 SGT was dated the day before (and its due
  // date with it). SGT has no daylight saving, so a fixed +8h is exact.
  const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
  const sgtToday = new Date(Date.now() + SGT_OFFSET_MS);
  const txnDate = sgtToday.toISOString().slice(0, 10);
  const dueDate = (() => {
    const d = new Date(sgtToday.getTime());
    d.setUTCDate(d.getUTCDate() + dueDays);
    return d.toISOString().slice(0, 10);
  })();

  // Stable DocNumber for this (employer, course-run) group. Built BEFORE the
  // QBO POST so we can also use it for orphan recovery — a network blip
  // between POST and DB save would otherwise create a duplicate invoice.
  const { docNumber, suffix } = buildCaDocNumber(enrolmentIds);

  // Orphan recovery — if a prior attempt already posted this invoice to QBO
  // but failed to persist locally, reuse it instead of creating a duplicate.
  //   1. Same DocNumber today
  //   2. LIKE search by the stable -{suffix} so a retry on a later day matches
  // `ignoreVoided` matters as soon as an invoice can be reissued: a voided
  // invoice keeps its DocNumber, so without this the search would adopt the
  // corpse and hand a zero-value invoice back to the whole group. The late
  // joiner replacement path deletes rather than voids for the same reason, but
  // an invoice voided by hand in QuickBooks would hit this too. Matches what
  // createDirectApplicationInvoice already does.
  // The suffix is the last 6 characters of an enrolment reference, and SSG
  // reuses those across periods, so a match is a CANDIDATE rather than an
  // answer. Adopting one unchecked hands this group an invoice raised for a
  // different group months earlier, and leaves this one unbilled. Only adopt
  // what the invoice identifies as ours: same course run, and at least one of
  // these learners named on it.
  const groupOwns = (candidate: { id: string; raw?: unknown } | null): boolean =>
    !!candidate?.id &&
    caInvoiceBelongsTo(candidate.raw, {
      courseRunId: input.courseRunId,
      learnerNames: input.learners.map(l => l.fullName),
    });

  const refuse = (candidate: { id: string; raw?: unknown } | null, how: string): null => {
    if (candidate?.id) {
      const doc = (candidate.raw as { DocNumber?: unknown } | null)?.DocNumber;
      console.warn(
        `[QBO CA invoice] Not adopting invoice ${candidate.id} (DocNumber ${String(doc ?? '?')}) found by ${how} ` +
          `for group ${input.employerUen}|${input.courseRunId}: nothing on it identifies this group. Raising a new invoice instead.`
      );
    }
    return null;
  };

  const candidateToday = await qboFindInvoiceByDocNumber(undefined, docNumber, { ignoreVoided: true });
  const existingToday = groupOwns(candidateToday)
    ? candidateToday
    : refuse(candidateToday, "today's document number");

  const candidateBySuffix = !existingToday?.id && suffix
    ? await qboFindInvoiceByDocNumberLike(undefined, `TC%-${suffix}`, { ignoreVoided: true })
    : null;
  const existingBySuffix = groupOwns(candidateBySuffix)
    ? candidateBySuffix
    : refuse(candidateBySuffix, 'the enrolment suffix');

  const orphan = existingToday ?? existingBySuffix;
  if (orphan?.id) {
    const orphanDocNumber = String(orphan.raw?.DocNumber || docNumber);
    console.log(`[QBO CA invoice] Reusing orphan invoice ${orphan.id} (DocNumber ${orphanDocNumber}) for group ${input.employerUen}|${input.courseRunId}`);
    const reusedDocNumber = orphanDocNumber;
    const subtotal = Number(
      (courseTotal - schemes.reduce((s, x) => s + x.totalAmount, 0)).toFixed(2)
    );
    const total = Number((subtotal * 1.09).toFixed(2));
    return {
      invoiceId: String(orphan.id),
      docNumber: String(reusedDocNumber),
      customerRef,
      subtotal,
      total,
    };
  }

  // BillAddr is billed to the EMPLOYER ORGANISATION, not the contact person —
  // see buildEmployerBillAddr(). ShipAddr is intentionally blanked: CA invoices
  // have no shipping concept, and QBO otherwise inherits the customer's default
  // ShipAddr and renders a "Shipping to" box on the PDF.
  const billAddr = await buildEmployerBillAddr({
    customerRef,
    employerUen: input.employerUen,
    employerContactName: input.employerContactName,
  });

  const invoiceBody = {
    CustomerRef: { value: customerRef },
    DocNumber: docNumber,
    BillEmail: { Address: input.employerContactEmail },
    BillAddr: billAddr,
    ShipAddr: {
      Line1: '',
      Line2: '',
      Line3: '',
      Line4: '',
      Line5: '',
    },
    ...defaultEmailFields,
    TxnDate: txnDate,
    DueDate: dueDate,
    SalesTermRef: { value: term.id },
    GlobalTaxCalculation: 'TaxExcluded',
    Line: lines,
  };

  console.log('[QBO CA invoice body]', JSON.stringify(invoiceBody, null, 2));

  const createResp = await callQbProxy({
    action: 'create',
    entity: 'invoice',
    body: invoiceBody,
  });

  const invoice = createResp.data?.Invoice;
  if (!invoice?.Id) {
    throw new Error('QB invoice create returned no Id');
  }

  const subtotal = Number(
    (courseTotal - schemes.reduce((s, x) => s + x.totalAmount, 0)).toFixed(2)
  );
  const total = Number(invoice.TotalAmt) || Number((subtotal * 1.09).toFixed(2));

  return {
    invoiceId: String(invoice.Id),
    docNumber: String(invoice.DocNumber || docNumber),
    customerRef,
    subtotal,
    total,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Group + generate flow — shared by manual API and auto-trigger after upload.
// ────────────────────────────────────────────────────────────────────────────

export interface GenerateInvoicesResult {
  generated: number;
  /** Total skipped (sum of skippedAlreadyInvoiced + skippedNotEnrolled + skippedAwaitingGrants). Kept for backwards-compat. */
  skipped: number;
  /** Groups that already have an invoice_id — re-running just self-heals Drive/grant invoices. */
  skippedAlreadyInvoiced: number;
  /** Groups where ≥1 learner is missing an ENR- enrolment ID. */
  skippedNotEnrolled: number;
  /** Groups where ≥1 learner is enrolled but has no positive ssg_grants row yet. */
  skippedAwaitingGrants: number;
  /** Learners the admin chose to bill by hand ("Enrol only") — never invoiced here. */
  skippedBilledManually: number;
  /**
   * Learners left off this run's invoices because they are not yet enrolled
   * with SSG and the caller passed `skipNotEnrolled`. Their classmates were
   * billed without them; they stay un-invoiced and are billed later (as a late
   * joiner) once SSG accepts the enrolment.
   */
  skippedNotEnrolledLearners: Array<{
    applicationId: string;
    name: string;
    employerOrgName: string;
    courseRunId: string;
    reason: string;
  }>;
  /** Groups where an existing invoice was deleted and reissued to cover a late joiner. */
  replacedGroups: number;
  failed: number;
  errors: Array<{
    groupKey: string;
    employerUen: string;
    employerOrgName: string;
    courseRunId: string;
    error: string;
    /** True when the failure was specifically the QBO customer lookup, so the UI can offer a "Search QBO & Link" rescue. */
    isCustomerNotFound: boolean;
    /** True when the group was held back because >=1 learner is not yet SSG-enrolled, so the UI can offer to bill the rest. */
    isNotEnrolled?: boolean;
  }>;
}

const CUSTOMER_NOT_FOUND_MARKERS = [
  'QuickBooks customer not found',
  'QuickBooks customer ambiguous',
];

function isCustomerLookupError(message: string): boolean {
  return CUSTOMER_NOT_FOUND_MARKERS.some(marker => message.includes(marker));
}

/**
 * Billing granularity for a Generate Invoice run.
 *
 *  - `consolidated` (default): one QBO invoice per (employer_uen,
 *    course_run_id) — every selected learner from the same employer on the
 *    same run lands on a single tax invoice. This is what the automated
 *    pipeline uses.
 *  - `per-learner`: one QBO invoice per learner. Admin sometimes needs to bill
 *    a single person on their own (a late joiner, or an employer who wants the
 *    learners split), which a consolidated run can't express.
 *
 * The mode only changes how selected rows are grouped — every downstream
 * guard (enrolment, grant, idempotency) is unchanged and still runs per group.
 */
export type InvoiceGenerationMode = 'consolidated' | 'per-learner';

/**
 * Every column the invoice builder needs for a Company Application row, with the
 * course run and course joined on.
 *
 * Extracted because the replacement path has to load rows the caller never
 * mentioned — the late joiner's already-invoiced classmates — and they must
 * arrive in exactly the same shape, course fee and titles included, or the
 * reissued invoice is built from half a row.
 */
const CA_INVOICE_ROW_SELECT = `SELECT
       ca.id,
       ca.trainee_full_name,
       ca.trainee_nric,
       ca.enrolment_id,
       ca.auto_enrol_error,
       ca.invoice_id,
       ca.invoice_doc_number,
       ca.invoice_drive_file_id,
       ca.grant_invoice_id,
       ca.grant_invoice_doc_number,
       ca.grant_invoice_drive_file_id,
       ca.grant_ineligible,
       ca.billed_manually,
       ca.billed_manually_invoice_ref,
       ca.replace_group_invoice,
       ca.invoice_sent_at,
       ca.employer_org_name,
       ca.employer_uen,
       ca.employer_contact_email,
       ca.employer_contact_name,
       ca.employer_contact_phone,
       ca.course_reference_number,
       ca.course_run_id,
       ca.course_start_date,
       cr.start_date::text AS run_start_date,
       cr.end_date::text   AS run_end_date,
       c.title             AS db_course_title,
       c.course_fee        AS db_course_fee
     FROM public.company_application ca
     LEFT JOIN public.course_run cr
       ON cr.course_run_id::text = ca.course_run_id::text
       OR cr.id::text = ca.course_run_id::text
     LEFT JOIN public.course c ON c.id = cr.course_id`;

/**
 * Group the given application IDs and generate one QBO invoice per group —
 * per (employer_uen, course_run_id) by default, or per learner when
 * `mode: 'per-learner'`. Idempotent — rows that already have an `invoice_id`
 * are never re-billed, only self-healed.
 */
export async function generateInvoicesForApplications(
  applicationIds: string[],
  mode: InvoiceGenerationMode = 'consolidated',
  options: {
    /**
     * Bill the SSG-enrolled learners of a group and leave out the ones SSG has
     * not enrolled yet, instead of holding the whole group back. Only the
     * manual Generate Invoice button sets this, after the admin confirms in a
     * popup; the automated pipeline keeps holding the group.
     */
    skipNotEnrolled?: boolean;
  } = {}
): Promise<GenerateInvoicesResult> {
  const result: GenerateInvoicesResult = {
    generated: 0,
    skipped: 0,
    skippedAlreadyInvoiced: 0,
    skippedNotEnrolled: 0,
    skippedAwaitingGrants: 0,
    skippedBilledManually: 0,
    skippedNotEnrolledLearners: [],
    replacedGroups: 0,
    failed: 0,
    errors: [],
  };
  if (!applicationIds.length) return result;

  // A company invoice covers the whole class, not just the rows the caller
  // happened to pass. Auto-Process on one re-enrolled learner billed him on an
  // invoice of his own, and his 7 classmates got a second one a minute later
  // (ITE run 1494051, 8 Dec 2026). Pull in every active, unbilled, not
  // billed-by-hand classmate of the same employer + run; the guards below still
  // hold the whole group while any of them is not enrolled or not granted.
  // Per-learner mode bills exactly what was picked, so it is left alone.
  if (mode === 'consolidated') {
    const classmates = await pool.query(
      `SELECT DISTINCT o.id::text AS id
         FROM public.company_application o
         JOIN public.company_application s
           ON TRIM(COALESCE(o.course_run_id, '')) = TRIM(COALESCE(s.course_run_id, ''))
          AND (
            (COALESCE(TRIM(s.employer_uen), '') <> ''
              AND LOWER(TRIM(o.employer_uen)) = LOWER(TRIM(s.employer_uen)))
            OR (COALESCE(TRIM(s.employer_uen), '') = ''
              AND COALESCE(TRIM(o.employer_uen), '') = ''
              AND COALESCE(TRIM(s.employer_org_name), '') <> ''
              AND LOWER(TRIM(o.employer_org_name)) = LOWER(TRIM(s.employer_org_name)))
          )
        WHERE s.id = ANY($1::uuid[])
          AND COALESCE(TRIM(s.course_run_id), '') <> ''
          AND o.ca_cancelled_at IS NULL
          AND COALESCE(o.invoice_id, '') = ''
          AND COALESCE(o.billed_manually, false) = false`,
      [applicationIds]
    );
    const extra = classmates.rows.map((r: any) => String(r.id)).filter(id => !applicationIds.includes(id));
    if (extra.length > 0) {
      console.log(`[ca-invoice] Pulled in ${extra.length} unbilled classmate(s) so each employer + run gets one invoice`);
      applicationIds = [...applicationIds, ...extra];
    }
  }

  const rowsRes = await pool.query(
    `${CA_INVOICE_ROW_SELECT}
     WHERE ca.id = ANY($1::uuid[])
       AND ca.ca_cancelled_at IS NULL
       -- A failed row superseded by a corrected re-entry of the same learner
       -- (same employer + run, already SSG-enrolled) is not a learner still
       -- waiting to be enrolled. Left in, it held the whole employer's invoice
       -- as "not yet SSG-enrolled" forever, because the sweep pulls in every
       -- unbilled classmate (ITE run 1494051, Dec 2026: Terrez's NRIC-typo row
       -- blocked the invoice after his corrected row enrolled and was granted).
       AND NOT (
         COALESCE(ca.enrolment_id, '') !~* '^ENR-'
         AND EXISTS (
           SELECT 1
             FROM public.company_application n
            WHERE n.id <> ca.id
              AND n.ca_cancelled_at IS NULL
              AND COALESCE(n.enrolment_id, '') ~* '^ENR-'
              AND TRIM(COALESCE(n.course_run_id, '')) = TRIM(COALESCE(ca.course_run_id, ''))
              AND LOWER(TRIM(COALESCE(n.employer_uen, ''))) = LOWER(TRIM(COALESCE(ca.employer_uen, '')))
              AND (
                (COALESCE(TRIM(n.trainee_email), '') <> ''
                  AND LOWER(TRIM(n.trainee_email)) = LOWER(TRIM(ca.trainee_email)))
                OR (COALESCE(TRIM(n.trainee_nric), '') <> ''
                  AND UPPER(TRIM(n.trainee_nric)) = UPPER(TRIM(ca.trainee_nric)))
                OR (COALESCE(TRIM(n.trainee_full_name), '') <> ''
                  AND LOWER(TRIM(n.trainee_full_name)) = LOWER(TRIM(ca.trainee_full_name))
                  AND TRIM(COALESCE(n.date_of_birth::text, '')) = TRIM(COALESCE(ca.date_of_birth::text, '')))
              )
         )
       )
     ORDER BY ca.created_at, ca.id`,
    [applicationIds]
  );

  // In per-learner mode the application id joins the key, so every row lands
  // in a group of its own and gets its own invoice. Everything below the
  // grouping is mode-agnostic — a one-learner group is just a small group.
  const groups = new Map<string, any[]>();
  // lockKeys stays keyed on (employer, course-run) even in per-learner mode:
  // the advisory lock must be mode-independent, or a consolidated click and a
  // per-learner click racing on the same rows would take different locks and
  // could both POST to QBO.
  const lockKeys = new Map<string, string>();
  for (const row of rowsRes.rows) {
    // Rows added from Synced Enrolments may have no UEN. Keying those on an
    // empty UEN put every UEN-less employer on the same run into ONE group —
    // one invoice, billed to whichever company sorted first. Fall back to the
    // employer name so different companies never share an invoice.
    const employerKey =
      (row.employer_uen || '').trim() ||
      `name:${String(row.employer_org_name || '').trim().toLowerCase()}`;
    const billingKey = `${employerKey}|${(row.course_run_id || '').trim()}`;
    const key = mode === 'per-learner' ? `${billingKey}|${String(row.id)}` : billingKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
    lockKeys.set(key, billingKey);
  }

  for (const [key, rows] of groups) {
    // Advisory lock per (employer, course-run) group. Stops the narrow window
    // where two concurrent Generate Invoice clicks both read invoice_id = NULL
    // and both POST to QBO. DocNumber-based orphan recovery already mitigates
    // this (the second caller's POST returns the first's invoice via the LIKE
    // search), but the lock guarantees we never even attempt the second POST.
    const groupLockKey = `ca-inv:${lockKeys.get(key) ?? key}`;
    let groupLockClient;
    try {
      groupLockClient = await pool.connect();
    } catch (connectErr) {
      // Pool exhausted — record as a per-group failure and try the next group
      // instead of bailing out of the whole batch.
      const first = rows[0] || {};
      const message = connectErr instanceof Error ? connectErr.message : String(connectErr);
      console.error(`[ca-invoice] pool.connect failed for group ${key}:`, message);
      result.failed++;
      result.errors.push({
        groupKey: key,
        employerUen: String(first.employer_uen || '').trim(),
        employerOrgName: String(first.employer_org_name || '').trim(),
        courseRunId: String(first.course_run_id || '').trim(),
        error: `Could not acquire DB connection for advisory lock: ${message}`,
        isCustomerNotFound: false,
      });
      continue;
    }
    let groupLockAcquired = false;
    try {
      const groupLockRes = await groupLockClient.query(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
        [groupLockKey]
      );
      groupLockAcquired = !!groupLockRes.rows[0]?.locked;
      if (!groupLockAcquired) {
        console.log(`[ca-invoice] Group ${key} already being generated by another worker; skipping`);
        result.skipped++;
        continue;
      }

    try {
      // A (employer, course-run) group is often MIXED: some learners were
      // billed by an earlier click, others weren't. Split on invoice_id.
      // Without this, one already-invoiced sibling made the WHOLE group report
      // "already invoiced — cannot regenerate", so a learner added later could
      // never be billed; and when the uninvoiced learner happened to sort
      // first, the new invoice_id was written over the sibling's — re-billing
      // someone who already had an invoice.
      let invoicedRows = rows.filter(r => String(r.invoice_id || '').trim());
      const unbilledRows = rows.filter(r => !String(r.invoice_id || '').trim());

      // "Enrol only" learners are being added to an existing invoice by Finance
      // in QuickBooks. They are not waiting to be billed — they are already
      // accounted for — so they must never fall into pendingRows and cut a
      // second invoice. This flag is the only thing that distinguishes them
      // from a genuinely unbilled learner.
      const manualRows = unbilledRows.filter(r => r.billed_manually === true);
      let pendingRows = unbilledRows.filter(r => r.billed_manually !== true);
      if (manualRows.length > 0) {
        result.skippedBilledManually += manualRows.length;
        console.log(
          `[ca-invoice] Group ${key}: ${manualRows.length} learner(s) billed by hand — left for QuickBooks`
        );
        // They still earn a grant invoice billed to WSG. That claim is ours to
        // make whether or not the employer's tax invoice was cut here, so
        // skipping it would quietly lose real money. It cites the invoice
        // Finance is adding them to, keeping the PO# cross-reference right.
        for (const r of manualRows) {
          await processGrantInvoicesForGroup([r], String(r.billed_manually_invoice_ref || '').trim());
        }
      }

      // Admin chose to invoice the enrolled learners now and leave out the
      // ones SSG has not enrolled yet. Done before the replacement logic so a
      // skipped learner never makes the group "hold". If nobody in the group
      // is enrolled there is nothing to bill, so fall through to the normal
      // "not yet SSG-enrolled" error below.
      if (options.skipNotEnrolled) {
        const notEnrolledRows = pendingRows.filter(r => !/^ENR-/i.test(String(r.enrolment_id || '')));
        if (notEnrolledRows.length > 0 && notEnrolledRows.length < pendingRows.length) {
          pendingRows = pendingRows.filter(r => /^ENR-/i.test(String(r.enrolment_id || '')));
          for (const r of notEnrolledRows) {
            result.skippedNotEnrolledLearners.push({
              applicationId: String(r.id),
              name: String(r.trainee_full_name || '').trim() || String(r.trainee_nric || '').trim() || '(unnamed)',
              employerOrgName: String(r.employer_org_name || '').trim(),
              courseRunId: String(r.course_run_id || '').trim(),
              reason: String(r.auto_enrol_error || '').replace(/^enrol(?:l)?ment:\s*/i, '').trim(),
            });
          }
          console.log(
            `[ca-invoice] Group ${key}: invoicing without ${notEnrolledRows.length} learner(s) not yet SSG-enrolled (admin chose to skip)`
          );
        }
      }

      // The caller normally passes ONLY the learner just enrolled, so the
      // classmates already sitting on the employer's invoice are not in `rows`
      // at all. Without loading them the replacement finds nothing to replace
      // and falls through to cutting a second invoice — precisely the outcome
      // the admin chose against. Widening the read is safe here: the advisory
      // lock is keyed on the whole (employer, course-run), not on the ids that
      // happened to be selected.
      if (mode === 'consolidated' && pendingRows.some(r => r.replace_group_invoice === true)) {
        const employerUen = String(pendingRows[0]?.employer_uen || '').trim();
        const runId = String(pendingRows[0]?.course_run_id || '').trim();
        if (employerUen && runId) {
          const siblings = await pool.query(
            `${CA_INVOICE_ROW_SELECT}
             WHERE LOWER(TRIM(ca.employer_uen)) = LOWER($1)
               AND TRIM(ca.course_run_id)       = $2
               AND COALESCE(ca.invoice_id, '') <> ''
               AND NOT (ca.id = ANY($3::uuid[]))
             ORDER BY ca.created_at, ca.id`,
            [employerUen, runId, rows.map(r => r.id)]
          );
          if (siblings.rows.length > 0) {
            invoicedRows = [...invoicedRows, ...siblings.rows];
            console.log(
              `[ca-invoice] Group ${key}: pulled in ${siblings.rows.length} already-invoiced classmate(s) for the replacement`
            );
          }
        }
      }

      // Late joiner replacement. The admin asked for ONE invoice covering
      // everyone instead of a second one, and this is the first moment that can
      // actually happen — at the enrolment click the newcomer had no enrolment
      // reference and no grant, so there was nothing to reissue with.
      if (invoicedRows.length > 0 && pendingRows.some(r => r.replace_group_invoice === true)) {
        const outcome = await attemptGroupInvoiceReplacement({
          groupKey: key,
          invoicedRows,
          pendingRows,
        });

        if (outcome.status === 'hold') {
          // Deliberately do nothing at all. Deleting now — before the group can
          // actually be re-billed — would leave the employer with no invoice
          // until SSG grants the newcomer, which can take days. Retried on the
          // next sweep, with replace_group_invoice still set.
          console.log(`[ca-invoice] Group ${key}: holding replacement — ${outcome.reason}`);
          result.skipped++;
          result.skippedAwaitingGrants++;
          continue;
        }

        if (outcome.status === 'replaced') {
          const freed = new Set(outcome.freedApplicationIds);
          pendingRows = [...invoicedRows.filter(r => freed.has(String(r.id))), ...pendingRows];
          invoicedRows = invoicedRows.filter(r => !freed.has(String(r.id)));
          result.replacedGroups++;
          console.log(
            `[ca-invoice] Group ${key}: replaced existing invoice(s), reissuing one for ${pendingRows.length} learner(s)`
          );
        } else {
          // 'blocked' — the invoice is out of reach (the employer has it, or a
          // payment is applied). Fall through and bill the newcomer separately,
          // which is what would have happened anyway, but leave a trail saying
          // why the replacement they asked for did not occur.
          console.log(`[ca-invoice] Group ${key}: replacement not possible — ${outcome.reason}`);
          for (const r of pendingRows.filter(x => x.replace_group_invoice === true)) {
            await appendPipelineWarning(String(r.id), 'invoice_replacement_blocked', outcome.reason);
          }
        }

        // Acted on either way — clear the intent so a later sweep does not try
        // again. Only 'hold' keeps it, because 'hold' means "not yet".
        await pool.query(
          `UPDATE public.company_application
              SET replace_group_invoice = false, updated_at = now()
            WHERE id = ANY($1::uuid[])`,
          [rows.filter(r => r.replace_group_invoice === true).map(r => r.id)]
        );

        // Classmates pulled in only to be replaced, that in the end were not,
        // go back out of scope. The caller did not select them, so they should
        // not pick up this run's self-healing or land in its counts.
        const selectedIds = new Set(rows.map(r => String(r.id)));
        invoicedRows = invoicedRows.filter(r => selectedIds.has(String(r.id)));
      }

      // Idempotency — already invoiced. Self-heal the Drive PDF link only,
      // and run per-learner grant invoices (fills in any that weren't
      // generated previously OR repairs their Drive files). Keyed by
      // invoice_id because a group can carry several once it's billed in
      // more than one batch.
      if (invoicedRows.length > 0) {
        const byInvoiceId = new Map<string, any[]>();
        for (const r of invoicedRows) {
          const id = String(r.invoice_id).trim();
          if (!byInvoiceId.has(id)) byInvoiceId.set(id, []);
          byInvoiceId.get(id)!.push(r);
        }
        for (const [existingInvoiceId, invoiceRows] of byInvoiceId) {
          const head = invoiceRows[0];
          const existingDriveFileId = String(head.invoice_drive_file_id || '').trim();
          const existingDocNumber = String(head.invoice_doc_number || '').trim();
          const driveOk = existingDriveFileId
            ? await driveFileExists(existingDriveFileId)
            : false;
          if (!driveOk) {
            try {
              const driveUpload = await uploadInvoicePdfForRowGroup({
                invoiceId: existingInvoiceId,
                docNumber: existingDocNumber,
              });
              await pool.query(
                `UPDATE public.company_application
                    SET invoice_drive_file_id         = $1,
                        invoice_drive_web_view_link   = $2,
                        updated_at                    = now()
                  WHERE id = ANY($3::uuid[])`,
                [driveUpload.fileId, driveUpload.webViewLink, invoiceRows.map(r => r.id)]
              );
            } catch (err) {
              console.warn(`[ca-invoice] Drive re-upload for group ${key} failed (non-fatal):`, err instanceof Error ? err.message : err);
            }
          }
          await processGrantInvoicesForGroup(invoiceRows, existingDocNumber || existingInvoiceId);
        }
        result.skipped++;
        result.skippedAlreadyInvoiced++;
      }

      // Every selected learner in this group is already billed.
      if (pendingRows.length === 0) continue;

      const rowIds = pendingRows.map(r => r.id);
      const first = pendingRows[0];

      const missing = pendingRows.filter(r => !/^ENR-/i.test(String(r.enrolment_id || '')));
      if (missing.length > 0) {
        result.skipped++;
        result.skippedNotEnrolled++;
        // Attach SSG's rejection reason (e.g. "TGS-409 - Invalid Employer UEN")
        // so the admin fixes the bad data instead of re-running Auto-Process,
        // which would just be rejected again.
        const names = missing
          .map(r => {
            const name = String(r.trainee_full_name || '').trim() || String(r.trainee_nric || '').trim() || '(unnamed)';
            const ssgError = String(r.auto_enrol_error || '').replace(/^enrol(?:l)?ment:\s*/i, '').trim();
            return ssgError ? `${name} (SSG rejected enrolment: ${ssgError})` : name;
          })
          .slice(0, 5)
          .join(', ');
        const more = missing.length > 5 ? ` (+${missing.length - 5} more)` : '';
        console.log(
          `[ca-invoice] Skipping group ${key}: ${missing.length} row(s) not yet enrolled with SSG — ${names}${more}`
        );
        result.errors.push({
          groupKey: key,
          employerUen: String(first.employer_uen || '').trim(),
          employerOrgName: String(first.employer_org_name || '').trim(),
          courseRunId: String(first.course_run_id || '').trim(),
          error: `${missing.length} learner(s) not yet SSG-enrolled: ${names}${more}.`,
          isCustomerNotFound: false,
          isNotEnrolled: true,
        });
        continue;
      }

      // Refuse to bill until every learner is either (a) granted by SSG or
      // (b) explicitly marked grant_ineligible on the View page. Without
      // this guard, clicking Generate Invoice before stakeholders apply
      // grants would create a full-fee invoice and the employer would be
      // double-billed once the grant arrives later. ssg_grants is
      // authoritative — we don't trust ca.grant_id alone because Sync
      // Grants populates ssg_grants without necessarily refreshing the
      // company_application row.
      const enrolmentIdsLower = pendingRows.map(r => String(r.enrolment_id || '').toLowerCase().trim());
      // Accept either a positive approved amount OR a positive estimated
      // amount. SSG often returns approved=0 + estimated=N while a grant is
      // in "Grant Processing" status — COALESCE(approved, estimated, 0)
      // would incorrectly return 0 because approved is 0 (not NULL),
      // skipping the row. We want the invoice to use whichever amount is
      // present; aggregateGrantsByScheme already prefers approved when
      // positive, falling back to estimated otherwise.
      const grantedRes = await pool.query(
        `SELECT DISTINCT LOWER(TRIM(enrollment_id)) AS enrolment_key
           FROM public.ssg_grants
          WHERE LOWER(TRIM(enrollment_id)) = ANY($1::text[])
            AND COALESCE(status, '') <> 'Cancelled'
            AND (
              COALESCE(approved_grant_amount, 0) > 0
              OR COALESCE(estimated_grant_amount, 0) > 0
            )`,
        [enrolmentIdsLower]
      );
      const grantedSet = new Set<string>(grantedRes.rows.map((r: any) => String(r.enrolment_key)));
      const learnersAwaitingGrants = pendingRows.filter(r => {
        if (r.grant_ineligible === true) return false; // admin override: bill at full fee
        const key = String(r.enrolment_id || '').toLowerCase().trim();
        return !grantedSet.has(key);
      });
      if (learnersAwaitingGrants.length > 0) {
        result.skipped++;
        result.skippedAwaitingGrants++;
        const names = learnersAwaitingGrants
          .map(r => String(r.trainee_full_name || '').trim() || String(r.trainee_nric || '').trim() || '(unnamed)')
          .slice(0, 5)
          .join(', ');
        const more = learnersAwaitingGrants.length > 5 ? ` (+${learnersAwaitingGrants.length - 5} more)` : '';
        console.log(
          `[ca-invoice] Skipping group ${key}: ${learnersAwaitingGrants.length} learner(s) awaiting grant application — ${names}${more}`
        );

        result.errors.push({
          groupKey: key,
          employerUen: String(first.employer_uen || '').trim(),
          employerOrgName: String(first.employer_org_name || '').trim(),
          courseRunId: String(first.course_run_id || '').trim(),
          error: `${learnersAwaitingGrants.length} learner(s) awaiting grant: ${names}${more}. Either click "Sync Grants" after stakeholders apply, or mark the learner as "Not Grant Eligible" on the View page to bill at full fee.`,
          isCustomerNotFound: false,
        });
        continue;
      }

      const courseFee = Number(first.db_course_fee);
      if (!Number.isFinite(courseFee) || courseFee <= 0) {
        result.failed++;
        result.errors.push({
          groupKey: key,
          employerUen: String(first.employer_uen || '').trim(),
          employerOrgName: String(first.employer_org_name || '').trim(),
          courseRunId: String(first.course_run_id || '').trim(),
          error: `Course fee not configured for ${first.course_reference_number || '?'}`,
          isCustomerNotFound: false,
        });
        continue;
      }

      const inv = await createCompanyApplicationInvoice({
        employerOrgName: String(first.employer_org_name || '').trim(),
        employerUen: String(first.employer_uen || '').trim(),
        employerContactEmail: String(first.employer_contact_email || '').trim(),
        employerContactName: String(first.employer_contact_name || '').trim(),
        employerContactPhone: String(first.employer_contact_phone || '').trim(),
        courseTitle: String(first.db_course_title || '').trim(),
        courseReferenceNumber: String(first.course_reference_number || '').trim(),
        courseRunId: String(first.course_run_id || '').trim(),
        courseStartDate: first.run_start_date || first.course_start_date || null,
        courseEndDate: first.run_end_date || null,
        courseFee,
        learners: pendingRows.map(r => ({
          applicationId: String(r.id),
          fullName: String(r.trainee_full_name || '').trim(),
          nric: String(r.trainee_nric || '').trim(),
          enrolmentId: String(r.enrolment_id || '').trim(),
        })),
      });

      // Persist invoice id first so a Drive-upload failure doesn't cause the
      // next run to re-bill the customer.
      await pool.query(
        `UPDATE public.company_application
            SET invoice_id            = $1,
                invoice_doc_number    = $2,
                -- Whatever the late joiner asked for has now happened: they are
                -- on an invoice. Leaving the intent set would let a much later
                -- sweep delete this invoice to "replace" it all over again.
                replace_group_invoice = false,
                updated_at            = now()
          WHERE id = ANY($3::uuid[])`,
        [inv.invoiceId, inv.docNumber, rowIds]
      );

      // Fetch the QBO PDF and upload to Drive. Non-fatal — the next sweep
      // (or a manual "Generate Invoice" click) will re-attempt via the
      // self-heal branch above.
      try {
        const driveUpload = await uploadInvoicePdfForRowGroup({
          invoiceId: inv.invoiceId,
          docNumber: inv.docNumber,
        });
        await pool.query(
          `UPDATE public.company_application
              SET invoice_drive_file_id       = $1,
                  invoice_drive_web_view_link = $2,
                  updated_at                  = now()
            WHERE id = ANY($3::uuid[])`,
          [driveUpload.fileId, driveUpload.webViewLink, rowIds]
        );
      } catch (err) {
        console.warn(`[ca-invoice] Drive upload for group ${key} failed (non-fatal):`, err instanceof Error ? err.message : err);
      }

      // Per-learner grant invoices, each cross-referenced via PO# to the
      // group's main DocNumber. Non-fatal — failures here don't roll back
      // the successful main invoice.
      await processGrantInvoicesForGroup(pendingRows, inv.docNumber);

      result.generated++;
    } catch (err) {
      result.failed++;
      const message = err instanceof Error ? err.message : String(err);
      const first = rows[0];
      result.errors.push({
        groupKey: key,
        employerUen: String(first?.employer_uen || '').trim(),
        employerOrgName: String(first?.employer_org_name || '').trim(),
        courseRunId: String(first?.course_run_id || '').trim(),
        error: message,
        isCustomerNotFound: isCustomerLookupError(message),
      });
      console.error(`[ca-invoice] Group ${key} failed:`, err);
    }
    } finally {
      if (groupLockAcquired) {
        await groupLockClient
          .query(`SELECT pg_advisory_unlock(hashtext($1))`, [groupLockKey])
          .catch(unlockErr => {
            console.warn(
              `[ca-invoice] Failed to release advisory lock for group ${key}:`,
              unlockErr instanceof Error ? unlockErr.message : unlockErr
            );
          });
      }
      groupLockClient.release();
    }
  }

  return result;
}

/**
 * For each learner in the group with positive ssg_grants, create a per-learner
 * grant invoice (billed to WSG) cross-referenced to the group's main tax
 * invoice via PO#. Fetches the PDF and uploads to Drive. Idempotent —
 * already-grant-invoiced rows are left alone unless their Drive file is
 * missing, in which case the PDF is re-fetched and re-uploaded (self-heal).
 *
 * Non-fatal: any per-learner failure is logged but doesn't stop the rest of
 * the group. The next Generate Invoice click can retry.
 */
type ReplacementOutcome =
  /** Existing invoice(s) deleted; these application ids are now unbilled and should be re-billed together. */
  | { status: 'replaced'; freedApplicationIds: string[] }
  /** Not yet — nothing was touched. Retry on a later sweep. */
  | { status: 'hold'; reason: string }
  /** Never — the invoice is out of reach. Bill the newcomer separately. */
  | { status: 'blocked'; reason: string };

/**
 * Swap a group's existing invoice(s) for a single one covering the late joiner
 * too.
 *
 * Runs inside the group's advisory lock, so no other worker can be billing this
 * (employer, course run) at the same time.
 *
 * The ordering here is the whole safety story, in three refusals before any
 * destructive call:
 *
 *   1. Everyone must be enroled with SSG — without ENR- references there is
 *      nothing to build a replacement from.
 *   2. Everyone must be grant-settled. An invoice is only ever created once the
 *      whole group has grants, so deleting while the newcomer is still waiting
 *      would leave the employer holding NO invoice until SSG comes back. That
 *      is strictly worse than the two invoices we set out to avoid.
 *   3. Every existing invoice must still be unsent and unpaid, checked against
 *      QuickBooks as well as our own invoice_sent_at, because Finance can email
 *      or take payment outside the LMS.
 *
 * Only then does it delete. Invoices are handled one at a time and their rows
 * cleared immediately after each success, so a failure part-way through leaves
 * a coherent state — the freed learners get the new invoice, anything that
 * could not be deleted keeps the invoice it already had.
 */
async function attemptGroupInvoiceReplacement(opts: {
  groupKey: string;
  invoicedRows: any[];
  pendingRows: any[];
}): Promise<ReplacementOutcome> {
  const { groupKey, invoicedRows, pendingRows } = opts;

  const notEnrolled = pendingRows.filter(r => !/^ENR-/i.test(String(r.enrolment_id || '')));
  if (notEnrolled.length > 0) {
    return { status: 'hold', reason: `${notEnrolled.length} learner(s) not yet enroled with SSG` };
  }

  const awaiting = await findEnrolmentsAwaitingGrants([...invoicedRows, ...pendingRows]);
  if (awaiting.length > 0) {
    return {
      status: 'hold',
      reason: `${awaiting.length} learner(s) still awaiting an SSG grant — replacing now would leave the employer with no invoice`,
    };
  }

  const replacementRows = [...invoicedRows, ...pendingRows];
  const replacementCourse = replacementRows[0];
  const courseItem = await qboFindItemBySku(undefined, String(replacementCourse.course_reference_number || '').trim());
  const family = detectFundingFamily(courseItem?.description, courseItem?.name, replacementCourse.db_course_title);
  await aggregateGrantsByScheme(
    replacementRows.map(row => String(row.enrolment_id || '').trim()).filter(Boolean),
    family,
    Number(replacementCourse.db_course_fee)
  );

  const invoiceIds = Array.from(
    new Set(invoicedRows.map(r => String(r.invoice_id || '').trim()).filter(Boolean))
  );

  // Refuse before deleting anything, so a group with two invoices where only
  // one is still reachable is left entirely alone rather than half-replaced.
  for (const invoiceId of invoiceIds) {
    const owner = invoicedRows.find(r => String(r.invoice_id || '').trim() === invoiceId);
    const docNumber = String(owner?.invoice_doc_number || invoiceId);

    if (owner?.invoice_sent_at) {
      return { status: 'blocked', reason: `invoice ${docNumber} has already been emailed to the employer` };
    }

    let state;
    try {
      state = await readQboInvoiceLifecycle(invoiceId);
    } catch (err) {
      return {
        status: 'blocked',
        reason: `invoice ${docNumber} could not be read from QuickBooks (${err instanceof Error ? err.message : 'unknown error'})`,
      };
    }
    if (state.found && state.emailSent) {
      return { status: 'blocked', reason: `invoice ${docNumber} was emailed from QuickBooks` };
    }
    if (state.found && state.hasPayment) {
      return { status: 'blocked', reason: `invoice ${docNumber} already has a payment applied` };
    }
  }

  const freedApplicationIds: string[] = [];

  for (const invoiceId of invoiceIds) {
    const rowsOnInvoice = invoicedRows.filter(r => String(r.invoice_id || '').trim() === invoiceId);
    const docNumber = String(rowsOnInvoice[0]?.invoice_doc_number || invoiceId);

    const deleted = await deleteQboInvoice(invoiceId);
    if (!deleted.ok) {
      console.warn(`[ca-invoice] Group ${groupKey}: could not delete invoice ${docNumber}: ${deleted.message}`);
      continue;
    }

    // The per-learner grant invoices cite this invoice's DocNumber as their
    // PO#, so they are stale the moment it goes. Delete them too and let the
    // normal flow reissue them against the new number. A failure here is NOT
    // fatal, but the id is then left in place on purpose — clearing it would
    // make the next pass create a second grant claim to WSG for the same
    // learner.
    const clearedGrantInvoiceIds: string[] = [];
    for (const r of rowsOnInvoice) {
      const grantInvoiceId = String(r.grant_invoice_id || '').trim();
      if (!grantInvoiceId) continue;
      const grantDeleted = await deleteQboInvoice(grantInvoiceId);
      if (grantDeleted.ok) {
        clearedGrantInvoiceIds.push(String(r.id));
      } else {
        console.warn(
          `[ca-invoice] Group ${groupKey}: could not delete grant invoice ${r.grant_invoice_doc_number || grantInvoiceId}: ${grantDeleted.message}`
        );
        await appendPipelineWarning(
          String(r.id),
          'grant_invoice_replacement',
          `Main invoice ${docNumber} was replaced but this learner's grant invoice could not be deleted, so it still cites the old invoice number. Fix it in QuickBooks.`
        );
      }
    }

    const rowIds = rowsOnInvoice.map(r => r.id);
    await pool.query(
      `UPDATE public.company_application
          SET invoice_id                  = NULL,
              invoice_doc_number          = NULL,
              invoice_drive_file_id       = NULL,
              invoice_drive_web_view_link = NULL,
              invoice_sent_at             = NULL,
              invoice_sent_to             = NULL,
              updated_at                  = now()
        WHERE id = ANY($1::uuid[])`,
      [rowIds]
    );
    if (clearedGrantInvoiceIds.length > 0) {
      await pool.query(
        `UPDATE public.company_application
            SET grant_invoice_id                  = NULL,
                grant_invoice_doc_number          = NULL,
                grant_invoice_drive_file_id       = NULL,
                grant_invoice_drive_web_view_link = NULL,
                updated_at                        = now()
          WHERE id = ANY($1::uuid[])`,
        [clearedGrantInvoiceIds]
      );
    }

    // Keep the in-memory rows honest — they are handed straight back to the
    // billing flow, and a stale grant_invoice_id there would send
    // processGrantInvoicesForGroup chasing a PDF for an invoice we just
    // deleted.
    const clearedGrantRows = new Set(clearedGrantInvoiceIds);
    for (const r of rowsOnInvoice) {
      r.invoice_id = null;
      r.invoice_doc_number = null;
      r.invoice_drive_file_id = null;
      r.invoice_sent_at = null;
      if (clearedGrantRows.has(String(r.id))) {
        r.grant_invoice_id = null;
        r.grant_invoice_doc_number = null;
        r.grant_invoice_drive_file_id = null;
      }
    }

    console.log(`[ca-invoice] Group ${groupKey}: deleted invoice ${docNumber} (${rowIds.length} learner(s) freed)`);
    freedApplicationIds.push(...rowIds.map((id: any) => String(id)));
  }

  if (freedApplicationIds.length === 0) {
    return { status: 'blocked', reason: 'no existing invoice could be deleted in QuickBooks' };
  }
  return { status: 'replaced', freedApplicationIds };
}

/** GST rate applied to the course-fee line. Grant lines are Out of Scope. */
const CA_GST_RATE = 0.09;

export interface MergedInvoicePreview {
  available: boolean;
  reason?: string;
  courseTitle: string;
  courseReferenceNumber: string;
  learnerNames: string[];
  courseFee: number;
  quantity: number;
  courseTotal: number;
  schemes: Array<{ label: string; qty: number; amount: number }>;
  grantTotal: number;
  subtotal: number;
  gst: number;
  total: number;
  /** Who the invoice is addressed to. */
  billTo: string;
  /** The lines as QuickBooks would print them, in order, with the real wording. */
  lines: Array<{
    product: string;
    description: string;
    qty: number;
    rate: number;
    amount: number;
    /** SR (9%) on the course line, Out of Scope on the grant lines. */
    taxCode: string;
  }>;
}

/**
 * What the single replacement invoice would say, without creating it.
 *
 * Priced exactly the way createCompanyApplicationInvoice prices the real thing:
 * one course-fee line at quantity = headcount carrying GST, then one negative
 * line per grant scheme which is Out of Scope. So GST is 9% of the COURSE line,
 * not of the net — computing it off the subtotal would understate the total by
 * 9% of the grants and make the preview disagree with the invoice it is
 * previewing.
 *
 * Read-only. Nothing is written and nothing is sent to QuickBooks beyond the
 * product lookup needed to tell WSQ from CASL, which decides which funding
 * products the grant lines bill against.
 */
export async function previewMergedInvoice(
  employerUen: string,
  courseRunId: string
): Promise<MergedInvoicePreview> {
  const empty: MergedInvoicePreview = {
    available: false,
    courseTitle: '',
    courseReferenceNumber: '',
    learnerNames: [],
    courseFee: 0,
    quantity: 0,
    courseTotal: 0,
    schemes: [],
    grantTotal: 0,
    subtotal: 0,
    gst: 0,
    total: 0,
    billTo: '',
    lines: [],
  };

  const rowsRes = await pool.query(
    `${CA_INVOICE_ROW_SELECT}
     WHERE LOWER(TRIM(ca.employer_uen)) = LOWER($1)
       AND TRIM(ca.course_run_id)       = $2
     ORDER BY ca.created_at, ca.id`,
    [String(employerUen || '').trim(), String(courseRunId || '').trim()]
  );

  const rows = rowsRes.rows.filter(
    (r: any) => String(r.invoice_id || '').trim() && r.billed_manually !== true
  );
  if (rows.length === 0) {
    return { ...empty, reason: 'No invoiced learners found for this group.' };
  }

  const first = rows[0];
  const courseFee = Number(first.db_course_fee);
  if (!Number.isFinite(courseFee) || courseFee <= 0) {
    return { ...empty, reason: 'Course fee is not configured, so the total cannot be shown.' };
  }

  const courseReferenceNumber = String(first.course_reference_number || '').trim();
  const learnerNames = rows.map((r: any) => String(r.trainee_full_name || '').trim() || 'Unnamed');
  const enrolmentIds = rows.map((r: any) => String(r.enrolment_id || '').trim()).filter(Boolean);

  // Same product lookup the real invoice does — it decides whether the grant
  // lines bill against the WSQ or the CASL funding products, and its
  // Description is what the printed course line actually says.
  let family: FundingFamily = 'WSQ';
  let courseItem: Awaited<ReturnType<typeof qboFindItemBySku>> = null;
  try {
    courseItem = await qboFindItemBySku(undefined, courseReferenceNumber);
    family = detectFundingFamily(courseItem?.description, courseItem?.name, String(first.db_course_title || ''));
  } catch {
    // Fall back to WSQ; the scheme labels stay right even if the product does not.
  }

  const schemes = await aggregateGrantsByScheme(enrolmentIds, family, courseFee);

  const quantity = rows.length;
  const courseTotal = Number((quantity * courseFee).toFixed(2));
  const grantTotal = Number(schemes.reduce((sum, x) => sum + x.totalAmount, 0).toFixed(2));
  const subtotal = Number((courseTotal - grantTotal).toFixed(2));
  const gst = Number((courseTotal * CA_GST_RATE).toFixed(2));
  const total = Number((subtotal + gst).toFixed(2));

  // Compose the lines through the SAME builders the real invoice uses, so the
  // preview shows the wording that will actually print rather than a paraphrase
  // of it. The course line's text comes from the QuickBooks product Description
  // where one is set, which is the whole point of that arrangement.
  const previewInput: CreateCaInvoiceInput = {
    employerOrgName: String(first.employer_org_name || '').trim(),
    employerUen: String(first.employer_uen || '').trim(),
    employerContactEmail: String(first.employer_contact_email || '').trim(),
    employerContactName: String(first.employer_contact_name || '').trim(),
    employerContactPhone: String(first.employer_contact_phone || '').trim(),
    courseTitle: String(first.db_course_title || '').trim(),
    courseReferenceNumber,
    courseRunId: String(first.course_run_id || '').trim(),
    courseStartDate: first.run_start_date || first.course_start_date || null,
    courseEndDate: first.run_end_date || null,
    courseFee,
    learners: rows.map((r: any) => ({
      applicationId: String(r.id),
      fullName: String(r.trainee_full_name || '').trim(),
      nric: String(r.trainee_nric || '').trim(),
      enrolmentId: String(r.enrolment_id || '').trim(),
    })),
  };

  const lines: MergedInvoicePreview['lines'] = [
    {
      product: courseItem?.name || courseReferenceNumber,
      description: buildCourseLineDescription(previewInput, courseItem, family),
      qty: quantity,
      rate: courseFee,
      amount: courseTotal,
      taxCode: 'SR (9%)',
    },
  ];

  for (const scheme of schemes) {
    let grantItem: Awaited<ReturnType<typeof qboFindItemByName>> = null;
    try {
      grantItem = await qboFindItemByName(undefined, scheme.itemName);
    } catch {
      // Falls back to the course product on the real invoice too.
    }
    lines.push({
      product: grantItem?.name || scheme.itemName,
      description: buildGrantLineDescription(scheme, grantItem, family),
      qty: scheme.qty,
      rate: -Number((scheme.totalAmount / (scheme.qty || 1)).toFixed(2)),
      amount: -Number(scheme.totalAmount.toFixed(2)),
      taxCode: 'Out of Scope',
    });
  }

  return {
    available: true,
    courseTitle: String(first.db_course_title || '').trim(),
    courseReferenceNumber,
    learnerNames,
    courseFee,
    quantity,
    courseTotal,
    schemes: schemes.map(x => ({
      label: x.schemeLabel,
      qty: x.qty,
      amount: Number(x.totalAmount.toFixed(2)),
    })),
    grantTotal,
    subtotal,
    gst,
    total,
    // The bill-to is the ACRA registered name for the UEN, never the application's
    // employer name. Blank if ACRA has no record of the UEN.
    billTo: employerUen ? (await lookupAcraEntity(String(employerUen).trim()))?.entityName?.trim() || '' : '',
    lines,
  };
}

export interface MergeGroupInvoicesResult {
  merged: boolean;
  /** Why not, in words an admin can act on. Present whenever merged is false. */
  reason?: string;
  invoicesDeleted: number;
  learnersCovered: number;
  newDocNumber?: string;
}

export interface ReissueSharedCompanyApplicationInvoiceResult {
  reissued: boolean;
  /** Why the automatic adjustment could not happen. Present whenever reissued is false. */
  reason?: string;
  invoicesDeleted: number;
  learnersCovered: number;
  newDocNumber?: string;
}

/**
 * Collapse the several invoices one employer holds for one course run into a
 * single invoice covering everyone.
 *
 * Groups end up split for ordinary reasons — two upload batches, per-learner
 * mode, a late joiner — and the result is correct but untidy: the company gets
 * several documents for one class, each emailed separately.
 *
 * This is the late joiner Replace path with no late joiner: the same three
 * refusals (everyone enroled, everyone grant-settled, every invoice still
 * unsent and unpaid) run before anything is deleted, and the same function does
 * the deleting, so there is one implementation to trust rather than two.
 *
 * Deliberately NOT offered for an invoice the employer already has. Merging
 * then would mean deleting a document someone is holding and issuing a new
 * number in its place — a credit note is the instrument for that, and it
 * belongs in QuickBooks with a human deciding.
 */
export async function mergeGroupInvoices(
  employerUen: string,
  courseRunId: string
): Promise<MergeGroupInvoicesResult> {
  const uen = String(employerUen || '').trim();
  const runId = String(courseRunId || '').trim();
  if (!uen || !runId) {
    return { merged: false, reason: 'Employer UEN and course run are both required.', invoicesDeleted: 0, learnersCovered: 0 };
  }

  const rowsRes = await pool.query(
    `${CA_INVOICE_ROW_SELECT}
     WHERE LOWER(TRIM(ca.employer_uen)) = LOWER($1)
       AND TRIM(ca.course_run_id)       = $2
     ORDER BY ca.created_at, ca.id`,
    [uen, runId]
  );

  const rows = rowsRes.rows;
  // Learners billed by hand are on an invoice Finance manages; they are not
  // ours to move.
  const invoicedRows = rows.filter(
    r => String(r.invoice_id || '').trim() && r.billed_manually !== true
  );
  const distinctInvoiceIds = Array.from(
    new Set(invoicedRows.map(r => String(r.invoice_id).trim()))
  );

  if (distinctInvoiceIds.length < 2) {
    return {
      merged: false,
      reason: 'This employer has only one invoice for this course run — nothing to merge.',
      invoicesDeleted: 0,
      learnersCovered: 0,
    };
  }

  // Same lock, same key as the invoice sweep, so a merge and a Generate Invoice
  // click can never both be acting on this group.
  const lockKey = `ca-inv:${String(invoicedRows[0].employer_uen || '').trim()}|${String(invoicedRows[0].course_run_id || '').trim()}`;
  const lockClient = await pool.connect();
  let lockAcquired = false;
  let freedApplicationIds: string[] = [];

  try {
    const lockRes = await lockClient.query(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
      [lockKey]
    );
    lockAcquired = !!lockRes.rows[0]?.locked;
    if (!lockAcquired) {
      return {
        merged: false,
        reason: 'This group is being invoiced right now. Try again in a moment.',
        invoicesDeleted: 0,
        learnersCovered: 0,
      };
    }

    const outcome = await attemptGroupInvoiceReplacement({
      groupKey: `${uen}|${runId}`,
      invoicedRows,
      pendingRows: [],
    });

    if (outcome.status !== 'replaced') {
      return {
        merged: false,
        reason:
          outcome.status === 'blocked'
            ? `Cannot merge — ${outcome.reason}.`
            : `Not yet — ${outcome.reason}.`,
        invoicesDeleted: 0,
        learnersCovered: 0,
      };
    }
    freedApplicationIds = outcome.freedApplicationIds;
  } finally {
    if (lockAcquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey])
        .catch(() => { /* releasing the connection drops it anyway */ });
    }
    lockClient.release();
  }

  // Reissue OUTSIDE the lock — generateInvoicesForApplications takes the very
  // same lock for this group and would find it held by us.
  const summary = await generateInvoicesForApplications(freedApplicationIds);

  const afterRes = await pool.query(
    `SELECT DISTINCT invoice_doc_number
       FROM public.company_application
      WHERE id = ANY($1::uuid[])
        AND COALESCE(invoice_doc_number, '') <> ''`,
    [freedApplicationIds]
  );
  const newDocNumber = afterRes.rows[0]?.invoice_doc_number
    ? String(afterRes.rows[0].invoice_doc_number)
    : undefined;

  if (summary.generated === 0 && !newDocNumber) {
    // The old invoices are gone but the replacement did not land — say so
    // plainly rather than reporting success. Generate Invoice on these rows
    // will finish the job.
    return {
      merged: false,
      reason:
        'The old invoices were removed but the replacement could not be created. Select these learners and click Generate Invoice.',
      invoicesDeleted: distinctInvoiceIds.length,
      learnersCovered: freedApplicationIds.length,
    };
  }

  return {
    merged: true,
    invoicesDeleted: distinctInvoiceIds.length,
    learnersCovered: freedApplicationIds.length,
    newDocNumber,
  };
}

/**
 * After deleting one learner from a consolidated company invoice, rebuild that
 * invoice for the remaining learners instead of leaving Finance to adjust it by
 * hand. This uses the same safety gates as invoice merge/replacement:
 * every remaining learner must be ready, and the old invoice must be unsent and
 * unpaid in QuickBooks.
 */
export async function reissueSharedCompanyApplicationInvoice(
  invoiceId: string
): Promise<ReissueSharedCompanyApplicationInvoiceResult> {
  const id = String(invoiceId || '').trim();
  if (!id) {
    return { reissued: false, reason: 'Invoice ID is required.', invoicesDeleted: 0, learnersCovered: 0 };
  }

  const rowsRes = await pool.query(
    `${CA_INVOICE_ROW_SELECT}
     WHERE TRIM(ca.invoice_id) = $1
       AND ca.billed_manually IS NOT TRUE
       AND ca.ca_cancelled_at IS NULL
     ORDER BY ca.created_at, ca.id`,
    [id]
  );
  const invoicedRows = rowsRes.rows;
  if (invoicedRows.length === 0) {
    return {
      reissued: false,
      reason: 'No remaining learners were found on this invoice.',
      invoicesDeleted: 0,
      learnersCovered: 0,
    };
  }

  const first = invoicedRows[0];
  const uen = String(first.employer_uen || '').trim();
  const runId = String(first.course_run_id || '').trim();
  if (!uen || !runId) {
    return {
      reissued: false,
      reason: 'The remaining learners are missing employer or course run details.',
      invoicesDeleted: 0,
      learnersCovered: invoicedRows.length,
    };
  }

  const lockKey = `ca-inv:${uen}|${runId}`;
  const lockClient = await pool.connect();
  let lockAcquired = false;
  let freedApplicationIds: string[] = [];

  try {
    const lockRes = await lockClient.query(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
      [lockKey]
    );
    lockAcquired = !!lockRes.rows[0]?.locked;
    if (!lockAcquired) {
      return {
        reissued: false,
        reason: 'This group is being invoiced right now. Try again in a moment.',
        invoicesDeleted: 0,
        learnersCovered: invoicedRows.length,
      };
    }

    const outcome = await attemptGroupInvoiceReplacement({
      groupKey: `${uen}|${runId}`,
      invoicedRows,
      pendingRows: [],
    });

    if (outcome.status !== 'replaced') {
      return {
        reissued: false,
        reason:
          outcome.status === 'blocked'
            ? `Cannot adjust automatically - ${outcome.reason}.`
            : `Not yet - ${outcome.reason}.`,
        invoicesDeleted: 0,
        learnersCovered: invoicedRows.length,
      };
    }
    freedApplicationIds = outcome.freedApplicationIds;
  } finally {
    if (lockAcquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey])
        .catch(() => { /* releasing the connection drops it anyway */ });
    }
    lockClient.release();
  }

  const summary = await generateInvoicesForApplications(freedApplicationIds);

  const afterRes = await pool.query(
    `SELECT DISTINCT invoice_doc_number
       FROM public.company_application
      WHERE id = ANY($1::uuid[])
        AND COALESCE(invoice_doc_number, '') <> ''`,
    [freedApplicationIds]
  );
  const newDocNumber = afterRes.rows[0]?.invoice_doc_number
    ? String(afterRes.rows[0].invoice_doc_number)
    : undefined;

  if (summary.generated === 0 && !newDocNumber) {
    return {
      reissued: false,
      reason:
        'The old shared invoice was removed but the replacement could not be created. Select the remaining learners and click Generate Invoice.',
      invoicesDeleted: 1,
      learnersCovered: freedApplicationIds.length,
    };
  }

  return {
    reissued: true,
    invoicesDeleted: 1,
    learnersCovered: freedApplicationIds.length,
    newDocNumber,
  };
}

async function processGrantInvoicesForGroup(
  rows: any[],
  mainInvoiceDocNumber: string
): Promise<void> {
  // Resolve the funding family once for the group, the same way the main
  // invoice does: from the course product. Both documents must bill against the
  // same products, or a CASL group gets a CASL main invoice and a WSQ grant one.
  // Called from two places that do not have it to hand, so it is derived here
  // rather than threaded through both.
  const groupCourseRef = String(rows.find(r => r?.course_reference_number)?.course_reference_number || '').trim();
  let grantInvoiceFamily: FundingFamily = 'WSQ';
  if (groupCourseRef) {
    try {
      const courseItem = await qboFindItemBySku(undefined, groupCourseRef);
      grantInvoiceFamily = detectFundingFamily(courseItem?.description, courseItem?.name);
    } catch (err) {
      console.warn(`[ca-grant-invoice] Could not read course product ${groupCourseRef}; assuming WSQ:`, err instanceof Error ? err.message : err);
    }
  }

  for (const r of rows) {
    const applicationId = String(r.id || '');
    const enrolmentId = String(r.enrolment_id || '').trim();
    let existingGrantInvoiceId = String(r.grant_invoice_id || '').trim();
    let existingGrantDriveFileId = String(r.grant_invoice_drive_file_id || '').trim();

    if (!applicationId || !/^ENR-/i.test(enrolmentId)) continue;

    try {
      // Already grant-invoiced — self-heal the Drive PDF only.
      if (existingGrantInvoiceId) {
        const driveOk = existingGrantDriveFileId
          ? await driveFileExists(existingGrantDriveFileId)
          : false;
        if (driveOk) continue;

        const existingGrantDocNumber = String(r.grant_invoice_doc_number || '').trim();
        try {
          const pdf = await qboFetchInvoicePdf(undefined, existingGrantInvoiceId);
          const drive = await uploadInvoicePdfToDrive({
            pdf,
            fileName: buildCaGrantInvoicePdfFileName(existingGrantDocNumber || existingGrantInvoiceId),
          });
          await pool.query(
            `UPDATE public.company_application
                SET grant_invoice_drive_file_id       = $1,
                    grant_invoice_drive_web_view_link = $2,
                    updated_at                        = now()
              WHERE id = $3`,
            [drive.fileId, drive.webViewLink, applicationId]
          );
          continue;
        } catch (err) {
          // QBO 610 / "Object Not Found" → the stored grant_invoice_id points
          // at a QBO record that's been deleted or made inactive. Clear the
          // stale id + drive fields and fall through to fresh generation
          // below. Anything else is a transient failure we log and skip.
          if (isQboObjectNotFoundError(err)) {
            console.warn(`[ca-grant-invoice] Stale grant_invoice_id ${existingGrantInvoiceId} for learner ${applicationId} (deleted in QBO); clearing and regenerating`);
            await pool.query(
              `UPDATE public.company_application
                  SET grant_invoice_id                  = NULL,
                      grant_invoice_doc_number          = NULL,
                      grant_invoice_drive_file_id       = NULL,
                      grant_invoice_drive_web_view_link = NULL,
                      updated_at                        = now()
                WHERE id = $1`,
              [applicationId]
            );
            existingGrantInvoiceId = '';
            existingGrantDriveFileId = '';
            // fall through to fresh generation
          } else {
            console.warn(`[ca-grant-invoice] Drive re-upload for learner ${applicationId} failed (non-fatal):`, err instanceof Error ? err.message : err);
            await appendPipelineWarning(applicationId, 'grant_invoice_drive_reupload', err);
            continue;
          }
        }
      }

      // Fresh generation — returns null if SSG has no positive grants for this
      // learner (perfectly valid — that learner just doesn't get a grant inv,
      // e.g. grant_ineligible). But if a grant_id IS present on the row, a
      // null return signals out-of-sync data (grant materialised in
      // company_application but never landed in ssg_grants) — surface that
      // so admin can spot it.
      const grantInv = await createCompanyApplicationGrantInvoice({
        enrolmentId,
        mainInvoiceDocNumber: mainInvoiceDocNumber || null,
        courseTypeLabel: grantInvoiceFamily,
      });
      if (!grantInv) {
        const grantId = String(r.grant_id || '').trim();
        const grantIneligible = r.grant_ineligible === true;
        if (grantId && !grantIneligible) {
          console.warn(
            `[ca-grant-invoice] Skipped fresh generation for learner ${applicationId} — ssg_grants has no positive amount for enrolment ${enrolmentId} despite company_application.grant_id=${grantId}. Run Sync Grants to populate ssg_grants.`
          );
          await appendPipelineWarning(
            applicationId,
            'grant_invoice_missing_ssg_data',
            `ssg_grants has no positive grant for enrolment ${enrolmentId} (CA row has grant_id=${grantId}). Click Sync Grants then retry Generate Invoice.`
          );
        }
        continue;
      }

      // Persist id first so a Drive failure doesn't cause a duplicate next run.
      await pool.query(
        `UPDATE public.company_application
            SET grant_invoice_id         = $1,
                grant_invoice_doc_number = $2,
                updated_at               = now()
          WHERE id = $3`,
        [grantInv.invoiceId, grantInv.docNumber, applicationId]
      );

      try {
        const pdf = await qboFetchInvoicePdf(undefined, grantInv.invoiceId);
        const drive = await uploadInvoicePdfToDrive({
          pdf,
          fileName: buildCaGrantInvoicePdfFileName(grantInv.docNumber),
        });
        await pool.query(
          `UPDATE public.company_application
              SET grant_invoice_drive_file_id       = $1,
                  grant_invoice_drive_web_view_link = $2,
                  updated_at                        = now()
            WHERE id = $3`,
          [drive.fileId, drive.webViewLink, applicationId]
        );
      } catch (err) {
        console.warn(`[ca-grant-invoice] Drive upload for learner ${applicationId} failed (non-fatal):`, err instanceof Error ? err.message : err);
        await appendPipelineWarning(applicationId, 'grant_invoice_drive_upload', err);
      }
    } catch (err) {
      console.warn(`[ca-grant-invoice] Generation failed for learner ${applicationId} (enrolment ${enrolmentId}) (non-fatal):`, err instanceof Error ? err.message : err);
      await appendPipelineWarning(applicationId, 'grant_invoice_generation', err);
    }
  }

  // The third invoice (user rule, 2026-12-17): a learner whose company claims Enhanced SFEC gets the
  // claim's SFEC invoice, like a personal learner's SkillsFuture Credit invoice. Data-gated: nothing
  // happens until Finance has recorded the SFEC claim ID. Never fatal.
  await processSfecInvoicesForGroup(rows);
}

async function uploadInvoicePdfForRowGroup(opts: {
  invoiceId: string;
  docNumber: string;
}): Promise<{ fileId: string; webViewLink: string }> {
  const pdf = await qboFetchInvoicePdf(undefined, opts.invoiceId);
  return uploadInvoicePdfToDrive({
    pdf,
    fileName: buildCaInvoicePdfFileName(opts.docNumber, opts.invoiceId),
  });
}
