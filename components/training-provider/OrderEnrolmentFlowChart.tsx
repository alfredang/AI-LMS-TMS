import { useConnectorReach } from './useConnectorReach';
import React, { useEffect, useMemo, useState } from 'react';

/**
 * Animated flow chart of the storefront order → class → SWDA enrolment flow, as the code runs
 * it (2026-12-15): lib/orderIntake/orderIntake.ts (order, class, forms, self-sponsored
 * enrolment), lib/orderIntake/companySubmission.ts (company form, Google Drive, verification)
 * and pages/api/external/mms-order.ts (the trigger). Change this chart with that code.
 */

type Kind = 'start' | 'trigger' | 'process' | 'decision' | 'email' | 'human' | 'end';
type System = 'Storefront' | 'TMS' | 'TPGateway' | 'Admin Calendar' | 'Google Calendar' | 'Google Drive' | 'Email' | 'Staff' | 'Buyer' | 'Company';
type Path = 'self' | 'company';

interface FlowNode {
  id: string;
  kind: Kind;
  system: System;
  title: string;
  lines?: string[];
  /** Decision: what happens on the branch that leaves the main line. */
  side?: { label: string; title: string; lines: string[]; rejoin?: boolean };
  /** Label on the connector that leaves this node downwards. */
  down?: string;
}

const TRUNK: FlowNode[] = [
  { id: 'order', kind: 'start', system: 'Storefront', title: 'New order on the website', lines: ['A buyer registers for a course and picks Self-Sponsored or Employer-Sponsored'] },
  { id: 'trigger', kind: 'trigger', system: 'TMS', title: 'Order reaches the TMS', lines: [
    'The moment an order is placed, the storefront sends it with all its details: learner, course, class dates, sponsorship and company',
    'The TMS confirms which orders it saved; an order it does not confirm is emailed to staff by the storefront as an escalation',
    'No schedule: each new order also brings in any order an earlier call missed, and any cancellation',
  ] },
  { id: 'funded', kind: 'decision', system: 'TMS', title: 'Funded (TGS) course?', down: 'Yes', side: {
    label: 'No', title: 'Left to the storefront', lines: ['A non-WSQ (C-code) class is scheduled on the storefront calendar', 'Nothing is done in the TMS'],
  } },
  { id: 'class', kind: 'decision', system: 'TMS', title: 'Class in the TMS?', down: 'Yes', side: {
    label: 'No', title: 'Get the course run', rejoin: true, lines: [
      'On TPGateway already: the course run is imported with its sessions',
      'Not on TPGateway: the course run is created there from the website schedule',
      'The order waits and continues when the class is ready',
    ],
  } },
  { id: 'sponsor', kind: 'decision', system: 'TMS', title: 'Who pays?', lines: [] },
];

