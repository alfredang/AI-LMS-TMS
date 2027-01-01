import React, { useEffect, useMemo, useState } from 'react';
import { Connector, NodeBox, OeFlowStyles, STEP_MS, type FlowNode } from './OrderEnrolmentFlowChart';

/**
 * Trainer Assignment Agentic Flow and its Trainer Assignment Subflow (Agentic Workflows → Training;
 * user rules, 2026-12-17):
 *
 *   "There are two ways to trigger the trainer invitation. Event trigger: once a new class is
 *    created, or a new learner is added to an existing class with no confirmed trainer. Another way
 *    is to schedule trigger, every Monday, check the next 3 weeks upcoming classes, if the class has
 *    no confirmed trainer, trigger the Trainer Assignment subflow."
 *   "when a new class is created, it will auto trigger the Trainer Assignment Subflow to invite the
 *    approved trainer, if the trainer reject, it will auto trigger to the next trainer"
 *   "if the default trainer did not accept within a week, then send the invitation to the next trainer"
 *   "after the invite sent to a new trainer, the invitation link will expire in 7 days, send a reminder
 *    to the trainer 3 days later if the trainer did not respond. Invite and Remind via email and whatsapp"
 *   "Treat the default trainer as the star of the star, the system still needs to send the invitation
 *    to the default trainer to accept or decline. Order: Default Trainer, Starred Trainers (1 to 3),
 *    Ranked Trainers based on the score"
 *   "The class is only confirmed if at least one enrolled learner and one confirmed trainer"
 *
 * Invited in stages (user rule, 2026-12-25): "Send to Default Trainer ... if the default trainer
 * reject, or did not respond in a week, the link expired ... then send to ALL the star trainers for
 * the course SAME time ... any star trainer accept, then the links become expired for all the rest
 * ... if no star trainers accept in 7 days, then blast to all the unstar trainers AT the SAME time
 * ... finally ... Default Last Trainer ... if the Default Last Trainer did not accept in 7 days,
 * then alert ... to source for trainers for the course."
 *
 * The event is the preferred trigger (user rule, 2026-12-29): a class is invited at once however far
 * ahead it is; the Monday check covers only the classes of the next 14 days still without a confirmed
 * trainer; the order is default, starred, unstarred, default last, and reserved trainers are sent by hand.
 *
 * The groups are set per course, and the default last trainer is reminded every 3 days until they
 * decline or the day before the class starts (user rules, 2027-01-01).
 *
 * variant 'main' (workflow trainer-invitation) draws the two triggers, the subflow card and what
 * follows an accepted invitation; variant 'subflow' (workflow trainer-assignment-subflow) draws the
 * invitation steps; variant 'ranking' (workflow trainer-ranking-subflow) draws how the approved
 * trainers are ordered (lib/trainers/approvedTrainerRankRule.ts). Drawn from the code, in the same animated format as Website Course Registration
 * (shared NodeBox, Connector and styles): the event trigger lib/trainers/trainerInvitationTrigger.ts,
 * the Monday sweep pages/api/external/auto-send-trainer-invitations.ts, lib/trainerInvitationSender.ts
 * (the next stage, exhausted alert; stages in lib/trainers/invitationStageRule.ts), pages/api/external/auto-remind-trainer-invitations.ts
 * (3 days after the invitation, daily 10 AM), lib/trainers/expireTrainerInvitations.ts (no answer in a week, daily 9:30 AM),
 * pages/api/public/trainer-invitation/respond.ts (accept / decline, closing the other links), the timing rule in
 * lib/trainers/trainerInvitationTriggerRule.ts, database/migrations/confirmed_class_needs_trainer.sql and
 * database/migrations/default_trainer_is_invited.sql.
 * Change the chart with the code.
 */

/** A branch that leads back to an earlier box instead of carrying on down. */
type TaNode = FlowNode & { loop?: string; opens?: { id: string; title: string }; escalation?: { no: string; title: string; action: string; mail: string } };

