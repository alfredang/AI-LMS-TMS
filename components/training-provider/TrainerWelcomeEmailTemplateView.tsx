import React, { useEffect, useState } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { getApiUrl } from '@/lib/urlHelpers';
import { CONFIRMATION_CONDITION_HELP, confirmationSample, renderConfirmationEmail } from '@lib/email/confirmationEmailTemplate';
import { withTrainerClassRoutine } from '@lib/email/trainerClassRoutine';
import { withTrainerConfirmationDuties } from '@lib/email/trainerConfirmationDuties';
import { useLms } from '@contexts/LmsContext';

/**
 * Trainer class email templates (lib/email/fundedClassEmails.ts), one view for both:
 *   confirmation  Trainer Class Confirmation (job auto_send_funded_class_trainer_confirmation), 7 days ahead
 *   welcome       Trainer Welcome to TIA TMS (job auto_send_funded_class_trainer_welcome), 3 days ahead
 * Each goes to every trainer assigned to a confirmed funded class (Scheduler → Days before class),
 * To the trainer, CC the list below. Rendered by lib/email/confirmationEmailTemplate.ts.
 */
// Distinct from the learners' "Welcome to TIA TMS - {COURSE_NAME}" (user rule, 2026-12-14).
const WELCOME_SUBJECT = 'Trainer Welcome to TIA TMS: {COURSE_NAME} ({COURSE_RUN_CODE}) on {COURSE_START_DATE}';

const WELCOME_BODY = `<p>Dear {TRAINER_NAME},</p>
<p>Thank you for training {COURSE_NAME} with {COMPANY_SHORT_NAME}. Your class starts on {COURSE_START_DATE}.</p>
<p><strong>Your class</strong><br/>Course: {COURSE_NAME}<br/>Course Code: {COURSE_CODE}<br/>Course Run ID: {COURSE_RUN_CODE}<br/>Dates: {COURSE_DATES}<br/>Time: {COURSE_TIME}<br/>Class type: {CLASS_TYPE}<br/>Learners: {LEARNER_COUNT}</p>
<!-- cw:if HAS_MEET_LINK --><p>Online class link: <a href="{MEET_LINK}">{MEET_LINK}</a></p><!-- cw:end -->
<p>Sign in to the TMS at <a href="{SITE_URL}">{SITE_URL}</a> with a one-time password sent to your email, then open My Classes to see the course materials, take attendance, assess your learners and sign the Assessment Summary Records. The class is on your Trainer Calendar in the TMS. You will not receive a Google Calendar invitation for it: all emails about this class come from TIA TMS.</p>
{TRAINER_CLASS_ROUTINE}
<p>Tel: {COMPANY_PHONE} | Email: {COMPANY_EMAIL}</p>
<p>{COMPANY_SHORT_NAME} Team</p>`;

const CONFIRMATION_SUBJECT = 'Trainer Class Confirmation: {COURSE_NAME} ({COURSE_RUN_CODE}) on {COURSE_START_DATE}';

const CONFIRMATION_BODY = `<p>Dear {TRAINER_NAME},</p>
<p>This is to confirm that you are the trainer for the class below. It has been confirmed with {LEARNER_COUNT} learner(s), and your assignment is submitted to SSG TPGateway.</p>
<p><strong>Course and class details</strong><br/>Course: {COURSE_NAME}<br/>Course Code: {COURSE_CODE}<br/>Course Run ID: {COURSE_RUN_CODE}<br/>Dates: {COURSE_DATES}<br/>Time: {COURSE_TIME}<br/>Class type: {CLASS_TYPE}<br/>Learners: {LEARNER_COUNT}</p>
<!-- cw:if IN_PERSON --><p>Venue: {COURSE_VENUE}</p><!-- cw:end -->
<!-- cw:if HAS_MEET_LINK --><p>Online class link: <a href="{MEET_LINK}">{MEET_LINK}</a></p><!-- cw:end -->
<p>Please reply to this email if you cannot take the class, so we can arrange a replacement.</p>
{TRAINER_DUTIES}
<p>Tel: {COMPANY_PHONE} | Email: {COMPANY_EMAIL}</p>
<p>{COMPANY_SHORT_NAME} Team</p>`;

