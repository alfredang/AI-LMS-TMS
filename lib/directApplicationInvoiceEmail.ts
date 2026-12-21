/**
 * Emails a Direct Application's QuickBooks invoices once its SSG enrolment ID, grant ID and
 * SkillsFuture Credit claim are checked: the learner's invoice To the learner (Cc the Finance team),
 * and the grant and SkillsFuture Credit invoices To the Finance team in one email.
 * Rule: ./directApplicationInvoiceEmailRule.ts. Wording, To and Cc: Training Provider → Templates →
 * Order Enrolment Emails → Direct Application flow (never code); switch in the same page.
 *
 * Runs after every scheduled Fetch & Enrol Direct Applications run; never throws to the job.
 * POST /api/external/da-invoice-emails previews it (dryRun default true).
 */
import pool from './db';
import { ensureOrderIntakeSchema } from './orderIntake/orderIntakeSchema';
import { loadOrderEmailTemplates, loadOrderIntakeSettings } from './orderIntake/orderIntakeSettings';
import { renderOrderEmail, splitAddresses } from './orderIntake/orderIntakeRule';
import { baseVars, siteUrl } from './orderIntake/orderIntakeEmail';
import { loadStaffTeams, type StaffTeams } from './staffTeams/staffTeams';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from './staffTeams/staffTeamRule';
import { sendViaGmailOAuth } from './gmailOauthSend';
import { qboFetchInvoicePdf, qboReadInvoice, qboSparseUpdateInvoice, isVoidedQboInvoice } from './services/qboInvoiceService';
import { invoiceLinesWithClaimId } from './directApplicationInvoiceIdsRule';
import { daPaymentState, ensureDaPaymentColumns } from './directApplicationPayment';
import {
  DA_INVOICE_EMAIL_LIMIT, DA_INVOICE_EMAIL_LOOKBACK_DAYS, DA_INVOICE_EMAIL_STATE_TEXT,
  daFinanceEmailState, daFinanceInvoicesHtml, daInvoiceDetailsHtml, daInvoicePdfName, daLearnerEmailState,
  daPaymentNote, formatMoney, isQuickBooksInvoiceId, memoWithTpgPayment, money, netFeeOf, usesSkillsFutureCredit,
  type DaFinanceInvoice, type DaInvoiceEmailKind, type DaInvoiceFacts,
} from './directApplicationInvoiceEmailRule';
import { notStoppedSql } from './sop/workflowStop';

export interface DaInvoiceEmailItem {
  applicationId: string;
  learner: string;
  kind: DaInvoiceEmailKind;
  result: 'sent' | 'would_send' | 'waiting' | 'failed';
  detail?: string;
  to?: string;
  cc?: string[];
  subject?: string;
  invoices?: string[];
}

export interface DaInvoiceEmailSummary {
  enabled: boolean;
  dryRun: boolean;
  from: string | null;
  checked: number;
  sent: number;
  waiting: number;
  failed: number;
  items: DaInvoiceEmailItem[];
}

const QBO_APPS = ['app1', 'app2'] as const;
type QboApp = (typeof QBO_APPS)[number];

