import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { ClassLearner } from '@/lib/class/classRoster';
import { getApiUrl } from '@/lib/urlHelpers';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';

type Run = { id: string; courseRunId: string; startDate: string; endDate: string; enrolledCount: number };
const date = (value: string) => new Date(value).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore',
});
const money = (amount?: number | null) => amount == null ? '–' : '$' + Number(amount).toFixed(2);

function Nric({ nric }: { nric?: string | null }) {
  const [visible, setVisible] = useState(false);
  if (!nric) return <>–</>;
  const masked = nric.length > 5 ? nric[0] + 'X'.repeat(nric.length - 5) + nric.slice(-4) : 'XXXXX';
  return <span className="inline-flex items-center gap-1.5 font-mono">
    {visible ? nric : masked}
    <button type="button" className="text-muted" aria-label={visible ? 'Hide NRIC' : 'Show NRIC'}
      onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={14} /> : <Eye size={14} />}</button>
  </span>;
}

function LearnerList({ rows, pending = false, select }: {
  rows: ClassLearner[]; pending?: boolean; select: (learner: ClassLearner) => void;
}) {
  const canMove = rows.some(row => row.moveKey);
  const columns = ['#', 'Name', 'NRIC', 'Email', 'Tel', 'Sponsorship'];
  if (!pending) columns.push('Enrollment ID', 'Grant ID', 'Grant Amt', 'SF Claim Amt');
  if (canMove) columns.push('Action');
  return <Card className="p-6">
    <h3 className="text-xl font-bold mb-4">{pending ? 'Enrollment Pending' : 'Enrolled Learners'}</h3>
    <p className="text-sm text-muted mb-4">{rows.length
      ? `${rows.length} learner${rows.length === 1 ? '' : 's'} ${pending ? 'pending enrollment' : 'enrolled'}`
      : pending ? 'No pending enrollments.' : 'No learners enrolled in this course run.'}</p>
    {rows.length > 0 && <div className="overflow-x-auto">
      <table className="w-full text-sm text-left whitespace-nowrap [&_td]:px-3 [&_td]:py-2 [&_th]:p-3">
        <thead className="bg-surface-elevated"><tr>{columns.map(col =>
          <th key={col} className={col.endsWith('Amt') ? 'text-right' : ''}>{col}</th>)}</tr></thead>
        <tbody>{rows.map((row, idx) => <tr key={row.moveKey || row.user_id || idx} className="border-b border-default">
          <td className="text-muted">{idx + 1}</td><td>{row.full_name}</td>
          <td><Nric nric={row.nric} /></td>
          <td>{row.email || '–'}{row.secondary_email && <div className="text-xs text-muted">{row.secondary_email}</div>}</td>
          <td>{row.tel || '–'}</td>
          <td>{row.sponsorship_type === 'Employer'
            ? <span className="bg-info-bg text-info rounded-full px-2 py-0.5 text-xs">Employer</span>
            : row.sponsorship_type === 'Individual'
              ? <span className="bg-success-bg text-success rounded-full px-2 py-0.5 text-xs">Self</span> : '–'}</td>
          {!pending && <>
            <td className="font-mono text-xs">{row.enrolment_id || '–'}</td>
            <td className="font-mono text-xs">{row.grant_id || '–'}</td>
            <td className="text-right">{money(row.grant_amount)}</td>
            <td className="text-right">{money(row.sf_claim_amount || 0)}</td>
          </>}
          {canMove && <td>{row.moveKey && <Button type="button" variant="outline" size="sm"
            onClick={() => select(row)} aria-label={'Move ' + row.full_name + ' to another run'}>Move to run</Button>}</td>}
        </tr>)}</tbody>
      </table>
    </div>}
  </Card>;
}

