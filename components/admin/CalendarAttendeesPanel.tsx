import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import { type AttendeeDiffs, applyAttendeeDiffs } from '@/lib/calendar/attendeeDiffs';
import SearchableSelect from '../ui/SearchableSelect';
import { HelpTip } from '../ui/HelpTip';

/**
 * Shared "Class attendees" panel.
 *
 *  - VIEW mode: who is on the class's Google Calendar event(s), read-only, with links to open them.
 *  - RECONCILE mode ("Adjust attendees"): one table per email with the class's learners and trainers
 *    on the TMS and on TPGateway. Staff change the class here; Google Calendar is only shown, because
 *    it follows the TMS Admin Calendar (user rule, 2026-12-25): nobody is put on or taken off the
 *    Google event by itself. A guest who is not in the class can be added as learner and/or trainer
 *    ONLY when the email belongs to a TMS user holding that role (canAdd* flags).
 *    Nothing is changed silently; no emails are sent.
 *
 * TMS ops: assign-student / remove-enrollment (learner), update-trainer-info / remove-trainer
 * (trainer); then applyAttendeeDiffs updates the Google event once, from the class.
 */
interface RunAttendee { email: string; displayName: string | null; responseStatus: string | null; classification: 'desired' | 'departed' | 'external'; }
interface RunEventAttendees { eventId: string; htmlLink: string | null; openUrl: string | null; date: string | null; summary: string | null; attendees: RunAttendee[]; }
interface ReconPerson {
  email: string; name: string | null;
  isLearner: boolean; isTrainer: boolean; isTpgTrainer: boolean; isTpgLearner: boolean; tpgEnrolEligible: boolean; lmsStatus: string | null; junctionId: string | null;
  onGcal: boolean; gcalOnCount: number; responseStatus: string | null;
  userId: string | null; canAddLearner: boolean; canAddTrainer: boolean;
}

interface Props {
  courseRunId: string;          // uuid or SSG run id
  /** Called after any successful write so the host can refresh its own calendar view. */
  onChanged?: () => void;
  className?: string;
  /**
   * STAGED mode (used inside the reschedule confirm): don't apply immediately — render the
   * reconcile table only and emit the pending diffs to the parent, which commits them after the
   * reschedule. Standalone mode (default) applies immediately with its own Apply + confirm.
   */
  staged?: boolean;
  onStagedChange?: (diffs: AttendeeDiffs, runUuid: string | null) => void;
}

interface DraftState { isLearner: boolean; isTrainer: boolean; onTpg: boolean; onTpgLearner: boolean; }

const RSVP_META: Record<string, { label: string; cls: string }> = {
  accepted: { label: 'Accepted', cls: 'text-success' },
  declined: { label: 'Declined', cls: 'text-danger' },
  tentative: { label: 'Maybe', cls: 'text-warning' },
  needsAction: { label: 'No reply', cls: 'text-muted' },
};
const keyOf = (e: string) => e.toLowerCase();
// Draft key — email when present, else the name. Manually-added people may have no email (a brand-new
// learner/trainer), so keying on email alone would drop their draft row. Roster people always have email.
const rowKey = (p: { email: string; name: string | null }) => (p.email || p.name || '').toLowerCase();

