import React, { useState } from 'react';
import { CLASS_STATUSES, hasCourseRunId, type ClassStatus } from '@/lib/class/classStatusRules';
import ClassStatusConfirmModal, { type StatusRun } from './ClassStatusConfirmModal';

interface Props {
  run: StatusRun;
  onSaved: (status: ClassStatus) => void;
  mode?: 'select' | 'both';
  allowTrainerReset?: boolean;
}

const colours: Record<ClassStatus, string> = {
  Pending: 'bg-warning-bg text-warning', Confirmed: 'bg-success-bg text-success',
  Cancelled: 'bg-danger-bg text-danger', Unconfirmed: 'bg-surface-elevated text-on-surface',
};

export default function ClassStatusControl({ run, onSaved, mode = 'select', allowTrainerReset }: Props) {
  // Freeze both identity and expected status while the user reviews the change.
  const [action, setAction] = useState<{ run: StatusRun; status: ClassStatus; releaseTrainer: boolean }>();
  const canConfirm = !run.booking && hasCourseRunId(run.courseRunId);
  const cancelled = run.classStatus === 'Cancelled';
  const open = (status: ClassStatus, releaseTrainer = false) => setAction({ run, status, releaseTrainer });
  if ((!run.id && !run.booking) || !CLASS_STATUSES.includes(run.classStatus as ClassStatus)) return <span>{run.classStatus || 'Unavailable'}</span>;
  return <>
    <span className="inline-flex flex-wrap items-center gap-2" onClick={e => e.stopPropagation()}>
      <select aria-label={`Class status for ${run.courseRunId || run.courseTitle}`}
        value={run.classStatus} disabled={!!action}
        title={canConfirm ? undefined : 'A course run is required to confirm this class.'}
        className={`cursor-pointer rounded-md border border-default px-2 py-1 text-xs font-semibold ${colours[run.classStatus as ClassStatus]}`}
        onChange={e => e.target.value === 'reset' ? open('Unconfirmed', true) : open(e.target.value as ClassStatus)}>
        {CLASS_STATUSES.map(value => <option key={value} value={value} disabled={value === 'Confirmed' && !canConfirm} className="bg-surface text-on-surface">{value}</option>)}
        {allowTrainerReset && canConfirm && !cancelled && <option value="reset">Unconfirm and release trainers…</option>}
      </select>
      {mode !== 'select' && !run.booking && <button type="button" disabled={!!action}
        className={`btn px-3 py-1 text-xs ${cancelled ? 'btn-primary' : 'btn-danger'}`}
        onClick={() => open(cancelled ? (canConfirm ? 'Confirmed' : 'Pending') : 'Cancelled')}>{cancelled ? 'Reactivate' : 'Cancel Class'}</button>}
    </span>
    {action && <ClassStatusConfirmModal {...action} close={saved => {
      setAction(undefined);
      if (saved && action.run.id === run.id && action.run.booking?.bookingKey === run.booking?.bookingKey) onSaved(saved);
    }} />}
  </>;
}