export const TRAINER_FLOW_WORKFLOW = { id: 'trainer-invitation', title: 'Trainer Assignment Agentic Flow' };
export const TRAINER_SUBFLOW_WORKFLOW = { id: 'trainer-assignment-subflow', title: 'Trainer Assignment Subflow' };
export const TRAINER_RANKING_WORKFLOW = { id: 'trainer-ranking-subflow', title: 'Trainer Ranking Subflow' };

/** The two ways in. Both run only while Scheduler → Auto Send Trainer Invitations is on. */
const TRIGGERS: Array<TaNode & { badge: string }> = [
  { id: 'event', kind: 'trigger', system: 'TMS', badge: 'Event trigger', title: 'A learner joins a class with no confirmed trainer', lines: [
    'A new class is created (Direct Application, website order, a class imported from TPGateway): the trainer invitation goes out with its first learner, as a class with no learner gets no trainer; the first invitation goes to the course\'s default trainer',
    'A learner is added to an existing class on the Admin Calendar that has no confirmed trainer: SWDA form, company application, Assign Student, bulk enrolment, SSG enrolment, a learner moved in',
    'Invited at once, however far ahead the class is, while Auto Send Trainer Invitations is switched on: no waiting for Monday',
    'Nothing is missed: every 5 minutes the TMS looks for a class with a new confirmed learner, no trainer and no invitation yet (a class imported after its learner enrolled, an enrolment from another system) and invites for it',
    'No confirmed trainer means no trainer on the TMS and none on TPGateway (the database\'s course_run_has_trainer, as on the Admin Calendar)',
  ] },
  { id: 'schedule', kind: 'trigger', system: 'Scheduler', badge: 'Schedule trigger', title: 'Every Monday, 10 AM', lines: [
    'First, an invitation unanswered for a week expires, the default last trainer\'s on the day before the class (the daily 9:30 AM job does this every day too)',
    'A safety net: then checks only the classes starting in the next 14 days (the job\'s Days ahead) that still have no confirmed trainer',
    'Every class with no confirmed trainer runs the subflow',
  ] },
];

