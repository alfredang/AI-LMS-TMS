import React, { useEffect, useState } from 'react';
import { useLms } from '@contexts/LmsContext';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { getApiUrl } from '@/lib/urlHelpers';
import {
  DEFAULT_TRAINER_INVITATION_BODY,
  DEFAULT_TRAINER_INVITATION_SUBJECT,
  renderInvitationTemplate,
  renderInvitationHtmlEmail
} from '@/lib/trainerInvitations';

const TrainerInvitationEmailTemplateView: React.FC = () => {
  const { trainingProviderProfile } = useLms();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [cc, setCc] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [alertRecipients, setAlertRecipients] = useState('');
  const [minLeadDays, setMinLeadDays] = useState<number>(1);
  const [originalSubject, setOriginalSubject] = useState('');
  const [originalBody, setOriginalBody] = useState('');
  const [originalCc, setOriginalCc] = useState('');
  const [originalReplyTo, setOriginalReplyTo] = useState('');
  const [originalAlertRecipients, setOriginalAlertRecipients] = useState('');
  const [originalMinLeadDays, setOriginalMinLeadDays] = useState<number>(1);
  // Default last trainer for ALL courses (user rule, 2026-12-25): saved with its own button.
  const [trainers, setTrainers] = useState<Array<{ name: string; email: string }>>([]);
  const [lastTrainer, setLastTrainer] = useState('');
  const [originalLastTrainer, setOriginalLastTrainer] = useState('');
  const [isSavingLast, setIsSavingLast] = useState(false);
  const [lastMessage, setLastMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testEmail, setTestEmail] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testMessage, setTestMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void fetchTemplate();
    void fetchLastTrainer();
  }, []);

  const fetchLastTrainer = async () => {
    try {
      const [last, all] = await Promise.all([
        fetch(getApiUrl('/api/course/last-trainer?allCourses=1')).then((r) => r.json()),
        fetch(getApiUrl('/api/admin/trainers-detail')).then((r) => r.json()),
      ]);
      const current = last?.trainer ? { name: String(last.trainer.name || ''), email: String(last.trainer.email || '') } : null;
      const list: Array<{ name: string; email: string }> = (all?.data?.trainers || [])
        .filter((t: any) => String(t.status || '').toLowerCase() === 'active' && String(t.account_status || '').toLowerCase() === 'active' && t.email)
        .map((t: any) => ({ name: String(t.trainer_name || ''), email: String(t.email) }));
      if (current && !list.some((t) => t.email.toLowerCase() === current.email.toLowerCase())) list.push(current);
      list.sort((a, b) => a.name.localeCompare(b.name));
      const email = current ? (list.find((t) => t.email.toLowerCase() === current.email.toLowerCase())?.email || '') : '';
      setTrainers(list);
      setLastTrainer(email);
      setOriginalLastTrainer(email);
    } catch {
      setLastMessage({ type: 'error', text: 'Could not load the trainers.' });
    }
  };

  const handleSaveLastTrainer = async () => {
    setIsSavingLast(true);
    setLastMessage(null);
    try {
      const res = await fetch(getApiUrl('/api/course/last-trainer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allCourses: true, trainerEmail: lastTrainer || null }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to save the default last trainer.');
      setOriginalLastTrainer(lastTrainer);
      setLastMessage({ type: 'success', text: data.trainer ? `${data.trainer.name} is the default last trainer of all courses.` : 'No default last trainer for all courses.' });
    } catch (error) {
      setLastMessage({ type: 'error', text: error instanceof Error ? error.message : 'Failed to save the default last trainer.' });
    } finally {
      setIsSavingLast(false);
    }
  };

  const fetchTemplate = async () => {
    setIsLoading(true);
    try {
      const response = await fetch(getApiUrl('/api/training-provider/trainer-invitation-email-template'));
      const data = await response.json();
      const nextSubject = data?.data?.trainerInvitationEmailSubject || DEFAULT_TRAINER_INVITATION_SUBJECT;
      const nextBody = data?.data?.trainerInvitationEmailBody || DEFAULT_TRAINER_INVITATION_BODY;
      const nextCc = data?.data?.trainerInvitationEmailCc || '';
      const nextReplyTo = data?.data?.trainerInvitationReplyTo || '';
      const nextAlert = data?.data?.trainerExhaustedAlertRecipients || '';
      const nextLead = typeof data?.data?.trainerInvitationMinLeadDays === 'number' ? data.data.trainerInvitationMinLeadDays : 1;
      setSubject(nextSubject);
      setBody(nextBody);
      setCc(nextCc);
      setReplyTo(nextReplyTo);
      setAlertRecipients(nextAlert);
      setMinLeadDays(nextLead);
      setOriginalSubject(data?.data?.trainerInvitationEmailSubject || '');
      setOriginalBody(data?.data?.trainerInvitationEmailBody || '');
      setOriginalCc(nextCc);
      setOriginalReplyTo(nextReplyTo);
      setOriginalAlertRecipients(nextAlert);
      setOriginalMinLeadDays(nextLead);
    } catch (error) {
      console.error('Error fetching trainer invitation email template:', error);
      setSubject(DEFAULT_TRAINER_INVITATION_SUBJECT);
      setBody(DEFAULT_TRAINER_INVITATION_BODY);
      setCc('');
      setReplyTo('');
      setAlertRecipients('');
      setMinLeadDays(1);
      setOriginalSubject('');
      setOriginalBody('');
      setOriginalCc('');
      setOriginalReplyTo('');
      setOriginalAlertRecipients('');
      setOriginalMinLeadDays(1);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const response = await fetch(getApiUrl('/api/training-provider/trainer-invitation-email-template'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trainerInvitationEmailSubject: subject,
          trainerInvitationEmailBody: body,
          trainerInvitationEmailCc: cc,
          trainerInvitationReplyTo: replyTo,
          trainerExhaustedAlertRecipients: alertRecipients,
          trainerInvitationMinLeadDays: minLeadDays,
        }),
      });
      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error || 'Failed to save template.');
      }
      setOriginalSubject(subject);
      setOriginalBody(body);
      setOriginalCc(cc);
      setOriginalReplyTo(replyTo);
      setOriginalAlertRecipients(alertRecipients);
      setOriginalMinLeadDays(minLeadDays);
      setSaveMessage({ type: 'success', text: 'Trainer invitation email template saved successfully.' });
    } catch (error) {
      console.error('Error saving trainer invitation email template:', error);
      setSaveMessage({ type: 'error', text: error instanceof Error ? error.message : 'Failed to save template.' });
    } finally {
      setIsSaving(false);
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };

  const variables = [
    '{TRAINER_NAME}',
    '{COURSE_TITLE}',
    '{COURSE_TYPE}',
    '{COURSE_CODE}',
    '{COURSE_RUN_ID}',
    '{START_DATE}',
    '{END_DATE}',
    '{DURATION}',
    '{COURSE_HOURS}',
    '{CONFIRM_BY}',
    '{TPG_TRAINER}',
    '{COMPANY_SHORT_NAME}',
    '{ACTION_BUTTONS}',
    '{ACCEPT_BUTTON}',
    '{DECLINE_BUTTON}',
  ];

  const sampleReplacements: Record<string, string> = {
    COMPANY_SHORT_NAME: trainingProviderProfile?.companyShortname || 'Training Provider',
    TRAINER_NAME: 'Tan Woei Ming',
    COURSE_TITLE: 'Generative AI for Business',
    COURSE_TYPE: 'Physical',
    COURSE_CODE: 'TGS-2023036653',
    COURSE_RUN_ID: '1131876',
    START_DATE: '06/04/2026',
    END_DATE: '09/04/2026',
    DURATION: '4 days',
    COURSE_HOURS: '32h',
    CONFIRM_BY: '04/04/2026, 23:59 PM',
    TPG_TRAINER: 'Dr Alvin Ang Wei Hern',
  };

  const previewSubject = renderInvitationTemplate(subject || DEFAULT_TRAINER_INVITATION_SUBJECT, sampleReplacements);
  const previewBody = renderInvitationTemplate(body || DEFAULT_TRAINER_INVITATION_BODY, sampleReplacements);
  const previewHtmlBody = renderInvitationHtmlEmail(
    body || DEFAULT_TRAINER_INVITATION_BODY,
    sampleReplacements,
    '#',
    '#'
  );

  const handleSendTestEmail = async () => {
    if (!testEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())) { setTestMessage({ type: 'error', text: 'Please enter a valid email address.' }); return; }
    setIsSendingTest(true); setTestMessage(null);
    try {
      const res = await fetch(getApiUrl('/api/training-provider/send-test-email'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ testEmail: testEmail.trim(), subject, body, cc, templateType: 'trainer-invitation' }) });
      const data = await res.json();
      setTestMessage(data.success ? { type: 'success', text: `Test email sent to ${testEmail.trim()}` } : { type: 'error', text: data.error || 'Failed to send test email.' });
    } catch { setTestMessage({ type: 'error', text: 'Failed to send test email.' }); }
    finally { setIsSendingTest(false); setTimeout(() => setTestMessage(null), 5000); }
  };

  const hasChanges = subject !== originalSubject || body !== originalBody || cc !== originalCc
    || replyTo !== originalReplyTo || alertRecipients !== originalAlertRecipients
    || minLeadDays !== originalMinLeadDays;

  return (
    <div className="space-y-6">
      <div className="border-b border-default pb-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-2xl font-bold leading-6 text-on-surface flex items-center gap-2">
              <Icon name={IconName.Send} className="w-7 h-7" />
              Trainer Invitation Email Template
            </h3>
            <p className="mt-2 max-w-4xl text-sm text-muted">
              The invitation each stage of the Trainer Assignment Subflow sends: the default trainer, then the starred trainers (up to 3), then the unstarred (backup) trainers (up to 5), then the default last trainer, reminded every 3 days until the day before the class. Reserved trainers are invited by hand only.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="secondary" onClick={() => { setSubject(DEFAULT_TRAINER_INVITATION_SUBJECT); setBody(DEFAULT_TRAINER_INVITATION_BODY); }} disabled={isSaving}>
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

      <Card>
        <div className="p-4">
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Available Variables</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {variables.map((variable) => (
              <code key={variable} className="px-2 py-1 bg-info-bg text-primary rounded text-xs">
                {variable}
              </code>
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
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Subject</label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Body</label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={14}
                  className="block w-full px-4 py-3 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono leading-relaxed resize-y"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                  CC List <span className="text-gray-400 font-normal">(optional)</span>
                </label>
                <textarea
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  rows={2}
                  placeholder="ops@example.com, finance@example.com"
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono resize-y"
                />
                <p className="mt-1 text-xs text-muted">
                  Comma- or newline-separated. These addresses are CC'd on every trainer invitation (manual send, auto-escalation, and weekly sweep). Invalid entries are silently dropped.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                  Reply-To <span className="text-gray-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={replyTo}
                  onChange={(e) => setReplyTo(e.target.value)}
                  placeholder="trainer.assignment@example.com"
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono"
                />
                <p className="mt-1 text-xs text-muted">
                  Where trainer replies to invitation / accept / decline emails are sent. Leave blank to use the company email.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                  Exhausted-list Alert Recipients <span className="text-gray-400 font-normal">(optional)</span>
                </label>
                <textarea
                  value={alertRecipients}
                  onChange={(e) => setAlertRecipients(e.target.value)}
                  rows={2}
                  placeholder="ms.tan@example.com, angss@tertiaryinfotech.com"
                  className="block w-full px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono resize-y"
                />
                <p className="mt-1 text-xs text-muted">
                  Alerted once when every stage is over, the default last trainer included, and nobody took the class: a trainer must be sourced. Comma- or newline-separated. The Training team (Company Setting → Teams) is always added, and the Operations team is copied.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                  Minimum Lead Time (days)
                </label>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={minLeadDays}
                  onChange={(e) => setMinLeadDays(Math.min(365, Math.max(0, Math.trunc(Number(e.target.value) || 0))))}
                  className="block w-32 px-4 py-2.5 text-sm text-on-surface bg-surface border border-strong rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <p className="mt-1 text-xs text-muted">
                  The automatic sweep only invites trainers for classes starting at least this many days from today.
                  <strong> 1</strong> (default) skips same-day starts — invites go out for tomorrow onward; <strong>0</strong> allows same-day.
                  Only affects the automatic sweep; manual sends from Upcoming Classes are unaffected.
                </p>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <div className="p-6">
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Default Last Trainer (all courses)</h4>
          <div className="flex gap-3 items-start">
            <select aria-label="Default last trainer for all courses" value={lastTrainer} onChange={(e) => setLastTrainer(e.target.value)} className="input flex-1">
              <option value="">None</option>
              {trainers.map((t) => <option key={t.email} value={t.email}>{t.name} ({t.email})</option>)}
            </select>
            <Button onClick={handleSaveLastTrainer} disabled={isSavingLast || lastTrainer === originalLastTrainer}>{isSavingLast ? 'Saving...' : 'Save'}</Button>
          </div>
          <p className="mt-1 text-xs text-muted">
            The last trainer invited for every course, after its default, starred and unstarred trainers. A course can have its own instead: course editor → Approved Trainers → Last, or none. Saving sends no invitation.
          </p>
          {lastMessage && <div className={`mt-3 p-2 rounded-md text-xs ${lastMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>{lastMessage.text}</div>}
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
          <h4 className="text-sm font-semibold text-on-surface-secondary mb-3">Preview</h4>
          <div className="border border-default rounded-lg bg-surface overflow-hidden">
            <div className="px-6 py-3 bg-surface-elevated border-b border-default">
              <div className="flex items-center gap-2 text-sm"><span className="font-medium text-muted">Subject:</span><span className="text-on-surface font-medium">{previewSubject}</span></div>
            </div>
            <div className="px-6 py-5 text-sm max-h-96 overflow-y-auto" dangerouslySetInnerHTML={{ __html: previewHtmlBody }} />
          </div>
        </div>
      </Card>
    </div>
  );
};

export default TrainerInvitationEmailTemplateView;
