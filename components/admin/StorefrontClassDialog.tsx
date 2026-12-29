/**
 * StorefrontClassDialog — a non-WSQ (C-code) class of the storefront on the Admin Calendar: its
 * facts, learners, and the changes staff make to it here (dates, times, type, venue, remove a
 * learner, delete the class). The storefront applies each change to its own record first, then
 * Google Calendar follows (lib/storefrontClass/storefrontClassEdit.ts). These classes are never on
 * SSG, so nothing here goes through the session rescheduler. Trainer invitations stay on the storefront.
 */
import React, { useState } from 'react';
import { Button } from '../ui/Button';
import { getApiUrl } from '@/lib/urlHelpers';
import { classStatusClass } from '@components/calendar/ClassCalendarKit';
import { adminCalendarStatus } from '@/lib/calendar/myCalendarRule';
import { STOREFRONT_MODE_LABEL, classHasEnded, type StorefrontMode } from '@/lib/storefrontClass/storefrontClassRule';
import type { StorefrontClassView } from '@/lib/storefrontClass/storefrontClassStore';
import type { TaggedTrainer } from '@/lib/trainers/taggedTrainers';

export type StorefrontClassRow = StorefrontClassView;

/** One Admin Calendar row per class day from `start` to before `end`. */
export function storefrontDayRows(classes: StorefrontClassRow[], start: string, end: string) {
  return classes.flatMap((c) => c.days.map((day, i) => ({
    courseRunUuid: `storefront-${c.site}-${c.runId}`, courseRunId: c.classId, courseCode: c.courseCode, courseTitle: c.courseTitle,
    classType: STOREFRONT_MODE_LABEL[c.mode], classStatus: c.cancelled ? 'Cancelled' : c.confirmed ? 'Confirmed' : 'Pending',
    sessionDate: day, startTime: c.startTime, endTime: c.endTime, dayNumber: i + 1, allSessionDates: c.days,
    numLearners: c.learners.length, hasLearners: c.learners.length > 0, classEnded: classHasEnded(c),
    taggedTrainers: c.confirmed && c.trainer ? [{ name: c.trainer.name, email: c.trainer.email || null, tags: ['lms'] } as TaggedTrainer] : [],
    storefront: c,
  })).filter((r) => r.sessionDate >= start && r.sessionDate < end));
}

const dayText = (iso: string): string => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

interface Props {
  row: StorefrontClassRow;
  /** A day dragged on the grid: the form opens with its new date filled in, not saved yet. */
  moveDay?: { from: string; to: string };
  onClose: () => void;
  onChanged: () => void;
}