function MoveDialog({ learner, runId, close, done }: {
  learner: ClassLearner; runId: string; close: () => void; done: (run: Run, warnings: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [runs, setRuns] = useState<Run[]>();
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    dialog.current?.showModal();
    fetch(getApiUrl('/api/admin/sibling-course-runs?forLearner=1&courseRunUuid=' + encodeURIComponent(runId)),
      { signal: controller.signal }).then(r => r.json()).then(json => {
        if (!json.success) throw new Error();
        setRuns(json.data);
      }).catch(() => { if (!controller.signal.aborted) setError('Could not load upcoming runs. Reopen to retry.'); });
    return () => controller.abort();
  }, [runId]);
  async function move() {
    const run = runs?.find(r => r.id === target);
    if (!run || saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(getApiUrl('/api/admin/move-class-learner'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: runId, to: run.id, moveKey: learner.moveKey, confirm: true }),
      });
      const result = await response.json();
      if (!result.success) throw new Error(result.error || 'Unable to move learner.');
      done(run, result.warnings);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check both runs before retrying.');
      setSaving(false);
    }
  }
  return <dialog ref={dialog} aria-labelledby="move-title" onCancel={e => { e.preventDefault(); if (!saving) close(); }}
    className="m-auto w-full max-w-lg rounded-xl p-6 bg-surface text-on-surface shadow-xl backdrop:backdrop-brightness-75">
    <h3 id="move-title" className="text-xl font-bold mb-3">{learner.corporateSeat ? 'Move corporate booking' : 'Move learner'}</h3>
    {learner.corporateSeat
      ? <p className="text-sm">Move only <strong>{learner.full_name}</strong> to another run of this course.
        This seat will stay pending. Other seats will stay on their current runs.
        {learner.formSeat && <> The company should enter this learner on row {learner.formSeat} of its booking form.</>}</p>
      : <p className="text-sm">Move <strong>{learner.full_name}</strong> to another run of this course.
        Their enrollment status will stay the same.</p>}
    <label className="block mt-5 mb-2 text-sm font-semibold" htmlFor="move-destination">Upcoming course run</label>
    <select id="move-destination" value={target} disabled={saving || !runs?.length}
      className="w-full p-2 text-sm border border-default rounded-md bg-surface" onChange={e => setTarget(e.target.value)}>
      <option value="">{!runs ? 'Loading runs…' : runs.length ? 'Choose a run' : 'No other upcoming runs'}</option>
      {runs?.map(r => <option key={r.id} value={r.id}>{date(r.startDate)}
        {r.endDate && r.endDate !== r.startDate ? ' – ' + date(r.endDate) : ''} · {r.courseRunId} · {r.enrolledCount} enrolled</option>)}
    </select>
    <p className="text-sm text-muted mt-4">This updates the Admin Calendar and adds {learner.corporateSeat
      ? learner.email || 'the booking contact' : 'the learner'} to the Google Calendar event,
      creating it if needed.{learner.enrolment_id && ' The existing TPGateway enrollment will move with them.'}</p>
    {error && <p role="alert" className="text-sm text-error mt-3">{error}</p>}
    <div className="flex justify-end gap-2 mt-6">
      <Button type="button" variant="secondary" disabled={saving} onClick={close}>Cancel</Button>
      <Button type="button" disabled={!target || saving} onClick={move}>{saving ? 'Moving…' : 'Confirm move'}</Button>
    </div>
  </dialog>;
}

export function ClassLearners({ runId }: { runId: string }) {
  const [roster, setRoster] = useState<{ data: ClassLearner[]; pending?: ClassLearner[] }>();
  const [learner, setLearner] = useState<ClassLearner>();
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    fetch(getApiUrl('/api/admin/course-run-enrollments?details=1&courseRunId=' + encodeURIComponent(runId)),
      { signal: controller.signal }).then(r => r.json()).then(data => {
        if (!data.success) throw new Error();
        setRoster(data);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [runId, revision]);
  return <div className="space-y-5">
    {notice && <p className="text-sm rounded-md bg-surface-elevated p-3" role="status">{notice}</p>}
    {failed ? <Card className="p-6">Could not load learners. <Button type="button" size="sm" onClick={() => reload(revision + 1)}>Retry</Button></Card>
      : !roster ? <Card className="p-6">Loading learners…</Card> : <>
        <LearnerList rows={roster.data} select={setLearner} />
        {roster.pending && <LearnerList rows={roster.pending} pending select={setLearner} />}
      </>}
    {learner && <MoveDialog runId={runId} learner={learner} close={() => setLearner(undefined)}
      done={(run, warnings) => {
        setNotice(`${learner.full_name} moved to run ${run.courseRunId} on ${date(run.startDate)}. ${warnings.join(' ')}`);
        setLearner(undefined);
        setRoster(undefined);
        reload(revision + 1);
      }} />}
  </div>;
}
