/**
 * Website Course Registration - Personal: the proforma for a learner whose Personal Form was skipped
 * (user rule, 2026-12-20). The storefront sent every learner detail, Yes to "Will you use SkillsFuture
 * Credit?" and the amount to claim, so the Proforma Invoice Subflow runs from the order: the proforma is
 * made as a QuickBooks Estimate (lib/proforma, the same function the Personal Form uses) and emailed to
 * the learner, PDF attached, to submit the SkillsFuture Credit claim on MySkillsFuture.
 *
 * It never holds the learner back: the flow enrols them on TPGateway and settles the class whatever this
 * step or the claim does. A proforma QuickBooks could not make, or an email Gmail did not send, is tried
 * again on the next pass of the order; the email goes once (enrolment_detail_request.sfc_proforma_sent_at).
 * Rule: orderSfcProformaDue / orderSfcStepsHtml / sfcAmountToClaim in ./orderIntakeRule.ts. Never throws.
 */
import pool from '../db';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { loadStaffTeams, type StaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { createProforma, linkProformaToUser, proformaLink, readProformaPdf } from '../proforma/proformaStore';
import { mySkillsFutureCourseUrl } from '../proforma/proformaRule';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { loadOrderEmailTemplates } from './orderIntakeSettings';
import { baseVars, type OrderEmailContext } from './orderIntakeEmail';
import { orderSfcProformaDue, orderSfcStepsHtml, renderOrderEmail, sfcAmountToClaim, splitAddresses } from './orderIntakeRule';

interface DueRow {
  id: string; course_run_uuid: string; trainee_name: string | null; nric: string | null; email: string | null;
  date_of_birth: string | null; nationality: string | null; sponsorship_type: string; uses_sfc: boolean | null;
  sfc_amount: number | null; sfc_claim_id: string | null; sfc_proforma_sent_at: string | null; status: string; user_id: string | null;
}

const sgd = (n: number) => `S$${n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One line per learner for the order's step report. */
export async function sendOrderSfcProformas(orderIntakeId: string, ctx: OrderEmailContext, options: { dryRun: boolean }): Promise<string[]> {
  const steps: string[] = [];
  try {
    await ensureEnrolmentDetailRequestTable();
    const rows = (await pool.query<DueRow>(
      `SELECT id::text, course_run_uuid::text, trainee_name, nric, email, date_of_birth::text, nationality, sponsorship_type, uses_sfc,
              sfc_amount::float8 AS sfc_amount, sfc_claim_id, sfc_proforma_sent_at::text, status, user_id::text
         FROM enrolment_detail_request WHERE order_intake_id = $1 ORDER BY submitted_at`, [orderIntakeId])).rows;
    for (const r of rows.filter(orderSfcProformaDue)) {
      const who = r.trainee_name || r.email || 'learner';
      const to = splitAddresses(r.email || '').valid;
      if (options.dryRun) { steps.push(`${who}: would email the proforma invoice for the SkillsFuture Credit claim → ${to.join(', ') || 'nobody'}`); continue; }
      if (!to.length) { steps.push(`${who}: proforma invoice not emailed, the order has no valid learner email`); continue; }
      try {
        const p = await createProforma({
          courseRunUuid: r.course_run_uuid,
          learner: { name: r.trainee_name || 'Learner', email: r.email, nric: r.nric, nationality: r.nationality, dateOfBirth: r.date_of_birth },
        });
        await pool.query(`UPDATE enrolment_detail_request SET proforma_id = $2::uuid, updated_at = NOW() WHERE id = $1`, [r.id, p.id]);
        if (r.user_id && r.nric) await linkProformaToUser(r.course_run_uuid, r.nric, r.user_id).catch(() => undefined);
        const file = await readProformaPdf(p.id);
        if (!file) { steps.push(`${who}: proforma ${p.number} made, but QuickBooks gave no PDF yet; emailed on the next pass`); continue; }
        const template = (await loadOrderEmailTemplates()).order_sfc_proforma;
        const vars = await baseVars(ctx);
        const amount = sgd(sfcAmountToClaim(r.sfc_amount, p.amounts.netFee));
        const msfLink = mySkillsFutureCourseUrl(p.courseCode || ctx.courseCode);
        const link = proformaLink(p.id);
        const mail = renderOrderEmail(template, {
          ...vars, LEARNER_NAME: r.trainee_name || 'Learner', PROFORMA_NUMBER: p.number, NET_FEE: sgd(p.amounts.netFee), SFC_AMOUNT: amount,
          PROFORMA_LINK: link, MYSKILLSFUTURE_LINK: msfLink,
          SFC_STEPS: orderSfcStepsHtml({ mySkillsFutureLink: msfLink, proformaLink: link, amount, companyName: vars.COMPANY_NAME }),
        });
        const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
        const cc = ccWithTeams('order_sfc_proforma', splitAddresses(template.cc).valid, teams, to);
        // Claimed before the send, so two passes of the order never email it twice.
        const claimed = await pool.query(
          `UPDATE enrolment_detail_request SET sfc_proforma_sent_at = NOW(), updated_at = NOW() WHERE id = $1 AND sfc_proforma_sent_at IS NULL RETURNING id`, [r.id]);
        if (!claimed.rows.length) continue;
        const sent = await sendViaGmailOAuth({
          to: to.join(', '), cc, subject: mail.subject, html: mail.html,
          attachments: [{ filename: `${file.number}.pdf`, content: file.pdf, contentType: 'application/pdf' }],
        });
        if (!sent.ok) {
          await pool.query(`UPDATE enrolment_detail_request SET sfc_proforma_sent_at = NULL WHERE id = $1`, [r.id]);
          steps.push(`${who}: proforma ${p.number} email failed (${sent.error || 'Gmail did not send it'}); tried again on the next pass. The enrolment does not wait for it`);
          continue;
        }
        steps.push(`${who}: Proforma Invoice Subflow: proforma ${p.number} (net fee ${sgd(p.amounts.netFee)}) emailed for the SkillsFuture Credit claim of ${amount} → ${to.join(', ')}${cc.length ? ` (cc ${cc.join(', ')})` : ''}`);
      } catch (e: any) {
        steps.push(`${who}: proforma invoice not made (${String(e?.message || e).slice(0, 200)}); tried again on the next pass. The enrolment does not wait for it`);
      }
    }
  } catch (e: any) {
    steps.push(`Proforma invoice step failed: ${String(e?.message || e).slice(0, 200)}`);
  }
  return steps;
}
