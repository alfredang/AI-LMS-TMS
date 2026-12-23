/**
 * AdminCalendarView — Admin → Admin Calendar (renamed from "View Calendar", 2026-12-14).
 * Shows every class, Confirmed, Pending and Cancelled (lib/calendar/myCalendarRule.ts).
 *
 * One view: the in-app TMS calendar. Every class event is created here first, then added
 * to other calendars (user rule, 2026-12-16): the embedded Google Calendar view and its
 * Calendar / Google Calendar switch are gone, and the calendar's "Add all to Google
 * Calendar", "Apple or Outlook" and "Copy ICS link" buttons subscribe a calendar app to
 * this calendar (lib/calendar/calendarFeedRule.ts). Header, toolbar and grid come from
 * components/calendar/ClassCalendarKit, shared with the Learner and Trainer calendars.
 */
import React from 'react';
import InAppCalendar from './InAppCalendar';
import { CalendarPageHeader } from '@components/calendar/ClassCalendarKit';

const AdminCalendarView: React.FC = () => (
  <div className="admin-calendar-page space-y-4">
    <CalendarPageHeader title="Admin Calendar" />
    <InAppCalendar />
  </div>
);

export default AdminCalendarView;
