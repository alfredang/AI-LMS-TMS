/**
 * Enhanced SFEC for a company registration (user request, 2026-12-17): the Company SWDA Form and the
 * IBF Company Form ask "Will the company use the Enhanced SFEC for this course?". On Yes the company
 * is emailed how to claim it, in four steps drawn as cards (template ca_sfec_apply_guide):
 *   1. Unlock the Enhanced SFEC, 2. Submit the claim, 3. The training provider requests the payment,
 *   4. The claim ID comes back.
 * Finance then enters the claim ID in the TMS (Finance → Claim Management → Enhanced SFEC Claim), which
 * makes the SFEC invoice and puts the company's invoice at the net fee after the grant and the SFEC
 * (lib/finance/sfecClaimRule.ts, lib/finance/sfecInvoiceRule.ts). Until then the company's first
 * invoice email is held, so the company receives one invoice, at the net fee.
 * Pure: no database.
 */

export interface SfecStep { no: number; title: string; who: 'Company' | 'Training provider'; text: string }

export function sfecApplySteps(providerName: string): SfecStep[] {
  const tp = providerName.trim() || 'the training provider';
  return [
    { no: 1, title: 'Unlock your Enhanced SFEC', who: 'Company',
      text: 'Log in to the SkillsFuture Enterprise Credit (SFEC) portal with Corppass and unlock your company\'s Enhanced SFEC, if it is not unlocked yet. Check that the balance covers this course.' },
    { no: 2, title: 'Submit the claim', who: 'Company',
      text: 'Submit a claim for this course: choose the course run, add the learners and enter the amount (up to the fee left after the SkillsFuture grant, before GST).' },
    { no: 3, title: 'We request the payment', who: 'Training provider',
      text: `${tp} requests the payment on your claim. Nothing for you to do here.` },
    { no: 4, title: 'Get the claim ID', who: 'Company',
      text: 'The claim gets its ID (SFEC-YYYY-NNNNNNN). Reply to this email with it; we enter it in our system and send you the invoice at the net fee.' },
  ];
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The {SFEC_STEPS} block: four numbered cards joined by arrows, in table markup that every email client draws. */
export function sfecApplyStepsHtml(providerName: string): string {
  const steps = sfecApplySteps(providerName);
  const card = (s: SfecStep) => [
    '<tr><td style="padding:0;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #d1d5db;border-radius:10px;background:#f9fafb;">',
    '<tr>',
    `<td width="56" valign="top" style="padding:14px 0 14px 14px;"><div style="width:36px;height:36px;line-height:36px;border-radius:18px;background:${s.who === 'Company' ? '#1d4ed8' : '#047857'};color:#ffffff;font-weight:bold;font-size:16px;text-align:center;">${s.no}</div></td>`,
    `<td style="padding:14px 14px 14px 6px;"><div style="font-weight:bold;font-size:15px;color:#111827;">${esc(s.title)}</div>`,
    `<div style="font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.04em;color:${s.who === 'Company' ? '#1d4ed8' : '#047857'};margin:2px 0 6px;">${esc(s.who === 'Company' ? 'Your company' : s.who)}</div>`,
    `<div style="font-size:13px;color:#374151;">${esc(s.text)}</div></td>`,
    '</tr></table>',
    '</td></tr>',
  ].join('');
  const arrow = '<tr><td style="text-align:center;font-size:18px;line-height:22px;color:#9ca3af;padding:2px 0;">&#8595;</td></tr>';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:12px 0;">${steps.map(card).join(arrow)}</table>`;
}

/** The company's form answer: true (Yes), false (No) or null (not answered). */
export function parsePlansSfec(v: unknown): boolean | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'yes' || s === 'true') return true;
  if (s === 'no' || s === 'false') return false;
  return null;
}

/**
 * The company's first invoice email waits while it plans to claim the Enhanced SFEC and no claim is
 * recorded yet: it then gets one invoice, at the net fee (template ca_sfec_invoice_company).
 */
export function holdInvoiceForSfec(app: { plansSfec: boolean | null; sfecClaimRecorded: boolean }): boolean {
  return app.plansSfec === true && !app.sfecClaimRecorded;
}
