/**
 * ClassCalendarKit — the one design system for the three class calendars
 * (Learner Calendar, Trainer Calendar, Admin Calendar; user rule 2026-12-14:
 * "make the design system of the 3 calendars consistent").
 *
 * Every calendar is a FullCalendar grid wrapped in `.tms-cal` and built from:
 *   - <CalendarPageHeader>  calendar icon + page title (+ optional right side)
 *   - <CalendarToolbar>     Prev / Today / Next, the period title, Day/Week/Month/Year/List
 *   - renderClassEventContent  chip = time + "<run ID> · <title>", optional 2nd line (e.g. trainer)
 *   - <CalendarTheme>       grid colours from the design tokens (light + dark)
 *   - classEventClassNames  one event chip per class day, coloured by class status
 *   - CALENDAR_DEFAULTS     en-GB dates, Monday first, 24-hour times, block events
 *
 * Calendar-specific behaviour (admin drag-and-drop, filters, popups) stays in each
 * calendar; how a calendar LOOKS belongs here, so change it here only.
 */
import React from 'react';
import type FullCalendar from '@fullcalendar/react';
import enGbLocale from '@fullcalendar/core/locales/en-gb';
import { Icon, IconName } from '@components/ui/Icon';

// ── Views ────────────────────────────────────────────────────────────────────

export type CalendarViewKey = 'day' | 'week' | 'month' | 'year' | 'list';

export const CALENDAR_VIEWS: Record<CalendarViewKey, { fc: string; label: string }> = {
  day: { fc: 'timeGridDay', label: 'Day' },
  week: { fc: 'timeGridWeek', label: 'Week' },
  month: { fc: 'dayGridMonth', label: 'Month' },
  year: { fc: 'multiMonthYear', label: 'Year' }, // needs @fullcalendar/multimonth in the calendar's plugins
  list: { fc: 'listMonth', label: 'List' },
};

export const viewKeyOf = (fcView: string): CalendarViewKey =>
  (Object.keys(CALENDAR_VIEWS) as CalendarViewKey[]).find((k) => CALENDAR_VIEWS[k].fc === fcView) || 'month';

/** FullCalendar options every class calendar shares. */
export const CALENDAR_DEFAULTS = {
  headerToolbar: false as const,
  locale: enGbLocale, // Singapore: day-month dates, Monday first
  firstDay: 1,
  height: 'auto' as const,
  fixedWeekCount: false,
  showNonCurrentDates: true,
  dayMaxEvents: 4,
  eventDisplay: 'block',
  displayEventEnd: false,
  eventTimeFormat: { hour: '2-digit' as const, minute: '2-digit' as const, hour12: false },
  slotLabelFormat: { hour: '2-digit' as const, minute: '2-digit' as const, hour12: false },
  slotMinTime: '07:00:00',
  slotMaxTime: '23:00:00',
  allDayText: 'All day',
  nowIndicator: true,
  timeZone: 'local',
  multiMonthMaxColumns: 3,
  // Year view: each day shows only its number of classes; clicking it lists them.
  views: {
    multiMonthYear: {
      dayMaxEvents: 0,
      moreLinkContent: (arg: { num: number }) => String(arg.num),
      moreLinkHint: (num: number) => `${num} class day${num === 1 ? '' : 's'}`,
    },
  },
};

// ── Event chips ──────────────────────────────────────────────────────────────

/** Class status → chip colour class (Confirmed green, Pending amber, Cancelled red, other blue). */
export function classStatusClass(status: string | null | undefined): string {
  const s = (status || '').trim().toLowerCase();
  if (s === 'confirmed') return 'tms-ev-confirmed';
  if (s === 'pending') return 'tms-ev-pending';
  if (s === 'cancelled') return 'tms-ev-cancelled';
  return 'tms-ev-other';
}

/** classNames for a class-day event. `extra` adds calendar-specific markers. */
export const classEventClassNames = (status: string | null | undefined, ...extra: string[]): string[] =>
  ['tms-ev', classStatusClass(status), ...extra.filter(Boolean)];

