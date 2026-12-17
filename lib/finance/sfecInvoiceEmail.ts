/**
 * The two emails that follow an Enhanced SFEC invoice (user rule, 2026-12-17):
 *   - the SFEC invoice To the Finance team (template ca_sfec_invoice_finance; empty To = the Finance team);
 *   - the company's updated net-fee invoice To the company contact, Cc the Finance team
 *     (template ca_sfec_invoice_company), which says that SFEC cannot pay the GST.
 * Wording, To and Cc: Training Provider → Templates → Order Enrolment Emails (never code).
 * Each is sent once per claim (sfec_claim.finance_emailed_at / company_emailed_at, claimed before the send).
 * The company email obeys the company invoice email switch (training_provider.ca_auto_send_invoice_email).
 */
import pool from '../db';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { baseVars, siteUrl } from '../orderIntake/orderIntakeEmail';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../staffTeams/staffTeamRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { qboFetchInvoicePdf, qboFindInvoiceByDocNumber } from '../services/qboInvoiceService';
import { daFinanceInvoicesHtml, formatMoney } from '../directApplicationInvoiceEmailRule';
import { caInvoicePdfFileName } from '../quickbooks/caInvoiceEmailBody';
import { SFEC_EMAIL_COMPANY, SFEC_EMAIL_FINANCE, companyInvoiceCarriesOffset, sfecBillableTrainees, sfecInvoiceGst } from './sfecInvoiceRule';
import type { StoredSfecClaim } from './sfecClaims';

export interface SfecEmailResult {
  kind: 'finance' | 'company';
  /** sent | would_send | already_sent | skipped | failed */
  result: string;
  to?: string;
  cc?: string[];
  subject?: string;
  detail?: string;
}

interface InvoiceFacts {
  invoiceId: string | null;
  docNumber: string;
  amount: number;
  mainInvoices: { docNumber: string; amount: number; action: string; note?: string }[];
}

async function claimSend(claimId: string, column: 'finance_emailed_at' | 'company_emailed_at'): Promise<boolean> {
  const r = await pool.query(`UPDATE sfec_claim SET ${column} = NOW() WHERE claim_id = $1 AND ${column} IS NULL`, [claimId]);
  return (r.rowCount || 0) > 0;
}
const releaseSend = (claimId: string, column: 'finance_emailed_at' | 'company_emailed_at') =>
  pool.query(`UPDATE sfec_claim SET ${column} = NULL WHERE claim_id = $1`, [claimId]).catch(() => undefined);
/** The claim's company applications count their invoice as emailed (sendCompanyApplicationInvoiceEmails then skips them). */
const markCompanyInvoiceEmailed = (enrolmentIds: string[], to: string) =>
  pool.query(
    `UPDATE public.company_application SET invoice_sent_at = NOW(), invoice_sent_to = $2, updated_at = NOW()
      WHERE upper(trim(COALESCE(enrolment_id, ''))) = ANY($1::text[]) AND invoice_sent_at IS NULL AND ca_cancelled_at IS NULL`,
    [enrolmentIds.map((e) => String(e || '').trim().toUpperCase()).filter(Boolean), to]).catch(() => undefined);

