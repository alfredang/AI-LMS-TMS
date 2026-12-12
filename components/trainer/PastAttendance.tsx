import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLms } from '../../contexts/LmsContext';
import { Icon, IconName } from '../ui/Icon';

interface PastClass {
  course_id: string;
  course_title: string;
  course_code: string;
  run_id: string;
  run_code: string;
  start_date: string;
  end_date: string;
  class_status: string;
  class_type?: string | null;
  assigned_trainer_name: string;
  /** Actual pax: SSG-enrolled learners who took e-attendance (lib/class/actualPaxRule.ts). */
  pax?: number | null;
  /** Compare: SSG Confirmed / present via SSG e-attendance / via manual attendance (NULL = no LMS sessions). */
  enrolled_ssg?: number | null;
  e_attendance?: number | null;
  manual_attendance?: number | null;
}

/** A count, highlighted when it falls short of the SSG enrolment. */
const CountCell: React.FC<{ value: number | null | undefined; of?: number | null; strong?: boolean }> = ({ value, of, strong }) => {
  if (value === null || value === undefined) return <span className="text-muted">—</span>;
  const short = of != null && value < of;
  return <span className={`${strong ? 'font-semibold' : ''} ${short ? 'text-warning' : ''}`}>{value}</span>;
};

const PAGE_SIZE = 30;

// Compare as YYYY-MM-DD strings in Asia/Singapore so timestamps stored at
// T16:00:00Z (which is the next calendar day in SGT) line up with what the
// user sees in the UI.
const toSgDate = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const day = parts.find(p => p.type === 'day')?.value;
  return y && m && day ? `${y}-${m}-${day}` : null;
};

/** dd/mm/yyyy (SGT) for display, '—' when missing. */
const formatClassDate = (iso: string | null | undefined): string => {
  const ymd = toSgDate(iso);
  if (!ymd) return '—';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
};

/** Page numbers to show around the current page, with gaps as null. */
const pageWindow = (page: number, total: number): (number | null)[] => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, page - 1, page, page + 1]);
  const sorted = Array.from(pages).filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
};

interface StudentRecord {
  enrolment_id: string;
  user_id: string | null;
  student_name: string;
  email: string;
  nric?: string;
  competent_status: string;
  source: 'manual' | 'ssg';
  is_competent: boolean;
}

interface SessionMeta {
  id: string;
  sessionNumber: string | null;
  title: string | null;
  startDate: string | null;
  endDate: string | null;
  ssgSessionId: string | null;
}

interface AttendanceSummary {
  totalSessions: number;
  sessions?: SessionMeta[];
  data: { nric: string; userId: string; attendedCount: number; sessions?: Record<string, boolean> }[];
}

interface PastAttendanceProps {
  isAdminMode?: boolean;
}