const SUBFLOW: TaNode[] = [
  { id: 'ready', kind: 'decision', system: 'TMS', title: 'Ready to invite?', down: 'Yes', side: { label: 'No', title: 'Waits: no invitation yet', lines: [
    'No SSG course run ID: the class must be on TPGateway first',
    'No learner yet: no learners, no trainer',
    'Cancelled, ended, invitations paused, or a trainer already assigned',
    'An invitation of the current stage is still out: the next stage waits for it',
    'A default trainer the old trigger put on a class without asking (before 17 Dec 2026) is taken off and invited instead (Release Default Trainers), so the class is ready to invite',
  ] } },
  { id: 'pick', kind: 'process', system: 'TMS', title: 'Pick the next stage', opens: TRAINER_RANKING_WORKFLOW, lines: [
    'Four stages, one after the other; every trainer of a stage is invited at the same time:',
    '1. The course\'s default trainer, alone: always the first invitation for a new class (a course with no default trainer: the first of its ranked list)',
    '2. All the starred trainers at once (typically 3, at most 3)',
    '3. All the unstarred trainers at once (the backup trainers, typically 4 to 5, at most 5)',
    '4. The default last trainer, alone: the course\'s own (Last in the Approved Trainers table), else the one set for all courses',
    'Each course has its own groups (course editor → Approved Trainers)',
    'Reserved trainers are never emailed automatically: staff invite one by hand from Upcoming Classes as a last resort',
    'The default trainer too must accept the invitation: never put on a class without accepting, so the class has no trainer until someone accepts',
    'A trainer already invited for this class is not invited again, except a default trainer who is also the default last trainer: asked once more at the end',
    'A stage with nobody to invite is skipped',
  ] },
  { id: 'left', kind: 'decision', system: 'TMS', title: 'Anyone left to invite?', down: 'Yes',
    side: { label: 'No', title: '', lines: [] },
    escalation: {
      no: 'E1', title: 'Nobody left to invite: every stage is over, the default last trainer included, and none took the class (declined, or no answer by the day before the class), none could be invited (no Trainer account, a schedule conflict on the class days), or the course has no approved trainer',
      action: 'Invite a reserved trainer by hand, or source a trainer for the course: add them to its approved trainers, assign a trainer by hand, or reschedule or cancel the class',
      mail: 'To the Training team (Company Setting → Teams) and the saved exhausted-alert recipients, Cc the Operations team; once per round (again only after a new invitation goes out or the invitations are reset). It lists each approved trainer and what happened. The Mon–Fri 9:30 AM trainer reminder also lists the class until it has a trainer',
    } },
  { id: 'free', kind: 'decision', system: 'TMS', title: 'Trainer free on the class days?', down: 'Yes', loop: 'pick', side: { label: 'No', title: 'Schedule conflict: not invited, the others of the stage are', lines: [
    'A trainer who already teaches another class at the same time is left out; when nobody of the stage is free, the next stage goes at once',
    'Their whole schedule is checked: funded (WSQ, CASL, IBF) classes on the TMS and non-WSQ classes on the storefront',
    'Every email and Trainer account of the same person is checked, so a class under their other email counts',
    'Same day, overlapping hours is a conflict; a day class and a night class on one day are not. A class with no hours counts as the whole day',
    'Checked again when the trainer accepts, in case they took another class after the invitation',
  ] } },
  { id: 'invite', kind: 'email', system: 'Email', title: 'Every trainer of the stage invited at the same time', lines: [
    'One email each, never shared: template Trainer Invitation Email, with Accept and Decline buttons; Cc the template\'s CC',
    'A WhatsApp message to the trainer as well',
    'Both say when the invitation expires: 7 days after it was sent; for the default last trainer, the day before the class starts',
    'When several are invited it says so: the first to accept takes the class',
    'Each recorded as a pending invitation for the class, with its stage',
  ] },
  { id: 'answered', kind: 'decision', system: 'Trainer', title: 'Answered in time?', down: 'Yes', loop: 'pick', side: { label: 'No', title: 'Reminder after 3 days, next stage after 7', lines: [
    'No answer 3 days after it was sent: one reminder to each trainer by email and WhatsApp, with the same Accept and Decline links (job Remind Pending Trainer Invitations, daily 10 AM)',
    'The default last trainer: reminded every 3 days until they accept or decline, or until the day before the class starts',
    'No answer 7 days after it was sent (default, starred and unstarred trainers): the invitation expires at 9:30 AM and its links stop working',
    'The next stage is invited at once (job Expire Unanswered Trainer Invitations, daily 9:30 AM)',
    'The default last trainer\'s invitation expires on the day before the class: nobody is left and staff are alerted (E1)',
  ] } },
  { id: 'accepted', kind: 'decision', system: 'Trainer', title: 'Accepted?', down: 'Yes', loop: 'pick', side: { label: 'No', title: 'Declined: the next stage once everyone has declined', lines: [
    'The email\'s button opens a page with one Confirm button: only that press is an answer, so a mail scanner that opens the links cannot accept or decline',
    'Declined: the Trainer Decline Email template goes to the trainer, Cc the template\'s CC',
    'A trainer who accepts but by then teaches another class at that time (on the TMS or a non-WSQ class) is declined for them ("Class at the Same Time"): no email, the page tells them why',
    'While another trainer of the stage has not answered, the class waits for them; when all have declined, the next stage is invited at once, not waiting for the 7 days or for Monday, while Auto Send Trainer Invitations is switched on (the same checks as Ready to invite?)',
  ] } },
  { id: 'assign', kind: 'process', system: 'TMS', title: 'First to accept takes the class', lines: [
    'The invitations of all the other trainers are closed at once: their links say the class is taken',
    'Only a trainer who accepted is put on the class, the default trainer included',
    'Template: Trainer Accept Email to the trainer, Cc the template\'s CC',
    'The trainer is on the class on the TMS and on the Admin Calendar',
    'Pushed to TPGateway as the class\'s trainer (added to the TP Profile when missing)',
  ] },
];

