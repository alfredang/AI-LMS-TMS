import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card } from '../ui/Card';
import { Icon, IconName } from '../ui/Icon';
import { useLms } from '@contexts/LmsContext';
import { View } from '@app-types';
import { GRANT_CALCULATOR_PREFILL_KEY } from '../LearnerGrantCalculatorView';

/**
 * Learner → Browse Courses, laid out like the ai-mms Browse Courses page: KPI
 * cards, tabs, search, then one card row per course (banner thumbnail, title,
 * code · hours · next class, the storefront's funding pills, Favourite and
 * Details). Details open the course facts, the upcoming schedules three at a
 * time, and the Register / Direct Application / Grant Calculator actions.
 * Data: GET /api/learner/browse-courses; favourites: POST /api/learner/course-favourites.
 */

interface BrowseCourseRun {
  runId: string;
  courseRunId: string;
  startDate: string | null;
  endDate: string | null;
  classType: string;
  modeOfLearning: string | null;
  classStatus: string | null;
  registrationClosingDate: string | null;
  enrolled: boolean;
  ssgApplyUrl: string | null;
}

interface FundingBadge {
  key: string;
  label: string;
  css: string;
  title: string;
}

interface BrowseCourse {
  id: string;
  title: string;
  courseCode: string;
  courseType: string;
  trainingHours: number;
  assessmentHours: number;
  totalHours: number;
  numOfDays: number | null;
  tscTitle: string | null;
  domain: string | null;
  skillsFramework: string | null;
  courseLink: string | null;
  websiteUrl: string | null;
  ssgUrl: string | null;
  imageUrl: string | null;
  fundingBadges: FundingBadge[];
  fundingValidity: { from: string | null; to: string | null; state: 'valid' | 'expiring' | 'expired' | 'unknown' };
  active: boolean;
  isFavourite: boolean;
  started: boolean;
  attended: boolean;
  upcoming: boolean;
  upcomingRuns: BrowseCourseRun[];
}

type Tab = 'all' | 'favourites' | 'upcoming' | 'attended';
type SortKey = 'code' | 'title' | 'nextRun';

const PAGE_SIZE = 20;
const SCHEDULE_STEP = 3;
const TYPE_ORDER = ['WSQ', 'CASL', 'IBF', 'Non-WSQ'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const parseYmd = (ymd: string | null) => {
  if (!ymd) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  return y && m && d ? { y, m, d, wd: WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] } : null;
};

/** "2027-01-12" → "12 Jan 2027", no time-zone shift. */
const fmtDay = (ymd: string | null): string => {
  const p = parseYmd(ymd);
  return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : '–';
};

/** "12 Dec 2026 (Sat)" or "12 – 13 Dec 2026 (Sat/Sun)", as on the ai-mms page. */
const fmtSchedule = (start: string | null, end: string | null): string => {
  const a = parseYmd(start);
  if (!a) return '–';
  const b = parseYmd(end);
  if (!b || end === start) return `${a.d} ${MONTHS[a.m - 1]} ${a.y} (${a.wd})`;
  const left = a.y !== b.y ? `${a.d} ${MONTHS[a.m - 1]} ${a.y}` : a.m !== b.m ? `${a.d} ${MONTHS[a.m - 1]}` : `${a.d}`;
  return `${left} – ${b.d} ${MONTHS[b.m - 1]} ${b.y} (${a.wd}/${b.wd})`;
};

const fmtHours = (h: number): string => (Number.isInteger(h) ? String(h) : h.toFixed(1));
const hoursText = (c: BrowseCourse) => (c.totalHours > 0 ? `${fmtHours(c.totalHours)} Hours` : 'Duration TBC');

const typePill = (type: string): string | null =>
  type === 'WSQ' ? 'wsq' : type === 'CASL' ? 'casl' : type === 'IBF' ? 'ibf' : null;

const StarIcon: React.FC<{ filled: boolean; className?: string }> = ({ filled, className }) => (
  <svg className={className} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.5a.56.56 0 011.04 0l2.13 5.11a.56.56 0 00.47.35l5.52.44c.5.04.7.66.32.99l-4.2 3.6a.56.56 0 00-.18.56l1.28 5.39a.56.56 0 01-.84.61l-4.73-2.89a.56.56 0 00-.59 0l-4.73 2.89a.56.56 0 01-.84-.61l1.28-5.39a.56.56 0 00-.18-.56l-4.2-3.6a.56.56 0 01.32-.99l5.52-.44a.56.56 0 00.47-.35L11.48 3.5z" />
  </svg>
);

