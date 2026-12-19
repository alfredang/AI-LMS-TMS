/**
 * Enhanced SFEC for a company registration (user rules, 2026-12-17, 2026-12-19 and 2026-12-20): the company
 * chooses Enhanced SFEC as its payment option for the nett fee at checkout on the storefront (facts.paymentMethod
 * 'sfec'; a mixed cart still has the checkbox, facts.enhancedSfec), which sets the switch on the Company
 * SWDA Form and the IBF Company Form. On Yes, once its learners are enrolled and the enrolment result has
 * gone to Finance and Operations, the company is emailed how to claim it, in four steps drawn as cards
 * (template ca_sfec_apply_guide):
 *   1. Unlock the Enhanced SFEC, 2. Submit the claim, 3. The training provider requests the payment,
 *   4. Send us the claim ID on the Enhanced SFEC Claim form (QR code and link; a screenshot is optional).
 * The form (/sfec-claim/<order>, lib/orderIntake/sfecClaimSubmission.ts) records the claim (as Finance
 * would on Finance → Claim Management → Enhanced SFEC Claim), emails it to Finance and Operations, makes
 * the SFEC invoice and puts the company's invoice at the net fee after the grant and the SFEC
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
    { no: 4, title: 'Send us the claim ID', who: 'Company',
      text: 'The claim gets its ID (SFEC-YYYY-NNNNNNN). Send it to us on our Enhanced SFEC Claim form with the amount for each learner: scan the QR code or open the link below. You can add a photo or screenshot of the claim (optional). We then send you the invoice at the net fee.' },
  ];
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The {SFEC_STEPS} block: four numbered cards joined by arrows, in table markup that every email client
 * draws. With the Enhanced SFEC Claim form's link (and its QR picture), the last card carries both, so a
 * template saved before the form existed still leads the company to it.
 */
export function sfecApplyStepsHtml(providerName: string, form: { link: string; qrUrl?: string | null } | null = null): string {
  const steps = sfecApplySteps(providerName);
  const card = (s: SfecStep) => [
    '<tr><td style="padding:0;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #d1d5db;border-radius:10px;background:#f9fafb;">',
    '<tr>',
    `<td width="56" valign="top" style="padding:14px 0 14px 14px;"><div style="width:36px;height:36px;line-height:36px;border-radius:18px;background:${s.who === 'Company' ? '#1d4ed8' : '#047857'};color:#ffffff;font-weight:bold;font-size:16px;text-align:center;">${s.no}</div></td>`,
    `<td style="padding:14px 14px 14px 6px;"><div style="font-weight:bold;font-size:15px;color:#111827;">${esc(s.title)}</div>`,
    `<div style="font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.04em;color:${s.who === 'Company' ? '#1d4ed8' : '#047857'};margin:2px 0 6px;">${esc(s.who === 'Company' ? 'Your company' : s.who)}</div>`,
    `<div style="font-size:13px;color:#374151;">${esc(s.text)}</div>${s.no === 4 && form?.link ? sfecFormBlock(form) : ''}</td>`,
    '</tr></table>',
    '</td></tr>',
  ].join('');
  const arrow = '<tr><td style="text-align:center;font-size:18px;line-height:22px;color:#9ca3af;padding:2px 0;">&#8595;</td></tr>';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:12px 0;">${steps.map(card).join(arrow)}</table>`;
}

/** The Enhanced SFEC Claim form's QR code and button, inside the last step card. */
function sfecFormBlock(form: { link: string; qrUrl?: string | null }): string {
  const qr = form.qrUrl
    ? `<div style="margin:10px 0 6px;"><img src="${esc(form.qrUrl)}" width="160" height="160" alt="QR code of the Enhanced SFEC Claim form" style="display:block;border:0;"></div>`
    : '';
  return [
    qr,
    `<div style="margin:8px 0 4px;"><a href="${esc(form.link)}" style="display:inline-block;padding:9px 16px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;font-size:13px;">Open the Enhanced SFEC Claim form</a></div>`,
    `<div style="font-size:11px;color:#6b7280;word-break:break-all;">${esc(form.link)}</div>`,
  ].join('');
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
