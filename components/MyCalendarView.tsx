/**
 * MyCalendarView — the Trainer Calendar and the Learner Calendar (renamed from
 * "My Calendar", 2026-12-14).
 *
 * Read-only calendar of the CURRENT user's own CONFIRMED classes (trainer: assigned
 * runs; learner: classes they are a member of), past, current and upcoming, one
 * chip per (course run, session day). Data: /api/calendar/my-events (rule:
 * lib/calendar/myCalendarRule.ts). Clicking a chip or a day opens a details popup
 * for that day: course code and title, course run ID, time, mode of training,
 * venue and the Google Meet link.
 *
 * Looks the same as the Admin Calendar: both are built from
 * components/calendar/ClassCalendarKit (header, toolbar, grid theme, event chips).
 *
 * This view is rendered from a switch in TrainerLayout/LearnerLayout, so it
 * unmounts on every navigation away. Fetched ranges therefore go through
 * lib/calendar/myEventsCache, which outlives the mount: a range already seen
 * paints INSTANTLY from cache and only revalidates in the background.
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
import {
  type MyClassEvent,
  cacheKey,
  fetchRange as fetchCachedRange,
  getCached,
  isStale,
} from '@/lib/calendar/myEventsCache';
import {
  CALENDAR_DEFAULTS,
  CalendarCard,
  CalendarPageHeader,
  CalendarTheme,
  CalendarToolbar,
  type CalendarViewKey,
  classEventClassNames,
  classEventTitle,
  classStatusClass,
  to24h,
  viewKeyOf,
} from './calendar/ClassCalendarKit';

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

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

interface MyCalendarViewProps {
  role: 'trainer' | 'learner';
}

const MyCalendarView: React.FC<MyCalendarViewProps> = ({ role }) => {
  const { currentUser } = useLms();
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

  const handleDatesSet = useCallback((arg: DatesSetArg) => {
    // FullCalendar's end is exclusive; the API takes an inclusive end date.
    const start = arg.startStr.slice(0, 10);
    const end = addDays(arg.endStr.slice(0, 10), -1);
    setRange((prev) => (prev && prev.start === start && prev.end === end ? prev : { start, end }));
    setTitle(arg.view.title);
    setView(viewKeyOf(arg.view.type));
  }, []);

  // Paint from cache first, then revalidate. The cache is module-level, so it
  // survives this component unmounting when the user visits another page.
  useEffect(() => {
    if (!userId || !range) return;
    let alive = true;

    const key = cacheKey(userId, role, range.start, range.end);
    const cached = getCached(key);

    if (cached) {
      setEvents(cached.events);
      setLoading(false);
      if (!isStale(cached)) return; // fresh enough — no network call at all
    } else {
      setEvents([]);
      setLoading(true);
    }

    const params = new URLSearchParams({ role, start: range.start, end: range.end });
    fetchCachedRange(key, getApiUrl(`/api/calendar/my-events?${params}`))
      .then((fetched) => { if (alive) setEvents(fetched); })
      .catch(() => { if (alive && !cached) setEvents([]); })
      .finally(() => { if (alive) setLoading(false); });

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

  const fcEvents = useMemo<EventInput[]>(() => events.map((ev) => {
    const t = to24h(ev.startTime);
    const te = to24h(ev.endTime);
    return {
      id: `${ev.courseRunUuid}|${ev.date}`,
      title: classEventTitle(ev.courseRunId, ev.courseTitle),
      start: t ? `${ev.date}T${t}` : ev.date,
      end: t && te ? `${ev.date}T${te}` : undefined,
      allDay: !t,
      classNames: classEventClassNames(ev.classStatus),
      extendedProps: { date: ev.date },
    };
  }), [events]);

  const onEventClick = useCallback((arg: EventClickArg) => {
    arg.jsEvent.preventDefault();
    setDayModal(String(arg.event.extendedProps.date || arg.event.startStr.slice(0, 10)));
  }, []);
  const onDateClick = useCallback((arg: DateClickArg) => {
    const iso = arg.dateStr.slice(0, 10);
    if ((eventsByDate.get(iso) || []).length > 0) setDayModal(iso);
  }, [eventsByDate]);

  const modalEvents = dayModal ? (eventsByDate.get(dayModal) || []) : [];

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
          events={fcEvents}
          datesSet={handleDatesSet}
          eventClick={onEventClick}
          dateClick={onDateClick}
          noEventsContent="No classes in this period."
        />
      </CalendarCard>

      {/* Day details popup */}
      {dayModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setDayModal(null)}>
          <div className="bg-surface rounded-lg shadow-xl w-full max-w-lg border border-default max-h-[80vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-default flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-on-surface">
                {new Date(dayModal + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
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
                      Day {ev.dayNumber}/{ev.totalDays}
                      {to24h(ev.startTime) ? ` · ${to24h(ev.startTime)}–${to24h(ev.endTime)}` : ''}
                      {ev.sessionCount > 1 ? ` · ${ev.sessionCount} sessions` : ''}
                      {` · Run ${ev.courseRunId}`}
                    </p>
                    <ClassFacts ev={ev} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default MyCalendarView;
