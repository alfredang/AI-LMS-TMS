import React, { useEffect, useRef, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import { Icon, IconName } from '../ui/Icon';
import ClassRecordsPanel from './ClassRecordsPanel';
import { ClassSessionsCard } from './ClassSessionsCard';

/**
 * The expanded row of a class in Upcoming, Ongoing and Completed Classes: one
 * layout for all three lists.
 *   1. the downloads (Signed Attendance Sheet, Signed ASR, ASR Folder Link),
 *      which open at 7 PM SGT on the last day, after the 6 PM ASR signing;
 *   2. the trainers, sessions / ASR summary and every learner in the class
 *      (always shown);
 *   3. the class's sessions (SSG, matched live against the calendar).
 * Until the downloads open, a line says when; an open page switches over on a
 * one-minute clock without a reload. On Ongoing Classes only (`showRefresh`), Refresh
 * and the time the row was loaded reload the learners and sessions while the class runs.
 */

const DOWNLOADS_OPEN_HOUR_SGT = 19;

const sgtTimeOn = (dateText: string | null | undefined, hour: number): Date | null => {
  const day = (dateText || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`)
    : null;
};
const sgtDay = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Singapore' });
const sgtClock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' });

// Sessions are fetched live from SSG; keep them for a few minutes so a row
// closed and opened again does not wait for SSG twice. Refresh skips the cache.
const SESSIONS_TTL_MS = 5 * 60_000;
const sessionsCache = new Map<string, { at: number; data: any }>();

const ClassExpandedRecords: React.FC<{
  courseRunUuid: string;
  /** YYYY-MM-DD, the class's last day. */
  endDateText?: string | null;
  /** The Refresh button and "Updated HH:MM" (Ongoing Classes only). */
  showRefresh?: boolean;
}> = ({ courseRunUuid, endDateText, showRefresh = false }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Refresh: remount the records panel (reloads trainers + learners) and refetch the sessions.
  const [reloadKey, setReloadKey] = useState(0);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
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

  const refresh = () => {
    sessionsCache.delete(courseRunUuid);
    setSessions(null);
    setReloadKey(k => k + 1);
    setLoadedAt(Date.now());
  };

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

  const downloadsAt = sgtTimeOn(endDateText, DOWNLOADS_OPEN_HOUR_SGT);
  const showDownloads = !downloadsAt || nowMs >= downloadsAt.getTime();

  return (
    <div ref={boxRef} className="sticky left-6 space-y-4" style={{ maxWidth }}>
      <div>
        {(showRefresh || (!showDownloads && downloadsAt)) && <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {!showDownloads && downloadsAt && (
            <p className="text-xs text-muted">
              Signed Attendance Sheet, Signed ASR and ASR Folder Link open at 7 PM on the last day ({sgtDay(downloadsAt)}).
            </p>
          )}
          {showRefresh && <div className="ml-auto flex items-center gap-2">
            <span className="text-xs text-muted">Updated {sgtClock(loadedAt)}</span>
            <button
              type="button"
              onClick={refresh}
              disabled={sessions === null}
              title="Reload the learners and sessions of this class"
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-default bg-surface text-primary hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Icon name={sessions === null ? IconName.Spinner : IconName.Sync} className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>}
        </div>}
        <ClassRecordsPanel key={reloadKey} courseRunUuid={courseRunUuid} compact showDownloads={showDownloads} />
      </div>
      {sessions === null ? (
        <div className="text-sm text-muted">Loading sessions…</div>
      ) : (
        <ClassSessionsCard sessions={sessions.sessions || []} calendarChecked={sessions.calendarChecked} ssgError={sessions.ssgError} />
      )}
    </div>
  );
};

export default ClassExpandedRecords;