const TAIL: TaNode[] = [
  { id: 'confirm', kind: 'process', system: 'TMS', title: 'Class Confirmed', lines: [
    'Confirmed only with at least one enrolled learner and one confirmed trainer; the database holds the rule for every screen and job',
    'Without either, the class stays Pending; when its last trainer or learner leaves, it goes back to Pending',
  ] },
  { id: 'setup', kind: 'process', system: 'Google Calendar', title: 'Trainer set up on the class', lines: [
    'The trainer\'s TMS account on the class: My Classes and the Trainer Calendar',
    'When the assigned trainer changes, TMS updates the Google guest list without sending Google email. Trainer setup checks attendance on the guest list and the Meet co-host role',
    'A trainer who is replaced or taken off the class stops being co-host of its Google Meet, once the new trainer is added',
    'A trainer taken off a class that then has no trainer and no open invitation: 15 minutes later the class goes back to Ready to invite? and the next trainer is invited, not waiting for Monday',
  ] },
  { id: 'late', kind: 'decision', system: 'TMS', title: 'Joined within 3 days of the class?', down: 'Yes', side: { label: 'No', title: 'The daily jobs send the emails', lines: [
    '7 days before: Trainer Class Confirmation (10 AM); 3 days before: Trainer Welcome to TIA TMS (7 AM and 10 AM)',
    'Learners get the Welcome to TIA TMS 3 days before (7 AM and 10 AM), trainer or not',
  ] } },
  { id: 'catchup', kind: 'email', system: 'Email', title: 'Late catch-up: both emails at once', lines: [
    'Sent when the trainer is first set up on the class by Set Up Trainers on Confirmed Classes (setup_class_trainers, a tenant opt-in switch), right after the accept or at its hourly run',
    'Funded (TGS) Confirmed classes only, and only while the Welcome to TIA TMS jobs are switched on',
    'Up to 9 AM on the first class day; after that the class is under way and nothing is sent',
    'Trainer Class Confirmation, then Trainer Welcome to TIA TMS, to the new trainer, Cc the template\'s CC and the Operations team',
    'A learner who has missed the Class Confirmation or the Welcome gets it too; nobody gets an email twice',
  ] },
  { id: 'done', kind: 'end', system: 'TMS', title: 'Trainer confirmed', lines: [
    'The class, its trainer and its learners are ready for the first session',
  ] },
];

/** Trainer Ranking Subflow: the order the approved trainers are invited in (lib/trainers/approvedTrainerRankRule.ts). */
const RANKING: TaNode[] = [
  { id: 'list', kind: 'process', system: 'TMS', title: 'The course\'s approved trainers', lines: [
    'The Approved Trainers of the course (course editor → Approved Trainers)',
    'Ranked again every time a trainer is to be invited, so a new class or a new score counts at once',
  ] },
  { id: 'count', kind: 'process', system: 'TMS', title: 'Count the classes conducted', lines: [
    'This course\'s classes the trainer really taught: ended, not cancelled, with learners and attendance',
  ] },
  { id: 'score', kind: 'process', system: 'TMS', title: 'Average the scoring', lines: [
    'The mean of the 1 to 5 ratings learners gave in the Course Feedback of those classes',
    'A trainer with no rating yet has no score',
  ] },
  { id: 'auto', kind: 'process', system: 'TMS', title: 'Automatic rank', lines: [
    'Highest average score first; a trainer with no score comes after every scored one',
    'Equal scores: more classes conducted first, then the order the trainers were added',
  ] },
  { id: 'default', kind: 'decision', system: 'Staff', title: 'The course\'s default trainer?', down: 'Then', side: { label: 'Yes', title: 'The default trainer goes first', lines: [
    'One default trainer per course: the star of the stars, always rank 1',
    'Invited like every trainer: the default trainer too must accept, nobody is assigned without accepting',
    'Leads even when left off the approved list',
    'No answer within a week: the invitation expires and all the starred trainers are invited',
  ] } },
  { id: 'starred', kind: 'decision', system: 'Staff', title: 'Starred by the admin?', down: 'Then', side: { label: 'Yes', title: 'Starred trainers come next', lines: [
    'Up to 3 starred trainers (Group in the Approved Trainers table), after the default trainer',
    'The ones the admin stars come first; the best ranked fill the rest of the 3',
    'They are all invited at the same time, once the default trainer declined or did not answer in 7 days',
  ] } },
  { id: 'unstarred', kind: 'process', system: 'TMS', title: 'Unstarred trainers', lines: [
    'The backup trainers of the course: the ones staff put in this group, then the next in rank, up to 5',
    'They are all invited at the same time, once every starred trainer declined or did not answer in 7 days',
  ] },
  { id: 'last', kind: 'decision', system: 'Staff', title: 'The default last trainer?', down: 'Then', side: { label: 'Yes', title: 'The default last trainer is invited last', lines: [
    'Always the last one invited whatever their star or score: the course\'s own (Last in the Approved Trainers table), else the one set for all courses (Templates → Trainer Invitation Email)',
    'Closes the list even when left off the approved list',
    'Invited only after the default, starred and unstarred trainers, and accepts or declines like every trainer',
    'Reminded every 3 days until they accept or decline, or until the day before the class starts; then staff are alerted to source a trainer',
    'A course can also have no default last trainer',
    'A trainer who is also the course\'s default trainer stays first, and is asked once more at the end',
  ] } },
  { id: 'reserved', kind: 'process', system: 'Staff', title: 'Reserved trainers', lines: [
    'The ones staff put in this group, and everyone ranked after the unstarred trainers',
    'They stay on the approved list and are never emailed automatically; staff invite one by hand as a last resort, or move them to another group',
  ] },
  { id: 'order', kind: 'process', system: 'TMS', title: 'Ranked list', lines: [
    'The course editor lists the five groups of the course, and shows Group, Rank, Classes conducted and Average score for every trainer',
    'Invited by stage: the default trainer, the starred trainers, the unstarred trainers, then the default last trainer',
  ] },
];

