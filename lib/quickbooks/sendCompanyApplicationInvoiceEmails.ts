import pool from '../db';
import { holdInvoiceForSfec } from '../finance/sfecApplyGuideRule';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { qboFetchInvoicePdf, qboGetDefaultInvoiceEmailFields } from '../services/qboInvoiceService';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import {
  buildCaInvoiceEmailHtml,
  buildCaInvoiceEmailText,
  caInvoicePdfFileName,
  readCaInvoicePaymentDetails,
} from './caInvoiceEmailBody';

/**
 * Sends one QuickBooks email per unique main tax invoice covering the given
 * Company Application row IDs.
 *
 * Recipient is the EMPLOYER contact email (NOT the trainee email). Grant
 * invoices are not emailed; those are internal records billed to WSG.
 *
 * Server-side gates:
 *   - master toggle (training_provider.ca_auto_send_invoice_email) must be ON
 *   - row must have invoice_id
 *   - row must have supporting_doc_verification_status = 'verified'
 *
 * Automatic and manual sends use the same gates. There is no bypass for
 * supporting-document verification.
 */

export interface CaInvoiceEmailFailure {
  invoiceDocNumber: string;
  employer: string;
  error: string;
}

export interface CaInvoiceEmailSummary {
  sent: number;
  failed: number;
  skippedAlreadySent: number;
  skippedMissingEmail: number;
  skippedNoInvoice: number;
  skippedNoInvoiceRows: Array<{ id: string; employer: string }>;
  // Rows whose supporting doc isn't verified yet. Server-side mirror of the
  // UI gate — surfaces when an API caller bypasses the View page block.
  skippedNotVerified: number;
  skippedNotVerifiedRows: Array<{ id: string; employer: string }>;
  /** Held: the company will claim the Enhanced SFEC and no claim is recorded yet. */
  skippedSfecPending?: number;
  failures: CaInvoiceEmailFailure[];
  totalGroups: number;
  // True when the global toggle (training_provider.ca_auto_send_invoice_email)
  // is OFF and the call was suppressed without contacting QuickBooks. Lets
  // the caller surface a "held in test mode" message in the UI.
  toggleDisabled?: boolean;
}

interface Group {
  invoiceId: string;
  invoiceDocNumber: string;
  employerEmail: string;
  employerName: string;
  employerUen: string;
  rowIds: string[];
  anyAlreadySent: boolean;
}

/**
 * The applications whose invoice email waits for an Enhanced SFEC claim (holdInvoiceForSfec). A tenant
 * without the company form or SFEC tables holds nothing; a failed lookup holds nothing either, so the
 * invoice email is never stopped by this check going wrong.
 */
async function applicationsHeldForSfec(ids: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  try {
    const ready = (await pool.query(
      `SELECT to_regclass('public.order_intake_company_submission') IS NOT NULL AS subs,
              to_regclass('public.sfec_claim_trainee') IS NOT NULL AS claims`)).rows[0];
    if (!ready?.subs) return held;
    const rows = (await pool.query(
      `SELECT ca.id::text AS id,
              (SELECT s.plans_sfec FROM public.order_intake_company_submission s
                WHERE ca.id = ANY(s.application_ids) ORDER BY s.created_at DESC LIMIT 1) AS plans_sfec,
              ${ready.claims ? `EXISTS (SELECT 1 FROM public.sfec_claim_trainee t
                       WHERE NULLIF(TRIM(ca.enrolment_id), '') IS NOT NULL
                         AND LOWER(TRIM(t.enrolment_id)) = LOWER(TRIM(ca.enrolment_id)))` : 'false'} AS sfec_claim_recorded
         FROM public.company_application ca WHERE ca.id = ANY($1::uuid[])`, [ids])).rows;
    for (const r of rows) {
      if (holdInvoiceForSfec({ plansSfec: r.plans_sfec ?? null, sfecClaimRecorded: !!r.sfec_claim_recorded })) held.add(r.id);
    }
  } catch (err) {
    console.warn('[sendCompanyApplicationInvoiceEmails] Enhanced SFEC hold check failed (nothing held):', err instanceof Error ? err.message : err);
  }
  return held;
}

