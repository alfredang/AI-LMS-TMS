import React, { useEffect, useMemo, useState } from 'react';
import { DA_ESCALATION_POINTS, splitRecipients, type DaEscalationKind } from '@lib/directApplicationEscalationRule';

/**
 * Animated flow chart of the Direct Application automation, as the code runs it (2026-12-15):
 *   TPGateway Instant Confirm → Fetch & Enrol job (lib/directApplicationAutomation.ts) →
 *   SSG enrolment → TMS class on the Admin Calendar → Google event built from that class →
 *   QuickBooks invoice (lib/autoEnrolDirectApplications.ts), with the escalation decision
 *   points of lib/directApplicationEscalationRule.ts. Change this chart with that code.
 */

type Kind = 'start' | 'external' | 'timer' | 'process' | 'decision' | 'end';
type System = 'TPGateway' | 'TMS' | 'SSG' | 'Admin Calendar' | 'Google Calendar' | 'QuickBooks';

interface FlowNode {
  kind: Kind;
  system: System;
  title: string;
  lines?: string[];
  /** Decision: the escalation on its "No" branch. */
  escalate?: DaEscalationKind;
  /** Decision: what the TMS does by itself on the "No" branch, before the admin is needed. */
  auto?: { title: string; lines: string[]; then: string };
  /** Decision whose "Yes" branch is a normal side path (Cancelled on TPGateway). */
  side?: { label: string; title: string; lines: string[]; escalate: DaEscalationKind };
}

const FLOW: FlowNode[] = [
  { kind: 'start', system: 'TPGateway', title: 'Learner applies', lines: ['Direct Application on MySkillsFuture / TPGateway'] },
  { kind: 'external', system: 'TPGateway', title: 'TPGateway Instant Confirm', lines: [
    'Classes are published with Instant Confirm: intake size and threshold from Company Settings (default 50 / 20)',
    'Application becomes Confirmed, or Confirmed (Pending payment) when a fee is due',
  ] },
  { kind: 'timer', system: 'TMS', title: 'Fetch & Enrol Direct Applications', lines: [
    'Every day at 9:00 · 12:00 · 15:00 · 18:00 SGT',
    'Reads TPGateway changes since the last pull (1-day overlap), classes from tomorrow on',
    'Weekly 180-day recovery scan after the 6 PM pull',
  ] },
  { kind: 'decision', system: 'TMS', title: 'TPGateway read?', escalate: 'fetch_failed' },
  { kind: 'process', system: 'TMS', title: 'Save the application', lines: [
    'Confirmed applications are taken; later changes to them are followed',
    'SkillsFuture Credit: the claim amount and, once the learner has claimed, the claim ID are saved on the application',
    'Payment: TPGateway\'s Paid or Pending payment is saved on the application at every pull',
    'An unchanged application is skipped',
  ] },
  { kind: 'decision', system: 'TMS', title: 'Saved?', escalate: 'import_failed' },
  { kind: 'decision', system: 'TPGateway', title: 'Cancelled on TPGateway?', side: {
    label: 'Yes', title: 'Cancel in the TMS', escalate: 'cancellation_cleanup',
    lines: ['TMS and SSG enrolment records set to Cancelled', 'Unpaid invoices removed', 'Learner removed from the Google event'],
  } },
  { kind: 'decision', system: 'TMS', title: 'NRIC / ID?', escalate: 'missing_id', auto: {
    title: 'SWDA form emailed to the learner',
    lines: [
      'A button link and a QR code to fill in on a phone: full name, NRIC/FIN, date of birth, nationality, contact number, who is paying',
      'One reminder after 2 days if the form is not in',
      'On submit the NRIC and date of birth are saved on the application and the flow carries on from Auto-enrol on SSG',
      'Switch and wording: Training Provider → Order Enrolment Emails',
    ],
    then: 'Form not filled in, no learner email, or the switch is off',
  } },
  { kind: 'process', system: 'SSG', title: 'Auto-enrol on SSG', lines: [
    'SSG enrolment API, retried while SSG catches up with the confirmation',
    'A duplicate adopts the existing enrolment',
    'Enrolment ID (ENR-…) saved, grant looked up',
  ] },
  { kind: 'decision', system: 'SSG', title: 'SSG accepted?', escalate: 'enrolment_refused' },
  { kind: 'decision', system: 'Admin Calendar', title: 'Class in TMS?', escalate: 'class_missing', auto: {
    title: 'Class created from TPGateway',
    lines: [
      'The class is created in the TMS with the application\'s course run ID (the Import Course Run routine)',
      'Its sessions are read from TPGateway, so it has its days on the calendars',
    ],
    then: 'The class could not be created (course not in the TMS, run cancelled on TPGateway)',
  } },
  { kind: 'process', system: 'Admin Calendar', title: 'Learner on the Admin Calendar class', lines: [
    'The SSG enrolment is recorded and the learner\'s email is registered on the class with that course run ID',
    'A class that already exists gets the new learner: never a second class for the same run',
    'The class shows on the Admin Calendar: green with a trainer, orange without (daily trainer reminder)',
  ] },
  { kind: 'process', system: 'Google Calendar', title: 'Google event from the class', lines: [
    'The class\'s own event is looked up first (by its course run ID); one that exists is used, never a duplicate',
    'None yet: one event per session day is created from the Admin Calendar class, with the course title, course code, course run ID, mode and venue',
    'One Google Meet link for the class: day one\'s room is copied to every other day, with auto-recording on',
    'The Meet link is saved on the TMS class (Virtual Class Link) and shows on the Admin Calendar',
    'The learner is added as a guest, with no Google email',
    'Needs Auto-add learner to calendar and Sync Google Calendar on',
  ] },
  { kind: 'decision', system: 'Google Calendar', title: 'Learner on the Google event?', escalate: 'not_on_calendar' },
  { kind: 'process', system: 'QuickBooks', title: 'QuickBooks invoice', lines: [
    'When Auto QuickBooks invoice is on: one tax invoice for the net fee = course fee, less SSG funding, less SkillsFuture Credit, plus GST',
    'The SkillsFuture Credit line shows the claim amount, the Application ID and, when TPGateway has given it, the SkillsFuture Claim ID',
    'Grant and SFC invoices to SSG are made beside it (staff only, never emailed)',
    'PDF to Google Drive, row in Billing History',
    'Emailed by QuickBooks to the learner, Cc the invoice Cc list, only when Auto-send invoice email is on',
  ] },
  { kind: 'decision', system: 'QuickBooks', title: 'Invoice done?', escalate: 'later_step_failed' },
  { kind: 'end', system: 'TMS', title: 'Done', lines: [
    'Direct Applications shows ENROL, CAL and invoice',
    'Run report on Retrieve Direct Application',
  ] },
];