type TrainerEmailKind = 'confirmation' | 'welcome';

const CONFIG: Record<TrainerEmailKind, {
  api: string; field: string; templateType: string; title: string; description: string; noun: string;
  defaultSubject: string; defaultBody: string;
}> = {
  confirmation: {
    api: '/api/training-provider/trainer-confirmation-email-template',
    field: 'trainerConfirmation',
    templateType: 'trainer-confirmation',
    title: 'Trainer Class Confirmation Email Template',
    description: 'Sent to each trainer assigned to a confirmed funded (TGS) class, with the course and class details. Before it goes out the class\'s trainers are pushed to SSG TPGateway. Set how many days before class in Scheduler → Trainer Class Confirmation Email.',
    noun: 'trainer class confirmation email',
    defaultSubject: CONFIRMATION_SUBJECT,
    defaultBody: CONFIRMATION_BODY,
  },
  welcome: {
    api: '/api/training-provider/trainer-welcome-email-template',
    field: 'trainerWelcome',
    templateType: 'trainer-welcome',
    title: 'Trainer Welcome Email Template',
    description: 'Welcome to TIA TMS for trainers: sent to each trainer assigned to a confirmed funded (TGS) class before it starts. Set how many days before class in Scheduler → Trainer Welcome to TIA TMS Email.',
    noun: 'trainer welcome email',
    defaultSubject: WELCOME_SUBJECT,
    defaultBody: WELCOME_BODY,
  },
};

const inputClass = 'input block w-full font-mono';

