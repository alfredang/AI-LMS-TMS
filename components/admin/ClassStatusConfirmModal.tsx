import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useClassStatus } from '@/hooks/useClassStatus';
import type { BookingTarget, ClassStatus } from '@/lib/class/classStatusRules';
import NotifyComposer, { type NotifyPayload } from './NotifyComposer';

export interface StatusRun { booking?: BookingTarget; id: string; courseRunId: string; courseTitle: string; classStatus: string }

interface Props {
  run: StatusRun;
  status: ClassStatus;
  releaseTrainer: boolean;
  close: (saved?: ClassStatus) => void;
}

export default function ClassStatusConfirmModal({ run, status, releaseTrainer, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cancelTpg, setCancelTpg] = useState(false);
  const [notify, setNotify] = useState(false);
  const [payload, setPayload] = useState<NotifyPayload | null>(null);
  const { save, busy, result } = useClassStatus();
  const cancelling = status === 'Cancelled';
  const restoring = run.classStatus === 'Cancelled';
  const title = run.booking ? 'Change booking status' : cancelling ? 'Cancel entire class' : restoring ? 'Reactivate class'
    : releaseTrainer ? 'Release assigned trainers' : 'Change class status';
  const canSend = payload?.recipients.length && payload.message.trim() && payload.subject.trim();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} aria-label={title} onClick={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); if (!busy) close(result?.status); }}
      className={`m-auto max-h-[88vh] w-[94vw] overflow-y-auto rounded-xl border border-default bg-surface p-5 text-sm text-on-surface shadow-xl backdrop:bg-on-surface/50 ${notify ? 'max-w-4xl' : 'max-w-lg'}`}>
      <h3 className="text-lg font-semibold">{result ? (result.status ? `Saved as ${result.status}` : 'Check class status') : title}</h3>
      <p className="mt-2 font-medium">{run.courseTitle}</p>
      <p className="mb-4 text-xs text-muted">{run.booking ? 'Booking on ' + run.booking.startDate : 'Run ' + (run.courseRunId || run.id)} · {run.classStatus} → {result?.status || status}</p>
      {result ? <>
        <div role="status">{result.messages.map(message => <p key={message} className="mb-2">{message}</p>)}</div>
        <div className="mt-4 text-right"><button type="button" className="btn btn-primary" onClick={() => close(result.status)}>Close</button></div>
      </> : <>
        <fieldset disabled={busy} className="space-y-3">
          {run.booking ? <>
            <p>{cancelling ? 'TMS will cancel this booking in both admin views and remove its event from Google Calendar.'
              : restoring ? 'TMS will restore the original Google Calendar event, or recreate it from the booking if it has expired.'
              : 'TMS will check Google Calendar and add the booking event or missing guests if needed.'}</p>
            <p>The storefront order and SSG enrolments stay unchanged. No guest notifications will be sent.</p>
          </> : cancelling ? <>
            <p>TMS will mark the whole class Cancelled on the Admin Calendar and remove its Google Calendar events. The SSG course run and sessions will stay in place.</p>
            <p>About 15 minutes later the Learner Cancellation workflow, while it is on, emails each learner an apology with other dates and the course link. Claims and invoices are cancelled once the enrolment is cancelled on TPGateway.</p>
            <label className="flex items-start gap-2 border-t border-default pt-3">
              <input type="checkbox" className="mt-1" checked={cancelTpg} onChange={e => setCancelTpg(e.target.checked)} />
              <span>Also cancel learner enrolments on TPGateway
                <span className="block text-xs text-muted">Applies to eligible linked SSG enrolments. Reactivating the class will not re-enrol learners.</span>
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={notify} disabled={!run.courseRunId}
                onChange={e => { setNotify(e.target.checked); setPayload(null); }} />
              Notify attendees by email yourself
              <span className="text-xs text-muted">(learners then get two emails while the workflow is on)</span>
            </label>
            {notify && <NotifyComposer courseRunId={run.courseRunId} changeType="class_cancel"
              summary={`The class “${run.courseTitle}” (run ${run.courseRunId}) has been cancelled.`} onChange={setPayload} />}
          </> : <>
            {restoring && <p>TMS will try to restore the Google Calendar events. Cancelled SSG enrolments must be re-created separately.</p>}
            {releaseTrainer ? <p>This clears assigned trainers in TMS and requests their removal on TPGateway. It also supersedes trainer invitations. Learner enrolments stay in place.</p>
              : <p>SSG enrolments and trainer assignments stay in place.</p>}
            {status === 'Confirmed' && <p>Upcoming classes stay Pending until both a learner and a trainer are assigned.</p>}
            {status === 'Pending' && <p>Automatic class rules can confirm this class again when both a learner and a trainer are assigned.</p>}
          </>}
          <div className="flex justify-end gap-2 border-t border-default pt-4">
            <button type="button" className="btn btn-secondary" onClick={() => close()}>{cancelling && !run.booking ? 'Keep class' : 'Go back'}</button>
            <button type="button" disabled={!!notify && !canSend} className={`btn disabled:opacity-50 ${cancelling || releaseTrainer ? 'btn-danger' : 'btn-primary'}`}
              onClick={() => void save(run.booking
                ? { ...run.booking, expected: run.classStatus as ClassStatus, status, confirmed: true }
                : { id: run.id, expected: run.classStatus as ClassStatus, status, confirmed: true,
                releaseTrainer, cancelEnrolmentsOnTpg: cancelTpg, notify: notify && payload ? payload : undefined })}>
              {busy ? 'Saving…' : run.booking ? 'Save status' : cancelling ? 'Cancel class' : restoring ? 'Reactivate' : releaseTrainer ? 'Release trainers' : 'Save status'}
            </button>
          </div>
        </fieldset>
      </>}
    </dialog>, document.body);
}