const SYSTEM_CHIP: Record<System, string> = {
  TPGateway: 'bg-warning-bg text-warning',
  SSG: 'bg-warning-bg text-warning',
  TMS: 'bg-info-bg text-info',
  'Admin Calendar': 'bg-success-bg text-success',
  'Google Calendar': 'bg-success-bg text-success',
  QuickBooks: 'bg-surface-elevated text-on-surface-secondary',
};

const STEP_MS = 1700;

interface FlowStatus { state: 'active' | 'inactive' | 'stopped'; label: string; detail: string; lastRunAt: string | null }

/** Live facts of the flow: its status and who the alerts go to (/api/admin/da-automation-report). */
function useFlowFacts(): { recipients: { to: string | null; cc: string[] } | null; status: FlowStatus | null } {
  const [value, setValue] = useState<{ recipients: { to: string | null; cc: string[] } | null; status: FlowStatus | null }>({ recipients: null, status: null });
  useEffect(() => {
    let live = true;
    fetch('/api/admin/da-automation-report', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!live || !data?.success) return;
      const list = splitRecipients((data.alertRecipients ?? []).join(','));
      setValue({ recipients: { to: list[0] ?? null, cc: list.slice(1) }, status: data.flow ?? null });
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return value;
}

const STATUS_CHIP: Record<FlowStatus['state'], string> = {
  active: 'bg-success-bg text-success', inactive: 'bg-surface-elevated text-on-surface-secondary', stopped: 'bg-danger-bg text-danger',
};
const STATUS_DOT: Record<FlowStatus['state'], string> = { active: 'bg-success', inactive: 'bg-muted', stopped: 'bg-danger' };

const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => (
  <div className="da-flow-connector relative mx-auto flex h-9 w-0.5 justify-center" aria-hidden="true">
    <span className={`absolute inset-0 rounded ${lit ? 'da-flow-dash' : 'da-flow-line'}`} />
    {label && <span className="absolute left-2 top-1.5 text-[10px] font-bold uppercase text-success">{label}</span>}
    {lit && <span className="da-flow-packet absolute h-2.5 w-2.5 -translate-x-[0.2rem] rounded-full bg-primary" />}
  </div>
);

const DirectApplicationFlowChart: React.FC = () => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  const [tab, setTab] = useState<'flow' | 'alerts'>('flow');
  const { recipients, status } = useFlowFacts();

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (FLOW.length + 2)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing]);

  // Escalation points numbered E1..E8 in the order the flow reaches them.
  const escalationKinds = FLOW.map((n) => n.escalate ?? n.side?.escalate).filter((k): k is DaEscalationKind => !!k);
  const escalationNo = (kind: DaEscalationKind) => `E${escalationKinds.indexOf(kind) + 1}`;
  const escalationCount = escalationKinds.length;
  const mailLine = recipients?.to
    ? `To: ${recipients.to}${recipients.cc.length ? ` · Cc: ${recipients.cc.join(', ')}` : ''}`
    : 'To / Cc: the Escalation Alert template in Training Provider → Order Enrolment Emails';

  return (
    <div className="space-y-4">
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm ${status?.state === 'stopped' ? 'border-danger' : 'border-default'}`} role="status">
        <span className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Flow status</span>
        {status ? (
          <>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_CHIP[status.state]}`}>
              <span className={`h-2 w-2 rounded-full ${STATUS_DOT[status.state]}`} aria-hidden="true" />
              {status.state === 'stopped' ? 'Stopped due to an issue' : status.label}
            </span>
            <span className="min-w-0 flex-1 basis-64 text-on-surface-secondary">{status.detail}</span>
            {status.lastRunAt && (
              <span className="text-xs text-muted">
                Last run {new Date(status.lastRunAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </>
        ) : <span className="text-xs text-muted">Checking…</span>}
      </div>
      <div className="tabs" role="tablist" aria-label="Direct Application SOP">
        <button type="button" role="tab" aria-selected={tab === 'flow'} className={`tab ${tab === 'flow' ? 'tab-active' : ''}`} onClick={() => setTab('flow')}>
          Flow Chart
        </button>
        <button type="button" role="tab" aria-selected={tab === 'alerts'} className={`tab ${tab === 'alerts' ? 'tab-active' : ''}`} onClick={() => setTab('alerts')}>
          ✉ Email Alerts and Escalation ({escalationCount})
        </button>
      </div>

      {tab === 'flow' && (
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>
          {playing ? 'Pause' : 'Play'} flow
        </button>
        <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
        <span className="text-xs text-muted">Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Escalate to admin</span>
        </div>
      </div>
      )}

      {tab === 'alerts' && (
      <div className="card border-l-4 border-danger p-4">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <div className="min-w-0 flex-1 basis-64 text-sm">
            <p className="font-bold text-on-surface">✉ Email alerts and escalation</p>
            <p className="mt-0.5 text-on-surface-secondary">
              After every scheduled run (9 AM, noon, 3 PM, 6 PM), one alert email lists every item that stopped at an
              escalation point and what to do. Each open item is sent at most once a day; no email when nothing needs an admin.
              The flow itself is checked every hour: when it is Stopped (last run failed, TPGateway not read, a run hung, or no
              run for 26 hours), a Flow stopped alert goes to the same people, once a day for the same cause.
            </p>
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Email list (To)</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {recipients?.to
                ? <span className="rounded-full bg-danger-bg px-2.5 py-0.5 font-semibold text-danger">{recipients.to}</span>
                : <span className="text-xs text-muted">Not set yet</span>}
            </div>
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Cc list</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {recipients?.cc.length
                ? recipients.cc.map((c) => <span key={c} className="rounded-full bg-info-bg px-2.5 py-0.5 font-semibold text-info">{c}</span>)
                : <span className="text-xs text-muted">{recipients?.to ? 'None' : 'Not set yet'}</span>}
            </div>
          </div>
        </div>
        <p className="mt-2 text-xs text-muted">
          Every email of this flow, its wording and its To and Cc lists: Training Provider → Templates → Order Enrolment Emails → Direct Application flow
          (SWDA Form, Escalation Alert, Flow Stopped Alert, Invoice to the learner). While an alert&apos;s To list is empty there, it goes to
          Scheduler → Fetch &amp; Enrol Direct Applications → Escalation Recipients (first address To, the others Cc).
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="table w-full text-xs">
            <thead>
              <tr><th className="text-left">No.</th><th className="text-left">Escalation point</th><th className="text-left">Alert sent when</th><th className="text-left">What the admin does</th></tr>
            </thead>
            <tbody>
              {escalationKinds.map((kind) => (
                <tr key={kind}>
                  <td><span className="rounded bg-danger-bg px-1.5 py-0.5 font-bold text-danger">{escalationNo(kind)}</span></td>
                  <td className="font-semibold text-on-surface">{DA_ESCALATION_POINTS[kind].decision}</td>
                  <td className="text-on-surface-secondary">{DA_ESCALATION_POINTS[kind].title}</td>
                  <td className="text-on-surface-secondary">{DA_ESCALATION_POINTS[kind].action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {tab === 'flow' && (
      <div className="card overflow-x-auto p-4 md:p-6">
        <div className="mb-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
          <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Automatic flow</p>
          <span />
          <p className="hidden text-xs font-bold uppercase tracking-wider text-danger md:block">
            Email alert to the admin ({escalationCount} escalation points)
          </p>
        </div>

        {FLOW.map((node, i) => {
          const done = i < active;
          const isActive = i === active;
          const lit = done || isActive;
          const escalation = node.escalate ? DA_ESCALATION_POINTS[node.escalate] : null;
          const sideEsc = node.side ? DA_ESCALATION_POINTS[node.side.escalate] : null;
          return (
            <React.Fragment key={node.title}>
              {i > 0 && (
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
                  <Connector lit={lit} label={FLOW[i - 1].kind === 'decision' ? (FLOW[i - 1].side ? 'No' : 'Yes') : undefined} />
                </div>
              )}
              <div className="grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
                {/* Main column */}
                <button
                  type="button"
                  onClick={() => { setActive(i); setPlaying(false); }}
                  className="relative flex justify-center focus:outline-none"
                  aria-label={node.title}
                >
                  {/* The branch arrow starts at the node itself: this line runs from the node's right edge
                      (the diamond's right corner) across the empty part of the column to the arrow. */}
                  {(escalation || node.side) && (
                    <span
                      aria-hidden="true"
                      className={`da-flow-branch-stem hidden md:block ${node.kind === 'decision' ? 'da-flow-branch-stem-diamond' : ''} ${node.side ? 'da-flow-line-strong' : 'bg-danger'} ${isActive ? 'da-flow-branch-stem-live' : ''}`}
                    />
                  )}
                  {node.kind === 'decision' ? (
                    <div className={`da-flow-diamond ${isActive ? 'da-flow-diamond-active' : ''} ${lit ? 'da-flow-lit' : ''}`}>
                      <span className="da-flow-diamond-inner"><span className="da-flow-diamond-text text-sm font-bold text-warning">{node.title}</span></span>
                    </div>
                  ) : (
                    <div className={`w-full max-w-md border-2 px-4 py-3 text-left transition-all duration-500 ${
                      node.kind === 'start' || node.kind === 'end' ? 'rounded-full' : node.kind === 'timer' ? 'rounded-2xl border-dashed' : 'rounded-xl'
                    } ${node.kind === 'end' ? 'bg-success-bg' : 'bg-surface'} ${
                      isActive ? 'da-flow-active border-primary' : lit ? 'border-primary' : 'border-default opacity-80'
                    }`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-on-surface">
                          {node.kind === 'timer' ? '⏱ ' : node.kind === 'end' ? '✓ ' : ''}{node.title}
                        </span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${SYSTEM_CHIP[node.system]}`}>{node.system}</span>
                      </div>
                      {node.lines && (
                        <ul className="mt-1 space-y-0.5 text-xs leading-snug text-on-surface-secondary">
                          {node.lines.map((l) => <li key={l}>• {l}</li>)}
                        </ul>
                      )}
                    </div>
                  )}
                </button>

                {/* Branch arrow */}
                {(escalation || node.side) ? (
                  <div className={`hidden items-center md:flex ${isActive ? 'da-flow-branch-live' : ''}`} aria-hidden="true">
                    <span className={`h-0.5 flex-1 ${node.side ? 'da-flow-line-strong' : 'bg-danger'}`} />
                    <span className={`text-xs font-bold ${node.side ? 'text-on-surface-secondary' : 'text-danger'}`}>▶</span>
                  </div>
                ) : <span className="hidden md:block" />}

                {/* Branch card */}
                {escalation ? (
                  <div className={`rounded-xl border-l-4 border-danger bg-danger-bg px-3 py-2 transition-all duration-500 ${isActive ? 'da-flow-escalate' : ''}`}>
                    {node.auto && (
                      <div className="mb-2 rounded-lg border border-default bg-surface px-2.5 py-2">
                        <p className="text-xs font-bold text-on-surface">No → ⚙ Automatic: {node.auto.title}</p>
                        <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.auto.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                        <p className="mt-1 text-[11px] font-semibold text-on-surface-secondary">Only if: {node.auto.then} ↓</p>
                      </div>
                    )}
                    <p className="text-xs font-bold text-danger">
                      <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{escalationNo(node.escalate!)}</span>
                      {node.auto ? '' : 'No → '}✉ {escalation.title}
                    </p>
                    <p className="mt-0.5 text-xs text-on-surface-secondary">{escalation.action}</p>
                    <p className="mt-1 text-[11px] font-semibold text-danger">✉ {mailLine}</p>
                  </div>
                ) : node.side && sideEsc ? (
                  <div className={`rounded-xl border border-default bg-surface-elevated px-3 py-2 transition-all duration-500 ${isActive ? 'da-flow-escalate' : ''}`}>
                    <p className="text-xs font-bold text-on-surface">{node.side.label} → {node.side.title}</p>
                    <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.side.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                    <p className="mt-1 text-xs font-semibold text-danger">
                      <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{escalationNo(node.side.escalate)}</span>
                      Clean-up not finished → ✉ {sideEsc.title}
                    </p>
                    <p className="mt-0.5 text-[11px] font-semibold text-danger">✉ {mailLine}</p>
                  </div>
                ) : <span className="hidden md:block" />}
              </div>
            </React.Fragment>
          );
        })}
      </div>
      )}

      <style jsx global>{`
        .da-flow-line { background: rgb(var(--c-border)); }
        .da-flow-line-strong { background: rgb(var(--c-border-strong)); }
        .da-flow-diamond {
          width: 9.5rem; height: 9.5rem; padding: 3px; display: flex;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
          background: rgb(var(--c-border-strong)); transition: transform 0.4s, background 0.4s;
        }
        .da-flow-diamond.da-flow-lit { background: rgb(var(--c-warning)); }
        .da-flow-diamond-inner {
          flex: 1; display: flex; align-items: center; justify-content: center;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning-bg));
        }
        .da-flow-diamond-text { max-width: 6.5rem; text-align: center; line-height: 1.15; }
        .da-flow-diamond-active { transform: scale(1.08); animation: daFlowBlink 1.2s ease-in-out infinite; }
        @keyframes daFlowBlink { 50% { background: rgb(var(--c-primary)); } }
        .da-flow-active { animation: daFlowPulse 1.2s ease-in-out infinite; }
        .da-flow-diamond.da-flow-active { transform: scale(1.06); }
        .da-flow-dash {
          background-image: repeating-linear-gradient(180deg, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: daFlowDash 0.6s linear infinite;
        }
        .da-flow-packet { top: 0; animation: daFlowPacket ${STEP_MS}ms ease-in-out infinite; box-shadow: 0 0 0.5rem rgb(var(--c-primary)); }
        .da-flow-escalate { animation: daFlowAlert 1.2s ease-in-out infinite; }
        .da-flow-branch-live span:first-child { animation: daFlowDash 0.6s linear infinite; }
        /* From the node's right edge to the end of the column, plus the grid gap (0.75rem). Boxes are at most 28rem wide. */
        .da-flow-branch-stem { position: absolute; top: 50%; height: 2px; transform: translateY(-50%); left: calc(50% + min(50%, 14rem)); right: -0.75rem; }
        .da-flow-branch-stem-diamond { left: calc(50% + 4.75rem); }
        .da-flow-branch-stem-live { animation: daFlowDash 0.6s linear infinite; }
        @keyframes daFlowPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-primary) / 0.45); }
          50% { box-shadow: 0 0 0 0.45rem rgb(var(--c-primary) / 0); }
        }
        @keyframes daFlowDash { to { background-position: 0 20px; } }
        @keyframes daFlowPacket { 0% { top: 0; opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% - 0.6rem); opacity: 0.2; } }
        @keyframes daFlowAlert {
          0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-danger) / 0.4); }
          50% { box-shadow: 0 0 0 0.4rem rgb(var(--c-danger) / 0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .da-flow-active, .da-flow-diamond-active, .da-flow-dash, .da-flow-packet, .da-flow-escalate, .da-flow-branch-live span:first-child, .da-flow-branch-stem-live { animation: none; }
        }
      `}</style>
    </div>
  );
};

export default DirectApplicationFlowChart;
