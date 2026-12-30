import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EXECUTION_STATUS_LABELS, STOP_NOTES, formatDuration, type ExecutionStatus, type ExecutionStep, type ExecutionStepStatus, type WorkflowExecution } from '@/lib/sop/workflowExecutionRule';

/**
 * Execution tab of a workflow (user request, 2026-12-21: like the execution log in n8n): every execution with its
 * Status, Start Time, End Time and Duration; a row opens to its steps, green when done, red where it failed.
 * A Processing execution has a Stop button, a stopped one Resume (user request, 2026-12-22).
 * Data: /api/admin/workflow-executions (lib/sop/workflowExecutions.ts).
 */
const STATUS_STYLE: Record<ExecutionStatus, { chip: string; dot: string; row: string }> = {
  completed: { chip: 'bg-success-bg text-success', dot: 'bg-success', row: 'border-l-success' },
  processing: { chip: 'bg-info-bg text-info', dot: 'bg-info animate-pulse motion-reduce:animate-none', row: 'border-l-info' },
  failed: { chip: 'bg-danger-bg text-danger', dot: 'bg-danger', row: 'border-l-danger' },
  stopped: { chip: 'bg-warning-bg text-warning', dot: 'bg-warning', row: 'border-l-warning' },
};
const STEP_STYLE: Record<ExecutionStepStatus, { icon: string; label: string; box: string; mark: string }> = {
  completed: { icon: '✓', label: 'Completed', box: 'border-success bg-success-bg', mark: 'bg-success text-on-primary' },
  failed: { icon: '✕', label: 'Failed', box: 'border-danger bg-danger-bg', mark: 'bg-danger text-on-primary' },
  processing: { icon: '…', label: 'Processing', box: 'border-info bg-info-bg', mark: 'bg-info text-on-primary' },
  stopped: { icon: '■', label: 'Stopped', box: 'border-warning bg-warning-bg', mark: 'bg-warning text-on-primary' },
  waiting: { icon: '', label: 'Not reached', box: 'border-dashed border-default bg-surface', mark: 'border border-strong bg-surface' },
  skipped: { icon: '–', label: 'Not needed', box: 'border-default bg-surface-elevated', mark: 'bg-surface-hover text-on-surface-secondary' },
};
const FILTERS: ('all' | ExecutionStatus)[] = ['all', 'completed', 'processing', 'failed', 'stopped'];
const PAGE = 50;
const REFRESH_MS = 60_000;

const when = (iso: string | null | undefined) => (iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  : '');

const StatusPill: React.FC<{ status: ExecutionStatus }> = ({ status }) => (
  <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[status].chip}`}>
    <span className={`h-2 w-2 rounded-full ${STATUS_STYLE[status].dot}`} aria-hidden="true" />{EXECUTION_STATUS_LABELS[status]}
  </span>
);

const StepNode: React.FC<{ step: ExecutionStep; no: number; last: boolean }> = ({ step, no, last }) => {
  const style = STEP_STYLE[step.status];
  return (
    <li className="flex items-center gap-2">
      <div className={`w-56 self-stretch rounded-xl border-2 px-3 py-2 ${style.box}`}>
        <div className="flex items-start gap-2">
          <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${style.mark}`} aria-hidden="true">{style.icon}</span>
          <span className="min-w-0 text-sm font-semibold text-on-surface">{no}. {step.name}</span>
        </div>
        <p className={`mt-1 text-[11px] font-semibold ${step.status === 'failed' ? 'text-danger' : 'text-on-surface-secondary'}`}>{style.label}{step.at ? ` · ${when(step.at)}` : ''}</p>
        {step.detail && <p className={`mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line break-words text-xs ${step.status === 'failed' ? 'text-danger' : 'text-on-surface-secondary'}`}>{step.detail}</p>}
      </div>
      {!last && <span className="text-muted" aria-hidden="true">→</span>}
    </li>
  );
};

