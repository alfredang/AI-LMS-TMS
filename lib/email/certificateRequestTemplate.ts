/** Separate from the scheduled Congratulations email. Plain text in the editor, links in the email. */
export const REQUEST_SUBJECT = 'Certificate Link (WSQ Funded; TGS-xxxxxxxxxx)';
const LOGIN = 'https://lms-tms.tertiaryinfotech.com/';
const HISTORY = 'You can also view and download your certificates from Certificate History in your learner dashboard.';
const LOGIN_TEXT = HISTORY + '\nLog in to your learner dashboard at ' + LOGIN;
export const NO_RECORD_SUBJECT = 'Update on your certificate request';
export const NO_RECORD_BODY = `Hello {LEARNER_NAME},

No competent record found yet.

We could not find a matching record for the courses you requested. If you recently completed a course, your results may still be pending. Please check your course code or reply to this email for help.

Best regards,

Support Team
Tertiary Infotech Academy
Tel: 61000613 | Email: support@tertiaryinfotech.com | WhatsApp: https://wa.me/6588666375`;
export const REQUEST_BODY = `Hello {LEARNER_NAME},

As requested, please use the following links to download your certificates.
{CERTIFICATE_LINKS}

${LOGIN_TEXT}

Your commitment to learning and professional growth is commendable, and we wish you continued success in applying your new skills.

If you achieved at least 75% attendance and passed your assessment for a WSQ course, you can view and download your WSQ Statement of Attainment (SOA) at https://www.myskillsfuture.gov.sg.

SkillsFuture Singapore issues WSQ Statements of Attainment through OpenCerts. They will be ready to view or download 4–5 weeks after you complete your WSQ course.

Please let us know if you need anything else. Thank you.

Best regards,

Support Team
Tertiary Infotech Academy
Tel: 61000613 | Email: support@tertiaryinfotech.com | WhatsApp: https://wa.me/6588666375`;

// Upgrade previously saved defaults in the editor and the sender without replacing staff edits.
export function requestTemplate(subject?: string | null, body?: string | null) {
  let content = body || REQUEST_BODY;
  if (!content.includes(LOGIN)) {
    const old = 'You may also view and download your certificates anytime from your Profile in the LMS portal.';
    if (content.includes(old)) content = content.replace(old, LOGIN_TEXT);
    else if (content.includes(HISTORY)) content = content.replace(HISTORY, LOGIN_TEXT);
    else content = content.replace('{CERTIFICATE_LINKS}', '{CERTIFICATE_LINKS}\n\n' + LOGIN_TEXT);
  }
  return {
    requestSubject: !subject || subject === 'Your requested certificate links' ? REQUEST_SUBJECT : subject,
    requestBody: content,
  };
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderCertificateRequest(name: string, links: string[], subject = REQUEST_SUBJECT, body = REQUEST_BODY) {
  if (links.length) {
    const template = requestTemplate(subject, body);
    subject = template.requestSubject;
    body = template.requestBody;
  }
  const values = { '{LEARNER_NAME}': name, '{CERTIFICATE_LINKS}': links.join('\n') };
  const text = body.replace(/\{LEARNER_NAME\}|\{CERTIFICATE_LINKS\}/g, key => values[key as keyof typeof values]);
  // Link only template URLs and verified certificate links. Never interpret a learner's name as markup.
  const html = body.split(/(\{LEARNER_NAME\}|\{CERTIFICATE_LINKS\}|https:\/\/[^\s<>"']*[a-zA-Z0-9/]|support@tertiaryinfotech\.com)/g).map((part, i) => {
    if (!(i % 2)) return escape(part);
    if (part === '{LEARNER_NAME}') return escape(name);
    if (part === '{CERTIFICATE_LINKS}') return links.map(url => `<a href="${escape(url)}">${escape(url)}</a>`).join('\n');
    return `<a href="${part.includes('@') ? 'mailto:' : ''}${escape(part)}">${escape(part)}</a>`;
  }).join('').replace(/\r?\n/g, '<br>');
  return { subject, html, text };
}
