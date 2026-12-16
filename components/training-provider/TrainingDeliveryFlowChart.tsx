import React, { useEffect, useMemo, useState } from 'react';

/**
 * SOP → Training → Lesson Delivery and Assessment: one animated flow chart, from the trainer's
 * class assignment to the assessment records (user request, 2026-12-16; it replaces the two
 * step lists "Lesson Delivery Workflow" and "Assessment Workflow"). Change it with the process.
 */
type Who = 'Trainer' | 'Learner' | 'Developer' | 'Admin' | 'TMS' | 'Google Drive';
interface FlowNode { id: string; kind: 'start' | 'step' | 'check' | 'store' | 'end'; who: Who; title: string; lines: string[] }
export interface FlowPhase { id: string; title: string; hint: string; nodes: FlowNode[] }

const PHASES: FlowPhase[] = [
  { id: 'delivery', title: 'Lesson delivery', hint: 'Class preparation to the last session', nodes: [
    { id: 'd-assign', kind: 'start', who: 'Trainer', title: 'Trainer receives the class', lines: [
      'After accepting the trainer invitation, or being assigned by hand, the class is under My Classes',
      'The class card shows the course title, dates, class type (Physical / Virtual / Hybrid) and the Google Meet link',
    ] },
    { id: 'd-courseware', kind: 'step', who: 'Trainer', title: 'Open the courseware and resources', lines: [
      'View Class opens the class page: Courseware Link, Lesson Plan, Learner Guide, Facilitator Guide, Trainer Slides and Assessment materials',
      'All resources are linked from Google Drive',
    ] },
    { id: 'd-guide', kind: 'check', who: 'Trainer', title: 'Review the Lesson Delivery Guide', lines: [
      'Learning objectives, teaching methodology, time per topic and facilitation tips',
    ] },
    { id: 'd-track', kind: 'step', who: 'Trainer', title: 'Track learning units and subtopics', lines: [
      'Completed subtopics are bookmarked in the learning unit tracker',
      'A multi-day course resumes from the right place',
    ] },
    { id: 'd-attendance', kind: 'step', who: 'Trainer', title: 'Take E-Attendance every session', lines: [
      'Date, time and learner presence are recorded',
      'The digital attendance record is linked to the SSG Digital Attendance ID',
    ] },
    { id: 'd-virtual', kind: 'check', who: 'Trainer', title: 'Virtual or Hybrid class: Google Meet', lines: [
      'The Google Meet link is on the class page; trainer and learners join from the portal',
    ] },
    { id: 'd-complete', kind: 'step', who: 'TMS', title: 'Class completion', lines: [
      'After the last session the class end date passes and the status moves to Completed',
      'Training hours are tracked in the Training Hours page',
    ] },
  ] },
  { id: 'assessment', title: 'Assessment', hint: 'Set-up, grading and records', nodes: [
    { id: 'a-setup', kind: 'step', who: 'Developer', title: 'Assessment set-up', lines: [
      'Each course has its assessments: title, category (Written / Practical / Portfolio), method, passing criteria and rubric',
    ] },
    { id: 'a-publish', kind: 'step', who: 'Admin', title: 'Publish the assessments for the class', lines: [
      'Admin or developer publishes them for the course run, which makes them visible to the assigned trainer',
    ] },
    { id: 'a-guide', kind: 'check', who: 'Trainer', title: 'Review the Assessment Guide', lines: [
      'Assessment criteria, marking rubrics, grading scales and submission requirements',
    ] },
    { id: 'a-conduct', kind: 'step', who: 'Learner', title: 'Conduct the assessment', lines: [
      'Written assessment: learners submit through the portal',
      'Practical assessment: the trainer evaluates in person and records the result',
    ] },
    { id: 'a-grade', kind: 'step', who: 'Trainer', title: 'Grade the submissions', lines: [
      'Assessment Grading lists every learner submission of the trainer\'s classes',
      'Each one is marked Competent (C), Not Yet Competent (NYC) or Absent',
    ] },
    { id: 'a-record', kind: 'store', who: 'TMS', title: 'Results recorded', lines: [
      'Grade, comments, graded date and grader are saved; trainer and admin both see them',
    ] },
    { id: 'a-drive', kind: 'store', who: 'Google Drive', title: 'Assessment records in Google Drive', lines: [
      'A Drive folder per course run, organised by trainer, holds the assessment documentation',
    ] },
    { id: 'a-past', kind: 'end', who: 'Trainer', title: 'Past assessments and summary reports', lines: [
      'The trainer reviews past results under Past Assessment',
      'Admin sees all results in the class detail view and generates assessment summary reports',
    ] },
  ] },
];

