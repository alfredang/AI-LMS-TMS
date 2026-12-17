import { FlowStatusChip } from './SopEmailsPanel';
import { useConnectorReach } from './useConnectorReach';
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
  side?: { label: string; title: string; lines: string[]; escalate?: DaEscalationKind };
  /** A step that is another workflow: drawn with a link that opens it. */
  opens?: { id: string; title: string };
}

/** The same id and title as TRAINER_SUBFLOW_WORKFLOW (tests/trainer-invitation-trigger.test.ts keeps them equal). */
const TRAINER_SUBFLOW = { id: 'trainer-assignment-subflow', title: 'Trainer Assignment Subflow' };
/** The Invoice Creation Subflow (Finance), called after the enrolment (user request, 2026-12-18). */
const INVOICE_SUBFLOW = { id: 'personal-invoice', title: 'Invoice Creation Subflow' };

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
    'Sync now (Retrieve Direct Application) runs the pull, the cancellation check and the enrolment only; the SWDA forms, the claim-ID sync, the invoice emails and the escalation run only after the scheduled runs',
  ] },
  { kind: 'decision', system: 'TMS', title: 'TPGateway read?', escalate: 'fetch_failed' },
  { kind: 'process', system: 'TMS', title: 'Save the application', lines: [
    'Confirmed applications are taken; later changes to them are followed',
    'SkillsFuture Credit: the claim amount and, once the learner has claimed, the claim ID are saved on the application',
    'Payment: TPGateway\'s Paid or Pending payment is saved on the application at every pull',
    'An unchanged application is skipped',
  ] },
  { kind: 'decision', system: 'TMS', title: 'Saved?', escalate: 'import_failed' },
  { kind: 'process', system: 'TMS', title: 'Check for cancellations', lines: [
    'Every saved application for a class from tomorrow on is compared with its status on TPGateway',
    'A cancellation made on TPGateway is followed in the TMS; no second cancel request is sent',
  ] },
  { kind: 'decision', system: 'TPGateway', title: 'Cancelled on TPGateway?', side: {
    label: 'Yes', title: '⚙ Automatic: cancel in the TMS', escalate: 'cancellation_cleanup',
    lines: [
      'TMS and SSG enrolment records set to Cancelled',
      'Learner taken off the class\'s learner list on the Admin Calendar',
      'Learner removed from the guest list of the class\'s Google Calendar events (no Google email)',
      'Its invoices (learner, grant and SkillsFuture Credit) are deleted in QuickBooks; one with a payment applied is kept for Finance',
      '✉ The Finance team is emailed the invoices and the result of each (template Cancelled: Invoices to Finance)',
    ],
  } },
  { kind: 'process', system: 'TMS', title: 'Check the learner details', lines: [
    'Applications still Confirmed carry on',
    'What TPGateway\'s enrolment request needs from the learner is checked: NRIC / FIN / ID, full name and email address (each one missing stops it), and date of birth (missing does not stop it)',
    'No NRIC / ID, name or email: the enrolment cannot be sent, so the application waits here',
    'No date of birth: the enrolment is tried, and if SSG refuses it the application comes back here',
    'Nationality is asked on the SWDA form and kept with the learner; TPGateway\'s enrolment request does not take it',
  ] },
  { kind: 'decision', system: 'TMS', title: 'Learner details complete?', escalate: 'missing_id', auto: {
    title: 'SWDA form emailed to the learner',
    lines: [
      'Two ways to fill it in: scan the QR code on a phone, or open the website link',
      'It asks for the full name, NRIC/FIN, date of birth, nationality, contact number and who is paying',
      'To the learner, Cc the Finance team and the Operations team (Company Setting → Teams)',
      'One reminder after 2 days if the form is not in',
      'On submit the missing details (NRIC, date of birth, contact number) are saved on the application and the flow carries on from Auto-enrol on SSG',
      'Switch and wording: Training Provider → Order Enrolment Emails',
    ],
    then: 'Form not filled in after the reminder, no learner email, class not in the TMS (the import from TPGateway failed), class already started, or the switch is off',
  } },
  { kind: 'process', system: 'SSG', title: 'Auto-enrol on SSG', lines: [
    'SSG enrolment API, retried while SSG catches up with the confirmation',
    'A duplicate adopts the existing enrolment',
    'Enrolment ID (ENR-…) saved, grant looked up',
  ] },
  { kind: 'process', system: 'TMS', title: '✉ Enrolment result emailed to Finance to check', lines: [
    'Sent when this application\'s run has finished (after the steps below), once for each new result: enrolled (with the ENR- ID), refused by SSG (with the reason), or not enrolled because learner details are missing (SSG was not asked; the learner gets the SWDA form)',
    'Template: Enrolment Result to Finance (Order Enrolment Emails → Direct Application flow)',
    'To the Finance team (while the template has no To), Cc the Operations team; the same result is never emailed twice',
  ] },
  { kind: 'decision', system: 'SSG', title: 'SSG accepted?', escalate: 'enrolment_refused' },
  { kind: 'process', system: 'TMS', title: 'Save the SSG IDs', lines: [
    'Enrolment ID (ENR-…) from the SSG enrolment',
    'Grant ID from the SSG grant search',
    'SkillsFuture Credit claim ID, once TPGateway gives it (read again at every pull)',
    'The QuickBooks invoice made further down carries these IDs',
    'A claim ID that arrives after the invoice was made is added to that invoice in QuickBooks before it is emailed (no amount changes)',
    'TPGateway\'s payment status (Paid or Pending) is read at every pull too',
  ] },
  { kind: 'process', system: 'Admin Calendar', title: 'Find the class', lines: [
    'The class is looked up in the TMS by the application\'s course run ID',
  ] },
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
    'Class not in the TMS (No above): the flow does not stop; the admin is alerted and the invoices are still made',
    'The class shows on the Admin Calendar: green with a trainer, orange without (daily trainer reminder)',
  ] },
  { kind: 'decision', system: 'TMS', title: 'Confirmed trainer on the class?', side: {
    label: 'Yes', title: 'No invitation is sent', lines: [
      'The class already has a trainer on it (any trainer on the TMS class), or an invitation is waiting for an answer',
      'The flow carries on with the Google event',
    ] } },
  { kind: 'process', system: 'TMS', title: 'Trainer Assignment Subflow', opens: TRAINER_SUBFLOW, lines: [
    'Starts at once, only while Scheduler → Auto Send Trainer Invitations is switched on (off: no invitation is sent), for a class with learners and no trainer on it',
    'The course\'s next approved trainer is invited by email and WhatsApp, one at a time, in ranked order: the course\'s default trainer first, then up to 3 starred trainers, then the highest average score',
    'A decline or a week with no answer invites the next trainer; on accept the trainer is put on the class, the Admin Calendar and TPGateway',
    'Also every Monday 10 AM for classes in the next 3 weeks; an unanswered invitation gets a reminder',
  ] },
  { kind: 'process', system: 'Google Calendar', title: 'Google event from the class', lines: [
    'The class\'s own event is looked up first (by its course run ID); one that exists is used, never a duplicate',
    'None yet, class of two days or more: ONE recurring event is created from the Admin Calendar class, with every session day in it and the course title, course code, course run ID, mode and venue',
    'One-day class: a single event',
    'One Google Meet link for the class, the same on every session day, with auto-recording on',
    'A class that already has separate day events (made before the recurring event) keeps them: they are never merged or deleted automatically, and day one\'s Meet room is copied to the other days',
    'The Meet link is saved on the TMS class (Virtual Class Link) and shows on the Admin Calendar',
    'The learner is added as a guest on every session day; Google Calendar sends the learner no email or notice',
    'Needs Auto-add learner to calendar and Sync Google Calendar on',
    'One way only: the TMS Admin Calendar creates, edits and removes the Google event. Nothing changed on Google Calendar (guests, title, time, Meet link) is copied back into the TMS: Google Calendar is for viewing',
  ] },
  { kind: 'decision', system: 'Google Calendar', title: 'Learner on the Google event?', escalate: 'not_on_calendar' },
  { kind: 'process', system: 'QuickBooks', title: 'Invoice Creation Subflow', opens: INVOICE_SUBFLOW, lines: [
    'When Auto QuickBooks invoice is on, QuickBooks makes the invoices in the current format and numbering',
    'The SWDA or IBF grant amount: billed to WSG, numbered by the grant ID (e.g. GRN-2601-166607)',
    'The SkillsFuture Credit claim amount, only when the learner uses SFC: billed to WSG, numbered SFC-<application ID>',
    'The net fee after the WSQ subsidy and the SFC claim, plus GST: the learner\'s tax invoice, numbered TC<yy>-<mmdd>-<last 6 of the enrolment ID>, made first; the other two carry its number as PO#',
    'PDFs to Google Drive, row in Billing History',
    'Made even when the learner is not on the Google event (No above): that alerts the admin and does not stop the flow',
    'A failed invoice step is escalated and not retried by the scheduled runs (they pick up only applications not yet enrolled): make the invoice with Generate Invoice or the manual Direct Application invoice run',
  ] },
  { kind: 'decision', system: 'QuickBooks', title: 'Invoices done?', escalate: 'later_step_failed' },
  { kind: 'process', system: 'TMS', title: 'Check the IDs before emailing', lines: [
    'Enrolment ID: SSG has given ENR-…',
    'Grant ID: on the learner invoice',
    'SkillsFuture Credit claim ID: needed only when the application uses SkillsFuture Credit',
    'No SkillsFuture Credit on the application (for example the learner has used theirs up): the claim ID is skipped and the invoice goes out without it',
  ] },
  { kind: 'decision', system: 'TPGateway', title: 'Claim ID in, if SkillsFuture Credit is used?', escalate: 'claim_id_waiting', auto: {
    title: 'The invoice email waits for the claim ID',
    lines: [
      'TPGateway is read again at every pull (4 times a day)',
      'When the claim ID arrives it is added to the learner invoice in QuickBooks, and the emails below go out at that run',
      'Nobody is emailed an incomplete invoice',
    ],
    then: 'No claim ID 3 days after the application was saved (escalated only while the invoice email switch is on)',
  } },
  { kind: 'process', system: 'TMS', title: 'Email the final invoice', lines: [
    '✉ To the learner: the final QuickBooks invoice, after the SSG subsidy and SkillsFuture Credit, attached as a PDF',
    'The email lists the invoice number, enrolment ID, grant ID, SkillsFuture Credit claim ID and the net fee left to pay, if any',
    'Cc: every member of the Finance team (Company Setting → Teams), plus the template\'s own Cc list',
    'Net fee paid on TPGateway: the invoice and the email say "Net fee paid on TPGateway", and no further payment is asked for',
    '✉ To the Finance team: one email with the SWDA grant invoice and the SkillsFuture Credit invoice (PDFs)',
    'Each invoice is emailed once; applications saved before the switch was turned on are never emailed',
    'Switch and wording: Training Provider → Order Enrolment Emails (Invoice to Learner, Grant and SFC Invoices to Finance)',
  ] },
  { kind: 'end', system: 'TMS', title: 'Done', lines: [
    'Direct Applications shows ENROL, CAL, invoice and EMAIL',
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


const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => {
  const reach = useConnectorReach('da');
  return (
  <div ref={reach} className="z-[1] da-flow-connector relative mx-auto flex h-9 w-0.5 justify-center" aria-hidden="true">
    <span className={`absolute inset-0 rounded ${lit ? 'da-flow-dash' : 'da-flow-line'}`} />
    {label && <span className="absolute left-2 top-1.5 text-[10px] font-bold uppercase text-success">{label}</span>}
    {lit && <span className="da-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
  </div>
  );
};

/** extraTabs: the workflow's API and Database Tables tabs (WorkflowGuidesView), after Email Alerts and Escalation. */
const DirectApplicationFlowChart: React.FC<{ trail?: React.ReactNode; extraTabs?: { id: string; label: string; panel: React.ReactNode }[]; onOpenWorkflow?: (id: string) => void }> = ({ trail, extraTabs = [], onOpenWorkflow }) => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  const [tab, setTab] = useState<string>('flow');
  const { recipients, status } = useFlowFacts();

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (FLOW.length + 2)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing]);

  // Escalation points numbered E1..E9 in the order the flow reaches them.
  const escalationKinds = FLOW.map((n) => n.escalate ?? n.side?.escalate).filter((k): k is DaEscalationKind => !!k);
  const escalationNo = (kind: DaEscalationKind) => `E${escalationKinds.indexOf(kind) + 1}`;
  const escalationCount = escalationKinds.length;
  const mailLine = recipients?.to
    ? `To: ${recipients.to}${recipients.cc.length ? ` · Cc: ${recipients.cc.join(', ')}` : ''}`
    : 'To / Cc: the Escalation Alert template in Training Provider → Order Enrolment Emails';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="tabs" role="tablist" aria-label="Direct Application Workflow">
          <button type="button" role="tab" aria-selected={tab === 'flow'} className={`tab ${tab === 'flow' ? 'tab-active' : ''}`} onClick={() => setTab('flow')}>
            Flows
          </button>
          <button type="button" role="tab" aria-selected={tab === 'alerts'} className={`tab ${tab === 'alerts' ? 'tab-active' : ''}`} onClick={() => setTab('alerts')}>
            Email Alerts ({escalationCount})
          </button>
          {extraTabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'tab-active' : ''}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'flow' && (
          <>
            <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
            <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <FlowStatusChip state={status?.state} detail={status?.detail} lastRunAt={status?.lastRunAt} />
          {trail}
        </div>
      </div>
      {status && status.state !== 'active' && (
        <p className={`rounded-lg border px-3 py-1.5 text-xs ${status.state === 'stopped' ? 'border-danger text-danger' : 'border-default text-on-surface-secondary'}`} role="status">
          {status.state === 'stopped' ? 'Stopped due to an issue: ' : ''}{status.detail}
        </p>
      )}

      {tab === 'flow' && (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{status?.state === 'active' ? `${status.detail} ` : ''}Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Escalate to admin</span>
        </div>
      </div>
      )}

      {extraTabs.find((t) => t.id === tab)?.panel}

      {tab === 'alerts' && (
      <div className="card border-l-4 border-danger p-4">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <div className="min-w-0 flex-1 basis-64 text-sm">
            <p className="font-bold text-on-surface">✉ Email alerts and escalation</p>
            <p className="mt-0.5 text-on-surface-secondary">
              After every scheduled run (9 AM, noon, 3 PM, 6 PM), one alert email lists every item that stopped at an
              escalation point and what to do. Each open item is sent at most once a day; no email when nothing needs an admin.
              The flow itself is checked every hour: when it is Stopped (last run failed, TPGateway not read, a run hung, or no
              run for 26 hours), a Flow stopped alert is emailed through its own template (Flow Stopped Alert, with its own To and Cc
              lists; while its To is empty, to the Scheduler Escalation Recipients), once a day for the same cause.
              When an application is cancelled, its QuickBooks invoices are deleted (one with a payment applied is kept) and the Finance team is emailed (its own To and Cc lists).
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
          (SWDA Personal Form (no NRIC), Escalation Alert, Flow Stopped Alert, Enrolment Result to Finance, Cancelled: Invoices to Finance, Invoice to Learner,
          Grant and SFC Invoices to Finance). While the Escalation Alert&apos;s or Flow Stopped Alert&apos;s To list is empty there, it goes to
          Scheduler → Fetch &amp; Enrol Direct Applications → Escalation Recipients (first address To, the others Cc); the Finance emails go to the
          Finance team (Company Setting → Teams) while their To list is empty.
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
          const sideEsc = node.side?.escalate ? DA_ESCALATION_POINTS[node.side.escalate] : null;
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
                  className="relative flex items-center justify-center self-stretch focus:outline-none"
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
                  {node.kind === 'decision' && (escalation || node.side) && (
                    <span aria-hidden="true" className={`da-flow-branch-label hidden text-[10px] font-bold uppercase md:block ${node.side ? 'text-success' : 'text-danger'}`}>
                      {node.side ? node.side.label : 'No'}
                    </span>
                  )}
                  {node.kind === 'decision' && (
                    <span aria-hidden="true" className={`da-flow-spine ${lit ? 'da-flow-dash' : 'da-flow-line'}`} />
                  )}
                  {node.kind === 'decision' ? (
                    <div className={`da-flow-diamond ${isActive ? 'da-flow-diamond-active' : ''} ${lit ? 'da-flow-lit' : ''}`}>
                      <span className="da-flow-diamond-inner"><span className="da-flow-diamond-text text-sm font-bold text-warning">{done && <span className="da-flow-tick mr-0.5 text-success" aria-label="Done">✓</span>}{node.title}</span></span>
                    </div>
                  ) : (
                    <div className={`w-full max-w-md border-2 px-4 py-3 text-left transition-all duration-500 ${
                      node.kind === 'timer' ? 'rounded-2xl border-dashed' : 'rounded-xl'
                    } ${node.kind === 'end' ? 'bg-success-bg' : 'bg-surface'} ${
                      isActive ? 'da-flow-active border-primary' : lit ? 'border-success' : 'border-default opacity-80'
                    }`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words font-bold text-on-surface">
                          {done ? <span className="da-flow-tick mr-1 text-success" aria-label="Done">✓</span> : node.kind === 'timer' ? '⏱ ' : node.kind === 'end' ? '✓ ' : ''}{node.title}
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
                    <p className="mt-1 text-[11px] font-semibold text-danger">
                      ✉ {mailLine}{node.escalate === 'enrolment_refused' ? ' · also Cc the Finance team and the Operations team (Company Setting → Teams)' : ''}
                    </p>
                  </div>
                ) : node.side ? (
                  <div className={`rounded-xl border border-default bg-surface-elevated px-3 py-2 transition-all duration-500 ${isActive ? 'da-flow-escalate' : ''}`}>
                    <p className="text-xs font-bold text-on-surface">{node.side.label} → {node.side.title}</p>
                    <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.side.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                    {sideEsc && node.side.escalate && (<>
                    <p className="mt-1 text-xs font-semibold text-danger">
                      <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{escalationNo(node.side.escalate)}</span>
                      Clean-up not finished → ✉ {sideEsc.title}
                    </p>
                    <p className="mt-0.5 text-[11px] font-semibold text-danger">✉ {mailLine}</p>
                    </>)}
                  </div>
                ) : <span className="hidden md:block" />}
              </div>
              {node.opens && (
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
                  <button type="button" disabled={!onOpenWorkflow} onClick={() => onOpenWorkflow?.(node.opens!.id)}
                    className="mt-1 justify-self-center rounded-lg border border-primary bg-surface px-3 py-1 text-xs font-semibold text-primary hover:bg-surface-hover">
                    ⧉ Open the {node.opens.title} →
                  </button>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
      )}

      <style jsx global>{`
        .da-flow-line { background: rgb(var(--c-border-strong)); }
        /* Runs the full height of a decision row, behind the diamond: no gap when the side card is taller. */
        .da-flow-spine { position: absolute; top: -1px; bottom: -1px; left: 50%; width: 2px; margin-left: -1px; border-radius: 2px; }
        .da-flow-diamond { position: relative; }
        .da-flow-line-strong { background: rgb(var(--c-border-strong)); }
        .da-flow-diamond {
          width: 15rem; height: 7.5rem; padding: 3px 6px; display: flex;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
          background: rgb(var(--c-border-strong)); transition: transform 0.4s, background 0.4s;
        }
        .da-flow-diamond.da-flow-lit { background: rgb(var(--c-warning)); }
        .da-flow-diamond-inner {
          flex: 1; display: flex; align-items: center; justify-content: center;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning-bg));
        }
        .da-flow-diamond-text { max-width: 9rem; text-align: center; line-height: 1.15; }
        .da-flow-diamond-active { transform: scale(1.08); animation: daFlowBlink 1.2s ease-in-out infinite; }
        @keyframes daFlowBlink { 50% { background: rgb(var(--c-primary)); } }
        .da-flow-active { animation: daFlowPulse 1.2s ease-in-out infinite; }
        /* A finished step gets a green tick that pops in as the flow passes it (as on the Pre Class Info Agentic Flow). */
        .da-flow-tick { display: inline-block; animation: daTickPop 0.45s ease-out both; }
        @keyframes daTickPop { 0% { transform: scale(0); opacity: 0; } 60% { transform: scale(1.45); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
        .da-flow-diamond.da-flow-active { transform: scale(1.06); }
        .da-flow-dash {
          background-image: repeating-linear-gradient(180deg, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: daFlowDash 0.6s linear infinite;
        }
        .da-flow-packet { top: 0; animation: daFlowPacket 1.7s ease-in-out infinite; /* = STEP_MS, written out: an interpolated value loses the duration in the dev build */ box-shadow: 0 0 0.5rem rgb(var(--c-primary)); }
        .da-flow-escalate { animation: daFlowAlert 1.2s ease-in-out infinite; }
        .da-flow-branch-live span:first-child { animation: daFlowDash 0.6s linear infinite; }
        /* From the node's right edge to the end of the column, plus the grid gap (0.75rem). Boxes are at most 28rem wide. */
        .da-flow-branch-stem { position: absolute; top: 50%; height: 2px; transform: translateY(-50%); left: calc(50% + min(50%, 14rem)); right: -0.75rem; }
        /* Yes / No on the branch, just past the diamond's right corner. */
        .da-flow-branch-label { position: absolute; top: calc(50% - 1.15rem); left: calc(50% + 7.5rem + 0.5rem); line-height: 1; }
        .da-flow-branch-stem-diamond { left: calc(50% + 7.5rem); }
        .da-flow-branch-stem-live { animation: daFlowDash 0.6s linear infinite; }
        @keyframes daFlowPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-primary) / 0.45); }
          50% { box-shadow: 0 0 0 0.45rem rgb(var(--c-primary) / 0); }
        }
        @keyframes daFlowDash { to { background-position: 0 20px; } }
        /* The dot travels the whole line: the connector plus the spine of a decision row on either side (useConnectorReach). */
        @keyframes daFlowPacket { 0% { top: calc(0px - var(--flow-before, 0px)); opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% + var(--flow-after, 0px) - 0.6rem); opacity: 0.2; } }
        @keyframes daFlowAlert {
          0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-danger) / 0.4); }
          50% { box-shadow: 0 0 0 0.4rem rgb(var(--c-danger) / 0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .da-flow-active, .da-flow-tick, .da-flow-diamond-active, .da-flow-dash, .da-flow-packet, .da-flow-escalate, .da-flow-branch-live span:first-child, .da-flow-branch-stem-live { animation: none; }
        }
      `}</style>
    </div>
  );
};

export default DirectApplicationFlowChart;
