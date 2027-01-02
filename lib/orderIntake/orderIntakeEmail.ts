import { sendViaGmailOAuth, type GmailAttachment } from '../gmailOauthSend';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { loadOrderEmailTemplates } from './orderIntakeSettings';
import { loadStaffTeams, type StaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams, formDataRecipients } from '../staffTeams/staffTeamRule';
import { sfecApplyStepsHtml } from '../finance/sfecApplyGuideRule';
import { docCheckHtml, type DocCheckResult } from './supportingDocCheckRule';
import type { FormRequestKey } from '../forms/ibfFormRule';
import {
  courseDatesLabel, downloadAllLinkHtml, escapeHtml, formQrHtml, renderOrderEmail, splitAddresses, staffEmailWithDownloadLink, withFormQrFirst,
  staffEmailAttachmentGroups, htmlFactTable, SUPPORTING_DOC_FORMATS, supportingDocsDownloadPath,
  type OrderEmailKey,
} from './orderIntakeRule';

/**
 * The three emails of the storefront order → enrolment flow. Wording, To and Cc come from
 * Training Provider → Order Enrolment Emails (order_intake_email_template).
 */
export interface OrderEmailContext {
  orderNumber: string;
  courseTitle: string;
  courseCode: string;
  startDate: string | null;
  endDate: string | null;
  courseRunId: string;
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
}

export async function baseVars(ctx: OrderEmailContext): Promise<Record<string, string>> {
  const tp = await getTrainingPartnerIdentifiers();
  return {
    ORDER_NUMBER: ctx.orderNumber || '-',
    COURSE_TITLE: ctx.courseTitle,
    COURSE_CODE: ctx.courseCode,
    COURSE_DATES: courseDatesLabel(ctx.startDate, ctx.endDate),
    COURSE_RUN_ID: ctx.courseRunId || '-',
    COMPANY_NAME: tp.name || tp.companyShortname,
    COMPANY_SHORT_NAME: tp.companyShortname,
    COMPANY_EMAIL: tp.supportEmail || tp.companyEmail,
    COMPANY_PHONE: tp.contactTel,
  };
}

export interface OrderEmailResult {
  status: 'sent' | 'dry_run' | 'skipped' | 'failed';
  to: string[];
  cc: string[];
  subject: string;
  detail?: string;
  attached?: number;
  /** Positions in the attachments given that Gmail did not take. */
  notAttached?: number[];
}

/** The form link to the buyer: To the buyer, Cc the template's Cc. */
export async function sendFormRequestEmail(
  key: Extract<OrderEmailKey, FormRequestKey>,
  ctx: OrderEmailContext, recipient: { name: string; email: string }, formLink: string, options: { dryRun: boolean },
  qrUrl?: string | null,
): Promise<OrderEmailResult> {
  const saved = (await loadOrderEmailTemplates())[key];
  // QR code first, website link second (user rule, 2026-12-17), also for a template saved before {FORM_QR}.
  const template = { ...saved, body: withFormQrFirst(saved.body) };
  const vars = { ...(await baseVars(ctx)), LEARNER_NAME: recipient.name || 'Learner', CONTACT_NAME: recipient.name || 'Sir/Madam', FORM_LINK: formLink,
    FORM_QR: qrUrl ? formQrHtml(formLink, qrUrl) : '' };
  const mail = renderOrderEmail(template, vars);
  const cc = splitAddresses(template.cc).valid.filter((a) => a !== recipient.email);
  const result: OrderEmailResult = { status: 'dry_run', to: [recipient.email], cc, subject: mail.subject };
  if (options.dryRun) return result;
  const sent = await sendViaGmailOAuth({ to: recipient.email, cc, subject: mail.subject, html: mail.html });
  return sent.ok ? { ...result, status: 'sent' } : { ...result, status: 'failed', detail: sent.error };
}

