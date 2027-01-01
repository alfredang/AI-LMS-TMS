import React, { useState } from 'react';
import { Button } from '../ui/Button';
import { cancelCompany as cancelCompanyApplications, cancelOne, previewCompany, type CancelOutcome } from '@/lib/enrolment/cancelUpcomingClient';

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

export const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return json as any;
};

export const dateText = (value: string | null | undefined): string => {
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

  const settle = async (outcome: CancelOutcome) => {
    if (outcome.state === 'cancelled') {
      setStep({ kind: 'done', lines: outcome.lines, warnings: outcome.warnings });
      onCancelled();
    } else if (outcome.state === 'attended') {
      setStep({ kind: 'attended', message: outcome.message });
    } else if (outcome.state === 'company') {
      const actions = await previewCompany(post, [outcome.applicationId]);
      setStep({ kind: 'company', applicationId: outcome.applicationId, message: outcome.message, actions });
    } else {
      throw new Error(outcome.error);
    }
  };

  const cancel = (allowAttended: boolean) => run(async () => settle(await cancelOne(post, row.id, allowAttended)));

  const cancelCompany = (applicationId: string) => run(async () => {
    let outcome: CancelOutcome | null = null;
    const warnings = await cancelCompanyApplications(post, [{ id: row.id, applicationId }], (_id, o) => { outcome = o; });
    const result = outcome as CancelOutcome | null;
    if (!result) throw new Error('The Company Application was not cancelled.');
    await settle(result.state === 'cancelled' ? { ...result, warnings: [...warnings, ...result.warnings] } : result);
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
            <li>Its SkillsFuture Credit claim is cancelled with SSG. This cannot be undone.</li>
            <li>Its QuickBooks invoices (net fee, grant and SFC) are cancelled. An invoice with a payment is kept.</li>
            <li>SSG cancels the grant with the enrolment.</li>
            <li>The Finance team is emailed, copied to the Operations team. The learner is emailed by the Learner Cancellation workflow while it is on: an apology, what was cancelled, other dates and the course link. If you are moving the learner, enrol them on the new class within 15 minutes and no email goes.</li>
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
