/**
 * The Congratulations and Certificate email tells the learner what they can still do after the course
 * (user request, 2026-12-17): sign in to the TMS for the latest course materials, consult their trainer
 * for assistance, and write in for a free refresher course.
 *
 * The certificate template is data (training_provider.certificate_email_body), so this section is held in
 * code: a template that carries {AFTER_COURSE_SUPPORT} gets it there, any other template gets it before its
 * sign-off ("Best regards", "Kind regards", "Regards"), else at the end. Every certificate sender (the
 * 6:30 PM job, Send Certificate, the test email and the editor preview) goes through withAfterCourseSupport.
 * Pure and DB-free (client-safe).
 */
export const AFTER_COURSE_SUPPORT_VARIABLE = 'AFTER_COURSE_SUPPORT';

export interface AfterCourseValues {
  /** The TMS address (NEXT_PUBLIC_BASE_URL); without it the line names the TMS without a link. */
  siteUrl?: string | null;
  /** Where learners write in: the support email (also the email's Reply-To). */
  enquiryEmail?: string | null;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const safeUrl = (u?: string | null) => {
  const url = String(u || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : '';
};
const safeEmail = (e?: string | null) => {
  const email = String(e || '').trim();
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email) ? email : '';
};

/** The three lines, in plain words; the HTML and text versions both come from these. */
export function afterCourseLines(v: AfterCourseValues): { text: string; html: string }[] {
  const site = safeUrl(v.siteUrl);
  const email = safeEmail(v.enquiryEmail);
  return [
    {
      text: `Sign in to our TMS${site ? ` at ${site}` : ''} any time to get the latest course materials.`,
      html: `Sign in to our TMS${site ? ` at <a href="${escapeHtml(site)}">${escapeHtml(site)}</a>` : ''} any time to get the latest course materials.`,
    },
    {
      text: 'Need help with the course content? You can consult your trainer for assistance: reply to this email and we will put you in touch.',
      html: 'Need help with the course content? You can consult your trainer for assistance: reply to this email and we will put you in touch.',
    },
    {
      text: `Would you like a free refresher course? Write in to us${email ? ` at ${email}` : ' by replying to this email'}.`,
      html: `Would you like a free refresher course? Write in to us${email ? ` at <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>` : ' by replying to this email'}.`,
    },
  ];
}

export function afterCourseHtml(v: AfterCourseValues): string {
  const items = afterCourseLines(v).map((l) => `<li style="margin:0 0 4px 0;">${l.html}</li>`).join('');
  return `<p style="margin:12px 0 4px 0;"><strong>After your course</strong></p><ul style="margin:0 0 12px 0;padding-left:20px;">${items}</ul>`;
}

export function afterCourseText(v: AfterCourseValues): string {
  return ['After your course:', ...afterCourseLines(v).map((l) => `- ${l.text}`)].join('\n');
}

/**
 * The certificate body with the After your course section in it, HTML or text to match the template.
 * Run it before the other {VARIABLE} replacements: the section is finished text, escaped here.
 */
export function withAfterCourseSupport(body: string, v: AfterCourseValues): string {
  const source = body || '';
  const isHtml = /<[a-z][\s\S]*>/i.test(source);
  const block = isHtml ? afterCourseHtml(v) : afterCourseText(v);
  const token = `{${AFTER_COURSE_SUPPORT_VARIABLE}}`;
  if (source.includes(token)) return source.split(token).join(block);
  const signOff = isHtml
    ? source.search(/<p[^>]*>\s*(?:(?:best|kind|warm(?:est)?)\s+)?regards\b/i)
    : source.search(/^[ \t]*(?:(?:best|kind|warm(?:est)?)\s+)?regards\b/im);
  if (signOff >= 0) return `${source.slice(0, signOff)}${block}\n${isHtml ? '' : '\n'}${source.slice(signOff)}`;
  return `${source}\n${isHtml ? '' : '\n'}${block}`;
}
