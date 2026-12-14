/**
 * AdminCalendarView — Admin → Admin Calendar (renamed from "View Calendar", 2026-12-14).
 * Shows every class, Confirmed, Pending and Cancelled (lib/calendar/myCalendarRule.ts).
 *
 * Container with a view toggle:
 *   - "Calendar" (in-app TMS calendar, FullCalendar) — DEFAULT
 *   - "Google Calendar" (the embedded Google view + event search)
 * The choice is remembered across refreshes (localStorage). Header, toolbar and grid
 * come from components/calendar/ClassCalendarKit, shared with the Learner and
 * Trainer calendars.
 */
import React, { useEffect, useState } from 'react';
import InAppCalendar from './InAppCalendar';
import GoogleCalendarEmbed from './GoogleCalendarEmbed';
import { CalendarPageHeader, Segmented } from '@components/calendar/ClassCalendarKit';

type CalView = 'inapp' | 'google';
const STORAGE_KEY = 'admin.calendar.view';

const AdminCalendarView: React.FC = () => {
  const [view, setView] = useState<CalView>('inapp');

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'google' || saved === 'inapp') setView(saved);
    } catch { /* ignore */ }
  }, []);

  const choose = (v: CalView) => {
    setView(v);
    try { localStorage.setItem(STORAGE_KEY, v); } catch { /* ignore */ }
  };

  return (
    <div className="space-y-4">
      <CalendarPageHeader
        title="Admin Calendar"
        right={
          <Segmented<CalView>
            value={view}
            options={[{ key: 'inapp', label: 'Calendar' }, { key: 'google', label: 'Google Calendar' }]}
            onChange={choose}
          />
        }
      />

      {view === 'inapp' ? <InAppCalendar /> : <GoogleCalendarEmbed />}
    </div>
  );
};

export default AdminCalendarView;