const LANES: Record<Path, { label: string; hint: string; nodes: FlowNode[] }> = {
  self: {
    label: 'Self-sponsored', hint: 'The learner pays',
    nodes: [
      { id: 's-class', kind: 'process', system: 'Admin Calendar', title: 'Learner joins the class', lines: [
        'The registered learner is added to the class, so it shows on the Admin Calendar',
        'The Admin Calendar adds the learner to the class\'s Google Calendar event (one way, no Google email)',
      ] },
      { id: 's-mail', kind: 'email', system: 'Email', title: 'Personal SWDA form emailed to the learner', lines: ['Template: Personal SWDA Form', 'The link opens the form with the name and email filled in'] },
      { id: 's-form', kind: 'human', system: 'Buyer', title: 'Learner fills in the SWDA form', lines: ['NRIC / FIN, date of birth, nationality, contact number, email'] },
      { id: 's-enrol', kind: 'process', system: 'TPGateway', title: 'Auto-enrol on TPGateway', lines: ['Enrolled on the class\'s course run at once', 'Enrolment reference saved on the learner'] },
      { id: 's-staff', kind: 'email', system: 'Email', title: 'Form data emailed to staff', lines: ['Template: Form Data to Staff, with the enrolment result'] },
    ],
  },
  company: {
    label: 'Company-sponsored', hint: 'The employer pays',
    nodes: [
      { id: 'c-mail', kind: 'email', system: 'Email', title: 'Company SWDA form emailed to the client', lines: ['Template: Company SWDA Form', 'It asks for the UEN and the supporting documents', 'The online form replaces the Excel sheet'] },
      { id: 'c-form', kind: 'human', system: 'Company', title: 'Company fills in the form', lines: [
        'Company name, UEN and contact person',
        'As many learners as it is sending: name, NRIC / FIN, date of birth, email, mobile, qualification',
        'One supporting documents section for all the learners: evidence of employment (CPF statement, payslip or employment letter)',
        'Declaration, then Submit',
      ] },
      { id: 'c-drive', kind: 'process', system: 'Google Drive', title: 'Documents saved to Google Drive', lines: ['Tertiary WSQ Projects / WSQ Supporting Document /', '<date> - <company name>'] },
      { id: 'c-staff', kind: 'email', system: 'Email', title: 'Completed form emailed to Finance and Operations', lines: [
        'Template: Form Data to Staff, with the documents attached',
        'To and Cc of the template, plus the Finance team and the Operations team (Company Setting → Teams)',
        'Carries a link to the review page: the completed form and all the supporting documents, downloadable as one ZIP (TMS sign-in)',
      ] },
      { id: 'c-verify', kind: 'human', system: 'Staff', title: 'Finance and Operations review; the admin clicks Enrol all learners', lines: [
        'The Finance and Operations teams can always open the review page and download the form and documents',
        'An Admin or Training Provider clicks Enrol all learners on that page (or verifies each learner in Check Supporting Document)',
        'Nobody is enrolled before this step',
      ] },
      { id: 'c-enrol', kind: 'process', system: 'TPGateway', title: 'Auto-enrol on TPGateway', lines: ['Each verified learner is enrolled on the course run', 'Grant and invoice follow as for an uploaded company application'] },
    ],
  },
};

const TAIL: FlowNode[] = [
  { id: 'calendar', kind: 'process', system: 'Google Calendar', title: 'Admin Calendar updates Google Calendar', lines: [
    'The class shows on the Admin Calendar with its learners',
    'One way: the Admin Calendar writes the Google event and its guests; nothing is read back',
  ] },
  { id: 'done', kind: 'end', system: 'TMS', title: 'Order enrolled', lines: ['Shown as Enrolled in Training Provider → Order Enrolment Emails → Recent orders'] },
];

const SYSTEM_CHIP: Record<System, string> = {
  Storefront: 'bg-surface-elevated text-on-surface-secondary',
  TMS: 'bg-info-bg text-info',
  TPGateway: 'bg-warning-bg text-warning',
  'Admin Calendar': 'bg-success-bg text-success',
  'Google Calendar': 'bg-success-bg text-success',
  'Google Drive': 'bg-success-bg text-success',
  Email: 'bg-danger-bg text-danger',
  Staff: 'bg-surface-elevated text-on-surface-secondary',
  Buyer: 'bg-surface-elevated text-on-surface-secondary',
  Company: 'bg-surface-elevated text-on-surface-secondary',
};
const KIND_ICON: Partial<Record<Kind, string>> = { trigger: '⚡ ', email: '✉ ', human: '👤 ', end: '✓ ' };
const STEP_MS = 1700;

interface Lists { enabled: boolean; staffTo: string[]; staffCc: string[]; formCc: string[] }

