import React, { useState, useEffect } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { getApiUrl } from '@/lib/urlHelpers';
import { CONFIRMATION_CONDITION_HELP, confirmationSample, isConditionalConfirmationTemplate, renderConfirmationEmail } from '@lib/email/confirmationEmailTemplate';

const DEFAULT_SUBJECT = 'Final Course Confirmation of {COURSE_NAME} Training on {COURSE_START_DATE}';

const DEFAULT_BODY = `Dear Participants,

This is the final reminder of your course enrollment below:

Course Title: {COURSE_NAME}

Course Start Date/Time: {COURSE_START_DATE}

If you are not able to attend the course, please kindly let us know immediately before the class.

Training Venue:
For physical classes, the venue is {COMPANY_ADDRESS}

Nearest MRT station: Walk 3 mins from Woodlands MRT (NS9) Exit 2
Parking rate at Woods Square: Car - $1.20/hour , Motorcycle- $0.8/hour (Hourly charge)
Please get an entry pass from the lobby reception at Level 1.

For corporate on-site training, the venue is at the company premise as arranged.

Attendance Taking
Trainees who are attending SkillsFuture Singapore (SSG) funded courses must take their attendance digitally via the Singpass App for attendance-taking for both physical classroom and synchronous e-learning courses.

To ensure seamless attendance-taking, trainees are required to download the Singpass App on their mobile phones (with a camera) or tablets (with a camera) and set up their Singpass accounts (if this was not done previously) before their respective courses start. Trainees are to bring their devices with the installed Singpass App for each session. Please refer to the attachment: https://drive.google.com/file/d/1712IBM-ATDthzV0zv8n_qi6g4hj3pD8N/view?usp=drive_link

If trainees do not have the Singpass app on their devices, it will result in their attendance not being captured and potentially result in SSG funding subsidies being revoked.

If you do not have a Singpass account and need to register for one, please visit: https://www.singpass.gov.sg/ for details.

SkillsFuture Credits Claim (for self-sponsored)
If you are paying the course fee using your SkillsFuture Credits (SFC), please upload the invoice as your supporting document when you submit your SFC claim at MySkillsFuture portal (https://www.myskillsfuture.gov.sg/content/portal/en/index.html) before the class starts.

Course Material and LMS
We will send the course material in softcopy ONLY and LMS access on the course day to those confirmed participants.

Support
If you have other enquiries, please contact us.

Tel: {COMPANY_PHONE}
Email: {COMPANY_EMAIL}

Thank you very much for signing up the course and choosing us as your learning partner.

from {COMPANY_SHORT_NAME} Team`;

const DEFAULT_CC = '';