/** The chip label every calendar uses: "<run ID> · <course title>". */
export const classEventTitle = (courseRunId: string, courseTitle: string, suffix = ''): string =>
  `${courseRunId} · ${courseTitle}${suffix}`;

/**
 * Chip content shared by the calendars: time, "<run ID> · <title>", and, when the event's
 * extendedProps carry `subtitle` (Admin Calendar: the assigned trainer), a second muted line.
 * Pass as FullCalendar's `eventContent`.
 */
export const renderClassEventContent = (arg: { timeText: string; event: { title: string; extendedProps: Record<string, any> } }) => {
  const sub = arg.event.extendedProps?.subtitle as string | undefined;
  return (
    <div className="tms-ev-body" title={sub ? `${arg.event.title}\n${sub}` : arg.event.title}>
      <div className="tms-ev-line">
        {arg.timeText ? <span className="fc-event-time">{arg.timeText}</span> : null}
        <span className="fc-event-title">{arg.event.title}</span>
      </div>
      {sub ? <div className="tms-ev-sub">{sub}</div> : null}
    </div>
  );
};

/** Free-text session times ("9:30 am", "09:30", "09:30:00") → "HH:mm", or '' when unreadable. */
export function to24h(t?: string | null): string {
  if (!t) return '';
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i);
  if (!m) return '';
  let h = parseInt(m[1], 10);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

// ── Session attendance (user rule, 2026-12-14) ───────────────────────────────
/** One learner's attendance in one session: read-only ticks. */
export interface SessionLearnerTick {
  name: string;
  /** Marked present by any source. */
  present: boolean;
  /** Present by SSG e-attendance (the mark the SSG sync set). */
  ssg: boolean;
  /** Present by Manual Attendance (the learner's QR check-in or the trainer's mark). */
  manual: boolean;
}

/**
 * A session's attendance once it has started (/api/calendar/class-info): a tick per
 * learner for Present, SSG e-Attendance and Manual Attendance, and the session's
 * Trainer check-in. A learner gets only their own row. null before the session starts.
 */
export interface SessionAttendance {
  learners: SessionLearnerTick[];
  trainerCheckIn: { name: string; time: string } | null;
}

/** A read-only checkbox, like the Admin Calendar's trainer set-up ticks. */
export const ReadOnlyTick: React.FC<{ done: boolean; label: string }> = ({ done, label }) => (
  <input
    type="checkbox" checked={done} readOnly aria-readonly="true" aria-label={`${label}: ${done ? 'yes' : 'no'}`} title={`${label}: ${done ? 'yes' : 'no'}`}
    onClick={(e) => e.preventDefault()}
    className="h-4 w-4 accent-primary cursor-default align-middle"
  />
);