const StorefrontClassDialog: React.FC<Props> = ({ row: c, moveDay, onClose, onChanged }) => {
  const [days, setDays] = useState(c.days.map((d) => (d === moveDay?.from ? moveDay.to : d)));
  const [startTime, setStartTime] = useState(c.startTime);
  const [endTime, setEndTime] = useState(c.endTime);
  const [mode, setMode] = useState<StorefrontMode>(c.mode);
  const [venue, setVenue] = useState(c.venueText);
  const [ask, setAsk] = useState<{ kind: 'learner'; email: string; name: string } | { kind: 'class' } | null>(null);
  const [removeDate, setRemoveDate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ title: string; notes: string[] } | null>(null);

  const status = adminCalendarStatus({
    classStatus: c.cancelled ? 'Cancelled' : '', hasLearners: true, hasTrainer: c.confirmed && !!c.trainer, ended: classHasEnded(c),
  }) || 'Pending';
  const datesChanged = [...days].sort().join() !== c.days.join();
  const timesChanged = startTime !== c.startTime || endTime !== c.endTime;
  const changed = datesChanged || timesChanged || mode !== c.mode || venue.trim() !== c.venueText;

  const send = async (title: string, change: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(getApiUrl('/api/admin/storefront-classes'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site: c.site, runId: c.runId, ...change }),
      });
      const j = await res.json().catch(() => null);
      if (!j?.success) { setError(j?.error || 'The class could not be changed. Reload the calendar and try again.'); return; }
      setDone({ title, notes: [...(j.notes || []), j.calendar?.ok === false ? `Google Calendar is not updated yet and is tried again automatically. ${j.calendar.note}` : j.calendar?.note].filter(Boolean) });
      onChanged();
    } catch {
      setError('No answer. Reload the calendar to see whether the class changed.');
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };
  const save = () => send('Class changed', {
    action: 'update',
    ...(datesChanged ? { days } : {}), ...(timesChanged ? { startTime, endTime } : {}),
    ...(mode !== c.mode ? { mode } : {}), ...(venue.trim() !== c.venueText ? { venue } : {}),
  });

  return (
    <div className="fixed inset-0 !mt-0 bg-background/80 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="storefront-class-title"
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
      <div className="card w-full max-w-2xl max-h-[90vh] flex flex-col p-6 gap-4 text-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id="storefront-class-title" className="text-lg font-semibold text-on-surface">{done ? done.title : c.courseTitle}</h3>
            <p className="text-xs text-muted">
              {c.classId} · {c.courseCode} · Non-WSQ{' '}
              {!done && <span className={`${classStatusClass(status)} font-medium px-1.5 py-0.5 rounded-full border`}>{status}</span>}
            </p>
          </div>
          {!done && c.adminUrl && <a href={c.adminUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm shrink-0">Open class page</a>}
        </div>

        {done ? (
          <ul className="list-disc pl-5 space-y-1 text-on-surface-secondary" aria-live="polite">{done.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        ) : (
          <div className="overflow-y-auto min-h-0 space-y-5">
            <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">Trainer</dt>
              <dd className="text-on-surface">{c.trainer ? c.trainer.name : 'Not assigned yet'}{c.trainer?.email && c.trainer.email !== c.trainer.name ? <span className="text-muted"> · {c.trainer.email}</span> : null}</dd>
              <dt className="text-muted">Venue</dt>
              <dd className="text-on-surface">{c.mode === 2 ? 'Online' : c.venue || 'Not set'}</dd>
              <dt className="text-muted">Meeting link</dt>
              <dd className="min-w-0">{c.meetLink
                ? <a href={c.meetLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">{c.meetLink.replace(/^https?:\/\//, '')}</a>
                : <span className="text-muted">{c.confirmed ? 'Not added yet' : 'Added once a trainer accepts'}</span>}</dd>
              <dt className="text-muted">Google Calendar</dt>
              <dd className={c.calendar.ok ? 'text-on-surface' : 'text-danger'}>{c.calendar.note || 'Not written yet'}</dd>
            </dl>

            <section className="space-y-3" aria-label="Schedule">
              <h4 className="font-semibold text-on-surface">Schedule</h4>
              <div className="flex flex-wrap gap-3">
                {days.map((d, i) => (
                  <label key={i} className="flex flex-col">
                    <span className="label">{days.length > 1 ? `Day ${i + 1}` : 'Date'}</span>
                    <input type="date" className="input w-auto" value={d} disabled={busy}
                      onChange={(e) => setDays((prev) => prev.map((x, k) => (k === i ? e.target.value : x)))} />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col"><span className="label">Start time</span>
                  <input type="time" className="input w-auto" value={startTime} disabled={busy} onChange={(e) => setStartTime(e.target.value)} /></label>
                <label className="flex flex-col"><span className="label">End time</span>
                  <input type="time" className="input w-auto" value={endTime} disabled={busy} onChange={(e) => setEndTime(e.target.value)} /></label>
                <label className="flex flex-col"><span className="label">Class type</span>
                  <select className="input w-auto" value={mode} disabled={busy} onChange={(e) => setMode(Number(e.target.value) as StorefrontMode)}>
                    {([1, 2, 3] as const).map((m) => <option key={m} value={m}>{STOREFRONT_MODE_LABEL[m]}</option>)}
                  </select></label>
              </div>
              {mode !== 2 && (
                <label className="block"><span className="label">Venue</span>
                  <input type="text" className="input w-full" value={venue} maxLength={255} disabled={busy} placeholder="Leave empty for the academy address"
                    onChange={(e) => setVenue(e.target.value)} /></label>
              )}
              {datesChanged && <p className="text-on-surface-secondary">The date on the course page moves with the class. Learners are not emailed about the new date, so tell them yourself.</p>}
              <Button size="sm" onClick={save} disabled={busy || !changed || !!ask || days.some((d) => !d)}>{busy && !ask ? 'Saving…' : 'Save changes'}</Button>
            </section>

            <section className="space-y-2" aria-label="Learners">
              <h4 className="font-semibold text-on-surface">Learners ({c.learners.length})</h4>
              <ul className="divide-y divide-default border-y border-default">
                {c.learners.map((l, i) => (
                  <li key={`${l.email}-${i}`} className="py-2 flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="text-on-surface">{l.name || l.email}</span>
                      {l.name && l.email ? <span className="ml-2 text-xs text-muted break-all">{l.email}</span> : null}
                    </span>
                    {l.email && <button type="button" disabled={busy} onClick={() => { setError(''); setAsk({ kind: 'learner', email: l.email, name: l.name || l.email }); }}
                      className="shrink-0 text-xs font-medium text-danger hover:underline disabled:opacity-50">Remove</button>}
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}

        {error && <p role="alert" className="rounded-md bg-danger-bg text-danger p-3">{error}</p>}

        {ask && !done && (
          <div className="rounded-md border border-default p-3 space-y-3" role="group" aria-label="Confirm">
            {ask.kind === 'learner'
              ? <p className="text-on-surface">Remove {ask.name} from this class? The order and any payment stay as they are.</p>
              : <>
                <p className="text-on-surface">Delete the class of {c.days.map(dayText).join(', ')}? {c.learners.length} learner{c.learners.length === 1 ? '' : 's'} will be taken off it. Their orders and payments stay as they are.</p>
                <label className="flex items-center gap-2 text-on-surface">
                  <input type="checkbox" checked={removeDate} disabled={busy} onChange={(e) => setRemoveDate(e.target.checked)} />
                  Also take this date off the course page
                </label>
              </>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setAsk(null)} autoFocus>{ask.kind === 'learner' ? 'Keep learner' : 'Keep class'}</Button>
              <Button variant="danger" size="sm" disabled={busy}
                onClick={() => (ask.kind === 'learner'
                  ? send('Learner removed', { action: 'remove_learner', learnerEmail: ask.email })
                  : send('Class deleted', { action: 'remove_class', removeDate }))}>
                {busy ? 'Working…' : ask.kind === 'learner' ? 'Remove learner' : 'Delete class'}
              </Button>
            </div>
          </div>
        )}

        <div className="flex justify-between gap-2">
          {!done && !ask ? <Button variant="danger" size="sm" disabled={busy} onClick={() => { setError(''); setAsk({ kind: 'class' }); }}>Delete class</Button> : <span />}
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose} autoFocus>Close</Button>
        </div>
      </div>
    </div>
  );
};

export default StorefrontClassDialog;