const FinalCourseConfirmationEmailTemplateView: React.FC = () => {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [cc, setCc] = useState('');
  const [to, setTo] = useState('');
  const [originalTo, setOriginalTo] = useState('');
  const [defaultTo, setDefaultTo] = useState('');
  const [originalSubject, setOriginalSubject] = useState('');
  const [originalBody, setOriginalBody] = useState('');
  const [originalCc, setOriginalCc] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testEmail, setTestEmail] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testMessage, setTestMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    fetchTemplate();
  }, []);

  const fetchTemplate = async () => {
    setIsLoading(true);
    try {
      const response = await fetch(getApiUrl('/api/training-provider/final-course-confirmation-email-template'));
      const data = await response.json();
      if (data.success && data.data) {
        const s = data.data.finalCourseConfirmationEmailSubject || '';
        const b = data.data.finalCourseConfirmationEmailBody || '';
        const c = data.data.finalCourseConfirmationEmailCc || '';
        setTo(data.data.finalCourseConfirmationEmailTo || '');
        setOriginalTo(data.data.finalCourseConfirmationEmailTo || '');
        setDefaultTo(data.data.defaultTo || '');
        setSubject(s || DEFAULT_SUBJECT);
        setBody(b || DEFAULT_BODY);
        setCc(c || DEFAULT_CC);
        setOriginalSubject(s);
        setOriginalBody(b);
        setOriginalCc(c);
      } else {
        setSubject(DEFAULT_SUBJECT);
        setBody(DEFAULT_BODY);
        setCc(DEFAULT_CC);
        setOriginalSubject('');
        setOriginalBody('');
        setOriginalCc('');
      }
    } catch (error) {
      console.error('Error fetching final course confirmation email template:', error);
      setSubject(DEFAULT_SUBJECT);
      setBody(DEFAULT_BODY);
      setCc(DEFAULT_CC);
      setOriginalSubject('');
      setOriginalBody('');
      setOriginalCc('');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const response = await fetch(getApiUrl('/api/training-provider/final-course-confirmation-email-template'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          finalCourseConfirmationEmailSubject: subject,
          finalCourseConfirmationEmailBody: body,
          finalCourseConfirmationEmailCc: cc,
          finalCourseConfirmationEmailTo: to,
        }),
      });
      const data = await response.json();
      if (data.success) {
        setOriginalSubject(subject);
        setOriginalBody(body);
        setOriginalCc(cc);
        setOriginalTo(to);
        setSaveMessage({ type: 'success', text: 'Final course confirmation email template saved successfully.' });
      } else {
        setSaveMessage({ type: 'error', text: data.error || 'Failed to save template.' });
      }
    } catch (error) {
      console.error('Error saving final course confirmation email template:', error);
      setSaveMessage({ type: 'error', text: 'Failed to save template.' });
    } finally {
      setIsSaving(false);
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };

  const handleResetToDefault = () => {
    setSubject(DEFAULT_SUBJECT);
    setBody(DEFAULT_BODY);
    setCc(DEFAULT_CC);
  };

  const handleSendTestEmail = async () => {
    if (!testEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())) { setTestMessage({ type: 'error', text: 'Please enter a valid email address.' }); return; }
    setIsSendingTest(true); setTestMessage(null);
    try {
      const res = await fetch(getApiUrl('/api/training-provider/send-test-email'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ testEmail: testEmail.trim(), subject, body, templateType: 'final-course-confirmation', confirmationScenario: previewKind }) });
      const data = await res.json();
      setTestMessage(data.success ? { type: 'success', text: `Test email sent to ${testEmail.trim()}` } : { type: 'error', text: data.error || 'Failed to send test email.' });
    } catch { setTestMessage({ type: 'error', text: 'Failed to send test email.' }); }
    finally { setIsSendingTest(false); setTimeout(() => setTestMessage(null), 5000); }
  };

  const [previewKind, setPreviewKind] = useState<'physical' | 'virtual' | 'other'>('physical');
  const hasChanges = subject !== originalSubject || body !== originalBody || cc !== originalCc || to !== originalTo;

  const variables = [
    { name: '{COURSE_NAME}', desc: 'The course title' },
    { name: '{COURSE_START_DATE}', desc: 'The course start date and time' },
    { name: '{COURSE_DATES}', desc: 'The class dates, e.g. 14 Dec 2026 - 15 Dec 2026' },
    { name: '{COURSE_CODE}', desc: 'The course code (a renewed course shows its new code)' },
    { name: '{COURSE_RUN_CODE}', desc: 'The Course Run ID' },
    { name: '{COURSE_TIME}', desc: 'Class time, e.g. 9:30 AM - 6:30 PM' },
    { name: '{ARRIVAL_NOTE}', desc: 'WSQ classes: asks the learner to arrive in the half hour before the class (e.g. 9:00 to 9:30 AM) for e-attendance and manual attendance. Added as an Arrival row after the Time row when the template leaves it out' },
    { name: '{CLASS_TYPE}', desc: 'Physical class, Virtual class or Hybrid class' },
    { name: '{MEET_LINK}', desc: "The class's online meeting link (Virtual and Hybrid classes)" },
  ];

  const replaceVars = (text: string) =>
    text
      .replace(/\{COURSE_NAME\}/g, 'WSQ - Kubernetes and Cloud Native Associate (KCNA) Training')
      .replace(/\{COURSE_START_DATE\}/g, 'Wed Apr 08 2026 09:30:00');

  const previewSubject = replaceVars(subject);
  const previewBody = replaceVars(body);
  // A template with class sections (<!-- cw:if X --> … <!-- cw:end -->) previews through the sender's own renderer.
  const conditional = isConditionalConfirmationTemplate(subject, body);
  let conditionalPreview: { subject: string; html: string } | null = null;
  let previewError = '';
  if (conditional) {
    try { conditionalPreview = renderConfirmationEmail(subject, body, confirmationSample(previewKind)); }
    catch (e) { previewError = e instanceof Error ? e.message : 'Invalid template'; }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-default pb-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-2xl font-bold leading-6 text-on-surface flex items-center gap-2">
              <Icon name={IconName.Send} className="w-7 h-7" />
              Final Class Confirm Email Template
            </h3>
            <p className="mt-2 max-w-4xl text-sm text-muted">
              Customise the final confirmation email sent to learners before the course starts.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="secondary" onClick={handleResetToDefault} disabled={isSaving}>
              Reset to Default
            </Button>
            <Button onClick={handleSave} disabled={isSaving || !hasChanges}>
              {isSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </div>
      </div>

      {saveMessage && (
        <div className={`p-3 rounded-md text-sm ${saveMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>
          {saveMessage.text}
        </div>
      )}

      {/* Available Variables */}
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
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
              <span className="ml-3 text-gray-500">Loading template...</span>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium text-on-surface-secondary">Email Template</label>
                <span className="text-xs text-gray-400">{hasChanges ? 'Unsaved changes' : 'Up to date'}</span>
              </div>

              {/* Subject */}
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Subject</label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono"
                  placeholder="Email subject line..."
                />
              </div>

              {/* Body */}
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Body</label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={16}
                  className="block w-full px-4 py-3 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono leading-relaxed resize-y"
                  placeholder="Email body content..."
                />
              </div>

              {/* To (funded class email) */}
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">To (funded TGS classes)</label>
                <input
                  type="text"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono"
                  placeholder={defaultTo || 'support@example.com'}
                />
                <p className="mt-1 text-xs text-muted">For a funded (TGS) class this email goes once per class: To this address, CC the list below, every learner in Bcc. Empty = the company support email{defaultTo ? ` (${defaultTo})` : ''}.</p>
              </div>

              {/* CC Recipients */}
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Default CC Recipients</label>
                <input
                  type="text"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono"
                  placeholder="email1@example.com, email2@example.com"
                />
                <p className="mt-1 text-xs text-gray-400">Comma-separated email addresses to CC on all final course confirmation emails.</p>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <div className="p-6">
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Send Test Email</h4>
          <div className="flex gap-3 items-start">
            <input type="email" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} placeholder="Enter test email address..." className="flex-1 px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            <Button variant="secondary" onClick={handleSendTestEmail} disabled={isSendingTest || !testEmail.trim()}>{isSendingTest ? 'Sending...' : 'Send Test'}</Button>
          </div>
          {testMessage && <div className={`mt-3 p-2 rounded-md text-xs ${testMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>{testMessage.text}</div>}
        </div>
      </Card>

      <Card>
        <div className="p-6">
          <div className="flex items-center justify-between mb-3 gap-3">
            <h4 className="text-sm font-semibold text-on-surface-secondary">Preview</h4>
            {conditional && (
              <select aria-label="Preview class" value={previewKind} onChange={e => setPreviewKind(e.target.value as 'physical' | 'virtual' | 'other')} className="input text-xs w-auto">
                <option value="physical">WSQ physical class</option>
                <option value="virtual">WSQ virtual class</option>
                <option value="other">Non-WSQ course</option>
              </select>
            )}
          </div>
          {previewError && <p role="alert" className="mb-3 text-sm text-danger">{previewError}</p>}
          {conditional && (
            <details className="mb-3 text-xs text-muted">
              <summary className="cursor-pointer font-medium">Class sections</summary>
              <p className="mt-2">Wrap a section in <code>{'<!-- cw:if PHYSICAL -->'}</code> … <code>{'<!-- cw:end -->'}</code>. Conditions: {Object.entries(CONFIRMATION_CONDITION_HELP).map(([k, d]) => `${k} (${d})`).join(', ')}.</p>
            </details>
          )}
          <div className="border border-default rounded-lg bg-surface overflow-hidden">
            <div className="px-6 py-3 bg-surface-elevated border-b border-default">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-medium text-muted">Subject:</span>
                <span className="text-on-surface font-medium">{conditionalPreview ? conditionalPreview.subject : previewSubject}</span>
              </div>
              <div className="flex items-center gap-2 text-sm mt-1"><span className="font-medium text-muted">To:</span><span className="text-on-surface-secondary text-xs">{to || defaultTo || 'company support email'} (funded classes; learners in Bcc)</span></div>
              {cc && <div className="flex items-center gap-2 text-sm mt-1"><span className="font-medium text-muted">CC:</span><span className="text-on-surface-secondary text-xs">{cc}</span></div>}
            </div>
            <div className="px-6 py-5 text-sm text-on-surface-secondary max-h-96 overflow-y-auto [&_p]:mb-3 [&_p:last-child]:mb-0 [&_a]:text-blue-600 [&_a]:underline" dangerouslySetInnerHTML={{ __html: conditionalPreview ? conditionalPreview.html : /<[a-z][\s\S]*>/i.test(previewBody) ? previewBody : previewBody.split('\n').map(l => l.trim() ? `<p>${l}</p>` : '<br/>').join('') }} />
          </div>
        </div>
      </Card>
    </div>
  );
};

export default FinalCourseConfirmationEmailTemplateView;