/** The session's Trainer check-in tick and the learners' attendance ticks. */
export const SessionAttendancePanel: React.FC<{ attendance: SessionAttendance; asLearner?: boolean }> = ({ attendance, asLearner = false }) => {
  const t = attendance.trainerCheckIn;
  const n = attendance.learners.filter((l) => l.present).length;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-xs text-on-surface-secondary">
        <ReadOnlyTick done={!!t} label="Trainer check-in" />
        <span>
          Trainer check-in{t ? <> at <strong className="text-on-surface">{t.time}</strong>{t.name && !asLearner ? ` · ${t.name}` : ''}</> : <span className="text-warning"> not taken</span>}
        </span>
        {!asLearner && <span className="ml-auto text-muted">{n} of {attendance.learners.length} present</span>}
      </div>
      {attendance.learners.length === 0 ? (
        <p className="text-xs text-muted">No learners on this class.</p>
      ) : (
        <table className="table w-full text-xs">
          <thead>
            <tr>
              <th className="text-left px-2 py-1">{asLearner ? 'You' : 'Learner'}</th>
              <th className="text-center px-2 py-1">Present</th>
              <th className="text-center px-2 py-1" title="Marked present by SSG e-attendance">SSG e-Attendance</th>
              <th className="text-center px-2 py-1" title="Marked present by QR check-in or the trainer">Manual Attendance</th>
            </tr>
          </thead>
          <tbody>
            {attendance.learners.map((l, i) => (
              <tr key={`${l.name}|${i}`} className="border-t border-default">
                <td className="px-2 py-1 text-on-surface">{l.name || '—'}</td>
                <td className="px-2 py-1 text-center"><ReadOnlyTick done={l.present} label="Present" /></td>
                <td className="px-2 py-1 text-center"><ReadOnlyTick done={l.ssg} label="SSG e-Attendance" /></td>
                <td className="px-2 py-1 text-center"><ReadOnlyTick done={l.manual} label="Manual Attendance" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

// ── Header + toolbar ─────────────────────────────────────────────────────────

export const CalendarPageHeader: React.FC<{ title: string; loading?: boolean; right?: React.ReactNode }> = ({ title, loading, right }) => (
  <div className="flex items-center justify-between gap-3 flex-wrap">
    <div className="flex items-center gap-2">
      <Icon name={IconName.Calendar} className="w-6 h-6 text-primary" />
      <h1 className="page-title">{title}</h1>
      {loading && <span className="ml-2 animate-spin rounded-full h-4 w-4 border-b-2 border-primary" aria-label="Loading" />}
    </div>
    {right}
  </div>
);

/** Segmented control in the shared style (also used for Admin's Calendar / Google Calendar switch). */
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { key: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="tabs">
      {options.map((o) => (
        <button key={o.key} type="button" onClick={() => onChange(o.key)} className={`tab ${value === o.key ? 'tab-active' : ''}`}>{o.label}</button>
      ))}
    </div>
  );
}

interface CalendarToolbarProps {
  calRef: React.RefObject<FullCalendar | null>;
  title: string;
  view: CalendarViewKey;
  /** Click on the period title (Admin: month/year quick-jump). */
  onTitleClick?: () => void;
  views?: CalendarViewKey[];
}

export const CalendarToolbar: React.FC<CalendarToolbarProps> = ({ calRef, title, view, onTitleClick, views = ['day', 'week', 'month', 'list'] }) => {
  const api = () => calRef.current?.getApi();
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" onClick={() => api()?.prev()} className="btn btn-secondary btn-sm" aria-label="Previous">← Prev</button>
        <button type="button" onClick={() => api()?.today()} className="btn btn-secondary btn-sm">Today</button>
        <button type="button" onClick={() => api()?.next()} className="btn btn-secondary btn-sm" aria-label="Next">Next →</button>
        {onTitleClick ? (
          <button type="button" onClick={onTitleClick} className="ml-2 text-lg font-bold text-on-surface hover:underline" title="Jump to a month">
            {title} <span className="text-xs text-muted align-middle">▾</span>
          </button>
        ) : (
          <h2 className="ml-2 text-lg font-bold text-on-surface">{title}</h2>
        )}
      </div>
      <div className="flex items-center gap-2" role="group" aria-label="Calendar view">
        {views.map((k) => (
          <button key={k} type="button" aria-pressed={view === k} onClick={() => api()?.changeView(CALENDAR_VIEWS[k].fc)}
            className={`btn btn-sm ${view === k ? 'btn-primary' : 'btn-secondary'}`}>{CALENDAR_VIEWS[k].label}</button>
        ))}
      </div>
    </div>
  );
};

// ── Grid theme ───────────────────────────────────────────────────────────────

/**
 * FullCalendar themed from the design tokens (styles/globals.css), so light and
 * dark follow the app theme with no per-calendar colours. The "+N more" popover
 * renders outside `.tms-cal`, so it is themed globally.
 */
export const CalendarTheme: React.FC = () => (
  <style jsx global>{`
    .tms-cal {
      --fc-border-color: rgb(var(--c-border));
      --fc-page-bg-color: rgb(var(--c-surface));
      --fc-neutral-bg-color: rgb(var(--c-surface-elevated));
      --fc-today-bg-color: rgb(var(--c-primary) / 0.07);
      --fc-list-event-hover-bg-color: rgb(var(--c-surface-hover));
      --fc-now-indicator-color: rgb(var(--c-danger));
      color: rgb(var(--c-text));
      font-size: 0.875rem;
    }
    .tms-cal .fc-scrollgrid { border-radius: 0.5rem; overflow: hidden; }
    .tms-cal .fc-col-header-cell { background: rgb(var(--c-surface-elevated)); }
    .tms-cal .fc-col-header-cell-cushion {
      color: rgb(var(--c-muted)); font-size: 0.75rem; font-weight: 600; letter-spacing: 0.05em;
      text-transform: uppercase; text-decoration: none; padding: 8px 4px;
    }
    .tms-cal .fc-daygrid-day-frame { min-height: 104px; }
    .tms-cal .fc-daygrid-day-top { flex-direction: row; }
    .tms-cal .fc-daygrid-day-number {
      color: rgb(var(--c-text)); text-decoration: none; font-size: 0.8125rem;
      min-width: 1.6rem; height: 1.6rem; margin: 4px; padding: 0 6px;
      display: inline-flex; align-items: center; justify-content: center; border-radius: 9999px;
    }
    .tms-cal .fc-day-other .fc-daygrid-day-number { color: rgb(var(--c-muted)); }
    .tms-cal .fc-day-other { background: rgb(var(--c-surface-elevated) / 0.6); }
    .tms-cal .fc-day-today { background: rgb(var(--c-primary) / 0.07) !important; }
    .tms-cal .fc-day-today .fc-daygrid-day-number { background: rgb(var(--c-primary)); color: rgb(var(--c-on-primary)); font-weight: 700; }
    .tms-cal .fc-daygrid-more-link { color: rgb(var(--c-primary-text)); font-size: 0.75rem; font-weight: 500; }
    .tms-cal .fc-timegrid-slot-label-cushion, .tms-cal .fc-timegrid-axis-cushion { color: rgb(var(--c-muted)); font-size: 0.75rem; }
    .tms-cal .fc-list-day-cushion { background: rgb(var(--c-surface-elevated)) !important; }
    .tms-cal .fc-list-day-text, .tms-cal .fc-list-day-side-text { color: rgb(var(--c-text)); text-decoration: none; font-weight: 600; }
    .tms-cal .fc-list-event td { color: rgb(var(--c-text)); }
    .tms-cal .fc-list-empty { background: rgb(var(--c-surface)); color: rgb(var(--c-muted)); }

    /* One chip per class day, coloured by class status. */
    .tms-cal .fc-daygrid-event.tms-ev, .tms-cal .fc-timegrid-event.tms-ev, .fc-popover .fc-daygrid-event.tms-ev {
      border-width: 1px 1px 1px 3px; border-style: solid; border-radius: 4px;
      padding: 1px 4px; margin-top: 2px; font-size: 0.75rem; line-height: 1.35; cursor: pointer;
    }
    .tms-ev .fc-event-main { color: inherit !important; }
    .tms-ev .fc-event-main-frame { display: flex; min-width: 0; }
    .tms-ev .fc-event-time { font-weight: 600; margin-right: 4px; flex: none; overflow: visible; }
    .tms-ev .fc-event-title-container { min-width: 0; flex: 1 1 auto; }
    .tms-ev .fc-event-title { font-weight: 500; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tms-cal .fc-timegrid-event.tms-ev .fc-event-main-frame { flex-direction: column; }
    .tms-ev-body { min-width: 0; overflow: hidden; }
    .tms-ev-line { display: flex; min-width: 0; }
    .tms-ev-line .fc-event-title { flex: 1 1 auto; min-width: 0; }
    .tms-ev-sub { font-size: 0.6875rem; opacity: 0.85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tms-cal .fc-timegrid-event.tms-ev .tms-ev-line { flex-direction: column; }
    .tms-cal .fc-timegrid-event.tms-ev .tms-ev-line .fc-event-title, .tms-cal .fc-timegrid-event.tms-ev .tms-ev-sub { white-space: normal; }
    .tms-cal .fc-list-event .tms-ev-line { display: inline; }
    .tms-cal .fc-list-event .tms-ev-line .fc-event-time { display: none; }
    .tms-cal .fc-list-event .tms-ev-sub { display: inline; margin-left: 8px; color: rgb(var(--c-muted)); }
    /* Year view */
    .tms-cal .fc-multimonth { border-color: rgb(var(--c-border)); }
    .tms-cal .fc-multimonth-title { color: rgb(var(--c-text)); font-size: 0.95rem; font-weight: 700; padding: 8px 0; }
    .tms-cal .fc-multimonth-header { background: rgb(var(--c-surface-elevated)); }
    .tms-cal .fc-multimonth-daygrid { background: rgb(var(--c-surface)); }
    .tms-cal .fc-multimonth .fc-daygrid-day-frame { min-height: 0; }
    .tms-cal .fc-multimonth .fc-daygrid-day-bottom { display: flex; justify-content: center; margin: 0 0 3px; }
    .tms-cal .fc-multimonth .fc-daygrid-more-link {
      display: inline-flex; align-items: center; justify-content: center; min-width: 1.5rem; padding: 0 5px;
      border-radius: 9999px; background: rgb(var(--c-primary) / 0.12); color: rgb(var(--c-primary-text));
      font-size: 0.6875rem; font-weight: 600; line-height: 1.1rem; border: none;
    }
    .tms-cal .fc-multimonth .fc-daygrid-more-link:hover { background: rgb(var(--c-primary) / 0.22); }
    .tms-cal .fc-timegrid-event.tms-ev .fc-event-title { white-space: normal; }
    .tms-ev-confirmed { background: rgb(var(--c-success-bg)) !important; border-color: rgb(var(--c-success)) !important; color: rgb(var(--c-success)) !important; }
    .tms-ev-pending   { background: rgb(var(--c-warning-bg)) !important; border-color: rgb(var(--c-warning)) !important; color: rgb(var(--c-warning)) !important; }
    .tms-ev-cancelled { background: rgb(var(--c-danger-bg)) !important;  border-color: rgb(var(--c-danger)) !important;  color: rgb(var(--c-danger)) !important; }
    .tms-ev-other     { background: rgb(var(--c-info-bg)) !important;    border-color: rgb(var(--c-info)) !important;    color: rgb(var(--c-info)) !important; }
    /* Trainer clash (user rule 2026-12-14): the trainer has another class at the same time. */
    .tms-ev-clash { box-shadow: inset 4px 0 0 rgb(var(--c-danger)); outline: 2px dashed rgb(var(--c-danger)); outline-offset: -1px; }
    .tms-cal .tms-ev:hover { filter: brightness(0.97); }
    /* List view: a status dot instead of a filled chip. */
    .tms-cal .fc-list-event.tms-ev { background: transparent !important; color: rgb(var(--c-text)) !important; }
    .tms-cal .fc-list-event.tms-ev-confirmed .fc-list-event-dot { border-color: rgb(var(--c-success)); }
    .tms-cal .fc-list-event.tms-ev-pending .fc-list-event-dot { border-color: rgb(var(--c-warning)); }
    .tms-cal .fc-list-event.tms-ev-cancelled .fc-list-event-dot { border-color: rgb(var(--c-danger)); }
    .tms-cal .fc-list-event.tms-ev-other .fc-list-event-dot { border-color: rgb(var(--c-info)); }

    /* "+N more" popover (rendered outside .tms-cal). */
    .fc-popover { background: rgb(var(--c-surface)) !important; border-color: rgb(var(--c-border)) !important; color: rgb(var(--c-text)) !important; border-radius: 0.5rem; overflow: hidden; box-shadow: 0 12px 28px rgb(0 0 0 / 0.18); }
    .fc-popover .fc-popover-header { background: rgb(var(--c-surface-elevated)) !important; color: rgb(var(--c-text)) !important; }
    .fc-popover .fc-popover-body { background: rgb(var(--c-surface)) !important; }
    .fc-popover .fc-icon { color: rgb(var(--c-muted)) !important; }
  `}</style>
);

/** Card that holds the grid: same surface, border and padding on every calendar. */
export const CalendarCard: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({ className = '', children, ...rest }) => (
  <div className={`tms-cal relative bg-surface rounded-lg border border-default p-3 ${className}`} {...rest}>
    {children}
  </div>
);
