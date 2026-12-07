import React, { useEffect, useRef, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import ClassRecordsPanel from './ClassRecordsPanel';
import { ClassSessionsCard } from './ClassSessionsCard';

/**
 * The expanded row of a class in Upcoming, Ongoing and Completed Classes: one
 * layout for all three lists.
 *   1. the downloads (Signed Attendance Sheet, Signed ASR, ASR Folder Link),
 *      which open at 7 PM SGT on the last day, after the 6 PM ASR signing;
 *   2. the trainers, sessions / ASR summary and every learner in the class;
 *   3. the class's sessions (SSG, matched live against the calendar).
 * Until a part opens, a line says when; an open page switches over on a
 * one-minute clock without a reload.
 */

const ROSTER_OPEN_HOUR_SGT = 13;
const DOWNLOADS_OPEN_HOUR_SGT = 19;

const sgtTimeOn = (dateText: string | null | undefined, hour: number): Date | null => {
  const day = (dateText || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`)
    : null;
};
const sgtDay = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Singapore' });

// Sessions are fetched live from SSG; keep them for a few minutes so a row
// closed and opened again does not wait for SSG twice.
const SESSIONS_TTL_MS = 5 * 60_000;
const sessionsCache = new Map<string, { at: number; data: any }>();

const ClassExpandedRecords: React.FC<{
  courseRunUuid: string;
  /** YYYY-MM-DD, the class's first day. */
  startDateText?: string | null;
  /** YYYY-MM-DD, the class's last day. */
  endDateText?: string | null;
  /** Ongoing Classes: the learners show from 1 PM on the first day. */
  rosterFromFirstDayAfternoon?: boolean;
}> = ({ courseRunUuid, startDateText, endDateText, rosterFromFirstDayAfternoon = false }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const [sessions, setSessions] = useState<any | null>(() => {
    const hit = sessionsCache.get(courseRunUuid);
    return hit && Date.now() - hit.at < SESSIONS_TTL_MS ? hit.data : null;
  });
  useEffect(() => {
    if (sessions) return;
    let cancelled = false;
    (async () => {
      let data: any = { sessions: [] };
      try {
        const res = await fetch(getApiUrl(`/api/admin/class-sessions?courseRunId=${encodeURIComponent(courseRunUuid)}`));
        const json = await res.json().catch(() => null);
        if (json?.success) data = json;
        else if (json?.error) data = { sessions: [], ssgError: json.error };
      } catch {
        data = { sessions: [], ssgError: 'Could not load the sessions. Check your connection.' };
      }
      if (!data.ssgError) sessionsCache.set(courseRunUuid, { at: Date.now(), data });
      if (!cancelled) setSessions(data);
    })();
    return () => { cancelled = true; };
  }, [courseRunUuid, sessions]);

  // The class tables are wider than the screen: keep the panel in the visible
  // part of the scrolling table instead of stretching to the table's width.
  const boxRef = useRef<HTMLDivElement>(null);
  const [maxWidth, setMaxWidth] = useState<number | undefined>(undefined);
  useEffect(() => {
    let scroller: HTMLElement | null = boxRef.current?.parentElement || null;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    const el = scroller;
    const measure = () => setMaxWidth(el.clientWidth > 96 ? el.clientWidth - 48 : undefined);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const rosterAt = rosterFromFirstDayAfternoon ? sgtTimeOn(startDateText, ROSTER_OPEN_HOUR_SGT) : null;
  const downloadsAt = sgtTimeOn(endDateText, DOWNLOADS_OPEN_HOUR_SGT);
  const showRoster = !rosterAt || nowMs >= rosterAt.getTime();
  const showDownloads = !downloadsAt || nowMs >= downloadsAt.getTime();
  const pending = [
    rosterAt && !showRoster ? `Enrolled learners show from 1 PM on the first day (${sgtDay(rosterAt)}).` : '',
    downloadsAt && !showDownloads ? `Signed Attendance Sheet, Signed ASR and ASR Folder Link open at 7 PM on the last day (${sgtDay(downloadsAt)}).` : '',
  ].filter(Boolean);

  return (
    <div ref={boxRef} className="sticky left-6 space-y-4" style={{ maxWidth }}>
      {(pending.length > 0 || showRoster || showDownloads) && (
        <div>
          {pending.length > 0 && <p className="mb-2 text-xs text-muted">{pending.join(' ')}</p>}
          {(showRoster || showDownloads) && (
            <ClassRecordsPanel courseRunUuid={courseRunUuid} compact showRoster={showRoster} showDownloads={showDownloads} />
          )}
        </div>
      )}
      {sessions === null ? (
        <div className="text-sm text-muted">Loading sessions…</div>
      ) : (
        <ClassSessionsCard sessions={sessions.sessions || []} calendarChecked={sessions.calendarChecked} ssgError={sessions.ssgError} />
      )}
    </div>
  );
};

export default ClassExpandedRecords;