export async function sendCompanyApplicationInvoiceEmails(
  applicationIds: string[],
  /**
   * holdPendingSfec: the automatic sends hold a company that said it will claim the Enhanced SFEC
   * until its claim is recorded (holdInvoiceForSfec, lib/finance/sfecApplyGuideRule.ts), so it gets
   * one invoice, at the net fee (template ca_sfec_invoice_company). The staff button sends anyway.
   */
  options: { holdPendingSfec?: boolean } = {},
): Promise<CaInvoiceEmailSummary> {
  const summary: CaInvoiceEmailSummary = {
    sent: 0,
    failed: 0,
    skippedAlreadySent: 0,
    skippedMissingEmail: 0,
    skippedNoInvoice: 0,
    skippedNoInvoiceRows: [],
    skippedNotVerified: 0,
    skippedNotVerifiedRows: [],
    skippedSfecPending: 0,
    failures: [],
    totalGroups: 0,
  };

  const uniqueIds = Array.from(new Set(applicationIds.filter(Boolean)));
  if (!uniqueIds.length) return summary;

  // Master kill switch — when the toggle on the View page is OFF, suppress
  // the manual "Send Invoice Email" send. The caller still sees a structured
  // summary so the UI can render "held in test mode" instead of pretending
  // the email went out.
  //
  // Fails closed: if the toggle query itself errors, we treat it as OFF.
  // Better to drop a real send than to silently email real employers when
  // admin believes they're in test mode (the whole point of the toggle).
  try {
    const toggleRes = await pool.query(
      `SELECT COALESCE(ca_auto_send_invoice_email, false) AS enabled
         FROM training_provider
        LIMIT 1`
    );
    const enabled = !!toggleRes.rows[0]?.enabled;
    if (!enabled) {
      return { ...summary, toggleDisabled: true };
    }
  } catch (err) {
    console.error('[sendCompanyApplicationInvoiceEmails] toggle check failed — failing closed (no send):', err);
    return { ...summary, toggleDisabled: true };
  }

  const rowsRes = await pool.query(
    `SELECT id,
            invoice_id,
            invoice_doc_number,
            invoice_sent_at,
            employer_org_name,
            employer_uen,
            employer_contact_email,
            supporting_doc_verification_status
       FROM public.company_application
      WHERE id = ANY($1::uuid[])
        AND ca_cancelled_at IS NULL`,
    [uniqueIds]
  );

  const sfecHeld = options.holdPendingSfec ? await applicationsHeldForSfec(uniqueIds) : new Set<string>();
  const groups = new Map<string, Group>();

  for (const row of rowsRes.rows) {
    // Server-side verification gate. UI already blocks this case, but a direct
    // API call must not bypass the rule that employers are only emailed once
    const verificationStatus = String(row.supporting_doc_verification_status || '').trim().toLowerCase();
    if (verificationStatus !== 'verified') {
      summary.skippedNotVerified++;
      summary.skippedNotVerifiedRows.push({
        id: String(row.id),
        employer: String(row.employer_org_name || '').trim(),
      });
      continue;
    }
    if (sfecHeld.has(String(row.id))) {
      summary.skippedSfecPending = (summary.skippedSfecPending || 0) + 1;
      continue;
    }
    const invoiceId = String(row.invoice_id || '').trim();
    if (!invoiceId) {
      summary.skippedNoInvoice++;
      summary.skippedNoInvoiceRows.push({
        id: String(row.id),
        employer: String(row.employer_org_name || '').trim(),
      });
      continue;
    }
    const g = groups.get(invoiceId) ?? {
      invoiceId,
      invoiceDocNumber: String(row.invoice_doc_number || '').trim(),
      employerEmail: String(row.employer_contact_email || '').trim(),
      employerName: String(row.employer_org_name || '').trim(),
      employerUen: String(row.employer_uen || '').trim(),
      rowIds: [],
      anyAlreadySent: false,
    };
    if (!g.employerEmail && row.employer_contact_email) {
      g.employerEmail = String(row.employer_contact_email).trim();
    }
    if (row.invoice_sent_at) g.anyAlreadySent = true;
    g.rowIds.push(String(row.id));
    groups.set(invoiceId, g);
  }

  summary.totalGroups = groups.size;

  for (const g of groups.values()) {
    // One invoice covers every learner from this employer on this run, not just
    // the rows that were selected. Judge — and stamp — the invoice as a whole:
    // otherwise sending for half the class left the other half unstamped, and
    // selecting them later emailed the SAME invoice to the employer again; and
    // an unverified classmate on the invoice slipped past the verification rule.
    try {
      const siblings = await pool.query(
        `SELECT id::text AS id,
                invoice_sent_at,
                LOWER(TRIM(COALESCE(supporting_doc_verification_status, ''))) AS verification
           FROM public.company_application
          WHERE invoice_id = $1
            AND ca_cancelled_at IS NULL`,
        [g.invoiceId]
      );
      if (siblings.rows.some((r: any) => r.invoice_sent_at)) g.anyAlreadySent = true;
      const unverified = siblings.rows.filter((r: any) => r.verification !== 'verified');
      if (!g.anyAlreadySent && unverified.length > 0) {
        summary.skippedNotVerified++;
        for (const r of unverified) {
          summary.skippedNotVerifiedRows.push({ id: String(r.id), employer: g.employerName });
        }
        continue;
      }
      g.rowIds = Array.from(new Set([...g.rowIds, ...siblings.rows.map((r: any) => String(r.id))]));
    } catch (siblingErr) {
      // Can't see the whole invoice — don't risk a duplicate or unverified send.
      summary.failed++;
      summary.failures.push({
        invoiceDocNumber: g.invoiceDocNumber || g.invoiceId,
        employer: g.employerName,
        error: `Could not check the other learners on this invoice: ${siblingErr instanceof Error ? siblingErr.message : String(siblingErr)}`,
      });
      continue;
    }

    if (g.anyAlreadySent) {
      summary.skippedAlreadySent++;
      continue;
    }
    if (!g.employerEmail) {
      summary.skippedMissingEmail++;
      summary.failures.push({
        invoiceDocNumber: g.invoiceDocNumber || g.invoiceId,
        employer: g.employerName,
        error: 'Missing employer contact email',
      });
      continue;
    }

    // Atomically claim: UPDATE only succeeds for rows where invoice_sent_at IS NULL.
    // If rowCount = 0, another concurrent caller (e.g. auto-send firing while admin
    // clicks manual Send) already claimed these rows — skip cleanly so the employer
    // never receives two emails for the same invoice. We claim BEFORE calling QBO
    // so the second caller sees the stamp; on QBO failure we roll back so retries
    // can still re-send.
    let claimed;
    try {
      claimed = await pool.query(
        `UPDATE public.company_application
            SET invoice_sent_at = now(),
                invoice_sent_to = $1,
                updated_at      = now()
          WHERE id = ANY($2::uuid[])
            AND invoice_sent_at IS NULL
          RETURNING id`,
        [g.employerEmail, g.rowIds]
      );
    } catch (claimErr) {
      summary.failed++;
      const message = claimErr instanceof Error ? claimErr.message : String(claimErr);
      summary.failures.push({
        invoiceDocNumber: g.invoiceDocNumber || g.invoiceId,
        employer: g.employerName,
        error: `Claim failed before send: ${message}`,
      });
      console.warn(
        `[ca-email] Claim UPDATE failed for invoice ${g.invoiceDocNumber || g.invoiceId}:`,
        message
      );
      continue;
    }

    if ((claimed.rowCount ?? 0) === 0) {
      // Lost the race — another worker (or a prior run) already stamped these.
      summary.skippedAlreadySent++;
      continue;
    }

    const claimedRowIds = claimed.rows.map(r => String(r.id));

    try {
      // QuickBooks' /send takes no message body, so the email is sent here with
      // the agreed wording and the invoice PDF attached. CC/BCC keep the same
      // defaults QuickBooks used. Any failure throws into the rollback below.
      const docNumber = g.invoiceDocNumber || g.invoiceId;
      const text = buildCaInvoiceEmailText(docNumber, readCaInvoicePaymentDetails());
      const emailFields = await qboGetDefaultInvoiceEmailFields(undefined);
      const pdf = await qboFetchInvoicePdf(undefined, g.invoiceId);
      // QuickBooks' default Cc, then the Finance and Operations teams (user rule, 2026-12-19).
      const teams = await loadStaffTeams().catch(() => ({}));
      const cc = ccWithTeams('ca_invoice_company', String(emailFields.BillEmailCc?.Address || '').split(',').map((a) => a.trim()).filter(Boolean), teams, [g.employerEmail]);
      const sent = await sendViaGmailOAuth({
        to: g.employerEmail,
        cc: cc.length ? cc.join(', ') : undefined,
        bcc: emailFields.BillEmailBcc?.Address,
        subject: `Invoice ${docNumber}`,
        text,
        html: buildCaInvoiceEmailHtml(text),
        attachments: [
          { filename: caInvoicePdfFileName(docNumber), contentType: 'application/pdf', content: pdf },
        ],
        avoidDuplicateRetry: true,
      });
      if (!sent.ok) {
        const failed = new Error(sent.error || 'Gmail send failed') as Error & { uncertain?: boolean };
        failed.uncertain = !!sent.uncertain;
        throw failed;
      }
      summary.sent++;
      console.log(
        `[ca-email] Sent invoice ${g.invoiceDocNumber || g.invoiceId} to ${g.employerEmail} (employer: ${g.employerName}, ${claimedRowIds.length} learner${claimedRowIds.length === 1 ? '' : 's'})`
      );
    } catch (err) {
      // Roll back the claim so a future retry can re-send. Without this rollback
      // a transient QBO error would leave the row marked "sent" forever and the
      // employer would never receive the invoice. Wrapped in try/catch (not
      // just .catch on the Promise) to also handle the edge case where
      // pool.query throws synchronously during parameter binding.
      // An uncertain Gmail outcome may already have delivered the email, so the
      // claim stays and nobody is emailed the same invoice twice.
      try {
        if ((err as { uncertain?: boolean })?.uncertain) {
          console.warn(`[ca-email] Send outcome uncertain for ${g.invoiceDocNumber || g.invoiceId}; keeping claim to avoid a duplicate email. Check the sent mail before resending.`);
        } else {
          await pool.query(
            `UPDATE public.company_application
                SET invoice_sent_at = NULL,
                    invoice_sent_to = NULL,
                    updated_at      = now()
              WHERE id = ANY($1::uuid[])`,
            [claimedRowIds]
          );
        }
      } catch (rollbackErr) {
        console.warn(
          `[ca-email] Failed to roll back invoice_sent_at after send error for ${g.invoiceDocNumber || g.invoiceId}:`,
          rollbackErr instanceof Error ? rollbackErr.message : rollbackErr
        );
      }

      summary.failed++;
      const message = err instanceof Error ? err.message : String(err);
      summary.failures.push({
        invoiceDocNumber: g.invoiceDocNumber || g.invoiceId,
        employer: g.employerName,
        error: message,
      });
      console.warn(
        `[ca-email] Failed to send invoice ${g.invoiceDocNumber || g.invoiceId}:`,
        message
      );
    }
  }

  return summary;
}