/** The order's enrolment result: To the Finance team, Cc the Operations team, beside the template's lists. */
export async function sendEnrolmentResultEmail(
  ctx: OrderEmailContext,
  input: {
    sponsorship: 'Self-sponsored' | 'Company-sponsored'; summary: string; itemsHtml: string;
    /** Every learner with their enrolment ID and SSG grant as an Excel file (a company order, user rule 2026-12-19). */
    dataFile?: GmailAttachment | null;
  },
  options: { dryRun: boolean; previewTo?: string },
): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).order_enrolment_result;
  const mail = renderOrderEmail(template, {
    ...(await baseVars(ctx)), SPONSORSHIP: input.sponsorship, SUMMARY: input.summary, ITEMS: input.itemsHtml,
    ORDERS_LINK: `${siteUrl()}/?view=orderEnrolmentEmails`,
  });
  const teams = options.previewTo ? {} : await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const lists = formDataRecipients(input.sponsorship, splitAddresses(template.to).valid, splitAddresses(template.cc).valid, teams);
  const to = options.previewTo ? splitAddresses(options.previewTo).valid : lists.to;
  const cc = options.previewTo ? [] : lists.cc;
  const result: OrderEmailResult = { status: 'dry_run', to, cc, subject: mail.subject };
  if (options.dryRun) return result;
  if (!to.length) return { ...result, status: 'skipped', detail: 'No Finance team member (Company Setting → Teams) and no To address on the Enrolment Result template' };
  const attachments = input.dataFile ? [input.dataFile] : undefined;
  if (attachments) result.attached = attachments.length;
  const sent = await sendViaGmailOAuth({ to: to.join(', '), cc, subject: mail.subject, html: mail.html, attachments });
  return sent.ok ? { ...result, status: 'sent' } : { ...result, status: 'failed', detail: sent.error };
}

/**
 * The submitted form to staff: To the Finance team, Cc the Operations team, beside the template's
 * own To and Cc lists (lib/staffTeams/staffTeamRule.ts, user rule 2026-12-17). A company form carries the link that downloads all its supporting documents.
 * The body summarises the submission and the form data goes as an Excel file (`dataFile`, user rule 2026-12-19).
 * With nobody to send to, nothing is sent (and the caller reports it). Documents are attached while they fit in one message;
 * otherwise the email carries the Drive folder link only.
 */
export async function sendStaffFormEmail(
  ctx: OrderEmailContext,
  input: {
    sponsorship: 'Self-sponsored' | 'Company-sponsored'; formDataHtml: string; enrolmentResult: string; driveFolderLink?: string | null; downloadAllLink?: string | null; attachments?: GmailAttachment[];
    /** The form data as an Excel file (lib/orderIntake/formDataWorkbookRule.ts): always attached, whatever the documents' size. */
    dataFile?: GmailAttachment | null;
  },
  options: { dryRun: boolean; previewTo?: string },
): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).staff_form_data;
  const link = input.driveFolderLink
    ? `<a href="${escapeHtml(input.driveFolderLink)}">${escapeHtml(input.driveFolderLink)}</a>` : 'none uploaded';
  const mail = renderOrderEmail(template, {
    ...(await baseVars(ctx)), SPONSORSHIP: input.sponsorship, FORM_DATA: input.formDataHtml,
    ENROLMENT_RESULT: input.enrolmentResult, DRIVE_FOLDER_LINK: link, DOWNLOAD_ALL_LINK: downloadAllLinkHtml(input.downloadAllLink),
  });
  mail.html = staffEmailWithDownloadLink(template.body, mail.html, input.downloadAllLink);
  const teams = options.previewTo ? {} : await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const lists = formDataRecipients(input.sponsorship, splitAddresses(template.to).valid, splitAddresses(template.cc).valid, teams);
  const to = options.previewTo ? splitAddresses(options.previewTo).valid : lists.to;
  const cc = options.previewTo ? [] : lists.cc;
  const files = input.attachments || [];
  const dataFile = input.dataFile ? [input.dataFile] : [];
  // Every document is attached (user rule, 2027-01-02): what does not fit this message follows in its own emails.
  const [first, ...more] = staffEmailAttachmentGroups(files, dataFile.reduce((sum, f) => sum + f.content.length, 0));
  const result: OrderEmailResult = { status: 'dry_run', to, cc, subject: mail.subject, attached: dataFile.length + files.length };
  if (more.length) result.detail = `Documents sent in ${more.length + 1} emails: too large for one`;
  if (options.dryRun) return result;
  if (!to.length) return { ...result, status: 'skipped', detail: 'No To address set (Training Provider → Order Enrolment Emails) and no Finance or Operations team member (Company Setting → Teams)' };
  const html = more.length
    ? `${mail.html}<p><em>The documents are too large for one email: the other ${files.length - first.length} follow in ${more.length} more email(s) with the same subject.</em></p>` : mail.html;
  return sendInParts(result, { html, link, first: [...dataFile, ...first], more, files });
}