const CalendarAttendeesPanel: React.FC<Props> = ({ courseRunId, onChanged, className, staged = false, onStagedChange }) => {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<'ok' | 'skipped'>('ok');
  const [reason, setReason] = useState<string | null>(null);
  const [writesEnabled, setWritesEnabled] = useState(false);
  const [events, setEvents] = useState<RunEventAttendees[]>([]);
  const [people, setPeople] = useState<ReconPerson[]>([]);
  const [runUuid, setRunUuid] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'reconcile'>('view');
  const [draft, setDraft] = useState<Record<string, DraftState>>({});
  const [confirming, setConfirming] = useState<null | { kind: 'apply' }>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // Global pools (for adding someone not already on the run) + a role-aware manual-entry sub-form.
  const [trainerPool, setTrainerPool] = useState<{ user_id: string; trainer_name: string; email?: string; nric?: string | null }[]>([]);
  const [learnerPool, setLearnerPool] = useState<{ user_id: string; full_name: string; email?: string }[]>([]);
  const [manualRole, setManualRole] = useState<'trainer' | 'learner' | null>(null);
  const [manualName, setManualName] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(getApiUrl(`/api/admin/calendar-attendees?courseRunId=${encodeURIComponent(courseRunId)}`));
      const d = await r.json();
      if (d?.success) {
        setStatus(d.status); setReason(d.reason || null); setWritesEnabled(!!d.writesEnabled);
        setEvents(d.events || []); setPeople(d.people || []); setRunUuid(d.courseRunUuid || null);
        if (staged) {
          // Staged mode goes straight into the reconcile table.
          const dr: Record<string, DraftState> = {};
          for (const p of (d.people || [])) dr[rowKey(p)] = { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };
          setDraft(dr); setMode('reconcile');
        }
      } else {
        setStatus('skipped'); setReason(d?.error || 'Failed to load attendees'); setEvents([]); setPeople([]);
      }
    } catch (e: any) {
      setStatus('skipped'); setReason(e?.message || 'Failed to load attendees'); setEvents([]); setPeople([]);
    } finally {
      setLoading(false);
    }
  }, [courseRunId, staged]);

  useEffect(() => { void load(); }, [load]);

  // Global trainer + learner pools — let the admin add someone who isn't on the run yet (same sources
  // the Edit-Class tabs use). Fetched once; failure is non-fatal (the picker just stays empty).
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [tr, lr] = await Promise.all([
          fetch(getApiUrl('/api/admin/trainers-detail')).then((r) => r.json()).catch(() => null),
          fetch(getApiUrl('/api/admin/learners')).then((r) => r.json()).catch(() => null),
        ]);
        if (!alive) return;
        if (tr?.success) setTrainerPool(tr.data?.trainers || []);
        if (lr?.success) setLearnerPool(lr.data || []);
      } catch { /* non-fatal */ }
    })();
    return () => { alive = false; };
  }, []);

  const openReconcile = () => {
    const d: Record<string, DraftState> = {};
    for (const p of people) d[rowKey(p)] = { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };
    setDraft(d); setMsg(null); setConfirming(null); setMode('reconcile');
  };

  // Add someone who isn't already on the run. Inserts a roster row (isLearner/isTrainer=false so the
  // diff emits the matching add) with the draft role ticked. Reuses assign-student / update-trainer-info
  // via applyAttendeeDiffs (trainer-add also auto-confirms the class + shares Drive server-side).
  const addPersonRow = (role: 'trainer' | 'learner', email: string, name: string | null, userId: string | null) => {
    const k = keyOf(email || name || '');
    if (!k) return;
    setPeople((prev) => prev.some((p) => keyOf(p.email || p.name || '') === k) ? prev : [...prev, {
      email: email || '', name: name || null, isLearner: false, isTrainer: false, isTpgTrainer: false, isTpgLearner: false, tpgEnrolEligible: false,
      lmsStatus: null, junctionId: null, onGcal: false, gcalOnCount: 0, responseStatus: null,
      userId, canAddLearner: role === 'learner', canAddTrainer: role === 'trainer',
    }]);
    setDraft((prev) => ({ ...prev, [k]: {
      isLearner: role === 'learner', isTrainer: role === 'trainer', onTpg: false, onTpgLearner: false,
    } }));
  };
  const addTrainerFromPool = (key: string) => { const t = trainerPool.find((x) => x.user_id === key); if (t) addPersonRow('trainer', t.email || '', t.trainer_name, t.user_id); };
  const addLearnerFromPool = (key: string) => { const l = learnerPool.find((x) => x.user_id === key); if (l) addPersonRow('learner', l.email || '', l.full_name, l.user_id); };
  const addManual = () => {
    const name = manualName.trim(); const email = manualEmail.trim();
    if (!name || !manualRole) return;
    addPersonRow(manualRole, email, name, null);
    setManualName(''); setManualEmail(''); setManualRole(null);
  };

  const diffs = useMemo(() => {
    const learnerAdd: ReconPerson[] = [], learnerRemove: ReconPerson[] = [];
    const trainerAdd: ReconPerson[] = [], trainerRemove: ReconPerson[] = [];
    const learnerTpgEnrol: ReconPerson[] = [], learnerTpgCancel: ReconPerson[] = [];
    const joins: string[] = [], leaves: string[] = [];
    for (const p of people) {
      const d = draft[rowKey(p)];
      if (!d) continue;
      if (!p.isLearner && d.isLearner) learnerAdd.push(p);
      if (p.isLearner && !d.isLearner) learnerRemove.push(p);
      if (!p.isTrainer && d.isTrainer) trainerAdd.push(p);
      if (p.isTrainer && !d.isTrainer) trainerRemove.push(p);
      // Learner TPG enrolment — only while they STAY a learner (removal handles its own TPG cancel
      // via learnerRemove.cancelTpg, so exclude removed learners here to avoid a double-cancel).
      if (d.isLearner) {
        if (!p.isTpgLearner && d.onTpgLearner && p.tpgEnrolEligible) learnerTpgEnrol.push(p);
        if (p.isTpgLearner && !d.onTpgLearner) learnerTpgCancel.push(p);
      }
      // On the class at all, before and after: Google Calendar will follow.
      const was = p.isLearner || p.isTrainer, will = d.isLearner || d.isTrainer;
      if (p.email && !was && will) joins.push(p.email);
      if (p.email && was && !will) leaves.push(p.email);
    }
    // TPG is a single official trainer per run. Diff current official vs. the one ticked.
    const curOfficial = people.find((p) => p.isTpgTrainer) || null;
    const tgtOfficial = people.find((p) => draft[rowKey(p)]?.onTpg) || null;
    const tpgChanged = (curOfficial?.email.toLowerCase() || null) !== (tgtOfficial?.email.toLowerCase() || null);
    const tpgPush = tpgChanged && tgtOfficial ? tgtOfficial : null;
    const tpgClear = tpgChanged && !tgtOfficial;
    return { learnerAdd, learnerRemove, trainerAdd, trainerRemove, learnerTpgEnrol, learnerTpgCancel, joins, leaves, tpgPush, tpgClear };
  }, [people, draft]);
  const diffCount = diffs.learnerAdd.length + diffs.learnerRemove.length + diffs.trainerAdd.length + diffs.trainerRemove.length + diffs.learnerTpgEnrol.length + diffs.learnerTpgCancel.length + (diffs.tpgPush ? 1 : 0) + (diffs.tpgClear ? 1 : 0);

  // Serializable form — used to apply (standalone) and to emit upward (staged).
  const serialized: AttendeeDiffs = useMemo(() => ({
    learnerAdd: diffs.learnerAdd.map((p) => ({ email: p.email, userId: p.userId, name: p.name })),
    learnerRemove: diffs.learnerRemove.map((p) => ({ email: p.email, cancelTpg: p.isTpgLearner })),
    trainerAdd: diffs.trainerAdd.map((p) => ({ email: p.email, name: p.name, userId: p.userId })),
    trainerRemove: diffs.trainerRemove.map((p) => ({ email: p.email, junctionId: p.junctionId })),
    tpgPush: diffs.tpgPush ? { email: diffs.tpgPush.email } : null,
    tpgClear: diffs.tpgClear,
    learnerTpgEnrol: diffs.learnerTpgEnrol.map((p) => ({ email: p.email, userId: p.userId })),
    learnerTpgCancel: diffs.learnerTpgCancel.map((p) => ({ email: p.email, userId: p.userId })),
    joins: diffs.joins,
    leaves: diffs.leaves,
  }), [diffs]);

  // Staged mode: hand the pending diffs (+ resolved run UUID) to the parent on every change.
  useEffect(() => { if (staged) onStagedChange?.(serialized, runUuid); }, [staged, serialized, runUuid, onStagedChange]);

  const toggle = (p: ReconPerson, field: 'isLearner' | 'isTrainer') => {
    setDraft((prev) => {
      const k = rowKey(p);
      const cur = prev[k] || { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };
      const next = { ...cur, [field]: !cur[field] };
      // Unticking the local Trainer role also drops them from TPG (can't be the TPG trainer without being a trainer).
      if (field === 'isTrainer' && !next.isTrainer) next.onTpg = false;
      return { ...prev, [k]: next };
    });
  };

  // TPG = ONE official trainer per run; ticking one unticks the rest. Ticking implies local-trainer.
  const toggleTpg = (p: ReconPerson) => {
    setDraft((prev) => {
      const k = rowKey(p);
      const cur = prev[k] || { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };
      const turningOn = !cur.onTpg;
      const next: Record<string, DraftState> = {};
      for (const [kk, v] of Object.entries(prev)) next[kk] = turningOn ? { ...v, onTpg: false } : v;
      next[k] = { ...cur, onTpg: turningOn, isTrainer: turningOn ? true : cur.isTrainer };
      return next;
    });
  };

  // Learner TPG is PER-PERSON (independent of the single official trainer): tick = enrol on TPG,
  // untick = cancel. Independent from onTpg, so a person who is both learner AND trainer can be on
  // TPG in both senses.
  const toggleTpgLearner = (p: ReconPerson) => {
    setDraft((prev) => {
      const k = rowKey(p);
      const cur = prev[k] || { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };
      return { ...prev, [k]: { ...cur, onTpgLearner: !cur.onTpgLearner } };
    });
  };

  const runApply = useCallback(async () => {
    setBusy(true); setMsg(null);
    try {
      const { ok, fail, fails, googleNote } = await applyAttendeeDiffs(courseRunId, runUuid, serialized);
      setMsg({ ok: fail === 0, text: `Applied ${ok} change${ok === 1 ? '' : 's'}${fail ? `, ${fail} failed (${fails.join(', ')})` : ''}.${googleNote ? `\n${googleNote}` : ''}` });
      await load(); onChanged?.(); setMode('view');
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Apply failed' });
    } finally {
      setBusy(false); setConfirming(null);
    }
  }, [serialized, runUuid, courseRunId, load, onChanged]);

  const total = events.reduce((n, e) => n + e.attendees.length, 0);
  const draftOf = (p: ReconPerson): DraftState => draft[rowKey(p)] || { isLearner: p.isLearner, isTrainer: p.isTrainer, onTpg: p.isTpgTrainer, onTpgLearner: p.isTpgLearner };

  // A disabled checkbox is rendered as a clearly DARKER grey filled box (appearance-none) so the
  // "can't change this" state is obvious — native disabled checkboxes are too faint to notice.
  const cbClass = (disabled: boolean, checked: boolean) =>
    `h-3.5 w-3.5 align-middle ${disabled ? 'cursor-not-allowed' : ''} ${disabled && !checked ? 'appearance-none rounded-[3px] bg-gray-400 dark:bg-gray-500 border border-gray-500 dark:border-gray-400' : ''}`;

  const lmsCell = (p: ReconPerson, role: 'learner' | 'trainer') => {
    const d = draftOf(p);
    const isOn = role === 'learner' ? p.isLearner : p.isTrainer;
    const canAdd = role === 'learner' ? p.canAddLearner : p.canAddTrainer;
    const field = role === 'learner' ? 'isLearner' : 'isTrainer';
    const drafted = role === 'learner' ? d.isLearner : d.isTrainer;
    if (!isOn && !canAdd) {
      return <span className="text-[11px] text-muted" title={`Not a ${role} in the system — can't add here`}>—</span>;
    }
    const disabled = !writesEnabled || busy;
    return (
      <input type="checkbox" disabled={disabled} checked={drafted} onChange={() => toggle(p, field)}
        className={cbClass(disabled, drafted)} title={isOn ? (role === 'learner' ? (p.lmsStatus || 'learner') : 'trainer') : `Add as ${role}`} />
    );
  };

  // TPG Trainer column — the single OFFICIAL trainer on TPGateway (must be / become a local trainer).
  const tpgTrainerCell = (p: ReconPerson) => {
    const d = draftOf(p);
    const eligible = d.isTrainer || p.isTpgTrainer || p.canAddTrainer;
    if (!eligible) return <span className="text-[11px] text-muted" title="Only a trainer can be the official on TPGateway">—</span>;
    const disabled = !writesEnabled || busy;
    return (
      <input type="checkbox" disabled={disabled} checked={d.onTpg} onChange={() => toggleTpg(p)}
        className={cbClass(disabled, d.onTpg)} title={p.isTpgTrainer ? 'Official trainer on TPGateway' : 'Set as the official trainer on TPGateway'} />
    );
  };

  // TPG Learner column — this learner's own SSG enrolment (tick = enrol, untick = cancel).
  const tpgLearnerCell = (p: ReconPerson) => {
    const d = draftOf(p);
    if (!d.isLearner) return <span className="text-[11px] text-muted" title="Only a learner can be enrolled on TPGateway">—</span>;
    const interactive = p.isTpgLearner || p.tpgEnrolEligible; // already enrolled (untick) OR has NRIC+DOB+phone (tick)
    const title = p.isTpgLearner ? 'Enrolled on TPGateway — untick to cancel'
      : (p.tpgEnrolEligible ? 'Tick to enrol on TPGateway' : 'Missing NRIC / DOB / phone — add them in View Learners to enrol');
    const disabled = !writesEnabled || busy || !interactive;
    return (
      <input type="checkbox" disabled={disabled} checked={d.onTpgLearner} onChange={() => toggleTpgLearner(p)}
        className={cbClass(disabled, d.onTpgLearner)} title={title} />
    );
  };

  const header = staged ? null : (
    <div className="flex items-center justify-between mb-2">
      <h4 className="text-sm font-semibold text-on-surface">
        {mode === 'reconcile' ? 'Adjust attendees' : `On the Google Calendar event${events.length > 0 ? ` (${total})` : ''}`}
      </h4>
      <div className="flex items-center gap-2">
        <button onClick={() => void load()} disabled={loading || busy}
          className="text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50">Refresh</button>
        {mode === 'view' && status === 'ok' && writesEnabled && (
          <button onClick={openReconcile} disabled={busy}
            className="text-xs px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">Adjust attendees</button>
        )}
        {mode === 'reconcile' && (
          <button onClick={() => { setMode('view'); setConfirming(null); }} disabled={busy}
            className="text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50">Back</button>
        )}
      </div>
    </div>
  );

  return (
    <div className={className}>
      {header}

      {loading ? (
        <p className="text-xs text-muted">Loading attendees…</p>
      ) : status === 'skipped' ? (
        <p className="text-xs text-warning">{reason || 'Calendar unavailable.'}</p>
      ) : mode === 'reconcile' ? (
        <>
          <p className="text-[11px] text-muted mb-2">
            Tick to keep, untick to remove. Applies to the <strong>whole class</strong> (all its days) on the TMS Admin Calendar; Google Calendar follows saved Admin Calendar changes. No emails are sent.
          </p>
          {!writesEnabled && <p className="text-[11px] text-warning mb-2">Editing is turned off here — view only.</p>}
          {people.length === 0 ? (
            <p className="text-xs text-muted">No people found for this class.</p>
          ) : (
            <>
            <p className="text-[11px] text-muted mb-1 flex items-center gap-1">
              Tick to add/keep, untick to remove
              <HelpTip>
                Each column is independent:
                <br /><strong>Learner / LMS</strong> &amp; <strong>Trainer / LMS</strong> — the local roster.
                <br /><strong>Learner / TPG</strong> — this learner&apos;s own SSG enrolment (tick to enrol, untick to cancel). Needs NRIC + DOB + phone — edit in <strong>View Learners</strong> if the box is disabled.
                <br /><strong>Trainer / TPG</strong> — the single <strong>official</strong> trainer on SSG (ticking one unticks the rest; implies the LMS Trainer role).
                <br /><strong>On Google</strong> — who&apos;s on the Google Calendar event(s) now. It cannot be changed here: it follows the class.
                <br />Changes apply to the whole class. Removing a learner who is on TPG also cancels their TPG enrolment.
              </HelpTip>
            </p>
            <div className="rounded border border-default overflow-hidden">
              <table className="min-w-full text-xs">
                <thead className="bg-surface-elevated text-muted">
                  <tr>
                    <th className="text-left px-2 py-1 font-medium">Person</th>
                    <th className="text-center px-1 py-1 font-medium w-16">Learner<span className="block text-[9px] font-normal text-muted">LMS</span></th>
                    <th className="text-center px-1 py-1 font-medium w-16">Trainer<span className="block text-[9px] font-normal text-muted">LMS</span></th>
                    <th className="text-center px-1 py-1 font-medium w-16">Learner<span className="block text-[9px] font-normal text-muted">TPG</span></th>
                    <th className="text-center px-1 py-1 font-medium w-16">Trainer<span className="block text-[9px] font-normal text-muted">TPG</span></th>
                    <th className="text-center px-1 py-1 font-medium w-20">On Google<span className="block text-[9px] font-normal text-muted">follows</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-default">
                  {people.map((p) => {
                    const d = draftOf(p);
                    const rsvp = p.onGcal ? (RSVP_META[p.responseStatus || 'needsAction'] || RSVP_META.needsAction) : null;
                    return (
                      <tr key={p.email} className="align-middle">
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="text-on-surface truncate max-w-[13rem]" title={p.email}>{p.name || p.email}</span>
                            {p.isTpgTrainer && (
                              <span className={`shrink-0 px-1 py-0.5 rounded text-[9px] font-semibold ${p.isTrainer ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning'}`}
                                title={p.isTrainer ? 'Trainer on TPGateway (also added here)' : 'Trainer on TPGateway — not added here yet; tick Trainer to add'}>TPG{p.isTrainer ? '' : '!'}</span>
                            )}
                            {p.isTpgLearner && (
                              <span className="shrink-0 px-1 py-0.5 rounded text-[9px] font-semibold bg-success-bg text-success"
                                title="Enrolled on TPGateway">TPG</span>
                            )}
                          </div>
                          {p.name && <div className="text-[10px] text-muted truncate max-w-[15rem]">{p.email}</div>}
                        </td>
                        <td className="px-1 py-1.5 text-center">{lmsCell(p, 'learner')}</td>
                        <td className="px-1 py-1.5 text-center">{lmsCell(p, 'trainer')}</td>
                        <td className="px-1 py-1.5 text-center">{tpgLearnerCell(p)}</td>
                        <td className="px-1 py-1.5 text-center">{tpgTrainerCell(p)}</td>
                        <td className="px-1 py-1.5">
                          <div className="flex flex-col items-center justify-center leading-tight">
                            {p.onGcal
                              ? <span className="text-success" title="On the Google Calendar event">✓</span>
                              : <span className="text-muted" title="Not on the Google Calendar event">—</span>}
                            {p.onGcal && events.length > 1 && p.gcalOnCount < events.length ? (
                              <span className="text-[9px] mt-0.5 text-warning" title={`On ${p.gcalOnCount} of ${events.length} days`}>{p.gcalOnCount}/{events.length} days</span>
                            ) : rsvp && <span className={`text-[9px] mt-0.5 ${rsvp.cls}`}>{rsvp.label}</span>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}

          {/* Add someone not on the run yet — pick from the global pool (search) or enter manually. */}
          {writesEnabled && (
            <div className="mt-2 space-y-1.5">
              {manualRole ? (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted w-14 shrink-0">New {manualRole}</span>
                  <input type="text" value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="Name *"
                    className="flex-1 min-w-0 text-xs px-2 py-1 rounded border border-strong bg-surface text-on-surface" />
                  <input type="email" value={manualEmail} onChange={(e) => setManualEmail(e.target.value)} placeholder="email (optional)"
                    className="flex-1 min-w-0 text-xs px-2 py-1 rounded border border-strong bg-surface text-on-surface" />
                  <button onClick={addManual} disabled={busy || !manualName.trim()} className="shrink-0 text-xs px-2 py-1 rounded bg-gray-700 text-white hover:bg-gray-800 disabled:opacity-50">Add</button>
                  <button onClick={() => { setManualRole(null); setManualName(''); setManualEmail(''); }} className="shrink-0 text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary">Cancel</button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted w-14 shrink-0">Trainer</span>
                    <div className="flex-1 min-w-0">
                      <SearchableSelect
                        options={trainerPool
                          .filter((t) => !people.some((p) => (t.email && p.email && rowKey(p) === keyOf(t.email)) || (p.name && p.name === t.trainer_name)))
                          .map((t) => ({ value: t.user_id, label: `${t.trainer_name}${t.email ? ` (${t.email})` : ''}${!t.nric || t.nric === 'NA' ? ' — no NRIC' : ''}` }))}
                        value="" onChange={addTrainerFromPool} placeholder="Add a trainer not on this run…"
                        className="w-full text-xs px-2 py-1 rounded border border-strong bg-surface text-on-surface"
                      />
                    </div>
                    <button onClick={() => { setManualRole('trainer'); setMsg(null); }} className="shrink-0 text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary whitespace-nowrap">+ New</button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted w-14 shrink-0">Learner</span>
                    <div className="flex-1 min-w-0">
                      <SearchableSelect
                        options={learnerPool
                          .filter((l) => !people.some((p) => (l.email && p.email && rowKey(p) === keyOf(l.email)) || (p.name && p.name === l.full_name)))
                          .map((l) => ({ value: l.user_id, label: `${l.full_name}${l.email ? ` (${l.email})` : ''}` }))}
                        value="" onChange={addLearnerFromPool} placeholder="Add a learner not on this run…"
                        className="w-full text-xs px-2 py-1 rounded border border-strong bg-surface text-on-surface"
                      />
                    </div>
                    <button onClick={() => { setManualRole('learner'); setMsg(null); }} className="shrink-0 text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary whitespace-nowrap">+ New</button>
                  </div>
                </>
              )}
              <p className="text-[10px] text-muted flex items-center gap-1">
                Adding someone new
                <HelpTip side="left">Adds someone not on the run. New people are created in the <strong>LMS only</strong> — to put them on SSG afterwards, tick <strong>Learner / TPG</strong> or <strong>Trainer / TPG</strong>. Adding a trainer auto-confirms the class &amp; shares courseware.</HelpTip>
              </p>
            </div>
          )}

          {staged ? (
            <p className="text-[11px] text-muted mt-2">
              {diffCount === 0 ? 'No changes yet.' : `${diffCount} change${diffCount === 1 ? '' : 's'} will be applied when you confirm.`}
            </p>
          ) : confirming?.kind === 'apply' ? (
            <div className="mt-3 rounded border border-blue-300 dark:border-blue-700 bg-info-bg p-2">
              <p className="text-xs font-medium text-on-surface mb-1">Apply these changes? No emails are sent.</p>
              <ul className="text-[11px] text-on-surface-secondary list-disc pl-4 mb-2 space-y-0.5">
                {diffs.learnerRemove.map((p) => <li key={`lr-${p.email}`}>Remove <strong>{p.email}</strong> as a learner{p.isTpgLearner ? <span className="text-warning"> — and cancel their TPGateway enrolment</span> : ''}</li>)}
                {diffs.trainerRemove.map((p) => <li key={`tr-${p.email}`}>Remove <strong>{p.email}</strong> as a trainer</li>)}
                {diffs.learnerAdd.map((p) => <li key={`la-${p.email || p.name}`}>Add <strong>{p.email || p.name}</strong> as a learner</li>)}
                {diffs.trainerAdd.map((p) => <li key={`ta-${p.email || p.name}`}>Add <strong>{p.email || p.name}</strong> as a trainer</li>)}
                {diffs.tpgClear && <li key="tpg-clear">Remove the trainer on TPGateway</li>}
                {diffs.tpgPush && <li key="tpg-push">Set <strong>{diffs.tpgPush.email}</strong> as the trainer on TPGateway</li>}
                {diffs.learnerTpgEnrol.map((p) => <li key={`lte-${p.email}`}>Enrol <strong>{p.email}</strong> on TPGateway</li>)}
                {diffs.learnerTpgCancel.map((p) => <li key={`ltc-${p.email}`}><span className="text-warning">Cancel <strong>{p.email}</strong>&apos;s TPGateway enrolment</span></li>)}
                <li key="google">Google Calendar follows saved Admin Calendar changes</li>
              </ul>
              <div className="flex items-center justify-end gap-2">
                <button onClick={() => setConfirming(null)} disabled={busy} className="text-xs px-2 py-1 rounded border border-strong text-on-surface-secondary disabled:opacity-50">Cancel</button>
                <button onClick={() => void runApply()} disabled={busy} className="text-xs px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">{busy ? 'Applying…' : 'Confirm'}</button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end gap-2 mt-3">
              <span className="text-[11px] text-muted mr-auto">{diffCount === 0 ? 'No changes' : `${diffCount} change${diffCount === 1 ? '' : 's'} pending`}</span>
              <button onClick={() => setConfirming({ kind: 'apply' })} disabled={busy || diffCount === 0 || !writesEnabled}
                className="text-xs px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">Apply changes</button>
            </div>
          )}
        </>
      ) : (
        <>
          {!writesEnabled && <p className="text-[11px] text-warning mb-2">Editing is turned off here — view only.</p>}
          {events.length === 0 ? (
            <p className="text-xs text-muted">No Google Calendar event found for this class.</p>
          ) : (
            <div className="space-y-3">
              {events.map((ev) => (
                <div key={ev.eventId} className="rounded border border-default p-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-medium text-on-surface-secondary">{ev.date || ev.summary || 'Event'}</span>
                    {(ev.openUrl || ev.htmlLink) && (
                      <a href={ev.openUrl || ev.htmlLink || undefined} target="_blank" rel="noopener noreferrer"
                        title="Opens with the class's Google account (not your personal one)"
                        className="text-[11px] text-primary hover:underline">Open in Google Calendar ↗</a>
                    )}
                  </div>
                  {ev.attendees.length === 0 ? (
                    <p className="text-[11px] text-muted">No attendees on this event.</p>
                  ) : (
                    <ul className="space-y-1">
                      {ev.attendees.map((a) => {
                        const rsvp = RSVP_META[a.responseStatus || 'needsAction'] || RSVP_META.needsAction;
                        return (
                          <li key={a.email} className="flex items-center justify-between gap-2 text-xs">
                            <span className="min-w-0 flex-1 truncate text-on-surface" title={a.email}>{a.displayName ? `${a.displayName} · ` : ''}{a.email}</span>
                            {a.classification === 'external' && <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium bg-surface-elevated text-on-surface-secondary" title="On the calendar but not in this class">Not in class</span>}
                            <span className={`shrink-0 text-[10px] ${rsvp.cls}`}>{rsvp.label}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {msg && <p className={`text-[11px] mt-2 whitespace-pre-line ${msg.ok ? 'text-success' : 'text-danger'}`}>{msg.text}</p>}
    </div>
  );
};

export default CalendarAttendeesPanel;