export async function sendSfecInvoiceEmails(claim: StoredSfecClaim, invoice: InvoiceFacts, opts: { dryRun?: boolean } = {}): Promise<SfecEmailResult[]> {
  const dryRun = opts.dryRun === true;
  const out: SfecEmailResult[] = [];
  const [templates, teams, sentRow] = await Promise.all([
    loadOrderEmailTemplates(), loadStaffTeams(),
    pool.query(`SELECT finance_emailed_at, company_emailed_at FROM sfec_claim WHERE claim_id = $1`, [claim.claimId]).then((r) => r.rows[0] || {}),
  ]);
  const trainees = sfecBillableTrainees(claim);
  const main = invoice.mainInvoices[0];
  const mainInvoice = main ? await qboFindInvoiceByDocNumber(undefined, main.docNumber, { ignoreVoided: true }).catch(() => null) : null;
  // In a dry run the offset is not on the invoice yet: the net fee is what it will be.
  const offsetPending = dryRun && main && (main.action === 'added' || main.action === 'replaced');
  const total = mainInvoice ? Number(mainInvoice.raw?.TotalAmt || 0) : null;
  const netFee = total === null ? null : Math.round((total - (offsetPending ? main!.amount : 0)) * 100) / 100;
  const vars: Record<string, string> = {
    ...(await baseVars({
      orderNumber: '', courseTitle: claim.courseTitle, courseCode: claim.courseCode, startDate: claim.courseStartDate,
      endDate: claim.courseEndDate, courseRunId: claim.courseRunId,
    })),
    EMPLOYER_NAME: claim.employerName || 'the company',
    LEARNER_NAMES: trainees.map((t) => t.traineeName || t.enrolmentId).join(', '),
    SFEC_CLAIM_ID: claim.claimId,
    SFEC_AMOUNT: formatMoney(invoice.amount),
    INVOICE_NUMBER: main?.docNumber || '-',
    COMPANY_INVOICE_NUMBER: main?.docNumber || '(none found in the TMS)',
    NET_FEE: netFee === null ? '(see the invoice)' : formatMoney(netFee),
    GST_AMOUNT: mainInvoice ? formatMoney(sfecInvoiceGst(mainInvoice.raw)) : '(see the invoice)',
    SITE_LINK: siteUrl(),
  };

  // ── 1. The SFEC invoice, to the Finance team ──
  try {
    const own = splitAddresses(templates[SFEC_EMAIL_FINANCE].to).valid;
    const team = (teams[EMAIL_TEAM_TO_FALLBACK[SFEC_EMAIL_FINANCE]] || []).map((m) => m.email.trim().toLowerCase()).filter(Boolean);
    const all = own.length ? own : team;
    if (sentRow.finance_emailed_at) out.push({ kind: 'finance', result: 'already_sent' });
    else if (!all.length) out.push({ kind: 'finance', result: 'skipped', detail: 'no To address in the template and no member in the Finance team (Company Setting → Teams)' });
    else {
      const to = all[0];
      const cc = [...all.slice(1), ...splitAddresses(templates[SFEC_EMAIL_FINANCE].cc).valid.filter((a) => !all.includes(a))];
      const mail = renderOrderEmail(templates[SFEC_EMAIL_FINANCE], {
        ...vars,
        ITEMS: daFinanceInvoicesHtml([{ label: 'Enhanced SFEC invoice', id: invoice.invoiceId || '(not made yet)', docNumber: invoice.docNumber, reference: `Claim ID ${claim.claimId}`, amount: invoice.amount }]),
      });
      const item: SfecEmailResult = { kind: 'finance', result: 'would_send', to, cc, subject: mail.subject };
      if (dryRun || !invoice.invoiceId) out.push(item);
      else if (!(await claimSend(claim.claimId, 'finance_emailed_at'))) out.push({ ...item, result: 'already_sent' });
      else {
        const pdf = await qboFetchInvoicePdf(undefined, invoice.invoiceId).catch(async (e) => { await releaseSend(claim.claimId, 'finance_emailed_at'); throw e; });
        const sent = await sendViaGmailOAuth({
          to, cc, subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
          attachments: [{ filename: `SFEC_Invoice_${invoice.docNumber}.pdf`, content: pdf, contentType: 'application/pdf' }],
        });
        if (!sent.ok && !sent.uncertain) await releaseSend(claim.claimId, 'finance_emailed_at');
        out.push(sent.ok ? { ...item, result: 'sent' } : { ...item, result: 'failed', detail: sent.error || 'Gmail send failed' });
      }
    }
  } catch (err) {
    out.push({ kind: 'finance', result: 'failed', detail: err instanceof Error ? err.message : String(err) });
  }

  // ── 2. The net-fee invoice, to the company ──
  try {
    if (sentRow.company_emailed_at) out.push({ kind: 'company', result: 'already_sent' });
    else if (!main) out.push({ kind: 'company', result: 'skipped', detail: 'no company invoice found in the TMS for this claim' });
    else if (!companyInvoiceCarriesOffset(main.action)) out.push({ kind: 'company', result: 'skipped', detail: `invoice ${main.docNumber} does not carry the SFEC offset${main.note ? ` (${main.note})` : ''}` });
    else if (!mainInvoice?.id) out.push({ kind: 'company', result: 'skipped', detail: `invoice ${main.docNumber} is not in QuickBooks` });
    else {
      const contact = (await pool.query(
        `SELECT NULLIF(trim(employer_contact_email), '') AS email, NULLIF(trim(employer_contact_name), '') AS name
           FROM public.company_application
          WHERE upper(trim(COALESCE(enrolment_id, ''))) = ANY($1::text[]) AND ca_cancelled_at IS NULL
          ORDER BY (NULLIF(trim(employer_contact_email), '') IS NULL), updated_at DESC LIMIT 1`,
        [trainees.map((t) => t.enrolmentId)])).rows[0];
      const enabled = (await pool.query(`SELECT COALESCE(ca_auto_send_invoice_email, false) AS enabled FROM training_provider LIMIT 1`)
        .catch(() => ({ rows: [] as any[] }))).rows[0]?.enabled === true;
      const to = splitAddresses(contact?.email).valid[0];
      if (!to) out.push({ kind: 'company', result: 'skipped', detail: 'the company application has no contact email' });
      else {
        const cc = ccWithTeams(SFEC_EMAIL_COMPANY, splitAddresses(templates[SFEC_EMAIL_COMPANY].cc).valid, teams, [to]);
        const mail = renderOrderEmail(templates[SFEC_EMAIL_COMPANY], { ...vars, CONTACT_NAME: contact?.name || claim.employerName || 'Sir / Madam' });
        const item: SfecEmailResult = { kind: 'company', result: 'would_send', to, cc, subject: mail.subject };
        if (!enabled) out.push({ ...item, result: 'skipped', detail: 'company invoice emails are switched off (Company Application → Send invoice emails)' });
        else if (dryRun) out.push(item);
        else if (!(await claimSend(claim.claimId, 'company_emailed_at'))) out.push({ ...item, result: 'already_sent' });
        else {
          const pdf = await qboFetchInvoicePdf(undefined, mainInvoice.id).catch(async (e) => { await releaseSend(claim.claimId, 'company_emailed_at'); throw e; });
          const sent = await sendViaGmailOAuth({
            to, cc, subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
            attachments: [{ filename: caInvoicePdfFileName(main.docNumber), content: pdf, contentType: 'application/pdf' }],
          });
          if (!sent.ok && !sent.uncertain) await releaseSend(claim.claimId, 'company_emailed_at');
          // This email is the company's invoice email: the invoice email that waited for the claim
          // (holdInvoiceForSfec) must not go out after it as a second copy.
          if (sent.ok || sent.uncertain) await markCompanyInvoiceEmailed(trainees.map((t) => t.enrolmentId), to);
          out.push(sent.ok ? { ...item, result: 'sent' } : { ...item, result: 'failed', detail: sent.error || 'Gmail send failed' });
        }
      }
    }
  } catch (err) {
    out.push({ kind: 'company', result: 'failed', detail: err instanceof Error ? err.message : String(err) });
  }
  return out;
}
