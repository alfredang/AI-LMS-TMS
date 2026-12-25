import React, { useState } from 'react';
import { Button } from '../ui/Button';

/**
 * Cancel one enrolment from Admin → Upcoming Enrolment (POST /api/admin/cancel-upcoming-enrolment).
 * A learner who already attended needs a second, separate confirmation; a company's learner is
 * cancelled through the Company Application, which shows what it will do first.
 */
type Step =
  | { kind: 'confirm' }
  | { kind: 'attended'; message: string }
  | { kind: 'company'; applicationId: string; message: string; actions: string[] }
  | { kind: 'done'; lines: string[]; warnings: string[] };

interface Props {
  row: any;
  onClose: () => void;
  onCancelled: () => void;
}

const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return json as any;
};

const dateText = (value: string | null | undefined): string => {
  const d = value ? new Date(value) : null;
  return d && !isNaN(d.getTime())
    ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' }).format(d)
    : '—';
};

export const CancelUpcomingEnrolmentDialog: React.FC<Props> = ({ row, onClose, onCancelled }) => {
  const [step, setStep] = useState<Step>({ kind: 'confirm' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const learner = row.learner_name || row.email || 'this learner';

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The request failed. Refresh the list before trying again.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = (allowAttended: boolean) => run(async () => {
    const json = await post('/api/admin/cancel-upcoming-enrolment', { enrollmentId: row.id, allowAttended });
    if (json.success) {
      setStep({ kind: 'done', lines: [json.tpgateway, json.calendar].filter(Boolean), warnings: json.warnings || [] });
      onCancelled();
      return;
    }
    if (json.code === 'LEARNER_ATTENDED' && !allowAttended) {
      setStep({ kind: 'attended', message: json.error });
      return;
    }
    if (json.code === 'COMPANY_APPLICATION' && json.applicationId) {
      const preview = await post('/api/admin/ca-delete', { applicationIds: [json.applicationId], dryRun: true });
      const found = preview.rows?.[0];
      if (!preview.success || !found) throw new Error(preview.error || 'The Company Application could not be read.');
      if (found.blockers?.length) throw new Error(found.blockers.join(' '));
      setStep({ kind: 'company', applicationId: json.applicationId, message: json.error, actions: found.actions || [] });
      return;
    }
    throw new Error(json.error || 'The enrolment was not cancelled.');
  });

  const cancelCompany = (applicationId: string) => run(async () => {
    const json = await post('/api/admin/ca-delete', { applicationIds: [applicationId], confirm: true });
    const result = json.results?.[0];
    if (!json.success || !result?.cancelled) throw new Error(result?.error || json.error || 'The Company Application was not cancelled.');
    setStep({ kind: 'done', lines: ['The Company Application is cancelled.', ...(result.steps || [])], warnings: json.warnings || [] });
    onCancelled();
  });

  const primary = step.kind === 'confirm' ? { label: 'Cancel enrolment', run: () => cancel(false) }
    : step.kind === 'attended' ? { label: 'Cancel anyway', run: () => cancel(true) }
      : step.kind === 'company' ? { label: 'Cancel company application', run: () => cancelCompany(step.applicationId) }
        : null;

  return (
    <div className="fixed inset-0 !mt-0 bg-background/80 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="cancel-enrolment-title"
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
      <div className="card w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4 text-sm">
        <h3 id="cancel-enrolment-title" className="text-lg font-semibold text-on-surface">
          {step.kind === 'done' ? 'Enrolment cancelled' : `Cancel the enrolment of ${learner}?`}
        </h3>
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-on-surface-secondary">
          <dt className="text-muted">Learner</dt><dd>{learner}</dd>
          <dt className="text-muted">Course</dt><dd>{row.course_title || '—'}</dd>
          <dt className="text-muted">Course Run ID</dt><dd>{row.course_run_id || '—'}</dd>
          <dt className="text-muted">Start date</dt><dd>{dateText(row.start_date)}</dd>
          <dt className="text-muted">Enrolment ID</dt><dd>{row.enrolment_id || 'None'}</dd>
        </dl>

        {step.kind === 'confirm' && (
          <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary">
            <li>The enrolment is cancelled on TPGateway.</li>
            <li>The learner leaves the class and the TMS Admin Calendar. Google Calendar is then updated.</li>
            <li>Its QuickBooks invoices are removed. An invoice with a payment is kept.</li>
            <li>No email is sent to the learner.</li>
          </ul>
        )}
        {step.kind === 'attended' && <p className="rounded-md bg-warning-bg text-warning p-3">{step.message}</p>}
        {step.kind === 'company' && (
          <>
            <p className="rounded-md bg-warning-bg text-warning p-3">{step.message}</p>
            <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary">{step.actions.map((a) => <li key={a}>{a}</li>)}</ul>
          </>
        )}
        {step.kind === 'done' && (
          <>
            <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary">{step.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            {step.warnings.length > 0 && (
              <div className="rounded-md bg-warning-bg text-warning p-3">
                <p className="font-semibold">To check</p>
                <ul className="list-disc pl-5 space-y-1">{step.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </div>
            )}
          </>
        )}
        {error && <p role="alert" className="rounded-md bg-danger-bg text-danger p-3">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy} autoFocus>{step.kind === 'done' ? 'Close' : 'Keep enrolment'}</Button>
          {primary && <Button variant="danger" onClick={primary.run} disabled={busy}>{busy ? 'Cancelling…' : primary.label}</Button>}
        </div>
      </div>
    </div>
  );
};
