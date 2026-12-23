import React from 'react';
import { sliceEvents, type SpecificViewContentArg } from '@fullcalendar/core';
import { classEventClassNames, renderClassEventContent, to24h } from '@components/calendar/ClassCalendarKit';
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
  view: SpecificViewContentArg;
  onOpen: (props: Record<string, any>) => void;
}

export function AdminCalendarSchedule({ view, onOpen }: ScheduleProps) {
  const start = view.dateProfile.currentRange.start.toISOString().slice(0, 10);
  const today = localIsoDate(new Date());
  const events = sliceEvents(view)
    .filter(({ def }) => def.extendedProps.kind === 'runDay')
    .sort((a, b) => a.def.extendedProps.statusOrder - b.def.extendedProps.statusOrder
      || a.range.start.valueOf() - b.range.start.valueOf()
      || a.def.title.localeCompare(b.def.title) || a.def.publicId.localeCompare(b.def.publicId));

  return (
    <div key={start} className="admin-schedule" role="region" aria-label="Seven-day class schedule" tabIndex={0}>
      {scheduleDates(start).map(date => {
        const day = new Date(date + 'T00:00:00Z');
        // A provisional span stays one booking, even if it crosses several dates.
        const rows = events.filter(event => event.range.start.toISOString().slice(0, 10) === date);
        const holiday = PUBLIC_HOLIDAYS.SG.find(h => h.date === date);
        return (
          <section key={date} className="schedule-day" aria-labelledby={`schedule-${date}`}>
            <h3 id={`schedule-${date}`}>
              <time dateTime={date} aria-current={date === today ? 'date' : undefined}>
                <b>{day.getUTCDate()}</b> {month.format(day)}, {dayName.format(day)}
              </time>
            </h3>
            <div className="schedule-rows">
              {holiday && <p className="schedule-holiday">{publicHolidayLabel(holiday)}</p>}
              {!rows.length && <p className="schedule-empty">No classes</p>}
              {rows.map(({ def }) => {
                const props = def.extendedProps;
                const { dayLabel, ...details } = props;
                const classes = classEventClassNames(props.classStatus, props.clashNote ? 'tms-ev-clash' : '');
                const hours = def.allDay ? 'All day' : [clock(props.startTime), clock(props.endTime)].filter(Boolean).join(' – ');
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
        );
      })}
    </div>
  );
}