const TITLE_OF: Record<string, string> = Object.fromEntries(SUBFLOW.map((n) => [n.id, n.title]));
const ESCALATIONS = SUBFLOW.filter((n) => n.escalation).map((n) => ({ decision: n.title, ...n.escalation! }));

const TrainerAssignmentFlowChart: React.FC<{
  lead?: React.ReactNode;
  trail?: React.ReactNode;
  /** main = the two triggers → the subflow → Confirmed; subflow = the invitation steps. */
  variant?: 'main' | 'subflow' | 'ranking';
  /** Opens another workflow (the subflow card, the pills); without it the boxes only stop the animation. */
  onOpenWorkflow?: (id: string) => void;
}> = ({ lead, trail, variant = 'main', onOpenWorkflow }) => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  // One step per box, in order. On the main flow the two triggers light one after the other.
  const seq: string[] = useMemo(() => (variant === 'main'
    ? ['event', 'schedule', 'sub', ...TAIL.map((n) => n.id)]
    : ['from', ...(variant === 'ranking' ? RANKING : SUBFLOW).map((n) => n.id), 'to']), [variant]);
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  useEffect(() => { setActive(0); }, [variant]);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (seq.length + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, seq.length]);

  const indexOf = (id: string) => seq.indexOf(id);
  const stateOf = (id: string): 'idle' | 'done' | 'active' => {
    const i = indexOf(id);
    return active === i ? 'active' : active > i ? 'done' : 'idle';
  };
  const jump = (id: string) => { setActive(Math.max(0, indexOf(id))); setPlaying(false); };
  const open = (id: string) => { setPlaying(false); onOpenWorkflow?.(id); };
  const grid = 'grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]';
  // On the main flow the merge lights once either trigger has fired.
  const mergeLit = variant === 'main' && active >= indexOf('schedule');

  /** One subflow step with its No branch, escalation or loop card on the right. */
  const row = (node: TaNode, i: number, nodes: TaNode[] = SUBFLOW) => {
    const state = stateOf(node.id);
    const live = state === 'active';
    const hasSide = !!node.side && node.side.lines.length > 0;
    return (
      <React.Fragment key={node.id}>
        {i > 0 && <div className={grid}><Connector lit={state !== 'idle'} label={nodes[i - 1].down} /></div>}
        <div className={grid}>
          <NodeBox node={node} state={state} onClick={() => jump(node.id)} />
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
                <button type="button" onClick={() => jump(node.loop!)}
                  className="mt-1 text-[11px] font-semibold text-primary hover:underline">↩ Back to: {TITLE_OF[node.loop]}</button>
              )}
            </div>
          ) : node.opens && onOpenWorkflow ? (
            <button type="button" onClick={() => open(node.opens!.id)}
              className="hidden justify-self-start rounded-xl border border-default bg-surface-elevated px-3 py-2 text-left text-xs font-semibold text-primary hover:bg-surface-hover md:block">
              ⧉ {node.opens.title}: how the order is set →
            </button>
          ) : <span className="hidden md:block" />}
        </div>
      </React.Fragment>
    );
  };

  /** A start or end pill of the subflow, linking back to the agentic flow. */
  const pill = (id: 'from' | 'to', title: string, line: string, back = TRAINER_FLOW_WORKFLOW) => {
    const state = stateOf(id);
    return (
      <div className={grid}>
        <button type="button" onClick={() => (onOpenWorkflow ? open(back.id) : jump(id))}
          className={`w-full max-w-md justify-self-center rounded-xl border-2 px-4 py-2 text-left break-words transition-all duration-500 ${
            id === 'to' ? 'bg-success-bg' : 'bg-surface'} ${state === 'active' ? 'oe-flow-active border-primary' : state === 'done' ? 'border-success' : 'border-default'}`}>
          <span className="block text-sm font-bold text-on-surface">{state === 'done' ? <span className="oe-flow-tick mr-1 text-success" aria-label="Done">✓</span> : id === 'from' ? '▶ ' : '✓ '}{title}</span>
          <span className="block text-xs text-on-surface-secondary">{line}</span>
          {onOpenWorkflow && <span className="mt-0.5 block text-[11px] font-semibold text-primary">Open {back.title} →</span>}
        </button>
        <span className="hidden md:block" /><span className="hidden md:block" />
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-outline" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
          {trail}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">
          {variant === 'main'
            ? 'Two triggers start the same subflow: click the subflow card to open it. Click any box to stop the animation there.'
            : variant === 'ranking'
              ? `Part of ${TRAINER_SUBFLOW_WORKFLOW.title}: the order the approved trainers are invited in. Click any box to stop the animation there.`
              : `Part of ${TRAINER_FLOW_WORKFLOW.title}, started by its event or schedule trigger. Click any box to stop the animation there.`}
        </span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">⚡ Trigger</span>
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Automatic step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Email</span>
          <span className="rounded-full bg-danger px-2 py-0.5 text-on-primary">E Escalation checkpoint</span>
          {variant === 'subflow' && <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">↩ Back to an earlier step</span>}
        </div>
      </div>

      <div className="card relative overflow-x-auto p-4 md:p-6">
        {variant === 'main' ? (
          <>
            <p className="mb-4 text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Two triggers, one subflow</p>
            <div className="grid gap-6 md:grid-cols-2">
              {TRIGGERS.map((t) => (
                <div key={t.id}>
                  <p className="mb-1 text-center text-[11px] font-bold uppercase tracking-wider text-info">⚡ {t.badge}</p>
                  <NodeBox node={t} state={stateOf(t.id)} onClick={() => jump(t.id)} />
                  <Connector lit={stateOf(t.id) !== 'idle'} />
                </div>
              ))}
            </div>
            {/* Both triggers join, then one line down into the subflow (the columns are split by gap-6, 1.5rem). */}
            <div className="relative hidden h-0.5 md:block" aria-hidden="true">
              <span className={`absolute inset-y-0 left-[calc(25%-0.375rem)] right-[calc(25%-0.375rem)] ${mergeLit ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
            </div>
            <Connector lit={stateOf('sub') !== 'idle'} />

            {(() => {
              const state = stateOf('sub');
              return (
                <button type="button" onClick={() => (onOpenWorkflow ? open(TRAINER_SUBFLOW_WORKFLOW.id) : jump('sub'))}
                  className={`mx-auto block w-full max-w-xl rounded-2xl border-2 p-4 text-left transition-all duration-500 ${
                    state === 'active' ? 'oe-flow-active border-primary' : state === 'done' ? 'border-success' : 'border-default'} bg-surface hover:bg-surface-hover`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-on-surface">{state === 'done' ? <span className="oe-flow-tick mr-1 text-success" aria-label="Done">✓</span> : '⧉ '}{TRAINER_SUBFLOW_WORKFLOW.title}</span>
                    <span className="shrink-0 rounded-full bg-info-bg px-2 py-0.5 text-[10px] font-semibold text-info">Four stages</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">Default trainer → starred trainers (max 3) → unstarred trainers (max 5) → default last trainer, until one accepts</p>
                  <ol className="mt-2 space-y-0.5 text-xs text-on-surface-secondary">
                    <li>1. Ready to invite? (course run ID, a learner, no trainer, no invitation out)</li>
                    <li>2. Invite every trainer of the next stage at the same time (email and WhatsApp)</li>
                    <li>3. Schedule conflict on the class days (TMS or non-WSQ class): not invited. Everyone of the stage declined: the next stage at once</li>
                    <li>4. No answer: a reminder after 3 days; after 7 days the links expire and the next stage is invited. Default last trainer: reminded every 3 days until the day before the class</li>
                    <li>5. First to accept: on the class, the Admin Calendar and TPGateway; the other links close</li>
                    <li>6. Joined within 3 days of the class: Trainer Class Confirmation and Welcome to TIA TMS to the trainer at once, until 9 AM on day one (nobody gets an email twice)</li>
                  </ol>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {ESCALATIONS.map((e) => (
                      <span key={e.no} className="rounded bg-danger-bg px-1.5 py-0.5 text-[11px] font-bold text-danger">{e.no} {e.decision}</span>
                    ))}
                  </div>
                  <span className="mt-2 block text-xs font-semibold text-primary">Open the subflow →</span>
                </button>
              );
            })()}

            <div className={grid}><Connector lit={stateOf(TAIL[0].id) !== 'idle'} label="Accepted" /></div>
            {TAIL.map((node, i) => row(node, i, TAIL))}
          </>
        ) : variant === 'ranking' ? (
          <>
            <div className="mb-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
              <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Trainer ranking subflow</p>
              <span />
              <p className="hidden text-xs font-bold uppercase tracking-wider text-on-surface-secondary md:block">The admin&apos;s overwrite</p>
            </div>
            {pill('from', `From ${TRAINER_SUBFLOW_WORKFLOW.title}`, 'Pick the next stage: who is invited first?', TRAINER_SUBFLOW_WORKFLOW)}
            <div className={grid}><Connector lit={stateOf(RANKING[0].id) !== 'idle'} /></div>
            {RANKING.map((node, i) => row(node, i, RANKING))}
            <div className={grid}><Connector lit={stateOf('to') !== 'idle'} /></div>
            {pill('to', `Back to ${TRAINER_SUBFLOW_WORKFLOW.title}`, 'The next stage of the ranked list is invited, all its trainers at the same time', TRAINER_SUBFLOW_WORKFLOW)}
          </>
        ) : (
          <>
            <div className="mb-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
              <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">Trainer assignment subflow</p>
              <span />
              <p className="hidden text-xs font-bold uppercase tracking-wider text-on-surface-secondary md:block">When the answer is No</p>
            </div>
            {pill('from', `From ${TRAINER_FLOW_WORKFLOW.title}`, 'Event trigger (a learner joins a class with no confirmed trainer) or schedule trigger (Monday, the next 14 days)')}
            <div className={grid}><Connector lit={stateOf(SUBFLOW[0].id) !== 'idle'} /></div>
            {SUBFLOW.map((node, i) => row(node, i))}
            <div className={grid}><Connector lit={stateOf('to') !== 'idle'} /></div>
            {pill('to', `Back to ${TRAINER_FLOW_WORKFLOW.title}`, 'Class Confirmed → trainer set up on the class → Trainer confirmed')}
          </>
        )}
      </div>

      <OeFlowStyles />
    </div>
  );
};

export default TrainerAssignmentFlowChart;
