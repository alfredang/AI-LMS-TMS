import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { google } from 'googleapis';
import pool from '@lib/db';
import { getTrainingPartnerIdentifiers } from '@lib/trainingPartnerIdentifiers';
import { renderInvitationHtmlEmail, renderInvitationTemplate, parseCcList } from '@lib/trainerInvitations';
import { passwordSectionHtml } from '@lib/learner/welcomeSigninEmailTemplate';
import { getSignInPolicy } from '@lib/auth/signInPolicy';
import { loginUrlFrom } from '@lib/learner/selfEnrolment';
import { confirmationSample, isConditionalConfirmationTemplate, renderConfirmationEmail, ConfirmationTemplateError } from '@lib/email/confirmationEmailTemplate';
import { withTrainerClassRoutine } from '@lib/email/trainerClassRoutine';
import { withTrainerConfirmationDuties } from '@lib/email/trainerConfirmationDuties';
import { mobileAppLinks, refreshMobileAppLinks } from '@lib/mobileAppLinks';
import { COURSEWARE_SCENARIOS, CoursewareTemplateError, coursewareSample, renderCoursewareEmail, type CoursewareScenario } from '@lib/learner/coursewareEmailTemplate';
import {
  DEFAULT_MMS_ACCESS_EMAIL_BODY,
  DEFAULT_MMS_ACCESS_EMAIL_SUBJECT,
  renderMmsAccessEmail,
  type MmsAccessEmailValues,
} from '@lib/mmsSync/accessEmailTemplate';