const PastAttendance: React.FC<PastAttendanceProps> = ({ isAdminMode = false }) => {
  const { currentUser } = useLms();
  const [classes, setClasses] = useState<PastClass[]>([]);
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState('');
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [attendanceSummary, setAttendanceSummary] = useState<AttendanceSummary | null>(null);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [startDateFrom, setStartDateFrom] = useState('');
  const [startDateTo, setStartDateTo] = useState('');
  const [endDateFrom, setEndDateFrom] = useState('');
  const [endDateTo, setEndDateTo] = useState('');

  const [page, setPage] = useState(1);
  const detailRef = useRef<HTMLDivElement>(null);

  // Latest class first: end date, then start date, then run ID, all descending.
  const sortedClasses = useMemo(() => {
    const key = (c: PastClass) => `${toSgDate(c.end_date) || ''}|${toSgDate(c.start_date) || ''}`;
    return [...classes].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (ka !== kb) return ka < kb ? 1 : -1;
      return String(b.run_code || '').localeCompare(String(a.run_code || ''), undefined, { numeric: true });
    });
  }, [classes]);

  const filteredClasses = useMemo(() => {
    // General search: every word must appear somewhere in the class's row.
    const terms = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);

    return sortedClasses.filter(c => {
      if (terms.length > 0) {
        const haystack = [
          c.run_code, c.course_title, c.course_code, c.class_status, c.class_type,
          c.assigned_trainer_name, formatClassDate(c.start_date), formatClassDate(c.end_date),
          toSgDate(c.start_date), toSgDate(c.end_date), c.pax != null ? `${c.pax} pax` : '',
        ].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every(t => haystack.includes(t))) return false;
      }
      const start = toSgDate(c.start_date);
      const end = toSgDate(c.end_date);
      if (startDateFrom && (!start || start < startDateFrom)) return false;
      if (startDateTo && (!start || start > startDateTo)) return false;
      if (endDateFrom && (!end || end < endDateFrom)) return false;
      if (endDateTo && (!end || end > endDateTo)) return false;
      return true;
    });
  }, [sortedClasses, searchQuery, startDateFrom, startDateTo, endDateFrom, endDateTo]);

  const totalPages = Math.max(1, Math.ceil(filteredClasses.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageClasses = filteredClasses.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const firstShown = filteredClasses.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const lastShown = Math.min(currentPage * PAGE_SIZE, filteredClasses.length);

  // A new search or date filter starts again at page 1.
  useEffect(() => { setPage(1); }, [searchQuery, startDateFrom, startDateTo, endDateFrom, endDateTo]);

  const selectClass = (runId: string) => {
    setSelectedRunId(prev => (prev === runId ? '' : runId));
  };

  // Bring the attendance into view once a class is picked from the list.
  useEffect(() => {
    if (selectedRunId) detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selectedRunId]);

  const hasActiveFilters = !!(searchQuery || startDateFrom || startDateTo || endDateFrom || endDateTo);
  const clearFilters = () => {
    setSearchQuery('');
    setStartDateFrom('');
    setStartDateTo('');
    setEndDateFrom('');
    setEndDateTo('');
  };

  // Fetch past classes
  useEffect(() => {
    const url = isAdminMode
      ? '/api/admin/past-classes'
      : currentUser?.email
        ? `/api/trainer/past-classes?email=${encodeURIComponent(currentUser.email)}`
        : null;
    if (!url) return;
    const controller = new AbortController();
    setLoadingClasses(true);
    fetch(url, { signal: controller.signal })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) setClasses(data);
      })
      .catch(err => { if (err.name !== 'AbortError') console.error('Failed to fetch past classes:', err); })
      .finally(() => setLoadingClasses(false));
    return () => controller.abort();
  }, [currentUser?.email, isAdminMode]);

  // Fetch students and attendance for selected class
  const loadClassData = (runId: string, signal?: AbortSignal) => {
    setLoadingStudents(true);
    setLoadingAttendance(true);

    fetch(`/api/trainer/class-students?courseRunId=${runId}`, { signal })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) setStudents(data);
      })
      .catch(err => { if (err.name !== 'AbortError') console.error('Failed to fetch students:', err); })
      .finally(() => setLoadingStudents(false));

    fetch(`/api/trainer/attendance-summary?courseRunId=${runId}`, { signal })
      .then(res => res.json())
      .then(data => {
        if (data.success) setAttendanceSummary(data);
      })
      .catch(err => { if (err.name !== 'AbortError') console.error('Failed to fetch attendance:', err); })
      .finally(() => setLoadingAttendance(false));
  };

  useEffect(() => {
    if (!selectedRunId) {
      setStudents([]);
      setAttendanceSummary(null);
      setSyncMessage(null);
      return;
    }
    setSyncMessage(null);
    const controller = new AbortController();
    loadClassData(selectedRunId, controller.signal);
    return () => controller.abort();
  }, [selectedRunId]);

  const handleRefreshFromSSG = async () => {
    if (!selectedRunId || syncing) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await fetch('/api/trainer/sync-attendance-from-ssg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseRunId: selectedRunId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setSyncMessage({ kind: 'error', text: json.error || `Sync failed (HTTP ${res.status})` });
      } else {
        const errorNote = Array.isArray(json.errors) && json.errors.length > 0
          ? ` (${json.errors.length} session error${json.errors.length === 1 ? '' : 's'})`
          : '';
        setSyncMessage({
          kind: 'success',
          text: `Synced ${json.sessionsSynced}/${json.sessionsFetched} sessions, ${json.attendanceUpserted} attendance records updated${errorNote}.`,
        });
        loadClassData(selectedRunId);
      }
    } catch (err) {
      setSyncMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Sync failed',
      });
    } finally {
      setSyncing(false);
    }
  };

  const selectedClass = classes.find(c => c.run_id === selectedRunId);

  // Parse SSG/local date strings: handles YYYYMMDD (SSG raw), YYYY-MM-DD,
  // and full ISO. Returns null if unparseable.
  const parseSessionDate = (raw: string | null | undefined): Date | null => {
    if (!raw) return null;
    const s = String(raw).trim();
    if (/^\d{8}$/.test(s)) {
      const d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`);
      return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  };
  const formatSessionDate = (raw: string | null | undefined, opts?: Intl.DateTimeFormatOptions) => {
    const d = parseSessionDate(raw);
    return d ? d.toLocaleDateString('en-GB', opts) : null;
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-on-surface">Past Attendance</h1>
      <p className="text-sm text-muted">Your completed classes, latest first. Pick a class to see its attendance records.</p>

      {/* Completed classes */}
      <div className="bg-surface rounded-lg border border-default shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-default bg-surface-elevated space-y-4">
          {/* General search */}
          <div>
            <label htmlFor="past-class-search" className="label">Search</label>
            <div className="relative">
              <Icon name={IconName.Search} className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
              <input
                id="past-class-search"
                type="search"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search course title, course code, run ID, date, status…"
                className="input pl-9"
              />
            </div>
          </div>

          {/* Date filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-on-surface-secondary mb-1">Start Date From</label>
              <input type="date" value={startDateFrom} onChange={e => setStartDateFrom(e.target.value)} className="input" />
            </div>
            <div>
              <label className="block text-xs font-medium text-on-surface-secondary mb-1">Start Date To</label>
              <input type="date" value={startDateTo} onChange={e => setStartDateTo(e.target.value)} className="input" />
            </div>
            <div>
              <label className="block text-xs font-medium text-on-surface-secondary mb-1">End Date From</label>
              <input type="date" value={endDateFrom} onChange={e => setEndDateFrom(e.target.value)} className="input" />
            </div>
            <div>
              <label className="block text-xs font-medium text-on-surface-secondary mb-1">End Date To</label>
              <input type="date" value={endDateTo} onChange={e => setEndDateTo(e.target.value)} className="input" />
            </div>
          </div>
          {hasActiveFilters && (
            <div className="flex items-center justify-between text-xs text-muted">
              <span>{filteredClasses.length} of {classes.length} classes match</span>
              <button onClick={clearFilters} className="text-primary hover:underline font-medium">Clear filters</button>
            </div>
          )}
        </div>

        <div className="px-5 py-3 flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-sm font-semibold text-on-surface-secondary">Completed Classes</h2>
          {!loadingClasses && classes.length > 0 && (
            <span className="text-xs text-muted">Latest first · click a class to see its attendance</span>
          )}
        </div>

        {loadingClasses ? (
          <div className="flex items-center justify-center gap-2 text-sm text-muted py-10">
            <Icon name={IconName.Spinner} className="w-5 h-5 animate-spin text-primary" />
            Loading your past classes...
          </div>
        ) : classes.length === 0 ? (
          <p className="text-sm text-muted text-center py-10">No completed classes found.</p>
        ) : filteredClasses.length === 0 ? (
          <p className="text-sm text-muted text-center py-10">No classes match the current search.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              {/* One line per cell: the table scrolls sideways rather than wrapping. */}
              <table className="table min-w-max [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                <thead>
                  <tr>
                    <th className="w-12">#</th>
                    <th>Course Title</th>
                    <th>Course Code</th>
                    <th>Course Run ID</th>
                    <th>Start Date</th>
                    <th>End Date</th>
                    <th className="text-center" title="Learners enrolled on SSG (TPGateway enrolment Confirmed)">Enrolled</th>
                    <th className="text-center" title="SSG-enrolled learners present via SSG e-attendance">E-Attendance</th>
                    <th className="text-center" title="SSG-enrolled learners present via Manual Attendance (QR check-in or trainer mark)">Manual Att.</th>
                    <th className="text-center" title="Actual pax: SSG-enrolled learners present in at least one session">Pax</th>
                    <th>Mode</th>
                    {isAdminMode && <th>Trainer</th>}
                    <th>Status</th>
                    <th className="text-right">Attendance</th>
                  </tr>
                </thead>
                <tbody>
                  {pageClasses.map((c, idx) => {
                    const selected = c.run_id === selectedRunId;
                    return (
                      <tr
                        key={c.run_id}
                        onClick={() => selectClass(c.run_id)}
                        className={`cursor-pointer ${selected ? 'bg-info-bg' : ''}`}
                        aria-selected={selected}
                      >
                        <td className="text-muted font-mono text-xs">{firstShown + idx}</td>
                        <td className="font-medium text-on-surface">{c.course_title}</td>
                        <td className="font-mono text-xs whitespace-nowrap">{c.course_code || '—'}</td>
                        <td className="font-mono text-xs whitespace-nowrap">{c.run_code || '—'}</td>
                        <td className="whitespace-nowrap">{formatClassDate(c.start_date)}</td>
                        <td className="whitespace-nowrap">{formatClassDate(c.end_date)}</td>
                        <td className="text-center"><CountCell value={c.enrolled_ssg} /></td>
                        <td className="text-center"><CountCell value={c.e_attendance} of={c.enrolled_ssg} /></td>
                        <td className="text-center"><CountCell value={c.manual_attendance} of={c.enrolled_ssg} /></td>
                        <td className="text-center"><CountCell value={c.pax} of={c.enrolled_ssg} strong /></td>
                        <td className="whitespace-nowrap text-on-surface-secondary">{c.class_type || '—'}</td>
                        {isAdminMode && <td className="whitespace-nowrap text-on-surface-secondary">{c.assigned_trainer_name || '—'}</td>}
                        <td className="whitespace-nowrap">
                          <span className={`chip ${c.class_status === 'Cancelled' ? 'chip-danger' : 'chip-success'}`}>
                            {c.class_status === 'Confirmed' || !c.class_status ? 'Completed' : c.class_status}
                          </span>
                        </td>
                        <td className="text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); selectClass(c.run_id); }}
                            className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-outline'}`}
                          >
                            {selected ? 'Hide' : 'View'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="px-5 py-3 border-t border-default flex items-center justify-between gap-3 flex-wrap text-sm">
              <span className="text-muted">
                Showing {firstShown}–{lastShown} of {filteredClasses.length} class{filteredClasses.length === 1 ? '' : 'es'}
              </span>
              {totalPages > 1 && (
                <nav className="flex items-center gap-1" aria-label="Pagination">
                  <button
                    type="button"
                    onClick={() => setPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="btn btn-sm btn-secondary"
                  >
                    Previous
                  </button>
                  {pageWindow(currentPage, totalPages).map((p, i) =>
                    p === null ? (
                      <span key={`gap-${i}`} className="px-1 text-muted">…</span>
                    ) : (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setPage(p)}
                        aria-current={p === currentPage ? 'page' : undefined}
                        className={`btn btn-sm min-w-[2.25rem] ${p === currentPage ? 'btn-primary' : 'btn-ghost'}`}
                      >
                        {p}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    onClick={() => setPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="btn btn-sm btn-secondary"
                  >
                    Next
                  </button>
                </nav>
              )}
            </div>
          </>
        )}
      </div>

      {/* Selected class */}
      <div ref={detailRef} className="scroll-mt-4">
        {selectedClass && (
          <div className="bg-info-bg rounded-lg border border-default px-5 py-3 text-sm flex items-start justify-between gap-3">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-on-surface-secondary">
              <span><strong>Course:</strong> {selectedClass.course_title}</span>
              <span><strong>Code:</strong> {selectedClass.course_code}</span>
              <span><strong>Run:</strong> {selectedClass.run_code}</span>
              <span><strong>Dates:</strong> {formatClassDate(selectedClass.start_date)} – {formatClassDate(selectedClass.end_date)}</span>
              <span><strong>Status:</strong> {selectedClass.class_status === 'Confirmed' || !selectedClass.class_status ? 'Completed' : selectedClass.class_status}</span>
            </div>
            <button type="button" onClick={() => setSelectedRunId('')} className="btn btn-sm btn-ghost shrink-0">Close</button>
          </div>
        )}
      </div>

      {/* KPI Cards */}
      {selectedRunId && !loadingStudents && !loadingAttendance && students.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(() => {
            const totalSessions = attendanceSummary?.totalSessions ?? 0;
            const scores = students.map(s => {
              const row = attendanceSummary?.data?.find(
                (r) => (s.nric && r.nric === s.nric) || (s.user_id && r.userId === s.user_id)
              );
              const attended = row?.attendedCount ?? 0;
              return totalSessions > 0 ? Math.round((attended / totalSessions) * 100) : 0;
            });
            const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
            const fullyAttended = scores.filter(s => s === 100).length;
            const getAvgColor = (pct: number) => {
              if (pct >= 75) return 'text-success';
              if (pct >= 50) return 'text-warning';
              return 'text-danger';
            };
            return (
              <>
                <div className="bg-surface rounded-lg border border-default shadow-sm p-5 text-center">
                  <div className="text-3xl font-bold text-on-surface">{students.length}</div>
                  <div className="text-xs text-muted mt-1">No. of Learners</div>
                </div>
                <div className="bg-surface rounded-lg border border-default shadow-sm p-5 text-center">
                  <div className={`text-3xl font-bold ${getAvgColor(avgScore)}`}>{avgScore}%</div>
                  <div className="text-xs text-muted mt-1">Average Overall Attendance ({totalSessions} session{totalSessions === 1 ? '' : 's'})</div>
                </div>
                <div className="bg-surface rounded-lg border border-default shadow-sm p-5 text-center">
                  <div className="text-3xl font-bold text-on-surface">{fullyAttended}<span className="text-base text-muted font-normal"> / {students.length}</span></div>
                  <div className="text-xs text-muted mt-1">Fully Attended (100%)</div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* Student Attendance List */}
      {selectedRunId && (
        <div className="bg-surface rounded-lg border border-default shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-default bg-surface-elevated flex justify-between items-center gap-3 flex-wrap">
            <h2 className="text-sm font-semibold text-on-surface-secondary">
              Learner Attendance
            </h2>
            <div className="flex items-center gap-3 flex-wrap">
              {attendanceSummary && (
                <span className="text-xs text-muted">
                  {attendanceSummary.totalSessions} Session{attendanceSummary.totalSessions !== 1 ? 's' : ''}
                </span>
              )}
              <div className="text-xs text-muted bg-surface px-3 py-1 rounded-full border border-default">
                {students.length} Learners
              </div>
              <button
                onClick={handleRefreshFromSSG}
                disabled={syncing || loadingStudents || loadingAttendance}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-primary bg-surface text-primary hover:bg-primary/10 disabled:opacity-60 disabled:cursor-not-allowed"
                title="Pull the latest sessions and attendance from SSG"
              >
                <Icon name={syncing ? IconName.Spinner : IconName.Sync} className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Refreshing…' : 'Refresh from SSG'}
              </button>
            </div>
          </div>
          {syncMessage && (
            <div className={`px-5 py-2 text-xs ${syncMessage.kind === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>
              {syncMessage.text}
            </div>
          )}

          <div className="p-0">
            {(loadingStudents || loadingAttendance) ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted">
                <Icon name={IconName.Spinner} className="w-8 h-8 animate-spin text-primary mb-3" />
                <p>Loading attendance records...</p>
              </div>
            ) : students.length === 0 ? (
              <div className="py-12 text-center text-muted">
                <Icon name={IconName.Users} className="w-12 h-12 mx-auto text-muted mb-3" />
                <p>No learners found for this class.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-default bg-surface-elevated">
                      <th className="px-5 py-3 text-left font-medium text-muted">#</th>
                      <th className="px-5 py-3 text-left font-medium text-muted">Learner Name</th>
                      <th className="px-5 py-3 text-left font-medium text-muted">Learner NRIC</th>
                      {(attendanceSummary?.sessions || []).map((s, sIdx) => {
                        const fullDate = formatSessionDate(s.startDate);
                        const shortDate = formatSessionDate(s.startDate, { day: '2-digit', month: 'short' });
                        return (
                          <th
                            key={s.id}
                            className="px-3 py-3 text-center font-medium text-muted whitespace-nowrap"
                            title={[s.title, fullDate].filter(Boolean).join(' · ')}
                          >
                            {s.sessionNumber || `S${sIdx + 1}`}
                            {shortDate && (
                              <div className="text-[10px] font-normal text-muted mt-0.5">
                                {shortDate}
                              </div>
                            )}
                          </th>
                        );
                      })}
                      <th className="px-5 py-3 text-center font-medium text-muted">Overall</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-default">
                    {students.map((student, idx) => {
                      const totalSessions = attendanceSummary?.totalSessions ?? 0;
                      const sessionsList = attendanceSummary?.sessions || [];
                      const attendanceRow = attendanceSummary?.data?.find(
                        (r) => (student.nric && r.nric === student.nric) || (student.user_id && r.userId === student.user_id)
                      );
                      const attendedCount = attendanceRow?.attendedCount ?? 0;
                      const scorePercent = totalSessions > 0 ? Math.round((attendedCount / totalSessions) * 100) : 0;

                      const getScoreColor = (pct: number) => {
                        if (pct >= 75) return 'bg-success-bg text-success';
                        if (pct >= 50) return 'bg-warning-bg text-warning';
                        return 'bg-danger-bg text-danger';
                      };

                      return (
                        <tr key={student.enrolment_id || student.email} className="hover:bg-surface-hover transition-colors">
                          <td className="px-5 py-3 text-muted font-mono">{idx + 1}</td>
                          <td className="px-5 py-3 font-medium text-on-surface">{student.student_name}</td>
                          <td className="px-5 py-3 text-muted font-mono text-xs">{student.nric ? '****' + student.nric.slice(4) : '—'}</td>
                          {sessionsList.map(s => {
                            const sessionMap = attendanceRow?.sessions || {};
                            const recorded = Object.prototype.hasOwnProperty.call(sessionMap, s.id);
                            const present = sessionMap[s.id] === true;
                            return (
                              <td key={s.id} className="px-3 py-3 text-center">
                                {recorded ? (
                                  present ? (
                                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-success-bg text-success text-xs font-bold" title="Present">✓</span>
                                  ) : (
                                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-danger-bg text-danger text-xs font-bold" title="Absent">✗</span>
                                  )
                                ) : (
                                  <span className="text-muted text-xs" title="No record">—</span>
                                )}
                              </td>
                            );
                          })}
                          <td className="px-5 py-3 text-center">
                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getScoreColor(scorePercent)}`}>
                              {scorePercent}%
                            </span>
                            <span className="ml-1 text-[10px] text-muted">({attendedCount}/{totalSessions})</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default PastAttendance;
