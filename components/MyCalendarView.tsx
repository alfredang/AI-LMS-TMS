/**
 * MyCalendarView — the Trainer Calendar and the Learner Calendar (renamed from
 * "My Calendar", 2026-12-14).
 *
 * Read-only calendar of the CURRENT user's own CONFIRMED classes (trainer: assigned
 * runs; learner: classes they are a member of), past, current and upcoming, one
 * chip per (course run, session day). Data: /api/calendar/my-events (rule:
 * lib/calendar/myCalendarRule.ts). Clicking a day opens a details popup for that
 * day: for each class, the course code and title, course run ID, time, mode of
 * training, venue, Google Meet link, trainers, sessions, (Trainer Calendar) learners
 * and Go to Class. On the Trainer Calendar, clicking a class chip opens the class popup: course and class facts, trainers, the
 * learner table (/api/calendar/class-info) and a Go to Class button that opens the
 * class page, as from My Classes (user request, 2026-12-14). The Learner Calendar
 * keeps the day popup for both clicks, with each class's trainers, its sessions
 * and a Go to Class button that opens the learner's class page (user requests,
 * 2026-12-14). Both popups read /api/calendar/class-info, which gives a learner the
 * trainers' names and the sessions but never the other learners.
 *
 * Looks the same as the Admin Calendar: both are built from
 * components/calendar/ClassCalendarKit (header, toolbar, grid theme, event chips).
 *
 * This view is rendered from a switch in TrainerLayout/LearnerLayout, so it
 * unmounts on every navigation away. Events therefore go through
 * lib/calendar/myEventsCache, which outlives the mount and keeps them per calendar
 * month: what was already seen paints INSTANTLY (in any view: Day, Week, Month,
 * List) and is only checked again in the background, and the months either side
 * are fetched ahead so Prev and Next paint from the cache too.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin, { type DateClickArg } from '@fullcalendar/interaction';
import type { DatesSetArg, EventClickArg, EventInput } from '@fullcalendar/core';
import { getApiUrl } from '@/lib/urlHelpers';
import { useLms } from '@contexts/LmsContext';
import { courseService } from '@lib/services/courseService';
import { sameClassOf, trainerClashes } from '@lib/trainers/trainerClashOverlap';
import type { Course } from '@app-types/index';
import {
  type MyClassEvent,
  type RangeLoader,
  fetchEvents,
  loadMonths,
  prefetchAround,
  readRange,
} from '@/lib/calendar/myEventsCache';
import {
  CALENDAR_DEFAULTS,
  CalendarCard,
  CalendarPageHeader,
  CalendarTheme,
  CalendarToolbar,
  type CalendarViewKey,
  classClashNote,
  classDayLabel,
  classEventClassNames,
  classEventSubtitle,
  classEventTitle,
  renderClassEventContent,
  classStatusClass,
  type SessionAttendance,
  SessionAttendancePanel,
  to24h,
  viewKeyOf,
  withPublicHolidays,
} from './calendar/ClassCalendarKit';
import { publicHolidayOn, publicHolidayLabel } from '@lib/calendar/publicHolidays';

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The dimmed backdrop behind both popups. */
const BACKDROP = 'fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4';

/** Status pill beside a class in the day popup, in the chip colours. */
const StatusPill: React.FC<{ status: string }> = ({ status }) => (
  <span className={`${classStatusClass(status)} shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border`}>{status}</span>
);

