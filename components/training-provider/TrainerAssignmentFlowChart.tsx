import React, { useEffect, useMemo, useState } from 'react';
import { Connector, NodeBox, OeFlowStyles, STEP_MS, type FlowNode } from './OrderEnrolmentFlowChart';

/**
 * Trainer Assignment Subflow (Agentic Workflows → Training; user request, 2026-12-17):
 *
 *   "when a new class is created, it will auto trigger the Trainer Assignment Subflow to invite the
 *    approved trainer, if the trainer reject, it will auto trigger to the next trainer, if the trainer
 *    did not respond, then send a reminder on Thursday, and invite the next approved trainer on Monday"
 *   "apply to new class and existing classes with no confirmed trainer"
 *   "The class is only confirmed if at least one enrolled learner and one confirmed trainer"
 *
 * Drawn from the code, in the same animated format as Website Course Registration (shared NodeBox,
 * Connector and styles): lib/trainers/trainerInvitationTrigger.ts (new class), the daily sweep
 * pages/api/external/auto-send-trainer-invitations.ts, lib/trainerInvitationSender.ts (next approved
 * trainer, exhausted alert), pages/api/external/auto-remind-trainer-invitations.ts (Thursday),
 * pages/api/public/trainer-invitation/respond.ts (accept / decline), the timing rule in
 * lib/trainers/trainerInvitationTriggerRule.ts and database/migrations/confirmed_class_needs_trainer.sql.
 * Change the chart with the code.
 */

/** A branch that leads back to an earlier box instead of carrying on down. */
type TaNode = FlowNode & { loop?: string; escalation?: { no: string; title: string; action: string; mail: string } };

const NODES: TaNode[] = [
  { id: 'start', kind: 'trigger', system: 'Scheduler', title: 'A class needs a trainer', lines: [
    'New class: the moment it gets its first learner (Direct Application or website order), it is invited at once',
    'Existing classes with no confirmed trainer: the daily 10 AM sweep (Auto Send Trainer Invitations), classes starting within the job\'s days ahead (default 30)',
    'Staff can also press Send Invitation on Upcoming Classes',
  ] },
  { id: 'ready', kind: 'decision', system: 'TMS', title: 'Ready to invite?', down: 'Yes', side: { label: 'No', title: 'Waits: no invitation yet', lines: [
    'No SSG course run ID: the class must be on TPGateway first',
    'No learner yet: no learners, no trainer',
    'Cancelled, ended, invitations paused, or a trainer already assigned',
    'An invitation is still out: one trainer at a time',
  ] } },
  { id: 'pick', kind: 'process', system: 'TMS', title: 'Pick the next approved trainer', lines: [
    'The course\'s approved trainers, in its preference order (course record)',
    'Skips a trainer already invited for this class, who declined, or who teaches another class at the same time',
  ] },
  { id: 'left', kind: 'decision', system: 'TMS', title: 'Anyone left to invite?', down: 'Yes',
    side: { label: 'No', title: '', lines: [] },
    escalation: {
      no: 'E1', title: 'Every approved trainer was invited and none took the class (declined, or no answer)',
      action: 'Add or reorder approved trainers on the course, assign a trainer by hand, or reschedule or cancel the class',
      mail: 'To the Training team (Company Setting → Teams) and the saved exhausted-alert recipients, Cc the Operations team; once per class. The Mon–Fri 9:30 AM trainer reminder also lists the class until it has a trainer',
    } },
  { id: 'invite', kind: 'email', system: 'Email', title: 'Invitation emailed to the trainer', lines: [
    'Template: Trainer Invitation Email, with Accept and Decline buttons; Cc the template\'s CC',
    'A WhatsApp message to the trainer as well',
    'Recorded as a pending invitation for the class',
  ] },
  { id: 'answered', kind: 'decision', system: 'Trainer', title: 'Answered?', down: 'Yes', loop: 'pick', side: { label: 'No', title: 'Thursday reminder, Monday next trainer', lines: [
    'Thursday 10 AM: a reminder to the same trainer (email and WhatsApp), with the same Accept and Decline links; one sent that day waits for next Thursday',
    'Monday 10 AM, still no answer: the invitation expires and its links stop working',
    'The next approved trainer is invited the same Monday',
  ] } },
  { id: 'accepted', kind: 'decision', system: 'Trainer', title: 'Accepted?', down: 'Yes', loop: 'pick', side: { label: 'No', title: 'Declined: the next trainer at once', lines: [
    'Template: Trainer Decline Email to the trainer',
    'The next approved trainer is invited at once, not waiting for Monday',
    'A trainer already on another class at that time is declined for them ("Class at the Same Time")',
  ] } },
  { id: 'assign', kind: 'process', system: 'TMS', title: 'Trainer assigned to the class', lines: [
    'Template: Trainer Accept Email to the trainer',
    'The trainer is on the class on the TMS',
    'Pushed to TPGateway as the class\'s trainer (added to the TP Profile when missing)',
  ] },
  { id: 'confirm', kind: 'process', system: 'TMS', title: 'Class Confirmed', lines: [
    'Confirmed only with at least one enrolled learner and one confirmed trainer; the database holds the rule for every screen and job',
    'Without either, the class stays Pending; when its last trainer or learner leaves, it goes back to Pending',
  ] },
  { id: 'setup', kind: 'process', system: 'Google Calendar', title: 'Trainer set up on the class', lines: [
    'The trainer\'s TMS account on the class: My Classes and the Trainer Calendar',
    'A Google Calendar invitation to every class day, and co-host of the class\'s Google Meet',
  ] },
  { id: 'done', kind: 'end', system: 'TMS', title: 'Trainer confirmed', lines: [
    '7 days before: Trainer Class Confirmation email; 3 days before: Trainer Welcome to TIA TMS',
  ] },
];

