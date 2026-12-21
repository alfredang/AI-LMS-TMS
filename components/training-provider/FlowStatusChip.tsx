import React, { useEffect, useState } from 'react';
import type { SopFlowStatus } from '@/lib/sop/sopFlowStatusRule';

/**
 * A workflow's status chip (Active / Inactive / Stopped; user request, 2026-12-16). Data: /api/admin/sop-emails
 * (lib/sop/sopFlowStatusRule.ts). The Direct Application flow has its own status (DaFlowStatusChip).
 * The Email Alerts tab that used this file is gone (user request, 2026-12-21: two tabs, Workflow and Execution);
 * the emails and their To and Cc lists are edited in Training Provider → Templates, and are still sent.
 */
export interface SopFacts { status: SopFlowStatus | null; loaded: boolean }

export function useSopFacts(workflowId: string | null): SopFacts {
  const [facts, setFacts] = useState<SopFacts>({ status: null, loaded: false });
  useEffect(() => {
    if (!workflowId) return;
    let live = true;
    setFacts({ status: null, loaded: false });
    fetch(`/api/admin/sop-emails?workflow=${encodeURIComponent(workflowId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live) return;
        setFacts({ status: d?.statuses?.[workflowId] ?? null, loaded: true });
      })
      .catch(() => { if (live) setFacts((f) => ({ ...f, loaded: true })); });
    return () => { live = false; };
  }, [workflowId]);
  return facts;
}

const STATE_STYLE: Record<string, { dot: string; chip: string; label: string }> = {
  active: { dot: 'bg-success', chip: 'bg-success-bg text-success', label: 'Active' },
  inactive: { dot: 'bg-muted', chip: 'bg-surface-elevated text-on-surface-secondary', label: 'Inactive' },
  stopped: { dot: 'bg-danger', chip: 'bg-danger-bg text-danger', label: 'Stopped' },
};

/**
 * Compact workflow status for the SOP toolbar row: Active (blinking green dot), Inactive or Stopped, with the
 * detail and the last run as the tooltip. One chip for every workflow, the Direct Application chart included.
 */
export const FlowStatusChip: React.FC<{ state?: 'active' | 'inactive' | 'stopped'; detail?: string; lastRunAt?: string | null }> = ({ state, detail, lastRunAt }) => {
  if (!state) return <span className="text-xs text-muted">Checking status…</span>;
  const style = STATE_STYLE[state] ?? STATE_STYLE.inactive;
  const lastRun = lastRunAt
    ? new Date(lastRunAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';
  return (
    <span className="inline-flex items-center gap-2" role="status" title={[detail, lastRun && `Last run ${lastRun}`].filter(Boolean).join(' · ')}>
      <span className="hidden text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary sm:inline">Status</span>
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${style.chip}`}>
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          {state === 'active' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75 motion-reduce:hidden" />}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${style.dot} ${state === 'active' ? 'animate-pulse motion-reduce:animate-none' : ''}`} />
        </span>
        {style.label}
      </span>
      {lastRun && <span className="hidden text-xs text-muted 2xl:inline">Last run {lastRun}</span>}
    </span>
  );
};