/** Mode of training, venue and Google Meet link of one class day. */
const ClassFacts: React.FC<{ ev: MyClassEvent }> = ({ ev }) => {
  const modes = (ev.modesOfTraining || []).join(', ');
  return (
    <dl className="mt-1.5 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
      <dt className="text-muted">Mode</dt>
      <dd className="text-on-surface-secondary">{ev.classType || 'Physical'}{modes ? ` (${modes})` : ''}</dd>
      <dt className="text-muted">Venue</dt>
      <dd className="text-on-surface-secondary break-words">{ev.venue || '—'}</dd>
      <dt className="text-muted">Google Meet</dt>
      <dd className="min-w-0">
        {ev.virtualMeetingLink ? (
          <a href={ev.virtualMeetingLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">
            {ev.virtualMeetingLink.replace(/^https?:\/\//, '')}
          </a>
        ) : <span className="text-muted">Not added yet</span>}
      </dd>
    </dl>
  );
};

interface ClassSession {
  date: string; // YYYY-MM-DD
  startTime: string;
  endTime: string;
  modeOfTraining: string;
  title: string;
  /** Once the session has started: SSG e-attendance, Manual Attendance, trainer check-in. */
  attendance?: SessionAttendance | null;
}

/** /api/calendar/class-info: one class for the calendar popups. */
interface ClassInfo {
  courseRunUuid: string;
  courseRunId: string;
  courseId: string;
  courseTitle: string;
  courseCode: string;
  classStatus: string;
  startDate: string | null; // YYYY-MM-DD
  endDate: string | null;
  classType: string;
  venue: string | null;
  virtualMeetingLink: string | null;
  trainers: Array<{ name: string; email: string | null }>;
  sessions: ClassSession[];
  learners: Array<{ name: string; email: string; enrolmentId: string; enrolmentStatus: string; phone: string }>;
}

/** YYYY-MM-DD → "29 Dec 2026". */
const shortDate = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

/** "Day 2/2 · 09:15–18:00 · 3 sessions" for one class day. */
const dayLine = (ev: MyClassEvent): string =>
  `Day ${ev.dayNumber}/${ev.totalDays}`
  + (to24h(ev.startTime) ? ` · ${to24h(ev.startTime)}–${to24h(ev.endTime)}` : '')
  + (ev.sessionCount > 1 ? ` · ${ev.sessionCount} sessions` : '');

/**
 * The class's sessions, one row each, the clicked day's rows highlighted. Under each session
 * that has started, its attendance (user rule, 2026-12-14): the Trainer check-in tick and,
 * per learner, Present / SSG e-Attendance / Manual Attendance ticks (a learner sees only
 * their own row).
 */
const SessionsTable: React.FC<{ sessions: ClassSession[]; highlightDate: string; asLearner?: boolean }> = ({ sessions, highlightDate, asLearner = false }) => {
  if (sessions.length === 0) return <p className="text-xs text-muted">No sessions added yet.</p>;
  const days = Array.from(new Set(sessions.map((x) => x.date)));
  return (
    <div className="overflow-auto max-h-96 border border-default rounded-md">
      <table className="table w-full text-xs">
        <thead>
          <tr>
            <th className="text-left px-2 py-1.5">Day</th>
            <th className="text-left px-2 py-1.5">Date</th>
            <th className="text-left px-2 py-1.5">Time</th>
            <th className="text-left px-2 py-1.5">Mode</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((x, i) => {
            const today = x.date === highlightDate;
            return (
              <React.Fragment key={`${x.date}|${x.startTime}|${i}`}>
                <tr className={`border-t border-default ${today ? 'bg-primary/10 font-medium' : ''}`}>
                  <td className="px-2 py-1.5 text-muted">{days.indexOf(x.date) + 1}</td>
                  <td className="px-2 py-1.5 text-on-surface whitespace-nowrap">
                    {new Date(`${x.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
                  </td>
                  <td className="px-2 py-1.5 text-on-surface whitespace-nowrap">
                    {to24h(x.startTime) ? `${to24h(x.startTime)}–${to24h(x.endTime)}` : '—'}
                  </td>
                  <td className="px-2 py-1.5 text-on-surface-secondary">{x.modeOfTraining || '—'}</td>
                </tr>
                {x.attendance && (
                  <tr className={today ? 'bg-primary/5' : ''}>
                    <td />
                    <td colSpan={3} className="px-2 pb-2">
                      <SessionAttendancePanel attendance={x.attendance} asLearner={asLearner} />
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

/** The class's learners (trainers and staff only): name, enrolment ID, status, tel, email. */
const LearnersTable: React.FC<{ learners: ClassInfo['learners'] }> = ({ learners }) => (
  <div className="overflow-x-auto border border-default rounded-md">
    <table className="table w-full text-xs">
      <thead>
        <tr>
          <th className="text-left px-2 py-1.5">#</th>
          <th className="text-left px-2 py-1.5">Name</th>
          <th className="text-left px-2 py-1.5">Enrolment ID</th>
          <th className="text-left px-2 py-1.5">Status</th>
          <th className="text-left px-2 py-1.5">Tel</th>
          <th className="text-left px-2 py-1.5">Email</th>
        </tr>
      </thead>
      <tbody>
        {learners.map((l, i) => (
          <tr key={`${l.email}|${i}`} className="border-t border-default">
            <td className="px-2 py-1.5 text-muted">{i + 1}</td>
            <td className="px-2 py-1.5 text-on-surface">{l.name || '—'}</td>
            <td className="px-2 py-1.5 font-mono text-on-surface-secondary">{l.enrolmentId || '—'}</td>
            <td className="px-2 py-1.5 text-on-surface-secondary">{l.enrolmentStatus || '—'}</td>
            <td className="px-2 py-1.5 text-on-surface-secondary whitespace-nowrap">
              {l.phone ? <a href={`tel:${l.phone.replace(/\s+/g, '')}`} className="hover:underline">{l.phone}</a> : '—'}
            </td>
            <td className="px-2 py-1.5 break-all">
              {l.email ? <a href={`mailto:${l.email}`} className="text-primary hover:underline">{l.email}</a> : '—'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Red note on a class day that clashes with another of the trainer's classes. */
const ClashNote: React.FC<{ runIds: string[] | undefined }> = ({ runIds }) =>
  runIds && runIds.length ? (
    <p className="mt-1.5 text-xs text-danger bg-danger-bg border border-danger rounded px-2 py-1">
      ⚠ Clash: you have another class at the same time (run {runIds.join(', run ')}). A trainer teaches one class at a time; ask the admin to reassign one of them.
    </p>
  ) : null;

/** Trainer names of a class, or a plain note when it has none. */
const trainerNames = (info: ClassInfo | undefined | null): React.ReactNode =>
  !info ? <span className="text-muted">…</span>
    : info.trainers.length ? info.trainers.map((t) => t.name).join(', ')
    : <span className="text-muted">No trainer assigned</span>;

interface MyCalendarViewProps {
  role: 'trainer' | 'learner';
}

const MyCalendarView: React.FC<MyCalendarViewProps> = ({ role }) => {
  const { currentUser, loadCourseData } = useLms();
  const userId = currentUser?.id ? String(currentUser.id) : '';
  const calRef = useRef<FullCalendar>(null);

  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [title, setTitle] = useState('');
  const [view, setView] = useState<CalendarViewKey>('month');
  const [events, setEvents] = useState<MyClassEvent[]>([]);
  // Only true when there is nothing cached to show — a background revalidation
  // of an already-painted range must not blank the grid or flash the spinner.
  const [loading, setLoading] = useState(false);
  const [dayModal, setDayModal] = useState<string | null>(null); // YYYY-MM-DD
  // Trainer Calendar: the class popup (one class day) and its fetched details.
  const [classModal, setClassModal] = useState<MyClassEvent | null>(null);
  const [classInfo, setClassInfo] = useState<ClassInfo | null>(null);
  const [classInfoError, setClassInfoError] = useState('');
  // Go to Class (both calendars): the run being opened, and an error for one run.
  const [goingToClass, setGoingToClass] = useState<string | null>(null);
  const [goToClassError, setGoToClassError] = useState<{ runUuid: string; message: string } | null>(null);
  const classInfoReq = useRef(0);
  // Learner Calendar: class-info per run for the day popup (trainers, sessions).
  const [infoByRun, setInfoByRun] = useState<Record<string, ClassInfo | 'error'>>({});

  const handleDatesSet = useCallback((arg: DatesSetArg) => {
    // FullCalendar's end is exclusive; the API takes an inclusive end date.
    const start = arg.startStr.slice(0, 10);
    const end = addDays(arg.endStr.slice(0, 10), -1);
    setRange((prev) => (prev && prev.start === start && prev.end === end ? prev : { start, end }));
    setTitle(arg.view.title);
    setView(viewKeyOf(arg.view.type));
  }, []);

  // Paint from cache first, then check again in the background. The cache is
  // module-level, so it survives this component unmounting when the user visits
  // another page, and it is kept per month, so every view shares it.
  useEffect(() => {
    if (!userId || !range) return;
    let alive = true;

    const load: RangeLoader = (start, end) =>
      fetchEvents(getApiUrl(`/api/calendar/my-events?${new URLSearchParams({ role, start, end })}`));

    const snapshot = readRange(userId, role, range.start, range.end);
    setEvents(snapshot.events);
    // The spinner only while a month on screen has never been loaded: checking an
    // already-painted month again must not blank the grid or flash it.
    setLoading(!snapshot.complete);

    const wanted = [...snapshot.missing, ...snapshot.stale];
    const refreshed = wanted.length === 0
      ? Promise.resolve()
      : loadMonths(userId, role, wanted, load)
          .then(() => { if (alive) setEvents(readRange(userId, role, range.start, range.end).events); })
          .catch(() => undefined); // keep what the cache had; the next visit retries

    void refreshed.then(() => {
      if (!alive) return;
      setLoading(false);
      // After the months on screen, so the fetch ahead never delays them.
      prefetchAround(userId, role, range.start, range.end, load);
    });

    return () => { alive = false; };
  }, [userId, role, range]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, MyClassEvent[]>();
    for (const ev of events) {
      const list = map.get(ev.date);
      if (list) list.push(ev); else map.set(ev.date, [ev]);
    }
    return map;
  }, [events]);

  // Trainer Calendar: the trainer's own classes that meet at the same time on one
  // day (user rule, 2026-12-14: a trainer teaches one class at a time), keyed
  // `${runUuid}|${date}` → the other run IDs.
  const clashes = useMemo(() => (role !== 'trainer' ? new Map<string, string[]>() : trainerClashes(events.map((ev) => ({
    key: `${ev.courseRunUuid}|${ev.date}`,
    runId: ev.courseRunId,
    date: ev.date,
    startTime: to24h(ev.startTime) || '',
    endTime: to24h(ev.endTime) || '',
    trainers: ['me'],
    ...sameClassOf(ev),
  })))), [role, events]);

  const fcEvents = useMemo<EventInput[]>(() => events.map((ev) => {
    const t = to24h(ev.startTime);
    const te = to24h(ev.endTime);
    return {
      id: `${ev.courseRunUuid}|${ev.date}`,
      title: classEventTitle(ev.courseRunId, ev.courseTitle),
      start: t ? `${ev.date}T${t}` : ev.date,
      end: t && te ? `${ev.date}T${te}` : undefined,
      allDay: !t,
      classNames: classEventClassNames(ev.classStatus, clashes.has(`${ev.courseRunUuid}|${ev.date}`) ? 'tms-ev-clash' : ''),
      extendedProps: {
        date: ev.date, ev,
        dayLabel: classDayLabel(ev.dayNumber, ev.totalDays),
        subtitle: classEventSubtitle((ev.trainerNames || '').split(','), ev.learnerCount),
        clashNote: classClashNote(clashes.get(`${ev.courseRunUuid}|${ev.date}`)),
      },
    };
  }), [events, clashes]);
  const calendarEvents = useMemo(() => withPublicHolidays(fcEvents), [fcEvents]);

  const openClass = useCallback((ev: MyClassEvent) => {
    const req = ++classInfoReq.current;
    setDayModal(null);
    setClassModal(ev);
    setClassInfo(null);
    setClassInfoError('');
    setGoToClassError(null);
    fetch(getApiUrl(`/api/calendar/class-info?courseRunUuid=${encodeURIComponent(ev.courseRunUuid)}`))
      .then((r) => r.json())
      .then((d) => {
        if (req !== classInfoReq.current) return;
        if (d?.success) setClassInfo(d.data as ClassInfo);
        else setClassInfoError(d?.error || 'Could not load the class details.');
      })
      .catch(() => { if (req === classInfoReq.current) setClassInfoError('Could not load the class details.'); });
  }, []);

  const closeClass = useCallback(() => {
    classInfoReq.current++;
    setClassModal(null);
    setClassInfo(null);
  }, []);

  // Open the class page with the same class object My Classes opens: a trainer's
  // assigned classes (trainer-search), a learner's enrolled classes (enrolled).
  const goToClass = useCallback(async (ev: MyClassEvent) => {
    if (!userId) return;
    setGoingToClass(ev.courseRunUuid);
    setGoToClassError(null);
    try {
      const list: Course[] = (role === 'trainer'
        ? await courseService.getTrainerCourses(userId)
        : await courseService.getEnrolledCourses(userId)) || [];
      const course = list.find((c) => String(c.courseRunId || '') === ev.courseRunUuid);
      if (!course) {
        setGoToClassError({ runUuid: ev.courseRunUuid, message: 'This class is not in My Classes yet, so its class page cannot be opened from here.' });
        return;
      }
      setClassModal(null);
      setDayModal(null);
      await loadCourseData(course);
    } catch {
      setGoToClassError({ runUuid: ev.courseRunUuid, message: 'Could not open the class. Please try again.' });
    } finally {
      setGoingToClass(null);
    }
  }, [role, userId, loadCourseData]);

  const onEventClick = useCallback((arg: EventClickArg) => {
    arg.jsEvent.preventDefault();
    if (arg.event.extendedProps.publicHoliday) return;
    const ev = arg.event.extendedProps.ev as MyClassEvent | undefined;
    if (role === 'trainer' && ev) { openClass(ev); return; }
    setDayModal(String(arg.event.extendedProps.date || arg.event.startStr.slice(0, 10)));
  }, [role, openClass]);
  const onDateClick = useCallback((arg: DateClickArg) => {
    const iso = arg.dateStr.slice(0, 10);
    if ((eventsByDate.get(iso) || []).length > 0) setDayModal(iso);
  }, [eventsByDate]);

  const modalEvents = dayModal ? (eventsByDate.get(dayModal) || []) : [];
  const dayHoliday = dayModal ? publicHolidayOn(dayModal) : undefined;

  useEffect(() => {
    if (!dayModal) return;
    for (const ev of eventsByDate.get(dayModal) || []) {
      const id = ev.courseRunUuid;
      if (infoByRun[id]) continue;
      fetch(getApiUrl(`/api/calendar/class-info?courseRunUuid=${encodeURIComponent(id)}`))
        .then((r) => r.json())
        .then((d) => setInfoByRun((prev) => ({ ...prev, [id]: d?.success ? (d.data as ClassInfo) : 'error' })))
        .catch(() => setInfoByRun((prev) => ({ ...prev, [id]: 'error' })));
    }
  }, [role, dayModal, eventsByDate, infoByRun]);

  return (
    <div className="space-y-4">
      <CalendarTheme />
      <CalendarPageHeader title={role === 'trainer' ? 'Trainer Calendar' : 'Learner Calendar'} loading={loading} />

      <CalendarCard>
        <CalendarToolbar calRef={calRef} title={title} view={view} />
        <FullCalendar
          ref={calRef}
          {...CALENDAR_DEFAULTS}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView="dayGridMonth"
          events={calendarEvents}
          eventContent={renderClassEventContent}
          datesSet={handleDatesSet}
          eventClick={onEventClick}
          dateClick={onDateClick}
          noEventsContent="No classes in this period."
        />
      </CalendarCard>

      {/* Day details popup */}
      {dayModal && (
        <div className={BACKDROP} onClick={() => setDayModal(null)}>
          <div className={`bg-surface rounded-lg shadow-xl w-full max-w-3xl border border-default max-h-[85vh] overflow-auto`} onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-default flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-on-surface">
                {new Date(dayModal + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                {dayHoliday ? <span className="ml-2 text-sm font-medium text-danger">· {publicHolidayLabel(dayHoliday)} (public holiday)</span> : null}
              </h3>
              <button type="button" onClick={() => setDayModal(null)} className="text-muted hover:text-on-surface text-xl leading-none" aria-label="Close">×</button>
            </div>
            {modalEvents.length === 0 ? (
              <div className="px-4 py-8 text-sm text-muted text-center">No classes on this day.</div>
            ) : (
              <ul className="divide-y divide-default">
                {modalEvents.map((ev) => (
                  <li key={`${ev.courseRunUuid}|${ev.date}`} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-medium text-on-surface">{ev.courseCode} · {ev.courseTitle}</p>
                      <StatusPill status={ev.classStatus} />
                    </div>
                    <p className="text-xs text-muted mt-1">
                      {dayLine(ev)}
                      {` · Run ${ev.courseRunId}`}
                    </p>
                    <ClashNote runIds={clashes.get(`${ev.courseRunUuid}|${ev.date}`)} />
                    <ClassFacts ev={ev} />
                    {(() => {
                      const info = infoByRun[ev.courseRunUuid];
                      if (info === 'error') return <p className="mt-2 text-xs text-muted">The trainer and session details could not be loaded.</p>;
                      return (
                        <div className="mt-2 space-y-2">
                          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
                            <dt className="text-muted">Trainer{info && info.trainers.length > 1 ? 's' : ''}</dt>
                            <dd className="text-on-surface-secondary">{trainerNames(info)}</dd>
                          </dl>
                          <div>
                            <p className="text-xs font-semibold text-on-surface mb-1">Sessions{info ? ` (${info.sessions.length})` : ''}</p>
                            {info ? <SessionsTable sessions={info.sessions} highlightDate={ev.date} asLearner={role === 'learner'} /> : <p className="text-xs text-muted">Loading sessions…</p>}
                          </div>
                          {role === 'trainer' && (
                            <div>
                              <p className="text-xs font-semibold text-on-surface mb-1">Learners{info ? ` (${info.learners.length})` : ''}</p>
                              {!info ? <p className="text-xs text-muted">Loading learners…</p>
                                : info.learners.length ? <LearnersTable learners={info.learners} />
                                : <p className="text-xs text-muted">No learners in this class yet.</p>}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {(
                      <div className="mt-2 flex items-center justify-end gap-3 flex-wrap">
                        {goToClassError?.runUuid === ev.courseRunUuid && <p className="text-xs text-danger mr-auto">{goToClassError.message}</p>}
                        <button type="button" className="btn btn-primary" onClick={() => void goToClass(ev)} disabled={!!goingToClass}>
                          {goingToClass === ev.courseRunUuid ? 'Opening…' : 'Go to Class'}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Class popup (Trainer Calendar): course and class facts, trainers, learners, Go to Class */}
      {classModal && (
        <div className={BACKDROP} onClick={closeClass}>
          <div className="bg-surface rounded-lg shadow-xl w-full max-w-3xl border border-default max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-default flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-on-surface">
                {new Date(classModal.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
              </h3>
              <button type="button" onClick={closeClass} className="text-muted hover:text-on-surface text-xl leading-none" aria-label="Close">×</button>
            </div>

            <div className="px-5 py-4 overflow-auto space-y-4">
              <div>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-base font-semibold text-on-surface">{classModal.courseCode} · {classModal.courseTitle}</p>
                  <StatusPill status={classModal.classStatus} />
                </div>
                <p className="text-xs text-muted mt-1">{dayLine(classModal)}</p>
                <ClashNote runIds={clashes.get(`${classModal.courseRunUuid}|${classModal.date}`)} />
              </div>

              <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted">Course run ID</dt>
                <dd className="text-on-surface font-mono">{classModal.courseRunId || '—'}</dd>
                <dt className="text-muted">Course title</dt>
                <dd className="text-on-surface break-words">{classModal.courseTitle || '—'}</dd>
                <dt className="text-muted">Course code</dt>
                <dd className="text-on-surface font-mono">{classModal.courseCode || '—'}</dd>
                <dt className="text-muted">Class dates</dt>
                <dd className="text-on-surface">
                  {classInfo?.startDate
                    ? `${shortDate(classInfo.startDate)}${classInfo.endDate && classInfo.endDate !== classInfo.startDate ? ` – ${shortDate(classInfo.endDate)}` : ''}`
                    : '—'}
                  <span className="text-muted"> ({classModal.totalDays} day{classModal.totalDays === 1 ? '' : 's'})</span>
                </dd>
                <dt className="text-muted">Mode of training</dt>
                <dd className="text-on-surface">
                  {classModal.classType || 'Physical'}
                  {(classModal.modesOfTraining || []).length ? <span className="text-muted"> ({classModal.modesOfTraining.join(', ')})</span> : null}
                </dd>
                <dt className="text-muted">Venue</dt>
                <dd className="text-on-surface break-words">{classModal.venue || '—'}</dd>
                <dt className="text-muted">Google Meet</dt>
                <dd className="min-w-0">
                  {classModal.virtualMeetingLink ? (
                    <a href={classModal.virtualMeetingLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">
                      {classModal.virtualMeetingLink.replace(/^https?:\/\//, '')}
                    </a>
                  ) : <span className="text-muted">Not added yet</span>}
                </dd>
                <dt className="text-muted">Trainers</dt>
                <dd className="text-on-surface">{trainerNames(classInfo)}</dd>
              </dl>

              <div>
                <h4 className="text-sm font-semibold text-on-surface mb-1.5">
                  Sessions{classInfo ? ` (${classInfo.sessions.length})` : ''}
                </h4>
                {classInfoError ? null
                  : classInfo ? <SessionsTable sessions={classInfo.sessions} highlightDate={classModal.date} asLearner={role === 'learner'} />
                  : <p className="text-sm text-muted">Loading sessions…</p>}
              </div>

              <div>
                <h4 className="text-sm font-semibold text-on-surface mb-1.5">
                  Learners{classInfo ? ` (${classInfo.learners.length})` : ''}
                </h4>
                {classInfoError ? (
                  <p className="text-sm text-danger">{classInfoError}</p>
                ) : !classInfo ? (
                  <p className="text-sm text-muted">Loading learners…</p>
                ) : classInfo.learners.length === 0 ? (
                  <p className="text-sm text-muted">No learners in this class yet.</p>
                ) : (
                  <LearnersTable learners={classInfo.learners} />
                )}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-default flex items-center justify-end gap-2 flex-wrap">
              {goToClassError?.runUuid === classModal.courseRunUuid && <p className="text-xs text-danger mr-auto">{goToClassError.message}</p>}
              <button type="button" className="btn btn-outline" onClick={closeClass}>Close</button>
              <button type="button" className="btn btn-primary" onClick={() => void goToClass(classModal)} disabled={!!goingToClass}>
                {goingToClass === classModal.courseRunUuid ? 'Opening…' : 'Go to Class'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MyCalendarView;