const WHO_CHIP: Record<Who, string> = {
  Trainer: 'bg-info-bg text-info', Learner: 'bg-warning-bg text-warning', Developer: 'bg-surface-elevated text-on-surface-secondary',
  Admin: 'bg-surface-elevated text-on-surface-secondary', TMS: 'bg-success-bg text-success', 'Google Drive': 'bg-success-bg text-success',
};
const KIND_ICON: Record<FlowNode['kind'], string> = { start: '▶', step: '', check: '📖', store: '💾', end: '✓' };
const STEP_MS = 1700;

const Connector: React.FC<{ lit: boolean }> = ({ lit }) => (
  <div className="relative mx-auto flex h-8 w-0.5 justify-center" aria-hidden="true">
    <span className={`absolute inset-0 rounded ${lit ? 'td-flow-dash' : 'td-flow-line'}`} />
    {lit && <span className="td-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
  </div>
);

/**
 * SOP → Admin → Class Processes: the scheduled emails of a Confirmed funded class (user request, 2026-12-16).
 * Rules: lib/email/fundedClassEmailRule.ts and lib/services/certificateDelivery.ts. Change it with the process.
 */
export const CLASS_PROCESS_PHASES: FlowPhase[] = [
  { id: 'confirm', title: '7 days before the class', hint: 'Daily job, 10 AM', nodes: [
    { id: 'c-ready', kind: 'start', who: 'TMS', title: 'Class is Confirmed', lines: [
      'A funded (TGS) class counts when its status is Confirmed, it has at least one learner and a trainer is assigned',
    ] },
    { id: 'c-learner', kind: 'step', who: 'Learner', title: 'Send the Class Confirmation', lines: [
      'One email per class, 7 days in advance: To the template\'s To address, Cc the template\'s Cc list, every learner in Bcc',
      'It carries the SkillsFuture Credit claim procedure; a learner who joins later gets it on the next daily run',
    ] },
    { id: 'c-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Class Confirmation', lines: [
      'One email per trainer assigned on the TMS, with the course and class details',
      'Before it goes out, the assigned trainer is pushed to TPGateway when TPGateway does not have them yet',
    ] },
  ] },
  { id: 'welcome', title: '3 days before the class', hint: 'Daily job, 10 AM', nodes: [
    { id: 'w-learner', kind: 'step', who: 'Learner', title: 'Send the Welcome to TMS email', lines: [
      'One email per class, 3 days in advance, learners in Bcc: how to sign in, courseware and attendance',
    ] },
    { id: 'w-trainer', kind: 'step', who: 'Trainer', title: 'Send the Trainer Welcome to TMS email', lines: [
      'One email per assigned trainer: take your own SWDA e-attendance as Trainer every session and use Trainer Check In on the attendance QR',
    ] },
    { id: 'w-class', kind: 'check', who: 'Trainer', title: 'Class runs', lines: [
      'E-attendance every session; the trainer grades each learner Competent or Not Yet Competent',
    ] },
  ] },
  { id: 'certificate', title: 'After the class', hint: 'Daily job, 6:30 PM', nodes: [
    { id: 'z-check', kind: 'check', who: 'TMS', title: 'Who gets a certificate?', lines: [
      'Only learners the trainer marked Competent who also met the attendance minimum',
      'Classes ended in the last 30 days are checked, so late grading is still covered',
    ] },
    { id: 'z-cert', kind: 'store', who: 'TMS', title: 'Create the Certificate of Achievement', lines: [
      'Printed with the learner\'s registered name (SSG enrolment name, else the TMS name)',
    ] },
    { id: 'z-mail', kind: 'end', who: 'Learner', title: 'Send the Congratulations and Certificate email', lines: [
      'At 6:30 PM, one email per learner with their own certificate: To the learner\'s registered email, Cc the template\'s Cc list',
    ] },
  ] },
];

const TrainingDeliveryFlowChart: React.FC<{ phases?: FlowPhase[]; lead?: React.ReactNode; trail?: React.ReactNode }> = ({ phases = PHASES, lead, trail }) => {
  const ALL = useMemo(() => phases.flatMap((p) => p.nodes), [phases]);
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (ALL.length + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, ALL.length]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
        {trail && <div className="ml-auto flex flex-wrap items-center gap-2">{trail}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">Click any box to stop the animation there.</span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">Trainer</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">Learner</span>
          <span className="rounded-full bg-success-bg px-2 py-0.5 text-success">TMS / Google Drive</span>
          <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">Admin / Developer</span>
        </div>
      </div>

      <div className="card overflow-x-auto p-4 md:p-6">
        {phases.map((phase, pi) => {
          const first = ALL.indexOf(phase.nodes[0]);
          const phaseOn = active >= first && active < first + phase.nodes.length;
          return (
            <React.Fragment key={phase.id}>
              {pi > 0 && <Connector lit={active >= first} />}
              <section className={`mx-auto max-w-2xl rounded-2xl border-2 p-3 transition-colors duration-500 ${phaseOn ? 'border-primary' : 'border-default'}`} aria-label={phase.title}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h5 className={`text-sm font-bold ${phaseOn ? 'text-primary' : 'text-on-surface'}`}>{pi + 1}. {phase.title}</h5>
                  <span className="text-[11px] text-muted">{phase.hint}</span>
                </div>
                {phase.nodes.map((node, i) => {
                  const at = first + i;
                  const state = at === active ? 'active' : at < active ? 'done' : 'idle';
                  return (
                    <React.Fragment key={node.id}>
                      {i > 0 && <Connector lit={state !== 'idle'} />}
                      <button type="button" onClick={() => { setActive(at); setPlaying(false); }} aria-label={node.title}
                        aria-current={state === 'active' ? 'step' : undefined} className="block w-full text-left focus:outline-none">
                        <div className={`border-2 bg-surface px-4 py-3 transition-all duration-500 ${node.kind === 'start' || node.kind === 'end' ? 'rounded-3xl' : 'rounded-xl'} ${
                          state === 'active' ? 'td-flow-live border-primary' : state === 'done' ? 'border-success' : 'border-default'}`}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-on-surface">
                              {state === 'done' ? <span className="mr-1 text-success">✓</span> : KIND_ICON[node.kind] && <span className="mr-1" aria-hidden="true">{KIND_ICON[node.kind]}</span>}
                              {node.title}
                            </p>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${WHO_CHIP[node.who]}`}>{node.who}</span>
                          </div>
                          <ul className="mt-1 space-y-0.5 text-xs text-on-surface-secondary">{node.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
                        </div>
                      </button>
                    </React.Fragment>
                  );
                })}
              </section>
            </React.Fragment>
          );
        })}
      </div>

      <style jsx global>{`
        .td-flow-line { background: rgb(var(--c-border-strong)); }
        .td-flow-dash {
          background: repeating-linear-gradient(to bottom, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
          background-size: 100% 20px; animation: tdFlowDash 0.6s linear infinite;
        }
        .td-flow-packet { top: 0; animation: tdFlowPacket 1.1s ease-in infinite; }
        .td-flow-live { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); animation: tdFlowPulse 1.6s ease-in-out infinite; }
        @keyframes tdFlowDash { to { background-position: 0 20px; } }
        @keyframes tdFlowPacket { 0% { top: 0; opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% - 0.6rem); opacity: 0.2; } }
        @keyframes tdFlowPulse { 0%, 100% { box-shadow: 0 0 0 4px rgb(var(--c-primary) / 0.18); } 50% { box-shadow: 0 0 0 8px rgb(var(--c-primary) / 0.08); } }
        @media (prefers-reduced-motion: reduce) { .td-flow-dash, .td-flow-packet, .td-flow-live { animation: none; } }
      `}</style>
    </div>
  );
};

export default TrainingDeliveryFlowChart;
