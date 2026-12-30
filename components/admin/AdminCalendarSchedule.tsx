import React from 'react';
import { sliceEvents, type SpecificViewContentArg } from '@fullcalendar/core';
import { classEventClassNames, classStatusClass, renderClassEventContent, to24h } from '@components/calendar/ClassCalendarKit';
import { localIsoDate, PUBLIC_HOLIDAYS, publicHolidayLabel } from '@/lib/calendar/publicHolidays';

export const SCHEDULE_DAYS = 7;

// FullCalendar's date profile uses UTC markers for calendar dates, even in local time.
export function scheduleDates(start: string): string[] {
  const cursor = new Date(start + 'T00:00:00Z');
  return Array.from({ length: SCHEDULE_DAYS }, () => {
    const date = cursor.toISOString().slice(0, 10);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    return date;
  });
}

function clock(time?: string): string {
  const value = to24h(time);
  if (!value) return '';
  const [h, m] = value.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + value.slice(3) : ''}${h < 12 ? 'am' : 'pm'}`;
}

const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });

interface ScheduleProps {
  layout?: 'schedule' | 'table';
  view: SpecificViewContentArg;
  onOpen: (props: Record<string, any>) => void;
}

export function AdminCalendarSchedule({ layout = 'schedule', view, onOpen }: ScheduleProps) {
  const start = view.dateProfile.currentRange.start.toISOString().slice(0, 10);
  const today = localIsoDate(new Date());
  const events = sliceEvents(view)
    .filter(({ def }) => def.extendedProps.kind === 'runDay')
    .sort((a, b) => a.def.extendedProps.statusOrder - b.def.extendedProps.statusOrder
      || a.range.start.valueOf() - b.range.start.valueOf()
      || a.def.title.localeCompare(b.def.title) || a.def.publicId.localeCompare(b.def.publicId));

  const days = scheduleDates(start).map(date => {
    // A provisional span stays one booking, even if it crosses several dates.
    const rows = events.filter(event => event.range.start.toISOString().slice(0, 10) === date)
      .map(({ def }) => {
        const props = def.extendedProps;
        const hours = def.allDay ? 'All day' : [clock(props.startTime), clock(props.endTime)].filter(Boolean).join(' – ');
        return { def, props, hours };
      });
    const day = new Date(date + 'T00:00:00Z');
    const dateLabel = (
      <time dateTime={date} aria-current={date === today ? 'date' : undefined}>
        <b>{day.getUTCDate()}</b> {month.format(day)}, {dayName.format(day)}
      </time>
    );
    return { date, dateLabel, rows, holiday: PUBLIC_HOLIDAYS.SG.find(h => h.date === date) };
  });

  if (layout === 'table') return (
    <div className="admin-schedule" key={start}>
      <div className="schedule-table" role="region" aria-label="Seven-day class table" tabIndex={0}>
        <table className="w-full text-sm">
          <thead>
            <tr>{['Date', 'Time', 'Class', 'Trainer', 'Learners', 'Status'].map(label =>
              <th key={label} scope="col">{label}</th>)}</tr>
          </thead>
          {days.map(({ date, dateLabel, holiday, rows }) => (
            <tbody key={date}>
              <tr>
                <th rowSpan={rows.length || 1} scope="rowgroup">
                  {dateLabel}
                  {holiday && <div className="schedule-holiday">{publicHolidayLabel(holiday)}</div>}
                </th>
                {!rows.length && <td colSpan={5}>No classes</td>}
                {rows.length > 0 && <TableCells row={rows[0]} onOpen={onOpen} />}
              </tr>
              {rows.slice(1).map(row => (
                <tr key={row.def.publicId}><TableCells row={row} onOpen={onOpen} /></tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );

  return (
    <div key={start} className="admin-schedule" role="region" aria-label="Seven-day class schedule" tabIndex={0}>
      {days.map(({ date, dateLabel, rows, holiday }) => (
          <section key={date} className="schedule-day" aria-labelledby={`schedule-${date}`}>
            <h3 id={`schedule-${date}`}>{dateLabel}</h3>
            <div className="schedule-rows">
              {holiday && <p className="schedule-holiday">{publicHolidayLabel(holiday)}</p>}
              {!rows.length && <p className="schedule-empty">No classes</p>}
              {rows.map(({ def, props, hours }) => {
                const { dayLabel, ...details } = props;
                const classes = classEventClassNames(props.classStatus, props.clashNote ? 'tms-ev-clash' : '');
                return (
                  <button type="button" key={def.publicId} className={`schedule-row ${classes.join(' ')}`}
                    onClick={() => onOpen(props)}>
                    <span className="schedule-when">
                      <span className="schedule-dot" aria-hidden="true" />
                      {hours}
                      <span className="schedule-status">{props.classStatus}</span>
                    </span>
                    <span className="schedule-progress">{dayLabel}</span>
                    {renderClassEventContent({ timeText: hours, event: { title: def.title, extendedProps: details } })}
                  </button>
                );
              })}
            </div>
          </section>
      ))}
    </div>
  );
}

function TableCells({ row, onOpen }: {
  row: { def: { title: string }; props: Record<string, any>; hours: string };
  onOpen: ScheduleProps['onOpen'];
}) {
  const { def, props, hours } = row;
  return (
    <>
      <td className="whitespace-nowrap tabular-nums">{hours}</td>
      <td>
        <button type="button" className="text-left font-medium hover:underline" onClick={() => onOpen(props)}>
          {def.title}
        </button>
        <div className="tms-ev-facts text-xs">
          {props.classType?.trim().toLowerCase() === 'virtual' && <strong>[Virtual]</strong>}
          {props.dayLabel && <span>{props.dayLabel}</span>}
          {props.bookingLabel && <span>{props.bookingLabel}</span>}
        </div>
        {props.clashNote && <div className="tms-ev-clash-note text-xs">{props.clashNote}</div>}
      </td>
      <td>{props.trainerNames?.join(', ') || 'Not assigned'}</td>
      <td className="text-center tabular-nums">{props.calendarLearners ?? props.numLearners ?? '—'}</td>
      <td><span className={`inline-block rounded-md border px-2 py-1 text-xs font-medium ${classStatusClass(props.classStatus)}`}>{props.classStatus}</span></td>
    </>
  );
}
