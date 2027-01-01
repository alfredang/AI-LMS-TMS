import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { cancelCompany, cancelEach, cancelOne, previewCompany, type CancelOutcome } from '@/lib/enrolment/cancelUpcomingClient';
import { dateText, post } from './CancelUpcomingEnrolmentDialog';

/**
 * Cancel the ticked enrolments on Admin → Upcoming Enrolment: every learner is listed by class first,
 * then cancelled one at a time with the result beside the name. A learner who attended, and learners
 * enrolled by their company, are not cancelled by the first press: each needs its own confirmation.
 */
interface Props {
  rows: any[];
  onClose: () => void;
  onCancelled: (id: string) => void;
}

const nameOf = (row: any): string => row.learner_name || row.email || 'Unnamed learner';

export const CancelManyEnrolmentsDialog: React.FC<Props> = ({ rows: given, onClose, onCancelled }) => {
  const [rows] = useState(given); // the list behind the dialog shrinks as learners are cancelled
  const [phase, setPhase] = useState<'confirm' | 'running' | 'done'>('confirm');
  const [current, setCurrent] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, CancelOutcome>>({});
  const [companyActions, setCompanyActions] = useState<string[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [stoppable, setStoppable] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const busy = phase === 'running';

  useEffect(() => {
    if (!busy) return undefined;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const record = (id: string, outcome: CancelOutcome) => {
    setOutcomes((prev) => ({ ...prev, [id]: outcome }));
    if (outcome.state === 'cancelled') onCancelled(id);
  };

  const work = async (task: () => Promise<void>) => {
    setPhase('running');
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The request failed. Refresh the list before trying again.');
    } finally {
      setCurrent(null);
      setPhase('done');
    }
  };

  const start = () => work(async () => {
    setStoppable(true);
    const applications: string[] = [];
    await cancelEach(rows.map((r) => r.id), {
      post,
      onStart: setCurrent,
      onDone: (id, outcome) => {
        if (outcome.state === 'company') applications.push(outcome.applicationId);
        record(id, outcome);
      },
      shouldStop: () => stop.current,
    });
    setStoppable(false);
    if (applications.length) setCompanyActions(await previewCompany(post, applications));
  });

  const company = rows.flatMap((r) => {
    const o = outcomes[r.id];
    return o?.state === 'company' ? [{ id: r.id as string, applicationId: o.applicationId, message: o.message }] : [];
  });
  const cancelCompanies = () => work(async () => {
    const warnings = await cancelCompany(post, company, record);
    setNotes((prev) => [...prev, ...warnings]);
  });
  const cancelAttended = (id: string) => work(async () => { setCurrent(id); record(id, await cancelOne(post, id, true)); });

  const count = (state: CancelOutcome['state']) => rows.filter((r) => outcomes[r.id]?.state === state).length;
  const cancelled = count('cancelled');
  const waiting = company.length + count('attended');
  const notCancelled = rows.length - cancelled - waiting;

  const classes = new Map<string, any[]>();
  rows.forEach((r) => { const key = String(r.course_run_uuid || r.course_run_id); classes.set(key, [...(classes.get(key) || []), r]); });

  const chip = (id: string) => {
    const o = outcomes[id];
    if (current === id) return <span className="chip chip-info">Cancelling…</span>;
    if (!o) return phase === 'confirm' ? null : <span className="chip chip-neutral">{busy ? 'Waiting' : 'Not started'}</span>;
    if (o.state === 'cancelled') return <span className="chip chip-success">Cancelled</span>;
    if (o.state === 'failed') return <span className="chip chip-danger">{o.unknown ? 'Not known' : 'Not cancelled'}</span>;
    return <span className="chip chip-warning">Needs your confirmation</span>;
  };

  return (
    <div className="fixed inset-0 !mt-0 bg-background/80 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="cancel-many-title"
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
      <div className="card w-full max-w-2xl max-h-[90vh] flex flex-col p-6 gap-4 text-sm">
        <h3 id="cancel-many-title" className="text-lg font-semibold text-on-surface">
          {phase === 'confirm' ? `Cancel ${rows.length} enrolments?` : phase === 'running' ? 'Cancelling enrolments…' : `${cancelled} of ${rows.length} enrolments cancelled`}
        </h3>

        {phase === 'confirm' && (
          <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary">
            <li>Each enrolment is cancelled on TPGateway. This cannot be undone.</li>
            <li>The learners leave the class and the TMS Admin Calendar. Google Calendar is then updated.</li>
            <li>Their SkillsFuture Credit claims are cancelled with SSG.</li>
            <li>Their QuickBooks invoices (net fee, grant and SFC) are cancelled. An invoice with a payment is kept.</li>
            <li>SSG cancels each grant with its enrolment.</li>
            <li>The Finance team gets one email for each learner, copied to the Operations team. Each learner is emailed by the Learner Cancellation workflow while it is on: an apology, what was cancelled, other dates and the course link.</li>
          </ul>
        )}
        {phase === 'running' && <p className="text-on-surface-secondary">One learner at a time. Keep this page open until it finishes.</p>}
        {phase === 'done' && (waiting > 0 || notCancelled > 0) && (
          <p className="text-on-surface-secondary">
            {[waiting > 0 && `${waiting} need${waiting === 1 ? 's' : ''} your confirmation`, notCancelled > 0 && `${notCancelled} not cancelled`].filter(Boolean).join(', ')}. See the list below.
          </p>
        )}
        {error && <p role="alert" className="rounded-md bg-danger-bg text-danger p-3">{error}</p>}

        <div className="overflow-y-auto min-h-0 space-y-4" aria-live="polite">
          {[...classes.values()].map((learners) => (
            <section key={learners[0].id}>
              <p className="font-semibold text-on-surface">{learners[0].course_title || 'Class'}</p>
              <p className="text-xs text-muted">Course Run ID {learners[0].course_run_id || '—'} · {dateText(learners[0].start_date)} · {learners.length} learner{learners.length === 1 ? '' : 's'}</p>
              <ul className="mt-2 divide-y divide-default border-y border-default">
                {learners.map((r) => {
                  const o = outcomes[r.id];
                  const lines = !o ? [] : o.state === 'cancelled' ? o.warnings : [o.state === 'failed' ? o.error : o.message];
                  return (
                    <li key={r.id} className="py-2">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="text-on-surface">{nameOf(r)}</span>
                          <span className="ml-2 text-xs text-muted">{r.enrolment_id || 'No enrolment ID'}</span>
                        </span>
                        <span className="shrink-0">{chip(r.id)}</span>
                      </div>
                      {lines.map((l) => <p key={l} className={`mt-1 text-xs ${o?.state === 'failed' ? 'text-danger' : 'text-warning'}`}>{o?.state === 'cancelled' ? `To check: ${l}` : l}</p>)}
                      {phase === 'done' && o?.state === 'attended' && (
                        <button type="button" onClick={() => cancelAttended(r.id)} className="mt-1 text-xs font-medium text-danger hover:underline">Cancel {nameOf(r)} anyway</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {notes.length > 0 && (
            <div className="rounded-md bg-warning-bg text-warning p-3">
              <p className="font-semibold">To check</p>
              <ul className="list-disc pl-5 space-y-1">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
          {phase === 'done' && company.length > 0 && companyActions && (
            <div className="rounded-md border border-default p-3 space-y-2">
              <p className="font-semibold text-on-surface">{company.length} enrolled by their company</p>
              <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary">{companyActions.map((a) => <li key={a}>{a}</li>)}</ul>
              <Button variant="danger" size="sm" onClick={cancelCompanies}>Cancel {company.length} company application{company.length === 1 ? '' : 's'}</Button>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2">
          {phase === 'confirm' && (
            <>
              <Button variant="outline" onClick={onClose} autoFocus>Keep enrolments</Button>
              <Button variant="danger" onClick={start}>Cancel {rows.length} enrolments</Button>
            </>
          )}
          {phase === 'running' && stoppable && (
            <Button variant="outline" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>{stopping ? 'Stopping after this learner…' : 'Stop'}</Button>
          )}
          {phase === 'done' && <Button variant="outline" onClick={onClose}>Close</Button>}
        </div>
      </div>
    </div>
  );
};