/** The email, then the documents that do not fit it, in emails of their own. A document Gmail refuses is named, never dropped silently. */
async function sendInParts(
  result: OrderEmailResult, input: { html: string; link: string; first: GmailAttachment[]; more: GmailAttachment[][]; files: GmailAttachment[] },
): Promise<OrderEmailResult> {
  const { to, cc, subject } = result;
  const sent = await sendViaGmailOAuth({ to: to.join(', '), cc, subject, html: input.html, attachments: input.first });
  if (!sent.ok) return { ...result, status: 'failed', detail: sent.error };
  const notSent: GmailAttachment[] = [];
  for (const [i, group] of input.more.entries()) {
    const part = await sendViaGmailOAuth({
      to: to.join(', '), cc, subject: `${subject} - documents ${i + 2} of ${input.more.length + 1}`,
      html: `<p>More supporting documents of the form "${escapeHtml(subject)}":</p><ul>${group.map((f) => `<li>${escapeHtml(f.filename)}</li>`).join('')}</ul><p>All documents are also in the Google Drive folder: ${input.link}</p>`,
      attachments: group,
    }).catch((e: any) => ({ ok: false as const, error: e?.message || String(e) }));
    if (!part.ok) notSent.push(...group);
  }
  if (!notSent.length) return { ...result, status: 'sent' };
  console.error(`[staff form email] ${notSent.length} document(s) not emailed; they are in the Drive folder`);
  return {
    ...result, status: 'sent', attached: (result.attached ?? 0) - notSent.length, notAttached: notSent.map((f) => input.files.indexOf(f)),
    detail: `Not attached, open them from the Drive folder: ${notSent.map((f) => f.filename).join(', ')}`,
  };
}

/**
 * Documents a company added to its Drive folder after the form (companyFolderDocuments.ts, user rule
 * 2027-01-02): the same To and Cc as the form's own email, the document check on top, every new file attached.
 */