function encodeMimeHeaderWord(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/**
 * POST /api/training-provider/send-test-email
 *
 * Generic test email sender for all email templates.
 * Body: { testEmail, subject, body, templateType, cc, attachmentUrl }
 *
 * templateType: 'certificate' | 'course-confirmation' | 'final-course-confirmation' |
 *               'otp' | 'feedback' | 'password-reset' | 'trainer-invitation' |
 *               'courseware-attendance' | 'proforma-invoice' | 'welcome-signin' |
 *               'mms-access-learner' | 'mms-access-trainer' | 'trainer-welcome' | 'trainer-confirmation'
 */

// Sample data per template type for variable replacement
const SAMPLE_DATA: Record<string, Record<string, string>> = {
  certificate: {
    '{STUDENT_NAME}': 'John Doe',
    '{COURSE_NAME}': 'WSQ Advanced Certificate in AI',
    '{CERTIFICATE_URL}': 'https://drive.google.com/file/d/example/view',
  },
  'course-confirmation': {
    '{STUDENT_NAME}': 'John Doe',
    '{COURSE_NAME}': 'WSQ Advanced Certificate in AI',
    '{COURSE_START_DATE}': 'Mon Apr 14 2026 09:30:00',
  },
  'final-course-confirmation': {
    '{STUDENT_NAME}': 'John Doe',
    '{COURSE_NAME}': 'WSQ Advanced Certificate in AI',
    '{COURSE_START_DATE}': 'Mon Apr 14 2026 09:30:00',
  },
  otp: {
    '{OTP}': '123456',
    '{STUDENT_NAME}': 'John Doe',
  },
  feedback: {
    '{STUDENT_NAME}': 'John Doe',
    '{COURSE_NAME}': 'WSQ Advanced Certificate in AI',
    '{FEEDBACK_URL}': 'https://example.com/feedback/sample',
  },
  'password-reset': {
    '{STUDENT_NAME}': 'John Doe',
    '{RESET_URL}': 'https://example.com/reset-password?token=sample',
    '{RESET_LINK}': 'https://example.com/reset-password?token=sample',
  },
  'trainer-invitation': {
    '{TRAINER_NAME}': 'Jane Smith',
    '{COURSE_TITLE}': 'Generative AI for Business',
    '{COURSE_TYPE}': 'Physical',
    '{COURSE_CODE}': 'TGS-2023036653',
    '{COURSE_RUN_ID}': '1131876',
    '{START_DATE}': '06/04/2026',
    '{END_DATE}': '09/04/2026',
    '{DURATION}': '4 days',
    '{COURSE_HOURS}': '32h',
    '{CONFIRM_BY}': '04/04/2026, 23:59 PM',
    '{TPG_TRAINER}': 'Dr Alvin Ang Wei Hern',
  },
  'mms-access-learner': {
    '{PURPOSE}': 'Class access',
    '{RECIPIENT_NAME}': 'Alex Learner',
    '{ACTION}': 'attend',
    '{ROLE}': 'Learner',
    '{COURSE_TITLE}': 'Statistical Process Control (SPC) Training',
    '{COURSE_CODE}': 'C769',
    '{CLASS_ID}': 'C004129',
    '{SESSIONS}': '2026-11-09, 09:30–17:30 SGT — Virtual Classroom — https://meet.google.com/example',
    '{MMS_CLASS_URL}': 'https://www.tertiarycourses.com.sg/lmslogin/index/class/?run_id=5206',
    '{MMS_LOGIN_URL}': 'https://www.tertiarycourses.com.sg/lmslogin/',
    '{FEEDBACK_URL}': 'https://lms-tms.tertiaryinfotech.com/feedback/example',
    '{FEEDBACK_LINE}': '\nClass feedback: https://lms-tms.tertiaryinfotech.com/feedback/example',
    '{SUPPORT}': 'support@tertiaryinfotech.com',
  },
  'mms-access-trainer': {
    '{PURPOSE}': 'Class access',
    '{RECIPIENT_NAME}': 'Danny Trainer',
    '{ACTION}': 'conduct',
    '{ROLE}': 'Trainer',
    '{COURSE_TITLE}': 'Statistical Process Control (SPC) Training',
    '{COURSE_CODE}': 'C769',
    '{CLASS_ID}': 'C004129',
    '{SESSIONS}': '2026-11-09, 09:30–17:30 SGT — Virtual Classroom — https://meet.google.com/example',
    '{MMS_CLASS_URL}': 'https://www.tertiarycourses.com.sg/lmslogin/index/class/?run_id=5206',
    '{MMS_LOGIN_URL}': 'https://www.tertiarycourses.com.sg/lmslogin/',
    '{FEEDBACK_URL}': 'https://lms-tms.tertiaryinfotech.com/feedback/example',
    '{FEEDBACK_LINE}': '\nClass feedback: https://lms-tms.tertiaryinfotech.com/feedback/example',
    '{SUPPORT}': 'support@tertiaryinfotech.com',
  },
  'courseware-attendance': {
    '{COURSE_NAME}': 'WSQ - Tax Computations for Individuals and Organizations',
    '{DIGITAL_ATTENDANCE_ID}': 'RA572084',
  },
  'welcome-signin': {
    '{LEARNER_NAME}': 'John Doe',
    '{LEARNER_EMAIL}': 'john@example.com',
    '{COURSE_NAME}': 'WSQ - Generative AI for Business',
    '{COURSE_RUN_ID}': '1131876',
    '{COURSE_START_DATE}': '14 Apr 2026',
    '{PASSWORD_SECTION}': passwordSectionHtml('Xk7#mP2q-Rt9vW'),
    '{TEMP_PASSWORD}': 'Xk7#mP2q-Rt9vW',
  },
  'proforma-invoice': {
    '{PARTICIPANT_NAME}': 'John Tan',
    '{COURSE_NAME}': 'WSQ - R Fundamental and Statistical Analysis for Beginners',
    '{COURSE_START_DATE}': 'Tue Apr 14 2026 09:30:00',
    '{INVOICE_NUMBER}': 'PI-2026-00123',
    '{INVOICE_DATE}': 'Sun Apr 12 2026',
    '{AMOUNT_DUE}': 'SGD 500.00',
    '{PAYMENT_DUE_DATE}': 'Sun Apr 19 2026',
  },
};

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { testEmail, subject, body: emailBody, templateType = 'certificate', cc, attachmentUrl, coursewareScenario = 'funded', confirmationScenario = 'physical' } = req.body;

  if (!testEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail)) {
    return res.status(400).json({ success: false, error: 'Valid test email address is required.' });
  }
  if (templateType === 'courseware-attendance' && (!COURSEWARE_SCENARIOS.includes(coursewareScenario)
      || typeof subject !== 'string' || typeof emailBody !== 'string')) {
    return res.status(400).json({ success: false, error: 'Select a valid courseware scenario and provide a subject and body.' });
  }

  try {
    const tp = await getTrainingPartnerIdentifiers();

    const result = await pool.query(
      `SELECT email_user, google_client_id, google_client_secret, google_refresh_token,
              contact_person_name, company_email, company_name, company_shortname, company_website
       FROM training_provider LIMIT 1`
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Training provider not found.' });
    }

    const tpRow = result.rows[0];
    const { email_user, google_client_id, google_client_secret, google_refresh_token } = tpRow;

    if (!email_user || !google_client_id || !google_client_secret || !google_refresh_token) {
      return res.status(400).json({ success: false, error: 'Google Integration settings are incomplete. Configure them in Company Settings.' });
    }

    const senderName = tpRow.contact_person_name || '';
    const companyName = tpRow.company_name || tp.name || 'Training Provider';
    const companyShortName = tpRow.company_shortname || companyName;
    const companyWebsite = tpRow.company_website || '';

    // Build replacement map: template-specific samples + common company vars
    const replacements: Record<string, string> = {
      ...(SAMPLE_DATA[templateType] || SAMPLE_DATA.certificate),
      // As in the real email: no password where everyone signs in with an OTP.
      ...((await getSignInPolicy()).passwordLogin ? {} : { '{PASSWORD_SECTION}': '', '{TEMP_PASSWORD}': '' }),
      '{COMPANY_NAME}': companyName,
      '{COMPANY_SHORT_NAME}': companyShortName,
      '{COMPANY_WEBSITE}': companyWebsite,
      '{COMPANY_PHONE}': tp.contactTel || '',
      '{COMPANY_EMAIL}': tp.supportEmail || tp.companyEmail || '',
      '{COMPANY_SUPPORT_EMAIL}': tp.supportEmail || tp.companyEmail || '',
      '{COMPANY_WHATSAPP}': String(tp.contactTel || '').replace(/[^0-9]/g, ''),
      '{LOGIN_URL}': loginUrlFrom(req.headers.host, typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'].split(',')[0].trim() : undefined),
    };

    // Replace all variables
    let sampleSubject = subject || '';
    let sampleBody = emailBody || '';
    for (const [key, value] of Object.entries(replacements)) {
      const regex = new RegExp(key.replace(/[{}]/g, '\\$&'), 'g');
      sampleSubject = sampleSubject.replace(regex, value);
      sampleBody = sampleBody.replace(regex, value);
    }

    // Trainer-invitation templates need the specialized HTML renderer so that
    // **bold** lines, tight line spacing, and side-by-side Accept/Decline
    // buttons render correctly.
    let htmlBody: string;
    if (templateType === 'courseware-attendance') {
      const rendered = renderCoursewareEmail(subject, emailBody, coursewareSample(coursewareScenario as CoursewareScenario, {
        companyName, companyShortName, companyWebsite, companyEmail: tp.supportEmail || tp.companyEmail,
        companyPhone: tp.contactTel, siteUrl: tp.siteUrl,
      }));
      sampleSubject = `[TEST: ${rendered.scenario}] ${rendered.subject}`;
      htmlBody = `${rendered.html}<p style="font:12px Arial;color:#666;">Mock email only. Course details are sample data. Do not submit attendance or assessment from this preview.</p>`;
    } else if (templateType === 'trainer-welcome' || templateType === 'trainer-confirmation') {
      // Trainer Class Confirmation / Welcome to TIA TMS: the sender's own renderer, with a sample class and trainer.
      const kind = confirmationScenario === 'virtual' ? 'virtual' : 'physical';
      const trainerBody = templateType === 'trainer-welcome' ? withTrainerClassRoutine(emailBody || '') : withTrainerConfirmationDuties(emailBody || '');
      await refreshMobileAppLinks();
      const rendered = renderConfirmationEmail(subject || '', trainerBody, {
        ...confirmationSample(kind, {
          companyName, companyShortName, companyWebsite, companyEmail: tp.supportEmail || tp.companyEmail, companyPhone: tp.contactTel,
        }),
        trainerName: 'Example Trainer', trainerEmail: 'trainer@example.com', learnerCount: 12, siteUrl: tp.siteUrl, learnerArrival: false,
        ...mobileAppLinks(),
      });
      sampleSubject = `[TEST: ${kind}] ${rendered.subject}`;
      htmlBody = `${rendered.html}<p style="font:12px Arial;color:#999;">--- This is a test email sent from the Email Template editor. Class details are sample data. ---</p>`;
    } else if ((templateType === 'course-confirmation' || templateType === 'final-course-confirmation')
        && isConditionalConfirmationTemplate(subject || '', emailBody || '')) {
      // Templates with class sections go through the sender's own renderer (lib/email/confirmationEmailTemplate.ts).
      const kind = ['physical', 'virtual', 'other'].includes(confirmationScenario) ? confirmationScenario : 'physical';
      const rendered = renderConfirmationEmail(subject, emailBody, confirmationSample(kind, {
        companyName, companyShortName, companyWebsite, companyEmail: tp.supportEmail || tp.companyEmail, companyPhone: tp.contactTel,
      }));
      sampleSubject = `[TEST: ${kind}] ${rendered.subject}`;
      htmlBody = `${rendered.html}<p style="font:12px Arial;color:#999;">--- This is a test email sent from the Email Template editor. Class details are sample data. ---</p>`;
    } else if (templateType === 'trainer-invitation') {
      const invitationReplacements: Record<string, string> = {};
      for (const [k, v] of Object.entries(replacements)) {
        invitationReplacements[k.replace(/[{}]/g, '')] = v;
      }
      const renderedBody = renderInvitationHtmlEmail(
        emailBody || '',
        invitationReplacements,
        '#',
        '#'
      );
      htmlBody = `
      ${renderedBody}
      <p style="margin:0 16px; color: #999; font-size: 11px;">--- This is a test email sent from the Email Template editor ---</p>
      `;
    } else if (templateType === 'mms-access-learner' || templateType === 'mms-access-trainer') {
      const values = Object.fromEntries(
        Object.entries(replacements).map(([key, value]) => [key.replace(/[{}]/g, ''), value]),
      ) as unknown as MmsAccessEmailValues;
      const rendered = renderMmsAccessEmail(
        {
          subject: subject || DEFAULT_MMS_ACCESS_EMAIL_SUBJECT,
          body: emailBody || DEFAULT_MMS_ACCESS_EMAIL_BODY,
        },
        values,
      );
      sampleSubject = rendered.subject;
      sampleBody = rendered.text;
      htmlBody = `${rendered.html}<p style="margin:16px 0 0; color:#999; font-size:11px;">--- This is a test email sent from the Email Template editor ---</p>`;
    } else {
      const isHtml = /<[a-z][\s\S]*>/i.test(sampleBody);

      // Build optional attachment link block for proforma invoice
      const attachmentBlock = attachmentUrl
        ? `<div style="margin: 16px 0; padding: 12px 16px; background: #f0f7ff; border: 1px solid #c7dff7; border-radius: 6px;">
            <p style="margin: 0 0 4px 0; font-weight: bold; color: #1a56db;">📎 Proforma Invoice Attached</p>
            <a href="${attachmentUrl}" style="color: #1a56db; word-break: break-all;">${attachmentUrl}</a>
          </div>`
        : '';

      htmlBody = `
      <div style="font-family: Arial, sans-serif; color: #333;">
        ${isHtml ? sampleBody : sampleBody.split('\n').map((line: string) => line.trim() ? `<p style="margin:0 0 2px 0;">${line}</p>` : '<br/>').join('\n        ')}
        ${attachmentBlock}
        <br/>
        <p style="margin:0; color: #999; font-size: 11px;">--- This is a test email sent from the Email Template editor ---</p>
      </div>
    `;
    }

    // Set up Gmail API
    const oauth2Client = new google.auth.OAuth2(
      google_client_id, google_client_secret, 'https://developers.google.com/oauthplayground'
    );
    oauth2Client.setCredentials({ refresh_token: google_refresh_token });
    const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

    const ccList = parseCcList(typeof cc === 'string' ? cc : null);

    const headers = [
      `From: ${senderName ? `${senderName} <${email_user}>` : email_user}`,
      `To: ${testEmail}`,
    ];
    if (ccList.length > 0) {
      headers.push(`Cc: ${ccList.join(', ')}`);
    }
    headers.push(
      `Subject: ${encodeMimeHeaderWord(`[TEST] ${sampleSubject}`)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      '',
      htmlBody
    );
    const rawEmail = headers.join('\r\n');

    const encodedMessage = Buffer.from(rawEmail)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: encodedMessage },
    });

    return res.status(200).json({ success: true, message: `Test email sent to ${testEmail}` });
  } catch (error) {
    if (error instanceof CoursewareTemplateError || error instanceof ConfirmationTemplateError) return res.status(400).json({ success: false, error: error.message });
    console.error('Error sending test email:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to send test email.',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