/** The To/Cc lists saved in Training Provider → Order Enrolment Emails (staff roles only). */
function useLists(): Lists | null {
  const [value, setValue] = useState<Lists | null>(null);
  useEffect(() => {
    let live = true;
    const split = (v: unknown) => String(v || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    fetch('/api/training-provider/order-enrolment-settings').then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!live || !data?.templates) return;
      setValue({
        enabled: !!data.settings?.enabled,
        staffTo: split(data.templates.staff_form_data?.to), staffCc: split(data.templates.staff_form_data?.cc),
        formCc: split(data.templates.swda_form_request?.cc),
      });
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return value;
}

const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => {
  const reach = useConnectorReach('oe');
  return (
  <div ref={reach} className="z-[1] relative mx-auto flex h-8 w-0.5 justify-center" aria-hidden="true">
    <span className={`absolute inset-0 rounded ${lit ? 'oe-flow-dash' : 'oe-flow-line'}`} />
    {label && <span className="absolute left-2 top-1 text-[10px] font-bold uppercase text-success">{label}</span>}
    {lit && <span className="oe-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
  </div>
  );
};

const NodeBox: React.FC<{ node: FlowNode; state: 'idle' | 'done' | 'active'; dim?: boolean; onClick: () => void }> = ({ node, state, dim, onClick }) => {
  const lit = state !== 'idle';
  const active = state === 'active';
  return (
    <button type="button" onClick={onClick} aria-label={node.title} aria-current={active ? 'step' : undefined}
      className={`relative flex w-full items-center justify-center self-stretch focus:outline-none transition-opacity duration-500 ${dim ? 'opacity-40' : ''}`}>
      {node.kind === 'decision' && node.side && <span aria-hidden="true" className={`oe-flow-spine ${lit ? 'oe-flow-dash' : 'oe-flow-line'}`} />}
      {node.kind === 'decision' ? (
        <div className={`oe-flow-diamond ${active ? 'oe-flow-diamond-active' : ''} ${lit ? 'oe-flow-lit' : ''}`}>
          <span className="oe-flow-diamond-inner"><span className="oe-flow-diamond-text text-sm font-bold text-warning">{node.title}</span></span>
        </div>
      ) : (
        <div className={`w-full max-w-md border-2 px-4 py-3 text-left transition-all duration-500 ${
          node.kind === 'start' || node.kind === 'end' ? 'rounded-full' : node.kind === 'human' || node.kind === 'trigger' ? 'rounded-2xl border-dashed' : 'rounded-xl'
        } ${node.kind === 'end' ? 'bg-success-bg' : node.kind === 'email' ? 'bg-danger-bg' : 'bg-surface'} ${
          active ? 'oe-flow-active border-primary' : lit ? 'border-primary' : 'border-default'
        }`}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-on-surface">{KIND_ICON[node.kind] ?? ''}{node.title}</span>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${SYSTEM_CHIP[node.system]}`}>{node.system}</span>
          </div>
          {!!node.lines?.length && (
            <ul className="mt-1 space-y-0.5 text-xs leading-snug text-on-surface-secondary">
              {node.lines.map((l) => <li key={l}>• {l}</li>)}
            </ul>
          )}
        </div>
      )}
    </button>
  );
};

const Chips: React.FC<{ items: string[]; tone: string; empty: string }> = ({ items, tone, empty }) => (
  <div className="mt-1 flex flex-wrap gap-1.5">
    {items.length
      ? items.map((a) => <span key={a} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone}`}>{a}</span>)
      : <span className="text-xs text-muted">{empty}</span>}
  </div>
);

const OrderEnrolmentFlowChart: React.FC<{ lead?: React.ReactNode; trail?: React.ReactNode }> = ({ lead, trail }) => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  const lists = useLists();

  // Both sponsor paths run side by side (user request, 2026-12-16): one clock, where step
  // TRUNK.length + k lights the k-th box of BOTH lanes. The shorter lane waits on its last box
  // until the longer one is done, then the two meet again at the calendars.
  const laneSteps = Math.max(LANES.self.nodes.length, LANES.company.nodes.length);
  const total = TRUNK.length + laneSteps + TAIL.length;
  const positionOf = (id: string): { from: number; to: number } | null => {
    const trunk = TRUNK.findIndex((n) => n.id === id);
    if (trunk >= 0) return { from: trunk, to: trunk };
    for (const p of ['self', 'company'] as Path[]) {
      const at = LANES[p].nodes.findIndex((n) => n.id === id);
      if (at < 0) continue;
      const last = at === LANES[p].nodes.length - 1;
      return { from: TRUNK.length + at, to: last ? TRUNK.length + laneSteps - 1 : TRUNK.length + at };
    }
    const tail = TAIL.findIndex((n) => n.id === id);
    return tail >= 0 ? { from: TRUNK.length + laneSteps + tail, to: TRUNK.length + laneSteps + tail } : null;
  };

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (total + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, total]);

  const stateOf = (id: string): 'idle' | 'done' | 'active' => {
    const at = positionOf(id);
    if (!at) return 'idle';
    return active >= at.from && active <= at.to ? 'active' : active > at.to ? 'done' : 'idle';
  };
  const jump = (id: string) => {
    setActive(positionOf(id)?.from ?? 0);
    setPlaying(false);
  };
  const inLanes = active >= TRUNK.length && active < TRUNK.length + laneSteps;
  const grid = 'grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
        {trail && <div className="ml-auto flex flex-wrap items-center gap-2">{trail}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">The self-sponsored and company-sponsored paths play side by side. Click any box to stop there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Automatic step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Email</span>
          <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">👤 A person acts</span>
        </div>
      </div>

      <div className="card border-l-4 border-danger p-4">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <div className="min-w-0 flex-1 basis-64 text-sm">
            <p className="font-bold text-on-surface">✉ Emails in this flow</p>
            <p className="mt-0.5 text-on-surface-secondary">
              Four templates: the SWDA form request (to the learner), the company form request (to the client), the form data to staff
              with the supporting documents attached (a company form also goes to the Finance and Operations teams, with a link to review the form and download all its documents; the admin then enrols all the learners with one button), and the Needs Attention alert to staff when an order stops. Wording, To and Cc are edited in Training Provider → Order Enrolment Emails.
            </p>
            {lists && (
              <p className={`mt-1 text-xs font-semibold ${lists.enabled ? 'text-success' : 'text-warning'}`}>
                {lists.enabled ? '● The flow is ON' : '○ The flow is OFF: orders are not processed until it is switched on'}
              </p>
            )}
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Form data to staff: To</p>
            <Chips items={lists?.staffTo ?? []} tone="bg-danger-bg text-danger" empty={lists ? 'Not set yet' : 'Set in Order Enrolment Emails'} />
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Cc</p>
            <Chips items={lists?.staffCc ?? []} tone="bg-info-bg text-info" empty={lists ? 'None' : 'Set in Order Enrolment Emails'} />
          </div>
        </div>
      </div>

      <div className="card overflow-x-auto p-4 md:p-6">
        {/* Trunk: order → class → who pays */}
        {TRUNK.map((node, i) => {
          const state = stateOf(node.id);
          return (
            <React.Fragment key={node.id}>
              {i > 0 && <div className={grid}><Connector lit={state !== 'idle'} label={TRUNK[i - 1].down} /></div>}
              <div className={grid}>
                <NodeBox node={node} state={state} onClick={() => jump(node.id)} />
                {node.side ? (
                  <div className={`relative hidden items-center md:flex ${state === 'active' ? 'oe-flow-branch-live' : ''}`} aria-hidden="true">
                    <span className="absolute -top-4 left-0 text-[10px] font-bold uppercase leading-none text-danger">{node.side.label}</span>
                    <span className="oe-flow-line-strong h-0.5 flex-1" />
                    <span className="text-xs font-bold text-on-surface-secondary">▶</span>
                  </div>
                ) : <span className="hidden md:block" />}
                {node.side ? (
                  <div className={`rounded-xl border border-default bg-surface-elevated px-3 py-2 transition-all duration-500 ${state === 'active' ? 'oe-flow-side-live' : ''}`}>
                    <p className="text-xs font-bold text-on-surface">{node.side.label} → {node.side.title}</p>
                    <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.side.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                    {node.side.rejoin && <p className="mt-1 text-[11px] font-semibold text-success">↩ Then the flow carries on</p>}
                  </div>
                ) : <span className="hidden md:block" />}
              </div>
            </React.Fragment>
          );
        })}

        {/* The split */}
        <div className="oe-flow-split mx-auto mt-2 hidden h-6 md:block" aria-hidden="true" />
        <div className="mt-2 grid gap-6 md:mt-0 md:grid-cols-2">
          {(['self', 'company'] as Path[]).map((p) => {
            const lane = LANES[p];
            return (
              <div key={p} className={`rounded-2xl border-2 p-3 transition-colors duration-500 ${inLanes ? 'border-primary' : 'border-default'}`}>
                <div className="mb-1 flex w-full items-center justify-between gap-2 text-left">
                  <span className={`text-sm font-bold ${inLanes ? 'text-primary' : 'text-on-surface'}`}>{lane.label}</span>
                  <span className="text-[11px] text-muted">{lane.hint}</span>
                </div>
                {lane.nodes.map((node, i) => {
                  const state = stateOf(node.id);
                  return (
                    <React.Fragment key={node.id}>
                      <Connector lit={state !== 'idle'} />
                      <NodeBox node={node} state={state} onClick={() => jump(node.id)} />
                      {i === lane.nodes.length - 1 && <Connector lit={stateOf(TAIL[0].id) !== 'idle'} />}
                    </React.Fragment>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="oe-flow-merge mx-auto hidden h-6 md:block" aria-hidden="true" />

        {/* Tail: calendars → done */}
        {TAIL.map((node, i) => (
          <React.Fragment key={node.id}>
            {i > 0 && <Connector lit={stateOf(node.id) !== 'idle'} />}
            <div className="mx-auto max-w-md"><NodeBox node={node} state={stateOf(node.id)} onClick={() => jump(node.id)} /></div>
          </React.Fragment>
        ))}
      </div>

      <div className="card border-l-4 border-warning p-4 text-sm">
        <p className="font-bold text-on-surface">When an order stops</p>
        <p className="mt-0.5 text-on-surface-secondary">
          An order that cannot go on is marked <span className="font-semibold text-warning">Needs attention</span> with the reason, in Training Provider → Order Enrolment Emails → Recent orders
          (no class dates on the order, the course run could not be created, no email address, the form email failed, TPGateway refused the enrolment).
          Staff are emailed the stopped orders after every run of the flow (template Needs Attention Alert; each order at most once a day until it is fixed).
          Fix the cause and press Retry; a company-sponsored learner the SWDA form names is enrolled from E-Attendance → Enrolment Requests after the documents are checked.
        </p>
      </div>

      <style jsx global>{`
        .oe-flow-line { background: rgb(var(--c-border-strong)); }
        /* Runs the full height of a decision row, behind the diamond: no gap when the side card is taller. */
        .oe-flow-spine { position: absolute; top: -1px; bottom: -1px; left: 50%; width: 2px; margin-left: -1px; border-radius: 2px; }
        .oe-flow-diamond { position: relative; }
        .oe-flow-line-strong { background: rgb(var(--c-border-strong)); }
        .oe-flow-split, .oe-flow-merge { width: 50%; border: 2px solid rgb(var(--c-border-strong)); }
        .oe-flow-split { border-bottom: 0; border-radius: 0.75rem 0.75rem 0 0; }
        .oe-flow-merge { border-top: 0; border-radius: 0 0 0.75rem 0.75rem; }
        .oe-flow-diamond {
          width: 15rem; height: 7.5rem; padding: 3px 6px; display: flex;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
          background: rgb(var(--c-border-strong)); transition: transform 0.4s, background 0.4s;
        }
        .oe-flow-diamond.oe-flow-lit { background: rgb(var(--c-warning)); }
        .oe-flow-diamond-inner {
          flex: 1; display: flex; align-items: center; justify-content: center;
          clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning-bg));
        }
        .oe-flow-diamond-text { max-width: 9rem; text-align: center; line-height: 1.15; }
        .oe-flow-diamond-active { transform: scale(1.08); animation: oeFlowBlink 1.2s ease-in-out infinite; }
        @keyframes oeFlowBlink { 50% { background: rgb(var(--c-primary)); } }
        .oe-flow-active { animation: oeFlowPulse 1.2s ease-in-out infinite; }
        .oe-flow-side-live { animation: oeFlowPulse 1.2s ease-in-out infinite; }
        .oe-flow-dash {
          background-image: repeating-linear-gradient(180deg, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: oeFlowDash 0.6s linear infinite;
        }
        .oe-flow-packet { top: 0; animation: oeFlowPacket 1.7s ease-in-out infinite; /* = STEP_MS, written out: an interpolated value loses the duration in the dev build */ box-shadow: 0 0 0.5rem rgb(var(--c-primary)); }
        @keyframes oeFlowPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-primary) / 0.45); }
          50% { box-shadow: 0 0 0 0.45rem rgb(var(--c-primary) / 0); }
        }
        @keyframes oeFlowDash { to { background-position: 0 20px; } }
        /* The dot travels the whole line: the connector plus the spine of a decision row on either side (useConnectorReach). */
        @keyframes oeFlowPacket { 0% { top: calc(0px - var(--flow-before, 0px)); opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% + var(--flow-after, 0px) - 0.6rem); opacity: 0.2; } }
        @media (prefers-reduced-motion: reduce) {
          .oe-flow-active, .oe-flow-diamond-active, .oe-flow-dash, .oe-flow-packet, .oe-flow-side-live { animation: none; }
        }
      `}</style>
    </div>
  );
};

export default OrderEnrolmentFlowChart;
