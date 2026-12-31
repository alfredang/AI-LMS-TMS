import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getLocalYMD } from '@/lib/dateHelpers';
import { getApiUrl } from '@/lib/urlHelpers';
import { Button } from '../ui/Button';

type Course = { id: string; title: string; code: string };
type Run = { id: string; startDate: string; endDate: string };
type Session = { key: number; date: string; start: string; end: string; mode: string };
export type SavedTentativeClass = { runId: string; startDate: string; warning?: string };

const venueFields = [
  { name: 'block', label: 'Block' },
  { name: 'street', label: 'Street' },
  { name: 'building', label: 'Building' },
  { name: 'floor', label: 'Floor', pattern: '[0-9]{1,3}' },
  { name: 'unit', label: 'Unit', pattern: '[0-9]{1,6}' },
  { name: 'postalCode', label: 'Postal code', pattern: '[0-9]{6}' },
] as const;
const formatDate = (date: string) => date.split('-').reverse().join('/');

async function readResult(response: Response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}

export default function TentativeClassModal({ onClose, onSaved }: {
  onClose: () => void;
  onSaved: (saved: SavedTentativeClass) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requestId = useRef<string | null>(null);
  const nextSessionKey = useRef(1);
  const submitting = useRef(false);
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [courseSearch, setCourseSearch] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState('');
  const [kind, setKind] = useState<'existing' | 'new'>('existing');
  const [classType, setClassType] = useState('Physical');
  const [sessions, setSessions] = useState<Session[]>([{ key: 0, date: '', start: '', end: '', mode: '1' }]);
  const [loadingCourses, setLoadingCourses] = useState(true);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [loadingError, setLoadingError] = useState('');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const today = getLocalYMD(new Date());

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingCourses(true);
    setLoadingError('');
    fetch(getApiUrl('/api/admin/tentative-classes'), { signal: controller.signal })
      .then(readResult)
      .then(result => setCourses(result.courses))
      .catch(error => { if (!controller.signal.aborted) setLoadingError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingCourses(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!courseId) return;
    const controller = new AbortController();
    setLoadingRuns(true);
    setLoadingError('');
    fetch(getApiUrl(`/api/admin/tentative-classes?courseId=${encodeURIComponent(courseId)}`), { signal: controller.signal })
      .then(readResult)
      .then(result => setRuns(result.runs))
      .catch(error => { if (!controller.signal.aborted) setLoadingError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRuns(false); });
    return () => controller.abort();
  }, [courseId, reload]);

  function changeCourse(id: string) {
    setCourseId(id);
    setRuns([]);
    setRunId('');
    setLoadingRuns(Boolean(id));
    setSaveError('');
  }

  function changeSession(key: number, update: Partial<Session>) {
    setSessions(current => current.map(session => session.key === key ? { ...session, ...update } : session));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    requestId.current ??= window.crypto.randomUUID();
    const run = kind === 'existing' ? { kind, runId } : {
      kind, classType,
      venue: Object.fromEntries(venueFields.map(field => [field.name, text(field.name)])),
      sessions: sessions.map(({ date, start, end, mode }) => ({ date, start, end, mode })),
    };
    submitting.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const response = await fetch(getApiUrl('/api/admin/tentative-classes'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: requestId.current, courseId, run, companyName: text('companyName'),
          companyUen: text('companyUen'), contactName: text('contactName'), contactEmail: text('contactEmail'),
          contactPhone: text('contactPhone'), quantity: Number(text('quantity')),
        }),
      });
      onSaved(await readResult(response));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save the booking.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const search = courseSearch.trim().toLowerCase();
  const matchingCourses = courses.filter(course => course.id === courseId || `${course.title} ${course.code}`.toLowerCase().includes(search));

  return (
    <dialog ref={dialog} aria-labelledby="tentative-title" className="m-auto w-[min(94vw,48rem)] max-h-[90dvh] rounded-xl border border-default bg-surface p-0 text-on-surface shadow-xl backdrop:bg-background/75"
      onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}>
      <form onSubmit={save} className="flex min-h-0 max-h-[90dvh] flex-col">
        <div className="border-b border-default px-5 py-4">
          <h2 id="tentative-title" className="text-lg font-semibold">Add Tentative Class</h2>
        </div>
        <div className="overflow-y-auto px-5 py-4">
          <fieldset disabled={saving} className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="sm:col-span-2">Find a course
                <input className="input mt-1 w-full" type="search" placeholder="Course title or TGS code"
                  value={courseSearch} onChange={event => setCourseSearch(event.target.value)} />
              </label>
              <div className="sm:col-span-2">
                <label htmlFor="tentative-course">Course</label>
                <select id="tentative-course" className="input mt-1 w-full" required value={courseId}
                  onChange={event => changeCourse(event.target.value)} disabled={loadingCourses}>
                  <option value="">{loadingCourses ? 'Loading courses…' : 'Select a course'}</option>
                  {matchingCourses.map(course => <option key={course.id} value={course.id}>{course.title} · {course.code}</option>)}
                </select>
              </div>
            </div>
            <fieldset className="rounded-lg border border-default p-3">
              <legend className="px-1 font-semibold">Course run</legend>
              <div className="mb-3 flex flex-wrap gap-x-5 gap-y-2">
                <label className="flex items-center gap-2">
                  <input type="radio" name="runKind" checked={kind === 'existing'} onChange={() => setKind('existing')} />
                  Use existing SSG run
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="runKind" checked={kind === 'new'} onChange={() => setKind('new')} />
                  Publish new SSG run
                </label>
              </div>
              {loadingError && <p role="alert" className="mb-2 text-sm text-danger">{loadingError}</p>}
              {kind === 'existing' ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-52 flex-1">
                    <label htmlFor="tentative-run">SSG course run</label>
                    <select id="tentative-run" className="input mt-1 w-full" required value={runId} disabled={!courseId || loadingRuns}
                      onChange={event => setRunId(event.target.value)}>
                      <option value="">{loadingRuns ? 'Checking SSG…' : courseId && !loadingError && !runs.length ? 'No upcoming SSG runs' : 'Select a run'}</option>
                      {runs.map(run => <option key={run.id} value={run.id}>
                        {formatDate(run.startDate)}{run.endDate !== run.startDate && ` – ${formatDate(run.endDate)}`} · Run {run.id}
                      </option>)}
                    </select>
                  </div>
                  <Button type="button" size="sm" variant="outline" disabled={!courseId || loadingRuns}
                    onClick={() => { setRunId(''); setRuns([]); setLoadingRuns(true); setReload(value => value + 1); }}>
                    Reload runs
                  </Button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="block" htmlFor="tentative-arrangement">Class arrangement</label>
                    <select id="tentative-arrangement" className="input mt-1 w-full sm:w-52" value={classType} onChange={event => setClassType(event.target.value)}>
                      {['Physical', 'Virtual', 'Hybrid', 'External'].map(mode => <option key={mode}>{mode}</option>)}
                    </select>
                  </div>
                  <fieldset className="grid gap-2 sm:grid-cols-3">
                    <legend className="mb-1 text-sm font-medium">SSG venue</legend>
                    {venueFields.map(field => (
                      <label key={field.name} className="text-sm">{field.label}
                        <input className="input mt-1 w-full" name={field.name}
                          required={'pattern' in field} pattern={'pattern' in field ? field.pattern : undefined}
                          inputMode={'pattern' in field ? 'numeric' : 'text'} maxLength={field.name === 'block' ? 30 : 200} />
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Teaching sessions (Singapore time)</legend>
                    {sessions.map((session, i) => (
                      <div key={session.key} className="grid grid-cols-2 items-end gap-2 rounded-md bg-surface-elevated p-2 sm:grid-cols-[1.3fr_1fr_1fr_1.5fr_auto]">
                        <label className="text-sm">Date
                          <input type="date" aria-label={`Session ${i + 1} date`} className="input mt-1 w-full" required min={today}
                            value={session.date} onChange={event => changeSession(session.key, { date: event.target.value })} />
                        </label>
                        <label className="text-sm">Start
                          <input type="time" aria-label={`Session ${i + 1} start time`} className="input mt-1 w-full" required
                            value={session.start} onChange={event => changeSession(session.key, { start: event.target.value })} />
                        </label>
                        <label className="text-sm">End
                          <input type="time" aria-label={`Session ${i + 1} end time`} className="input mt-1 w-full" required
                            value={session.end} onChange={event => changeSession(session.key, { end: event.target.value })} />
                        </label>
                        <label className="text-sm">Training mode
                          <select aria-label={`Session ${i + 1} training mode`} className="input mt-1 w-full" value={session.mode}
                            onChange={event => changeSession(session.key, { mode: event.target.value })}>
                            <option value="1">Classroom</option>
                            <option value="9">Live online</option>
                            <option value="5">Practical</option>
                            <option value="8">Assessment</option>
                          </select>
                        </label>
                        <Button type="button" size="sm" variant="ghost" disabled={sessions.length === 1}
                          aria-label={`Remove session ${i + 1}`} onClick={() => setSessions(current => current.filter(row => row.key !== session.key))}>
                          Remove
                        </Button>
                      </div>
                    ))}
                    <Button type="button" variant="outline" size="sm" disabled={sessions.length >= 100} onClick={() => {
                      const next = { key: nextSessionKey.current++, date: '', start: '', end: '', mode: classType === 'Virtual' ? '9' : '1' };
                      setSessions(current => [...current, next]);
                    }}>Add session</Button>
                  </fieldset>
                </div>
              )}
            </fieldset>
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-2 font-semibold">Corporate booking</legend>
              <label>Company name<input className="input mt-1 w-full" name="companyName" required maxLength={200} /></label>
              <label>Company UEN (optional)<input className="input mt-1 w-full" name="companyUen" maxLength={30} /></label>
              <label>Contact name<input className="input mt-1 w-full" name="contactName" required maxLength={200} /></label>
              <label>Contact email<input className="input mt-1 w-full" name="contactEmail" type="email" required maxLength={254} />
                <span className="block mt-1 text-xs text-muted">This address is included on the Google event when the booking appears on Admin Calendar.</span>
              </label>
              <label>Contact phone (optional)<input className="input mt-1 w-full" name="contactPhone" type="tel" maxLength={50} /></label>
              <label>Seats to reserve<input className="input mt-1 w-full" name="quantity" type="number" required min={1} max={10000} defaultValue={1} /></label>
            </fieldset>
          </fieldset>
          {saveError && <p role="alert" className="mt-4 rounded-md bg-danger-bg p-3 text-sm text-danger">{saveError}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-default px-5 py-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving || !courseId || (kind === 'existing' && (!runId || loadingRuns))}>
            {saving ? 'Saving…' : kind === 'new' ? 'Publish and save booking' : 'Save tentative booking'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