/** The storefront funding pills: course type first, then the funding schemes. */
const FundingPills: React.FC<{ course: BrowseCourse }> = ({ course }) => {
  const type = typePill(course.courseType);
  const showType = type && !(type === 'ibf' && course.fundingBadges.some(b => b.key === 'IBF'));
  if (!showType && course.fundingBadges.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Funding options">
      {showType && <span className={`fund-pill fund-pill--${type}`} title={course.courseType}>{course.courseType}</span>}
      {course.fundingBadges.map(b => (
        <span key={b.key} className={`fund-pill fund-pill--${b.css}`} title={b.title}>{b.label}</span>
      ))}
    </div>
  );
};

const StatusChip: React.FC<{ course: BrowseCourse }> = ({ course }) =>
  course.upcoming ? <span className="chip chip-info">Upcoming</span>
    : course.attended ? <span className="chip chip-success">Attended</span>
      : course.started ? <span className="chip chip-info">Started</span>
        : null;

// One height and one border for every action button, so they line up.
const ACTION_BTN = 'btn h-9 border text-sm whitespace-nowrap';

const BrowseCoursesView: React.FC = () => {
  const { handleNavigation } = useLms();
  const [courses, setCourses] = useState<BrowseCourse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('code');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [shownRuns, setShownRuns] = useState<Record<string, number>>({});
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/learner/browse-courses');
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to load courses');
      setCourses(data.courses || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load courses');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setVisible(PAGE_SIZE); }, [tab, typeFilter, search, sortKey]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  const kpis = useMemo(() => ({
    upcoming: courses.filter(c => c.upcoming).length,
    attended: courses.filter(c => c.attended).length,
    favourites: courses.filter(c => c.isFavourite).length,
    active: courses.filter(c => c.active).length,
  }), [courses]);

  const tabCourses = useMemo(() => {
    if (tab === 'favourites') return courses.filter(c => c.isFavourite);
    if (tab === 'upcoming') return courses.filter(c => c.upcoming);
    if (tab === 'attended') return courses.filter(c => c.attended);
    return courses.filter(c => c.active);
  }, [courses, tab]);

  const typeOptions = useMemo(() => {
    const present = new Set<string>(['WSQ', 'CASL', 'IBF', ...tabCourses.map(c => c.courseType)]);
    return Array.from(present).sort((a, b) => {
      const ia = TYPE_ORDER.indexOf(a); const ib = TYPE_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }, [tabCourses]);

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = tabCourses.filter(c => {
      if (typeFilter !== 'all' && c.courseType !== typeFilter) return false;
      if (!words.length) return true;
      const hay = [
        c.title, c.courseCode, c.courseType, c.tscTitle, c.domain, c.skillsFramework,
        ...c.fundingBadges.map(b => b.label),
        ...c.upcomingRuns.map(r => r.courseRunId),
      ].filter(Boolean).join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
    if (sortKey === 'title') return [...list].sort((a, b) => a.title.localeCompare(b.title));
    if (sortKey === 'nextRun') {
      return [...list].sort((a, b) =>
        (a.upcomingRuns[0]?.startDate || '9999').localeCompare(b.upcomingRuns[0]?.startDate || '9999') || a.title.localeCompare(b.title));
    }
    // Newest course code first (TGS-YYYY...).
    return [...list].sort((a, b) => b.courseCode.localeCompare(a.courseCode) || a.title.localeCompare(b.title));
  }, [tabCourses, typeFilter, search, sortKey]);

  const toggleFavourite = async (course: BrowseCourse) => {
    if (savingIds.has(course.id)) return;
    const next = !course.isFavourite;
    setSavingIds(prev => new Set(prev).add(course.id));
    setCourses(prev => prev.map(c => (c.id === course.id ? { ...c, isFavourite: next } : c)));
    try {
      const res = await fetch('/api/learner/course-favourites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: course.id, favourite: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not save');
      setNotice({ kind: 'ok', text: next ? 'Saved to your Favourites' : 'Removed from your Favourites' });
    } catch {
      setCourses(prev => prev.map(c => (c.id === course.id ? { ...c, isFavourite: !next } : c)));
      setNotice({ kind: 'error', text: `Could not ${next ? 'save' : 'remove'} "${course.title}". Please try again.` });
    } finally {
      setSavingIds(prev => { const s = new Set(prev); s.delete(course.id); return s; });
    }
  };

  const openGrantCalculator = (course: BrowseCourse) => {
    try {
      sessionStorage.setItem(GRANT_CALCULATOR_PREFILL_KEY, JSON.stringify({ courseCode: course.courseCode, courseTitle: course.title }));
    } catch {
      // storage unavailable: the calculator still opens, empty
    }
    handleNavigation(View.GrantCalculator);
  };

  const toggleOpen = (id: string) => {
    setOpenIds(prev => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id); else s.add(id);
      return s;
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-64">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto" />
          <p className="mt-2 text-on-surface-secondary">Loading courses...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-8">
        <p className="text-danger mb-4">Error loading courses: {error}</p>
        <button onClick={load} className="btn btn-primary">Retry</button>
      </div>
    );
  }

  const shown = filtered.slice(0, visible);
  const emptyMessage =
    tab === 'favourites' && kpis.favourites === 0 ? 'No favourites yet. Tap ☆ Favourite on any course to save it here.'
      : tab === 'upcoming' && kpis.upcoming === 0 ? 'You have no upcoming classes.'
        : tab === 'attended' && kpis.attended === 0 ? 'You have not attended a course yet.'
          : 'No courses match your search.';

  const tabBtn = (active: boolean) => `tab whitespace-nowrap ${active ? 'tab-active' : ''}`;

  return (
    <div className="space-y-4">
      <h2 className="page-title flex items-center gap-2 text-3xl font-bold text-on-surface">
        <Icon name={IconName.BookOpen} className="w-7 h-7 text-primary" />
        Browse Courses
      </h2>

      {/* KPI cards */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <Card className="p-3 sm:p-6 text-center">
          <p className="text-2xl sm:text-4xl font-bold text-primary">{kpis.upcoming}</p>
          <p className="text-xs sm:text-base text-on-surface-secondary mt-1">Upcoming Courses</p>
        </Card>
        <Card className="p-3 sm:p-6 text-center">
          <p className="text-2xl sm:text-4xl font-bold text-success">{kpis.attended}</p>
          <p className="text-xs sm:text-base text-on-surface-secondary mt-1">Courses Attended</p>
        </Card>
        <Card className="p-3 sm:p-6 text-center">
          <p className="text-2xl sm:text-4xl font-bold text-warning">{kpis.favourites}</p>
          <p className="text-xs sm:text-base text-on-surface-secondary mt-1">Favorite Courses</p>
        </Card>
      </div>

      {/* Tabs: what to show, and course type */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="tabs w-fit max-w-full overflow-x-auto" role="group" aria-label="Show">
          {([
            { key: 'all' as const, label: `All Courses (${kpis.active})` },
            { key: 'favourites' as const, label: 'Favourites' },
            { key: 'upcoming' as const, label: 'Upcoming' },
            { key: 'attended' as const, label: 'Attended' },
          ]).map(t => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} aria-pressed={tab === t.key} className={tabBtn(tab === t.key)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="tabs w-fit max-w-full overflow-x-auto" role="group" aria-label="Course type">
          {['all', ...typeOptions].map(t => (
            <button key={t} type="button" onClick={() => setTypeFilter(t)} aria-pressed={typeFilter === t} className={tabBtn(typeFilter === t)}>
              {t === 'all' ? 'All' : t}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-on-surface-secondary">
          Sort
          <select value={sortKey} onChange={e => setSortKey(e.target.value as SortKey)} className="input py-1.5 text-sm w-auto max-w-[13rem] sm:max-w-none">
            <option value="code">Newest course code</option>
            <option value="title">Title A–Z</option>
            <option value="nextRun">Next class date</option>
          </select>
        </label>
      </div>

      {/* Search */}
      <div className="relative">
        <Icon name={IconName.Search} className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          placeholder="Search courses by keyword, title or course code..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="w-full pl-9 pr-9 py-2.5 text-sm text-on-surface bg-surface border border-default rounded-xl placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent shadow-sm"
          aria-label="Search courses"
        />
        {search && (
          <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-on-surface" aria-label="Clear search">
            <Icon name={IconName.X} className="w-4 h-4" />
          </button>
        )}
      </div>

      <p className="text-sm text-on-surface-secondary">
        Tap <strong className="text-warning">☆ Favourite</strong> on any course to save it to your Favourites. Tap a course to see its details.
      </p>

      {filtered.length === 0 ? (
        <Card className="p-10 text-center text-on-surface-secondary">{emptyMessage}</Card>
      ) : (
        <div className="space-y-2.5">
          {shown.map(course => {
            const isOpen = openIds.has(course.id);
            const next = course.upcomingRuns[0];
            const detailsId = `course-details-${course.id}`;
            const runCount = Math.min(shownRuns[course.id] || SCHEDULE_STEP, course.upcomingRuns.length);
            const validity = course.fundingValidity;
            return (
              <div
                key={course.id}
                className={`rounded-xl border bg-surface shadow-card overflow-hidden transition-colors ${isOpen ? 'border-primary' : 'border-default hover:border-primary/50'}`}
              >
                {/* Row: tap anywhere (except the buttons) to open the details */}
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 sm:gap-4 p-3 cursor-pointer group" onClick={() => toggleOpen(course.id)}>
                  {course.imageUrl ? (
                    <img src={course.imageUrl} alt="" loading="lazy" className="w-24 h-[54px] sm:w-32 sm:h-[72px] flex-shrink-0 rounded-lg object-cover bg-surface-elevated" />
                  ) : (
                    <div className="course-thumb-empty w-24 h-[54px] sm:w-32 sm:h-[72px] flex-shrink-0 rounded-lg flex items-center justify-center p-2 text-center text-[10px] font-semibold leading-tight text-on-primary" aria-hidden="true">
                      {course.title}
                    </div>
                  )}
                  <div className="min-w-0 flex-1 basis-[calc(100%-7rem)] sm:basis-auto">
                    <h3 className="font-bold text-on-surface leading-snug group-hover:text-primary">{course.title}</h3>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-on-surface-secondary">
                      <span className="font-mono">{course.courseCode || '–'}</span>
                      <span aria-hidden="true" className="text-muted">•</span>
                      <span>{hoursText(course)}</span>
                      <span aria-hidden="true" className="text-muted">•</span>
                      <span>
                        {!course.active ? 'No longer offered'
                          : next ? `Next: ${fmtSchedule(next.startDate, next.endDate)}` : 'No upcoming dates yet'}
                      </span>
                      <StatusChip course={course} />
                    </p>
                    <FundingPills course={course} />
                  </div>
                  <div className="flex w-full sm:w-auto items-center justify-end gap-2 flex-shrink-0" onClick={e => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => toggleFavourite(course)}
                      disabled={savingIds.has(course.id)}
                      aria-pressed={course.isFavourite}
                      title={course.isFavourite ? 'Remove from favourites' : 'Add to favourites'}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60 ${
                        course.isFavourite ? 'border-warning bg-warning-bg text-warning' : 'border-strong bg-surface text-on-surface hover:border-warning hover:bg-warning-bg'
                      }`}
                    >
                      <StarIcon filled={course.isFavourite} className="w-4 h-4 text-warning" />
                      {course.isFavourite ? 'Favourited' : 'Favourite'}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleOpen(course.id)}
                      aria-expanded={isOpen}
                      aria-controls={detailsId}
                      className="inline-flex h-9 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {isOpen ? 'Hide' : 'Details'}
                      <Icon name={IconName.ChevronDown} className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div id={detailsId} className="border-t border-default bg-surface-elevated px-4 py-4 sm:px-5">
                    <div className="grid gap-6 md:grid-cols-[minmax(240px,320px)_1fr]">
                      {/* Course facts */}
                      <dl className="text-sm">
                        {[
                          ['Course Code', <span key="v" className="font-mono">{course.courseCode || '–'}</span>],
                          ['Duration', <span key="v">{course.totalHours > 0 ? `${fmtHours(course.totalHours)} hours` : 'TBC'}{course.numOfDays ? ` (${course.numOfDays} day${course.numOfDays === 1 ? '' : 's'})` : ''}</span>],
                          ['Course Type', <span key="v">{course.courseType}</span>],
                          ...(validity.to ? [['Funding Validity', (
                            <span key="v" className={validity.state === 'expired' ? 'text-danger' : validity.state === 'expiring' ? 'text-warning' : ''}>
                              {validity.from ? `${fmtDay(validity.from)} – ` : 'Until '}{fmtDay(validity.to)}
                              {validity.state === 'expired' && ' (expired)'}{validity.state === 'expiring' && ' (ends soon)'}
                            </span>
                          )]] : []),
                          ...((course.upcoming || course.attended || course.started) ? [['My Status', <StatusChip key="v" course={course} />]] : []),
                        ].map(([label, value]) => (
                          <div key={label as string} className="grid grid-cols-[7.5rem_1fr] items-baseline gap-3 border-b border-default py-1.5 last:border-b-0">
                            <dt className="font-semibold text-muted">{label}</dt>
                            <dd className="font-semibold text-on-surface">{value}</dd>
                          </div>
                        ))}
                      </dl>

                      {/* Upcoming schedules: date chips, three at a time */}
                      <div>
                        <p className="text-sm font-bold text-on-surface mb-2.5">
                          Upcoming Schedules{course.upcomingRuns.length ? ` (${course.upcomingRuns.length})` : ''}
                        </p>
                        {course.upcomingRuns.length === 0 ? (
                          <p className="text-sm text-muted">No upcoming dates yet</p>
                        ) : (
                          <>
                            {/* Date chips, as on the ai-mms Browse Courses page */}
                            <div className="flex flex-wrap gap-1.5">
                              {course.upcomingRuns.slice(0, runCount).map(run => {
                                const label = `${fmtSchedule(run.startDate, run.endDate)}${run.classType && run.classType !== 'Physical' ? ` · ${run.classType}` : ''}`;
                                const tip = [
                                  `Run ${run.courseRunId}`,
                                  run.classType || 'Physical',
                                  run.enrolled ? 'You are enrolled' : run.registrationClosingDate ? `Register by ${fmtDay(run.registrationClosingDate)}` : '',
                                  !run.enrolled && run.ssgApplyUrl ? 'Click to apply on MySkillsFuture' : '',
                                ].filter(Boolean).join(' · ');
                                const chip = 'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap';
                                if (run.enrolled) {
                                  return (
                                    <span key={run.runId} title={tip} className={`${chip} border-success bg-success-bg text-success`}>
                                      <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" />
                                      {label} · Enrolled
                                    </span>
                                  );
                                }
                                return run.ssgApplyUrl ? (
                                  <a
                                    key={run.runId}
                                    href={run.ssgApplyUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={tip}
                                    className={`${chip} border-primary/30 bg-surface text-on-surface hover:border-primary hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
                                  >
                                    {label}
                                  </a>
                                ) : (
                                  <span key={run.runId} title={tip} className={`${chip} border-primary/30 bg-surface text-on-surface`}>
                                    {label}
                                  </span>
                                );
                              })}
                            </div>
                            {course.upcomingRuns.length > SCHEDULE_STEP && (
                              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                {runCount < course.upcomingRuns.length && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => setShownRuns(p => ({ ...p, [course.id]: runCount + SCHEDULE_STEP }))}
                                      className="whitespace-nowrap font-semibold text-primary hover:underline"
                                    >
                                      Show {Math.min(SCHEDULE_STEP, course.upcomingRuns.length - runCount)} more
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setShownRuns(p => ({ ...p, [course.id]: course.upcomingRuns.length }))}
                                      className="whitespace-nowrap font-semibold text-primary hover:underline"
                                    >
                                      Show all
                                    </button>
                                  </>
                                )}
                                {runCount > SCHEDULE_STEP && (
                                  <button
                                    type="button"
                                    onClick={() => setShownRuns(p => ({ ...p, [course.id]: SCHEDULE_STEP }))}
                                    className="whitespace-nowrap font-semibold text-muted hover:text-on-surface hover:underline"
                                  >
                                    Show fewer
                                  </button>
                                )}
                                <span className="text-muted">Showing {runCount} of {course.upcomingRuns.length}</span>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Actions, as on the ai-mms page: one row, same height, under the details */}
                    <div className="mt-5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                      {course.websiteUrl && (
                        <a href={course.websiteUrl} target="_blank" rel="noopener noreferrer" className={`${ACTION_BTN} btn-primary border-primary`}>
                          Register on Course Page
                          <Icon name={IconName.ExternalLink} className="w-4 h-4" />
                        </a>
                      )}
                      {course.ssgUrl && (
                        <a href={course.ssgUrl} target="_blank" rel="noopener noreferrer" className={`${ACTION_BTN} btn-outline`} title="Direct application on the SkillsFuture (MySkillsFuture) portal">
                          Direct Application
                          <Icon name={IconName.ExternalLink} className="w-4 h-4" />
                        </a>
                      )}
                      {course.ssgUrl && (
                        <button type="button" onClick={() => openGrantCalculator(course)} className={`${ACTION_BTN} btn-outline`} title="Estimate your course fee after grants">
                          <Icon name={IconName.Calculator} className="w-4 h-4" />
                          Grant Calculator
                        </button>
                      )}
                      {!course.active && <span className="text-sm text-muted">No longer offered</span>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {visible < filtered.length && (
            <div className="text-center pt-2">
              <button onClick={() => setVisible(v => v + PAGE_SIZE)} className="btn btn-outline">
                Show more courses ({filtered.length - visible} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className={`fixed bottom-7 left-1/2 z-50 -translate-x-1/2 rounded-xl px-4 py-2.5 text-sm font-semibold shadow-lg ${
            notice.kind === 'ok' ? 'bg-on-surface text-surface' : 'bg-danger text-on-primary'
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
};

export default BrowseCoursesView;