const WorkflowExecutionsPanel: React.FC<{ workflowId: string }> = ({ workflowId }) => {
  const [list, setList] = useState<WorkflowExecution[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const [filter, setFilter] = useState<'all' | ExecutionStatus>('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [loading, setLoading] = useState(false);
  const [changing, setChanging] = useState<string | null>(null);

  const shownWorkflow = useRef(workflowId);
  shownWorkflow.current = workflowId;

  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/workflow-executions?workflow=${encodeURIComponent(workflowId)}`, { cache: 'no-store' });
      const d = await r.json().catch(() => null);
      if (!isCurrent()) return;
      if (!r.ok || !d?.success) throw new Error(d?.error || 'Unable to read the executions.');
      setList(d.executions); setNote(d.note);
      setProblem(d.unread ? 'Some of the records could not be read, so this list may be incomplete.' : '');
    } catch (e) {
      if (isCurrent()) { setProblem(e instanceof Error ? e.message : 'Unable to read the executions.'); setList((l) => l ?? []); }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [workflowId]);

  const change = async (e: WorkflowExecution, action: 'stop' | 'resume') => {
    const note = STOP_NOTES[e.stopKind ?? 'rec'][action];
    if (!window.confirm(`${action === 'stop' ? 'Stop' : 'Resume'} ${e.title}?\n\n${note}`)) return;
    setChanging(e.id); setProblem('');
    try {
      const r = await fetch('/api/admin/workflow-executions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workflow: workflowId, id: e.id, action }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.success) throw new Error(d?.error || 'Unable to change the execution. Try again.');
      if (shownWorkflow.current === workflowId) setList(d.executions);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to change the execution. Try again.');
    } finally { setChanging(null); }
  };

  useEffect(() => {
    let live = true;
    setList(null); setNote(null); setOpen(null); setFilter('all'); setSearch(''); setShown(PAGE);
    load(() => live);
    const timer = setInterval(() => { if (!document.hidden) load(() => live); }, REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, [load]);

  const counts = useMemo(() => {
    const c = { all: list?.length ?? 0, completed: 0, processing: 0, failed: 0, stopped: 0 };
    for (const e of list ?? []) c[e.status] += 1;
    return c;
  }, [list]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list ?? []).filter((e) => (filter === 'all' || e.status === filter) && (!q || `${e.title} ${e.subtitle ?? ''} ${e.trigger}`.toLowerCase().includes(q)));
  }, [list, filter, search]);

  if (!list) return <p className="text-sm text-muted" role="status">Loading the executions…</p>;
  return (
    <div className="space-y-3">
      {problem && <p className="rounded-lg border border-danger px-3 py-1.5 text-xs text-danger" role="alert">{problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.filter(f => workflowId !== 'cert-request' || f !== 'stopped').map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setShown(PAGE); }}
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${filter === f ? 'border-primary bg-primary text-on-primary' : 'border-default bg-surface text-on-surface-secondary hover:bg-surface-hover'}`}>
            {f === 'all' ? 'All' : EXECUTION_STATUS_LABELS[f]} ({counts[f]})
          </button>
        ))}
        <input type="search" className="input ml-auto w-full sm:w-64" placeholder={workflowId === 'cert-request' ? 'Search code, route or result' : 'Search name, ID or class'} aria-label="Search the executions" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} />
        <button type="button" className="btn btn-outline" disabled={loading} onClick={() => load()}>{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {!rows.length ? (
        <p className="card p-6 text-center text-sm text-on-surface-secondary">
          {list.length ? 'No execution matches.' : note || (problem ? '' : 'No execution yet. Each one is listed here from the moment it starts.')}
        </p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table w-full text-sm">
            <thead><tr><th>Status</th><th>Execution</th><th>Start Time</th><th>End Time</th><th>Duration</th><th>Steps</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((e) => {
                const isOpen = open === e.id;
                const bad = e.steps.filter((s) => s.status === 'failed');
                const current = e.steps.find((s) => s.status === 'processing');
                const halted = e.steps.find((s) => s.status === 'stopped');
                return (
                  <React.Fragment key={e.id}>
                    <tr className="cursor-pointer align-top hover:bg-surface-hover" onClick={() => setOpen(isOpen ? null : e.id)}>
                      <td className={`border-l-4 ${STATUS_STYLE[e.status].row}`}>
                        <StatusPill status={e.status} />
                        {workflowId !== 'cert-request' && (e.status === 'processing' || (e.status === 'stopped' && e.kind === 'item')) && (
                          <button type="button" className={`btn btn-outline mt-1.5 block px-2.5 py-0.5 text-xs ${e.status === 'processing' ? 'text-danger' : ''}`} disabled={changing !== null}
                            aria-label={`${e.status === 'processing' ? 'Stop' : 'Resume'} ${e.title}`}
                            onClick={(ev) => { ev.stopPropagation(); change(e, e.status === 'processing' ? 'stop' : 'resume'); }}>
                            {changing === e.id ? 'Saving…' : e.status === 'processing' ? 'Stop' : 'Resume'}
                          </button>
                        )}
                      </td>
                      <td>
                        <button type="button" className="text-left font-semibold text-on-surface hover:underline" aria-expanded={isOpen} onClick={(ev) => { ev.stopPropagation(); setOpen(isOpen ? null : e.id); }}>
                          <span aria-hidden="true">{isOpen ? '▾ ' : '▸ '}</span>{e.title}
                        </button>
                        {e.subtitle && <span className="block text-xs text-on-surface-secondary">{e.subtitle}</span>}
                        <span className="block text-xs text-muted">Started by: {e.trigger}</span>
                      </td>
                      <td className="whitespace-nowrap">{when(e.startedAt) || 'Not recorded'}</td>
                      <td className="whitespace-nowrap">{when(e.finishedAt) || <span className="text-muted">{e.status === 'processing' ? 'In progress' : 'Not recorded'}</span>}</td>
                      <td className="whitespace-nowrap">{formatDuration(e.durationMs) || <span className="text-muted">–</span>}{e.status === 'processing' && e.durationMs !== null ? <span className="text-muted"> so far</span> : null}</td>
                      <td>
                        <span className="flex flex-wrap gap-1" aria-hidden="true">
                          {e.steps.map((s, i) => <span key={i} title={`${s.name}: ${STEP_STYLE[s.status].label}`} className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${STEP_STYLE[s.status].mark}`}>{STEP_STYLE[s.status].icon}</span>)}
                        </span>
                        {halted ? <span className="mt-1 block text-xs font-semibold text-warning">Stopped at: {halted.name}</span>
                          : bad.length > 0 ? <span className="mt-1 block text-xs font-semibold text-danger">Issue at: {bad.map((s) => s.name).join(', ')}</span>
                          : current ? <span className="mt-1 block text-xs text-info">Now at: {current.name}</span>
                            : <span className="mt-1 block text-xs text-success">All steps done</span>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={6} className="bg-surface-elevated">
                          <ol className="flex flex-wrap gap-x-2 gap-y-3 py-2">
                            {e.steps.map((s, i) => <StepNode key={i} step={s} no={i + 1} last={i === e.steps.length - 1} />)}
                          </ol>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
        <span>Showing {Math.min(shown, rows.length)} of {rows.length}, newest first. Singapore time.</span>
        {rows.length > shown && <button type="button" className="btn btn-outline" onClick={() => setShown((n) => n + PAGE)}>Show more</button>}
      </div>
    </div>
  );
};

export default WorkflowExecutionsPanel;