const TrainerWelcomeEmailTemplateView: React.FC<{ kind?: TrainerEmailKind }> = ({ kind = 'welcome' }) => {
  const cfg = CONFIG[kind];
  const { trainingProviderProfile } = useLms();
  const DEFAULT_SUBJECT = cfg.defaultSubject;
  const DEFAULT_BODY = cfg.defaultBody;
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [cc, setCc] = useState('');
  const [original, setOriginal] = useState({ subject: '', body: '', cc: '' });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testEmail, setTestEmail] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testMessage, setTestMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewKind, setPreviewKind] = useState<'physical' | 'virtual'>('physical');

  useEffect(() => {
    (async () => {
      setIsLoading(true);
      try {
        const data = await (await fetch(getApiUrl(cfg.api))).json();
        const s = data?.data?.[`${cfg.field}EmailSubject`] || '';
        const b = data?.data?.[`${cfg.field}EmailBody`] || '';
        const c = data?.data?.[`${cfg.field}EmailCc`] || '';
        setSubject(s || DEFAULT_SUBJECT);
        setBody(b || DEFAULT_BODY);
        setCc(c);
        setOriginal({ subject: s, body: b, cc: c });
      } catch {
        setSubject(DEFAULT_SUBJECT);
        setBody(DEFAULT_BODY);
      } finally {
        setIsLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const hasChanges = subject !== original.subject || body !== original.body || cc !== original.cc;

  const handleSave = async () => {
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const data = await (await fetch(getApiUrl(cfg.api), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [`${cfg.field}EmailSubject`]: subject, [`${cfg.field}EmailBody`]: body, [`${cfg.field}EmailCc`]: cc }),
      })).json();
      if (data.success) {
        setOriginal({ subject, body, cc });
        setSaveMessage({ type: 'success', text: `${cfg.title.replace(/ Template$/, ' template')} saved successfully.` });
      } else {
        setSaveMessage({ type: 'error', text: data.error || 'Failed to save template.' });
      }
    } catch {
      setSaveMessage({ type: 'error', text: 'Failed to save template.' });
    } finally {
      setIsSaving(false);
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };

  const handleSendTestEmail = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())) { setTestMessage({ type: 'error', text: 'Please enter a valid email address.' }); return; }
    setIsSendingTest(true);
    setTestMessage(null);
    try {
      const data = await (await fetch(getApiUrl('/api/training-provider/send-test-email'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testEmail: testEmail.trim(), subject, body, cc, templateType: cfg.templateType, confirmationScenario: previewKind }),
      })).json();
      setTestMessage(data.success ? { type: 'success', text: `Test email sent to ${testEmail.trim()}` } : { type: 'error', text: data.error || 'Failed to send test email.' });
    } catch {
      setTestMessage({ type: 'error', text: 'Failed to send test email.' });
    } finally {
      setIsSendingTest(false);
      setTimeout(() => setTestMessage(null), 5000);
    }
  };

  const variables = [
    { name: '{TRAINER_NAME}', desc: "The trainer's name" },
    { name: '{TRAINER_EMAIL}', desc: "The trainer's own email: their TMS sign-in (OTP) address" },
    { name: '{COURSE_NAME}', desc: 'The course title' },
    { name: '{COURSE_CODE}', desc: 'The course code (a renewed course shows its new code)' },
    { name: '{COURSE_RUN_CODE}', desc: 'The Course Run ID' },
    { name: '{COURSE_START_DATE}', desc: 'The first day of class' },
    { name: '{COURSE_DATES}', desc: 'The class dates' },
    { name: '{COURSE_TIME}', desc: 'Class time, e.g. 9:30 AM - 6:30 PM' },
    { name: '{COURSE_VENUE}', desc: 'The venue of the first session' },
    { name: '{CLASS_TYPE}', desc: 'Physical class, Virtual class or Hybrid class' },
    { name: '{MEET_LINK}', desc: "The class's Google Meet link" },
    { name: '{LEARNER_COUNT}', desc: 'Learners on the class when the email is sent' },
    { name: '{SITE_URL}', desc: 'The TMS address' },
    ...(kind === 'confirmation' ? [{ name: '{TRAINER_DUTIES}', desc: "The trainer's responsibilities (prepare and study the courseware; every learner's e-attendance every session, assessment submissions, signed ASR, Course Feedback and TRAQOM), the payout hold at a rating of 2 or below out of 5, and the mobile app badges. Added before the Questions box or the Tel line when the template leaves it out" }] : []),
    ...(kind === 'welcome' ? [{ name: '{TRAINER_CLASS_ROUTINE}', desc: 'The class routine as a step-by-step flow (attendance, Course Feedback and TRAQOM, assessment, grading). Added before the Tel line when the template leaves it out' }] : []),
    { name: '{COMPANY_SHORT_NAME}', desc: 'Your short company name' },
    { name: '{COMPANY_PHONE}', desc: 'Your company phone' },
    { name: '{COMPANY_EMAIL}', desc: 'Your support email' },
  ];

  let preview: { subject: string; html: string } | null = null;
  let previewError = '';
  try {
    preview = renderConfirmationEmail(subject, kind === 'welcome' ? withTrainerClassRoutine(body) : withTrainerConfirmationDuties(body), {
      ...confirmationSample(previewKind),
      trainerName: 'Example Trainer', trainerEmail: 'trainer@example.com', learnerCount: 12, learnerArrival: false,
      siteUrl: typeof window !== 'undefined' ? window.location.origin : '',
      mobileAppIosUrl: trainingProviderProfile?.mobileAppIosUrl, mobileAppAndroidUrl: trainingProviderProfile?.mobileAppAndroidUrl,
      mobileAppName: trainingProviderProfile?.mobileAppName,
    });
  } catch (e) {
    previewError = e instanceof Error ? e.message : 'Invalid template';
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-default pb-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-2xl font-bold leading-6 text-on-surface flex items-center gap-2">
              <Icon name={IconName.Send} className="w-7 h-7" />
              {cfg.title}
            </h3>
            <p className="mt-2 max-w-4xl text-sm text-muted">{cfg.description}</p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="secondary" onClick={() => { setSubject(DEFAULT_SUBJECT); setBody(DEFAULT_BODY); }} disabled={isSaving}>Reset to Default</Button>
            <Button onClick={handleSave} disabled={isSaving || !hasChanges}>{isSaving ? 'Saving...' : 'Save Changes'}</Button>
          </div>
        </div>
      </div>

      {saveMessage && (
        <div className={`p-3 rounded-md text-sm ${saveMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>{saveMessage.text}</div>
      )}

      <Card>
        <div className="p-4">
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Available Variables</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {variables.map((v) => (
              <div key={v.name} className="flex items-start gap-2 text-xs">
                <code className="px-1.5 py-0.5 bg-info-bg text-primary rounded font-mono shrink-0">{v.name}</code>
                <span className="text-muted">{v.desc}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <div className="p-6">
          {isLoading ? (
            <p className="py-12 text-center text-muted">Loading template...</p>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium text-on-surface-secondary">Email Template</label>
                <span className="text-xs text-muted">{hasChanges ? 'Unsaved changes' : 'Up to date'}</span>
              </div>
              <div>
                <label htmlFor="tw-subject" className="block text-sm font-medium text-on-surface-secondary mb-1">Subject</label>
                <input id="tw-subject" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="tw-body" className="block text-sm font-medium text-on-surface-secondary mb-1">Body</label>
                <textarea id="tw-body" value={body} onChange={(e) => setBody(e.target.value)} rows={16} className={`${inputClass} leading-relaxed resize-y`} />
              </div>
              <div>
                <p className="block text-sm font-medium text-on-surface-secondary mb-1">To</p>
                <p className="text-xs text-muted">Each trainer assigned to the class on the TMS, one email each.</p>
              </div>
              <div>
                <label htmlFor="tw-cc" className="block text-sm font-medium text-on-surface-secondary mb-1">Default CC Recipients</label>
                <input id="tw-cc" type="text" value={cc} onChange={(e) => setCc(e.target.value)} className={inputClass} placeholder="email1@example.com, email2@example.com" />
                <p className="mt-1 text-xs text-muted">Comma-separated email addresses copied on every {cfg.noun}.</p>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <div className="p-6">
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Send Test Email</h4>
          <div className="flex gap-3 items-start">
            <input type="email" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} placeholder="Enter test email address..." className="input flex-1" />
            <Button variant="secondary" onClick={handleSendTestEmail} disabled={isSendingTest || !testEmail.trim()}>{isSendingTest ? 'Sending...' : 'Send Test'}</Button>
          </div>
          {testMessage && <div className={`mt-3 p-2 rounded-md text-xs ${testMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>{testMessage.text}</div>}
        </div>
      </Card>

      <Card>
        <div className="p-6">
          <div className="flex items-center justify-between mb-3 gap-3">
            <h4 className="text-sm font-semibold text-on-surface-secondary">Preview</h4>
            <select aria-label="Preview class" value={previewKind} onChange={(e) => setPreviewKind(e.target.value as 'physical' | 'virtual')} className="input text-xs w-auto">
              <option value="physical">Physical class</option>
              <option value="virtual">Virtual class</option>
            </select>
          </div>
          {previewError && <p role="alert" className="mb-3 text-sm text-danger">{previewError}</p>}
          <details className="mb-3 text-xs text-muted">
            <summary className="cursor-pointer font-medium">Class sections</summary>
            <p className="mt-2">Wrap a section in <code>{'<!-- cw:if VIRTUAL -->'}</code> … <code>{'<!-- cw:end -->'}</code>. Conditions: {Object.entries(CONFIRMATION_CONDITION_HELP).map(([k, d]) => `${k} (${d})`).join(', ')}.</p>
          </details>
          <div className="border border-default rounded-lg bg-surface overflow-hidden">
            <div className="px-6 py-3 bg-surface-elevated border-b border-default text-sm">
              <div className="flex items-center gap-2"><span className="font-medium text-muted">Subject:</span><span className="text-on-surface font-medium">{preview?.subject || ''}</span></div>
              <div className="flex items-center gap-2 mt-1"><span className="font-medium text-muted">To:</span><span className="text-on-surface-secondary text-xs">the class&apos;s trainer</span></div>
              {cc && <div className="flex items-center gap-2 mt-1"><span className="font-medium text-muted">CC:</span><span className="text-on-surface-secondary text-xs">{cc}</span></div>}
            </div>
            <div className="px-6 py-5 text-sm text-on-surface-secondary max-h-[32rem] overflow-y-auto [&_p]:mb-3 [&_a]:text-primary [&_a]:underline" dangerouslySetInnerHTML={{ __html: preview?.html || '' }} />
          </div>
        </div>
      </Card>
    </div>
  );
};

export default TrainerWelcomeEmailTemplateView;