export async function sendAddedDocumentsEmail(ctx: OrderEmailContext, input: {
  companyName: string; uen: string; submissionId: string; check: DocCheckResult; attachments: GmailAttachment[]; folderLink: string;
  tooLarge: Array<{ name: string; link: string | null }>; otherFiles: string[]; learnersWaiting: number; classPending: boolean;
}): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).staff_form_data;
  const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const { to, cc } = formDataRecipients('Company-sponsored', splitAddresses(template.to).valid, splitAddresses(template.cc).valid, teams);
  const subject = `Supporting documents added by ${input.companyName} - ${ctx.courseTitle}${ctx.orderNumber ? ` (order ${ctx.orderNumber})` : ''}`;
  const result: OrderEmailResult = { status: 'dry_run', to, cc, subject, attached: input.attachments.length };
  if (!to.length) return { ...result, status: 'skipped', detail: 'No To address set (Training Provider → Order Enrolment Emails) and no Finance or Operations team member (Company Setting → Teams)' };
  const a = (url: string, label: string) => `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
  const list = (items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
  const review = siteUrl() ? `${siteUrl()}${supportingDocsDownloadPath(input.submissionId)}` : '';
  const [first, ...more] = staffEmailAttachmentGroups(input.attachments);
  const html = `<p>${escapeHtml(input.companyName)} added ${input.attachments.length + input.tooLarge.length} supporting document(s) to its Google Drive folder after its Company SWDA Form.</p>`
    + docCheckHtml(input.check)
    + htmlFactTable([
      ['Company', input.companyName], ['UEN', input.uen], ['Course', `${ctx.courseTitle} (${ctx.courseCode})`], ['Course dates', courseDatesLabel(ctx.startDate, ctx.endDate)],
      ['Course Run ID', ctx.courseRunId || 'Not in the LMS yet'], ['Order number', ctx.orderNumber || '-'],
    ])
    + (input.attachments.length ? `<p><strong>Attached now:</strong></p>${list(input.attachments.map((f) => escapeHtml(f.filename)))}` : '')
    + (input.tooLarge.length ? `<p><strong>Too large to attach, open from Google Drive:</strong></p>${list(input.tooLarge.map((f) => (f.link ? a(f.link, f.name) : escapeHtml(f.name))))}` : '')
    + (input.otherFiles.length ? `<p><strong>Not an accepted file type</strong> (${escapeHtml(SUPPORTING_DOC_FORMATS)}), not attached. Ask the company for the right type:</p>${list(input.otherFiles.map(escapeHtml))}` : '')
    + `<p>${input.classPending ? 'The class is not in the LMS yet: the form is kept and runs by itself when the class is there.'
      : input.learnersWaiting ? `${input.learnersWaiting} learner(s) are waiting. When the documents are in order, open the review page and press Enrol all learners.` : 'No learner on this form is waiting to be enrolled.'}</p>`
    + `<p>${review ? `${a(review, 'Open the form and all its documents')} (staff sign-in)<br>` : ''}${a(input.folderLink, 'Open the Google Drive folder')}</p>`
    + (more.length ? `<p><em>The documents are too large for one email: the other ${input.attachments.length - first.length} follow in ${more.length} more email(s) with the same subject.</em></p>` : '');
  return sendInParts(result, { html, link: a(input.folderLink, input.folderLink), first, more, files: input.attachments });
}

/**
 * The company's own documents folder (template company_docs_folder, user rule 2027-01-02): To the contact on
 * the form, when the form came without its supporting documents or they do not cover every learner.
 */
export async function sendCompanyDocsFolderEmail(
  ctx: OrderEmailContext,
  input: { contactName: string; contactEmail: string; employerName: string; learnerNames: string[]; folderLink: string; folderName: string },
  options: { dryRun: boolean },
): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).company_docs_folder;
  const names = input.learnerNames.filter(Boolean);
  const mail = renderOrderEmail(template, {
    ...(await baseVars(ctx)), CONTACT_NAME: input.contactName || 'Sir/Madam', EMPLOYER_NAME: input.employerName || 'your company',
    LEARNER_NAMES: names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] || 'your learners'),
    FOLDER_LINK: input.folderLink, FOLDER_NAME: input.folderName,
  });
  const to = splitAddresses(input.contactEmail).valid;
  const cc = splitAddresses(template.cc).valid.filter((a) => !to.includes(a));
  const result: OrderEmailResult = { status: 'dry_run', to, cc, subject: mail.subject };
  if (options.dryRun) return result;
  if (!to.length) return { ...result, status: 'skipped', detail: 'The form has no valid contact email' };
  const sent = await sendViaGmailOAuth({ to: to.join(', '), cc, subject: mail.subject, html: mail.html });
  return sent.ok ? { ...result, status: 'sent' } : { ...result, status: 'failed', detail: sent.error };
}

/**
 * The Enhanced SFEC how-to-claim email (template ca_sfec_apply_guide, user requests 2026-12-17 and
 * 2026-12-19): To the company contact, Cc the template's Cc and the Finance team. Sent by the order flow
 * once the enrolment result has reached Finance and Operations, when the company will use the SFEC. Its
 * last step carries the Enhanced SFEC Claim form's QR code and link (`form`).
 */
export async function sendSfecApplyGuideEmail(
  ctx: OrderEmailContext,
  input: { contactName: string; contactEmail: string; employerName: string; learnerNames: string[]; form?: { link: string; qrUrl?: string | null } | null },
  options: { dryRun: boolean },
): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).ca_sfec_apply_guide;
  const vars = await baseVars(ctx);
  const names = input.learnerNames.filter(Boolean);
  const mail = renderOrderEmail(template, {
    ...vars, CONTACT_NAME: input.contactName || 'Sir/Madam', EMPLOYER_NAME: input.employerName || 'your company',
    LEARNER_NAMES: names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] || 'your learners'),
    SFEC_STEPS: sfecApplyStepsHtml(vars.COMPANY_NAME || '', input.form ?? null),
    SFEC_FORM_LINK: input.form?.link || '',
  });
  const to = splitAddresses(input.contactEmail).valid;
  const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const cc = ccWithTeams('ca_sfec_apply_guide', splitAddresses(template.cc).valid, teams, to);
  const result: OrderEmailResult = { status: 'dry_run', to, cc, subject: mail.subject };
  if (options.dryRun) return result;
  if (!to.length) return { ...result, status: 'skipped', detail: 'The form has no valid contact email' };
  const sent = await sendViaGmailOAuth({ to: to.join(', '), cc, subject: mail.subject, html: mail.html });
  return sent.ok ? { ...result, status: 'sent' } : { ...result, status: 'failed', detail: sent.error };
}

/**
 * The company's Enhanced SFEC claim to staff (template ca_sfec_claim_staff, user rule 2026-12-19): To the
 * Finance team, Cc the Operations team, beside the template's own To and Cc (formDataRecipients), with the
 * photo or screenshot of the claim attached when the company added one.
 */
export async function sendSfecClaimStaffEmail(
  ctx: OrderEmailContext,
  input: {
    employerName: string; uen: string; contactName: string; contactEmail: string; claimId: string; total: number;
    itemsHtml: string; screenshotLink: string | null; nextStep: string; screenshot?: GmailAttachment | null;
  },
  options: { dryRun: boolean },
): Promise<OrderEmailResult> {
  const template = (await loadOrderEmailTemplates()).ca_sfec_claim_staff;
  const money = `$${input.total.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const mail = renderOrderEmail(template, {
    ...(await baseVars(ctx)), EMPLOYER_NAME: input.employerName, UEN: input.uen, CONTACT_NAME: input.contactName || '-',
    CONTACT_EMAIL: input.contactEmail || '-', SFEC_CLAIM_ID: input.claimId, SFEC_AMOUNT: money, ITEMS: input.itemsHtml,
    SCREENSHOT: input.screenshotLink ? `<a href="${escapeHtml(input.screenshotLink)}">attached, and in the company's supporting documents folder</a>` : 'none sent (it is optional)',
    NEXT_STEP: input.nextStep, CLAIMS_LINK: `${siteUrl()}/?view=sfecClaim`,
  });
  const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
  const lists = formDataRecipients('Company-sponsored', splitAddresses(template.to).valid, splitAddresses(template.cc).valid, teams);
  const attachments = input.screenshot ? [input.screenshot] : undefined;
  const result: OrderEmailResult = { status: 'dry_run', to: lists.to, cc: lists.cc, subject: mail.subject, attached: attachments?.length ?? 0 };
  if (options.dryRun) return result;
  if (!lists.to.length) return { ...result, status: 'skipped', detail: 'No Finance team member (Company Setting → Teams) and no To address on the template' };
  const sent = await sendViaGmailOAuth({ to: lists.to.join(', '), cc: lists.cc, subject: mail.subject, html: mail.html, attachments });
  return sent.ok ? { ...result, status: 'sent' } : { ...result, status: 'failed', detail: sent.error };
}