const TITLE_OF: Record<string, string> = Object.fromEntries(NODES.map((n) => [n.id, n.title]));
const ESCALATIONS = NODES.filter((n) => n.escalation).map((n) => ({ decision: n.title, ...n.escalation! }));

const TrainerAssignmentFlowChart: React.FC<{ lead?: React.ReactNode; trail?: React.ReactNode }> = ({ lead, trail }) => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  const total = NODES.length;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (total + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, total]);

  const stateOf = (i: number): 'idle' | 'done' | 'active' => (active === i ? 'active' : active > i ? 'done' : 'idle');
  const jump = (i: number) => { setActive(i); setPlaying(false); };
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
        <span className="text-xs text-muted">For new classes and existing classes with no confirmed trainer. Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Automatic step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Email</span>
          <span className="rounded-full bg-danger px-2 py-0.5 text-on-primary">E Escalation checkpoint</span>
          <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">↩ Back to an earlier step</span>
        </div>
      </div>

      <div className="card relative overflow-x-auto p-4 md:p-6">
        <div className="mb-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
          <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Trainer assignment subflow</p>
          <span />
          <p className="hidden text-xs font-bold uppercase tracking-wider text-on-surface-secondary md:block">When the answer is No</p>
        </div>

        {NODES.map((node, i) => {
          const state = stateOf(i);
          const live = state === 'active';
          const hasSide = !!node.side && node.side.lines.length > 0;
          return (
            <React.Fragment key={node.id}>
              {i > 0 && <div className={grid}><Connector lit={state !== 'idle'} label={NODES[i - 1].down} /></div>}
              <div className={grid}>
                <NodeBox node={node} state={state} onClick={() => jump(i)} />
                {node.side ? (
                  <div className="relative hidden items-center md:flex" aria-hidden="true">
                    <span className={`h-0.5 flex-1 ${live ? 'oe-flow-branch-dash' : node.escalation ? 'bg-danger' : 'oe-flow-line-strong'}`} />
                    <span className={`text-xs font-bold ${live ? 'text-primary' : node.escalation ? 'text-danger' : 'text-on-surface-secondary'}`}>▶</span>
                  </div>
                ) : <span className="hidden md:block" />}
                {node.escalation ? (
                  <div className={`rounded-xl border-l-4 border-danger bg-danger-bg px-3 py-2 transition-all duration-500 ${live ? 'oe-flow-side-live' : ''}`}>
                    <p className="text-xs font-bold text-danger">
                      <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{node.escalation.no}</span>
                      No → ✉ {node.escalation.title}
                    </p>
                    <p className="mt-0.5 text-xs text-on-surface-secondary">{node.escalation.action}</p>
                    <p className="mt-0.5 text-[11px] font-semibold text-danger">✉ {node.escalation.mail}</p>
                  </div>
                ) : hasSide ? (
                  <div className={`rounded-xl border border-default bg-surface-elevated px-3 py-2 transition-all duration-500 ${live ? 'oe-flow-side-live' : ''}`}>
                    <p className="text-xs font-bold text-on-surface">{node.side!.label} → {node.side!.title}</p>
                    <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.side!.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                    {node.loop && (
                      <button type="button" onClick={() => jump(NODES.findIndex((n) => n.id === node.loop))}
                        className="mt-1 text-[11px] font-semibold text-primary hover:underline">↩ Back to: {TITLE_OF[node.loop]}</button>
                    )}
                  </div>
                ) : <span className="hidden md:block" />}
              </div>
            </React.Fragment>
          );
        })}
      </div>

      <div className="card border-l-4 border-danger p-4 text-sm">
        <p className="font-bold text-on-surface">✉ Escalation checkpoints ({ESCALATIONS.length})</p>
        <p className="mt-0.5 text-on-surface-secondary">
          Recipients are data: the Training and Operations teams in Company Setting → Teams, and the exhausted-alert recipients saved with the Trainer Invitation Email template. A declined or unanswered invitation is not an escalation: the next approved trainer is invited automatically.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="table text-xs">
            <thead><tr><th>No.</th><th>Checkpoint</th><th>Alert sent when</th><th>What staff do</th><th>Who is emailed</th></tr></thead>
            <tbody>
              {ESCALATIONS.map((e) => (
                <tr key={e.no}>
                  <td className="font-bold text-danger">{e.no}</td><td className="font-semibold">{e.decision}</td>
                  <td>{e.title}</td><td>{e.action}</td><td>{e.mail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <OeFlowStyles />
    </div>
  );
};

export default TrainerAssignmentFlowChart;
