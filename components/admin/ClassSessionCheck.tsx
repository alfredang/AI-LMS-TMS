import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon, IconName } from '../ui/Icon';
import SessionKpis from '../attendance/SessionKpis';
import { computeSessionKpis, type SavedAttendanceRow, type SessionKpiData } from '../../lib/attendance/sessionKpis';
import { labelSessions, pickCurrentSession, type SessionTimes } from '../../lib/attendance/sessionLabel';

/**
 * Class Records → the class's sessions as tabs and, for the open session, the SSG
 * E-Attendance Check: E-Attendance Taken, Confirmed Enrolments and Manual Attendance,
 * the same three cards and numbers as E-Attendance (lib/attendance/sessionKpis).
 * Read-only: attendance is taken on E-Attendance.
 */

interface ClassSession extends SessionTimes {
  id: string;
  ssg_session_id: string | null;
  deleted?: boolean;
  present_count?: number;
}

interface SessionData {
  ssg: any[];
  saved: SavedAttendanceRow[];
  ssgError: string | null;
  updatedAt: string | null;
}

const clock = () => new Date().toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Singapore' });

const ClassSessionCheck: React.FC<{
  courseRunUuid: string;
  /** The class's SSG course run ID and the course code it is published under on SSG. */
  courseRunCode: string | null;
  courseCode: string | null;
}> = ({ courseRunUuid, courseRunCode, courseCode }) => {
  const [sessions, setSessions] = useState<ClassSession[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [uen, setUen] = useState('');
  const [enrolments, setEnrolments] = useState<any[] | null>(null);
  const [bySession, setBySession] = useState<Record<string, SessionData>>({});
  const [loadingSession, setLoadingSession] = useState<string | null>(null);

  const loadEnrolments = useCallback(async () => {
    if (!courseRunCode) { setEnrolments([]); return; }
    try {
      const res = await fetch(`/api/enrolments/by-run?courseRunId=${encodeURIComponent(courseRunCode)}&_ts=${Date.now()}`, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      setEnrolments(Array.isArray(json?.data) ? json.data : []);
    } catch {
      setEnrolments([]);
    }
  }, [courseRunCode]);

  // The class's sessions, the training provider's UEN and the SSG enrolments
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [sRes, uRes] = await Promise.all([
          fetch(`/api/trainer/attendance-sessions?courseRunId=${encodeURIComponent(courseRunUuid)}`),
          fetch('/api/training-provider/uen'),
        ]);
        const sJson = await sRes.json().catch(() => null);
        const uJson = await uRes.json().catch(() => null);
        if (cancelled) return;
        const live: ClassSession[] = (sJson?.success && Array.isArray(sJson.data) ? sJson.data : []).filter((s: ClassSession) => !s.deleted);
        setSessions(live);
        setUen(uJson?.uen || '');
        const current = pickCurrentSession(labelSessions(live));
        if (current) setSelectedId(current.id);
      } catch {
        if (!cancelled) setSessions([]);
      }
    })();
    loadEnrolments();
    return () => { cancelled = true; };
  }, [courseRunUuid, loadEnrolments]);

  const labelled = useMemo(() => labelSessions(sessions || []), [sessions]);
  const selected = labelled.find(s => s.id === selectedId) || null;

  // The open session's saved Manual Attendance and its SSG e-attendance
  const loadSession = useCallback(async (s: ClassSession) => {
    setLoadingSession(s.id);
    let saved: SavedAttendanceRow[] = [];
    let ssg: any[] = [];
    let ssgError: string | null = null;
    try {
      const res = await fetch(`/api/trainer/attendance-records?sessionId=${encodeURIComponent(s.id)}`);
      const json = await res.json().catch(() => null);
      if (json?.success && Array.isArray(json.data)) saved = json.data;
    } catch { /* counted as none */ }
    if (!s.ssg_session_id) {
      ssgError = 'This session is not on SSG, so it has no SSG e-attendance.';
    } else if (!courseRunCode || !courseCode) {
      ssgError = 'The class has no SSG course run ID, so its e-attendance cannot be read.';
    } else {
      try {
        const params = new URLSearchParams({ uen, courseCode, courseRunId: courseRunCode, sessionId: s.ssg_session_id, _ts: String(Date.now()) });
        const res = await fetch(`/api/ssg/session-attendance?${params}`, { cache: 'no-store' });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error(json?.error || `SSG answered ${res.status}`);
        const run = json.data?.data?.courseRun ?? json.data?.courseRun ?? null;
        const match = run?.sessions?.find((x: any) => x.id === s.ssg_session_id) ?? run?.sessions?.[0] ?? null;
        ssg = match?.attendance ?? [];
      } catch (e: any) {
        ssgError = `Could not read the SSG e-attendance: ${e?.message || 'request failed'}`;
      }
    }
    setBySession(prev => ({ ...prev, [s.id]: { ssg, saved, ssgError, updatedAt: ssgError ? null : clock() } }));
    setLoadingSession(cur => (cur === s.id ? null : cur));
  }, [uen, courseRunCode, courseCode]);

  useEffect(() => {
    if (selected && !bySession[selected.id] && loadingSession !== selected.id) loadSession(selected);
  }, [selected, bySession, loadingSession, loadSession]);

  const refresh = () => {
    if (!selected) return;
    loadEnrolments();
    loadSession(selected);
  };

  const data = selected ? bySession[selected.id] : undefined;
  const kpis: SessionKpiData = useMemo(() => {
    const loading = !data || enrolments === null || loadingSession === selected?.id;
    const base = computeSessionKpis(enrolments || [], data?.ssg || [], data?.saved || []);
    return { ...base, loading };
  }, [data, enrolments, loadingSession, selected?.id]);

  if (sessions === null) {
    return <div className="flex items-center gap-2 text-sm text-muted py-1"><Icon name={IconName.Spinner} className="w-4 h-4" /> Loading sessions…</div>;
  }
  if (labelled.length === 0) {
    return <p className="text-sm text-muted">No sessions found for this class.</p>;
  }

  return (
    <div className="space-y-3">
      {/* Session tabs, with the learners marked present in each */}
      <div className="flex flex-wrap gap-2">
        {labelled.map(s => {
          const active = s.id === selectedId;
          const count = Number(s.present_count) || 0;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedId(s.id)}
              aria-pressed={active}
              className={`px-3 py-2 rounded-lg border text-sm font-semibold transition-colors ${
                active ? 'bg-primary border-primary text-on-primary' : 'border-default text-on-surface-secondary hover:bg-surface-hover'
              }`}
            >
              {s.label}
              {count > 0 && <span className={`ml-2 ${active ? 'text-on-primary' : 'text-primary'}`}>({count}✓)</span>}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-on-surface">
          SSG E-Attendance Check{selected && <span className="font-normal text-on-surface-secondary"> · {selected.label}</span>}
        </h3>
        <button
          type="button"
          onClick={refresh}
          disabled={!selected || loadingSession === selected?.id}
          title="Fetch the latest e-attendance for this session from SSG"
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-default bg-surface text-on-surface-secondary hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Icon name={loadingSession === selected?.id ? IconName.Spinner : IconName.Sync} className="w-3.5 h-3.5" />
          {loadingSession === selected?.id ? 'Refreshing…' : 'Refresh E-Attendance'}
        </button>
      </div>

      <SessionKpis kpis={kpis} />

      {data?.ssgError && <p className="text-sm text-warning">{data.ssgError}</p>}
      {data?.updatedAt && !kpis.loading && (
        <p className="text-sm text-success flex items-center gap-1.5">
          <Icon name={IconName.Check} className="w-4 h-4" />
          E-attendance updated from SSG at {data.updatedAt}.
        </p>
      )}
    </div>
  );
};

export default ClassSessionCheck;
