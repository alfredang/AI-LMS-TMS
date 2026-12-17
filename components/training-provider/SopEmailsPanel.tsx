import React, { useEffect, useState } from 'react';
import type { SopEmailRow } from '@/lib/sop/sopEmailRule';
import type { SopFlowStatus } from '@/lib/sop/sopFlowStatusRule';

/**
 * SOP → a workflow: its status bar (Active / Inactive / Stopped) and its "Email Alerts and Escalation"
 * tab with the live To and Cc lists (user requests, 2026-12-16). Data: /api/admin/sop-emails
 * (lib/sop/sopEmailRule.ts and sopFlowStatusRule.ts). The Direct Application chart has its own.
 */
export interface SopFacts { emails: SopEmailRow[]; status: SopFlowStatus | null; stoppedAlert: string[]; loaded: boolean }

export function useSopFacts(workflowId: string | null): SopFacts {
  const [facts, setFacts] = useState<SopFacts>({ emails: [], status: null, stoppedAlert: [], loaded: false });
  useEffect(() => {
    if (!workflowId) return;
    let live = true;
    setFacts({ emails: [], status: null, stoppedAlert: [], loaded: false });
    fetch(`/api/admin/sop-emails?workflow=${encodeURIComponent(workflowId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live) return;
        setFacts({ emails: d?.emails?.[workflowId] ?? [], status: d?.statuses?.[workflowId] ?? null,
          stoppedAlert: d?.stoppedAlertRecipients ?? [], loaded: true });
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

export const SopStatusBar: React.FC<{ status: SopFlowStatus | null }> = ({ status }) => {
  if (!status) return null;
  const style = STATE_STYLE[status.state] ?? STATE_STYLE.inactive;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-default bg-surface px-3 py-2 text-sm" role="status">
      <span className="text-xs font-semibold uppercase tracking-wider text-muted">Flow status</span>
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${style.chip}`}>
        <span className={`h-2 w-2 rounded-full ${style.dot}`} aria-hidden="true" />{style.label}
      </span>
      <span className="text-xs text-on-surface-secondary">{status.detail}</span>
      {status.lastRunAt && (
        <span className="ml-auto text-xs text-muted">
          Last run: {new Date(status.lastRunAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'short' })}
        </span>
      )}
    </div>
  );
};

const AddressList: React.FC<{ list: { text?: string; addresses: string[] }; empty: string }> = ({ list, empty }) => {
  if (list.text) return <span className="text-on-surface">{list.text}</span>;
  if (!list.addresses.length) return <span className="text-muted">{empty}</span>;
  return <span className="break-all text-on-surface">{list.addresses.join(', ')}</span>;
};

export const SopEmailsPanel: React.FC<{ facts: SopFacts }> = ({ facts }) => {
  const [to, ...cc] = facts.stoppedAlert;
  const scheduled = facts.status && facts.status.reason !== 'manual';
  return (
    <div className="space-y-4">
      <div className="card p-4 text-sm">
        <p className="font-bold text-on-surface">✉ Email alerts and escalation</p>
        <p className="mt-1 text-xs text-on-surface-secondary">
          Every email this workflow sends, with its To and Cc lists as they are set now. The lists are edited where each row says, never in code.
        </p>
      </div>
      {!facts.loaded ? <p className="text-sm text-muted">Loading the email lists…</p> : (
        <div className="card overflow-x-auto">
          <table className="table text-xs">
            <thead><tr><th>Email</th><th>When</th><th>To</th><th>Cc</th><th>Edit in</th></tr></thead>
            <tbody>
              {facts.emails.map((e) => (
                <tr key={e.name}>
                  <td>
                    <span className={`mr-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${e.kind === 'alert' ? 'bg-danger-bg text-danger' : 'bg-info-bg text-info'}`}>{e.kind === 'alert' ? 'ALERT' : 'EMAIL'}</span>
                    <span className="font-semibold text-on-surface">{e.name}</span>
                    {e.note && <span className="block text-muted">{e.note}</span>}
                  </td>
                  <td className="text-on-surface-secondary">{e.when}</td>
                  <td><AddressList list={e.to} empty="Not set" /></td>
                  <td><AddressList list={e.cc} empty="None" /></td>
                  <td className="text-on-surface-secondary">{e.configure}</td>
                </tr>
              ))}
              {scheduled && (
                <tr>
                  <td>
                    <span className="mr-1 rounded bg-danger-bg px-1.5 py-0.5 text-[10px] font-bold text-danger">ESCALATION</span>
                    <span className="font-semibold text-on-surface">Workflow stopped alert</span>
                    <span className="block text-muted">Once a day for the same cause. Delivery and Assessment Agentic Flow and the Certificate Subflow also copy the Operations team (Company Setting → Teams)</span>
                  </td>
                  <td className="text-on-surface-secondary">Checked every hour: sent when this workflow is Stopped (a scheduled job failed or did not finish)</td>
                  <td><AddressList list={{ addresses: to ? [to] : [] }} empty="Not set" /></td>
                  <td><AddressList list={{ addresses: cc }} empty="None" /></td>
                  <td className="text-on-surface-secondary">Training Provider → Templates → Order Enrolment Emails → Workflow Stopped Alert</td>
                </tr>
              )}
              {!facts.emails.length && !scheduled && (
                <tr><td colSpan={5} className="text-muted">This workflow sends no email and has no scheduled job to watch.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