/** The invoice from whichever QuickBooks app holds it. */
async function readInvoice(invoiceId: string, lenient = false): Promise<{ app: QboApp; inv: Awaited<ReturnType<typeof qboReadInvoice>> }> {
  let lastError: unknown = null;
  for (const app of QBO_APPS) {
    try {
      const inv = await qboReadInvoice(app, invoiceId);
      if (inv?.id) return { app, inv };
    } catch (error) {
      lastError = error;
    }
  }
  // A dry run still lists what would go when QuickBooks cannot be read (numbers then come from the TMS).
  if (lenient) return { app: 'app1', inv: { id: invoiceId, raw: null } };
  throw new Error(`Invoice ${invoiceId} could not be read from QuickBooks${lastError instanceof Error ? `: ${lastError.message}` : ''}`);
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

interface Row {
  id: string; application_id: string; application_status: string | null; trainee_name: string | null; trainee_email: string | null;
  course_title: string | null; course_reference_number: string | null; course_run_id: string | null;
  start_date: string | null; end_date: string | null; enrolment_id: string | null;
  invoice_id: string | null; invoice_doc_number: string | null; grant_invoice_id: string | null; sfc_invoice_id: string | null;
  full_course_fee: string | null; gst: string | null; skillsfuture_subsidy: string | null; skillsfuture_credit: string | null;
  skillsfuture_credit_claim_id: string | null; grant_id: string | null; grant_ids: string[] | null; grant_total: string | null;
  tpg_payment_status: string | null; learner_logged: boolean; finance_logged: string[] | null;
}

export async function sendDaInvoiceEmails(options: {
  dryRun?: boolean; applicationId?: string; previewTo?: string; limit?: number;
} = {}): Promise<DaInvoiceEmailSummary> {
  const dryRun = options.dryRun !== false;
  const previewTo = options.previewTo?.trim().toLowerCase() || '';
  const limit = Math.min(200, Math.max(1, Math.floor(Number(options.limit) || DA_INVOICE_EMAIL_LIMIT)));
  await ensureOrderIntakeSchema();
  await ensureDaPaymentColumns();
  const settings = await loadOrderIntakeSettings();
  const summary: DaInvoiceEmailSummary = {
    enabled: settings.daInvoiceEmailEnabled, dryRun, from: settings.daInvoiceEmailFrom, checked: 0, sent: 0, waiting: 0, failed: 0, items: [],
  };
  // Off: a real run sends nothing. A dry run or a preview to one address still shows what would go.
  if (!settings.daInvoiceEmailEnabled && !dryRun && !previewTo) return summary;
  // A real sweep needs the switch date: without it every recent invoice would count as new.
  if (!dryRun && !previewTo && !options.applicationId && !settings.daInvoiceEmailFrom) return summary;

  const { rows } = await pool.query<Row>(
    `SELECT da.id::text, da.application_id, da.application_status, da.trainee_name, NULLIF(TRIM(da.trainee_email), '') AS trainee_email,
            da.course_title, da.course_reference_number, da.course_run_id::text AS course_run_id,
            da.course_start_date::text AS start_date, da.course_end_date::text AS end_date, TRIM(da.enrolment_id) AS enrolment_id,
            TRIM(da.invoice_id) AS invoice_id, da.invoice_doc_number, TRIM(da.grant_invoice_id) AS grant_invoice_id, TRIM(da.sfc_invoice_id) AS sfc_invoice_id,
            da.full_course_fee::text, da.gst::text, da.skillsfuture_subsidy::text, da.skillsfuture_credit::text,
            NULLIF(TRIM(COALESCE(da.skillsfuture_credit_claim_id, '')), '') AS skillsfuture_credit_claim_id,
            COALESCE(sg.grant_ids[1], NULLIF(TRIM(COALESCE(da.grant_id, '')), '')) AS grant_id, sg.grant_ids, sg.grant_total::text,
            da.tpg_payment_status,
            EXISTS (SELECT 1 FROM da_invoice_email_log l WHERE l.application_id = da.application_id AND l.kind = 'learner' AND l.invoice_id = TRIM(da.invoice_id)) AS learner_logged,
            (SELECT array_agg(l.invoice_id) FROM da_invoice_email_log l WHERE l.application_id = da.application_id AND l.kind = 'finance') AS finance_logged
       FROM da_application da
       LEFT JOIN (
         SELECT LOWER(TRIM(enrollment_id)) AS enrolment_key,
                array_agg(DISTINCT grant_id ORDER BY grant_id) FILTER (WHERE NULLIF(TRIM(grant_id), '') IS NOT NULL) AS grant_ids,
                SUM(CASE WHEN COALESCE(approved_grant_amount, 0) > 0 THEN approved_grant_amount ELSE COALESCE(estimated_grant_amount, 0) END) AS grant_total
           FROM ssg_grants GROUP BY 1
       ) sg ON sg.enrolment_key = LOWER(TRIM(da.enrolment_id))
      WHERE da.invoice_id ~ '^\\s*[0-9]+\\s*$'
        AND NULLIF(TRIM(COALESCE(da.application_id, '')), '') IS NOT NULL
        AND ($1::text IS NOT NULL AND (da.application_id = $1 OR da.id::text = $1)
             OR $1::text IS NULL
                AND da.created_at > NOW() - ($2::int * INTERVAL '1 day')
                AND ($3::date IS NULL OR (da.created_at AT TIME ZONE 'Asia/Singapore')::date >= $3::date)
                -- Only applications that still owe an email. The limit is on what a run sends, never on what it
                -- looks at: until 2026-12-21 the oldest 40 rows were read, sent ones too, so from the 41st
                -- application on nobody was ever emailed their invoice.
                AND LOWER(TRIM(COALESCE(da.application_status, ''))) <> 'cancelled'
                AND ${await notStoppedSql(`'da:' || da.id::text`)}
                AND (NOT EXISTS (SELECT 1 FROM da_invoice_email_log l WHERE l.application_id = da.application_id AND l.kind = 'learner' AND l.invoice_id = TRIM(da.invoice_id))
                  OR EXISTS (SELECT 1 FROM unnest(ARRAY[TRIM(da.grant_invoice_id), TRIM(da.sfc_invoice_id)]) fin
                              WHERE fin ~ '^[0-9]+$' AND NOT EXISTS (SELECT 1 FROM da_invoice_email_log l
                                WHERE l.application_id = da.application_id AND l.kind = 'finance' AND l.invoice_id = fin))))
      ORDER BY da.created_at ASC`,
    [options.applicationId?.trim() || null, DA_INVOICE_EMAIL_LOOKBACK_DAYS, settings.daInvoiceEmailFrom],
  );
  summary.checked = rows.length;
  if (!rows.length) return summary;

  const templates = await loadOrderEmailTemplates();
  const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const site = siteUrl();

  const note = (item: DaInvoiceEmailItem) => {
    summary.items.push(item);
    if (item.result === 'sent' || item.result === 'would_send') summary.sent += 1;
    else if (item.result === 'failed') summary.failed += 1;
    else summary.waiting += 1;
  };

  const release = (applicationId: string, kind: DaInvoiceEmailKind, invoiceIds: string[]) =>
    pool.query(`DELETE FROM da_invoice_email_log WHERE application_id = $1 AND kind = $2 AND invoice_id = ANY($3::text[])`,
      [applicationId, kind, invoiceIds]).catch(() => undefined);

  /** Claim the log rows before the email leaves, so two runs can never both send; false = already sent. */
  const claim = async (applicationId: string, kind: DaInvoiceEmailKind, invoiceIds: string[], to: string, cc: string[]) => {
    const got = await pool.query<{ invoice_id: string }>(
      `INSERT INTO da_invoice_email_log (application_id, kind, invoice_id, sent_to, cc)
       SELECT $1, $2, x, $4, $5 FROM unnest($3::text[]) AS x
       ON CONFLICT DO NOTHING RETURNING invoice_id`,
      [applicationId, kind, invoiceIds, to, cc.join(', ')],
    );
    if (got.rows.length === invoiceIds.length) return true;
    // Another run holds one of them: give back what this run took and send nothing.
    await release(applicationId, kind, got.rows.map((r) => r.invoice_id));
    return false;
  };
  const send = async (
    row: Row, kind: DaInvoiceEmailKind, invoiceIds: string[], to: string, cc: string[],
    mail: { subject: string; html: string }, attachments: { filename: string; content: Buffer }[],
  ): Promise<DaInvoiceEmailItem> => {
    const item: DaInvoiceEmailItem = {
      applicationId: row.application_id, learner: row.trainee_name || '', kind, result: 'would_send',
      to, cc, subject: mail.subject, invoices: attachments.map((a) => a.filename),
    };
    if (dryRun) return item;
    if (!previewTo && !(await claim(row.application_id, kind, invoiceIds, to, cc))) {
      return { ...item, result: 'waiting', detail: 'already sent' };
    }
    const sent = await sendViaGmailOAuth({
      to, cc, subject: previewTo ? `[Preview] ${mail.subject}` : mail.subject, html: mail.html,
      attachments: attachments.map((a) => ({ ...a, contentType: 'application/pdf' })), avoidDuplicateRetry: true,
    });
    if (!sent.ok) {
      // An uncertain outcome may have delivered the email: the claim stays, so nobody gets an invoice twice.
      if (!previewTo && !sent.uncertain) await release(row.application_id, kind, invoiceIds);
      return { ...item, result: 'failed', detail: `${sent.error || 'Gmail send failed'}${sent.uncertain ? ' (outcome uncertain: not retried, check the sent mail)' : ''}` };
    }
    console.log(`📧 [da-invoice-email] ${row.application_id} ${kind}: ${attachments.map((a) => a.filename).join(', ')} → ${[to, ...cc].join(', ')}`);
    return { ...item, result: 'sent' };
  };

  let handled = 0;   // applications emailed (or tried) by this run; a waiting one does not use up the limit
  for (const row of rows) {
    if (handled >= limit) break;
    const app = { ...row };
    const learnerState = daLearnerEmailState(app);
    const financeState = daFinanceEmailState(app);
    const financeIds = [row.grant_invoice_id, row.sfc_invoice_id].filter(isQuickBooksInvoiceId) as string[];
    const financeOpen = financeIds.filter((id) => previewTo || !(row.finance_logged || []).includes(id));
    const learnerDue = previewTo ? true : !row.learner_logged;
    const financeDue = financeOpen.length > 0;
    if (!learnerDue && !financeDue) continue;

    if (learnerDue && learnerState !== 'ready') {
      note({ applicationId: row.application_id, learner: row.trainee_name || '', kind: 'learner', result: 'waiting', detail: DA_INVOICE_EMAIL_STATE_TEXT[learnerState] });
    }
    if (financeDue && financeState !== 'ready') {
      note({ applicationId: row.application_id, learner: row.trainee_name || '', kind: 'finance', result: 'waiting', detail: DA_INVOICE_EMAIL_STATE_TEXT[financeState] });
    }
    const sendLearner = learnerDue && learnerState === 'ready';
    const sendFinance = financeDue && financeState === 'ready';
    if (!sendLearner && !sendFinance) continue;
    handled += 1;

    let stage: DaInvoiceEmailKind = sendLearner ? 'learner' : 'finance';
    try {
      // The learner invoice: its number and total, and the IDs it must carry before it is emailed.
      const { app: qboApp, inv } = await readInvoice(String(row.invoice_id), dryRun);
      if (isVoidedQboInvoice(inv.raw)) {
        note({ applicationId: row.application_id, learner: row.trainee_name || '', kind: 'learner', result: 'waiting', detail: 'the invoice is voided in QuickBooks' });
        continue;
      }
      const claimId = row.skillsfuture_credit_claim_id || '';
      const grantIds = row.grant_ids?.length ? row.grant_ids : (row.grant_id ? [row.grant_id] : []);
      const grantAmount = money(row.grant_total) || money(row.skillsfuture_subsidy);
      const amounts = { courseFee: money(row.full_course_fee), gst: money(row.gst), grantAmount, skillsFutureCredit: money(row.skillsfuture_credit) };
      const total = Number(inv.raw?.TotalAmt);
      const netFee = Number.isFinite(total) ? total : netFeeOf(amounts);
      const facts: DaInvoiceFacts = {
        invoiceNumber: inv.docNumber || row.invoice_doc_number || '', enrolmentId: row.enrolment_id || '', grantIds, claimId, ...amounts, netFee,
      };
      const payment = daPaymentState(row.tpg_payment_status);
      const paymentNote = daPaymentNote(payment, netFee);
      const dates = { startDate: row.start_date, endDate: row.end_date };
      const vars = {
        ...(await baseVars({ orderNumber: row.application_id, courseTitle: row.course_title || '', courseCode: row.course_reference_number || '', ...dates, courseRunId: row.course_run_id || '' })),
        LEARNER_NAME: row.trainee_name || 'Learner', APPLICATION_ID: row.application_id,
        INVOICE_NUMBER: facts.invoiceNumber, LEARNER_INVOICE_NUMBER: facts.invoiceNumber, ENROLMENT_ID: facts.enrolmentId,
        GRANT_ID: grantIds.join(', ') || '-', SFC_CLAIM_ID: claimId || '-', NET_FEE: formatMoney(netFee), PAYMENT_NOTE: paymentNote,
        SITE_LINK: site,
      };

      if (sendLearner) {
        // Before the PDF is made: the claim ID on the SkillsFuture line and, when the net fee was paid on
        // TPGateway, that fact in the invoice's message. Words only; a preview or dry run changes nothing.
        const update: Record<string, unknown> = {};
        if (usesSkillsFutureCredit(app) && claimId) {
          const plan = invoiceLinesWithClaimId(inv.raw?.Line, claimId);
          if (plan.result === 'updated') update.Line = plan.lines;
        }
        const memo = memoWithTpgPayment(inv.raw?.CustomerMemo?.value, payment, netFee);
        if (memo) update.CustomerMemo = { value: memo };
        if (Object.keys(update).length && !dryRun && !previewTo) {
          if (!inv.syncToken) throw new Error(`QuickBooks gave no SyncToken for invoice ${row.invoice_id}`);
          await qboSparseUpdateInvoice(qboApp, String(row.invoice_id), inv.syncToken, update);
        }
        const to = previewTo || String(row.trainee_email).toLowerCase();
        const cc = previewTo ? [] : ccWithTeams('da_invoice_learner', splitAddresses(templates.da_invoice_learner.cc).valid, teams, [to]);
        const mail = renderOrderEmail(templates.da_invoice_learner, { ...vars, INVOICE_DETAILS: daInvoiceDetailsHtml(facts) });
        const pdf = dryRun ? Buffer.alloc(0) : await qboFetchInvoicePdf(qboApp, String(row.invoice_id));
        const item = await send(row, 'learner', [String(row.invoice_id)], to, cc, mail,
          [{ filename: daInvoicePdfName('Invoice', facts.invoiceNumber || null, String(row.invoice_id)), content: pdf }]);
        note(item);
        if (item.result === 'sent' && !previewTo) {
          // The Direct Applications EMAIL column reads this.
          await pool.query(
            `UPDATE public.invoice_jobs SET invoice_sent_at = COALESCE(invoice_sent_at, now()),
                    invoice_sent_to = COALESCE(invoice_sent_to, $2), updated_at = now() WHERE qbo_invoice_id = $1`,
            [String(row.invoice_id), to]).catch(() => undefined);
        }
      }

      if (sendFinance) {
        stage = 'finance';
        const own = splitAddresses(templates.da_invoice_finance.to).valid;
        const team = (teams[EMAIL_TEAM_TO_FALLBACK.da_invoice_finance] || []).map((m) => m.email.trim().toLowerCase()).filter(Boolean);
        const all = previewTo ? [previewTo] : own.length ? own : team;
        if (!all.length) {
          note({ applicationId: row.application_id, learner: row.trainee_name || '', kind: 'finance', result: 'failed',
            detail: 'no To address in the template and no member in the Finance team (Company Setting → Teams)' });
          continue;
        }
        // Every To address is a recipient; the first is To, the others ride in Cc.
        const to = all[0];
        const cc = previewTo ? [] : [...all.slice(1), ...splitAddresses(templates.da_invoice_finance.cc).valid.filter((a) => !all.includes(a))];
        const invoices: DaFinanceInvoice[] = [];
        const attachments: { filename: string; content: Buffer }[] = [];
        for (const [id, label, file, reference] of [
          [row.grant_invoice_id, 'SWDA grant invoice', 'Grant_Invoice', grantIds.join(', ')],
          [row.sfc_invoice_id, 'SkillsFuture Credit invoice', 'SFC_Invoice', claimId ? `Claim ID ${claimId}` : ''],
        ] as const) {
          if (!id || !financeOpen.includes(id)) continue;
          const read = await readInvoice(id, dryRun);
          if (isVoidedQboInvoice(read.inv.raw)) continue;
          const amount = Number(read.inv.raw?.TotalAmt);
          invoices.push({ label, id, docNumber: read.inv.docNumber || null, reference: reference || null, amount: Number.isFinite(amount) ? amount : null });
          attachments.push({ filename: daInvoicePdfName(file, read.inv.docNumber || null, id), content: dryRun ? Buffer.alloc(0) : await qboFetchInvoicePdf(read.app, id) });
        }
        if (!invoices.length) continue;
        const mail = renderOrderEmail(templates.da_invoice_finance, { ...vars, ITEMS: daFinanceInvoicesHtml(invoices) });
        note(await send(row, 'finance', invoices.map((i) => i.id), to, cc, mail, attachments));
      }
    } catch (error) {
      note({ applicationId: row.application_id, learner: row.trainee_name || '', kind: stage, result: 'failed', detail: errorText(error) });
      console.warn(`⚠️ [da-invoice-email] ${row.application_id}: ${errorText(error)}`);
    }
  }
  return summary;
}
