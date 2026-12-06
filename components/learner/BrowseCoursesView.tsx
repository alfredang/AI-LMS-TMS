import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card } from '../ui/Card';
import { Icon, IconName } from '../ui/Icon';
import { useLms } from '@contexts/LmsContext';
import { View } from '@app-types';
import { GRANT_CALCULATOR_PREFILL_KEY } from '../LearnerGrantCalculatorView';

/**
 * Learner → Browse Courses. Lists every active WSQ, CASL and IBF course with its
 * upcoming SSG course runs (GET /api/learner/browse-courses), lets the learner
 * search, filter by course type, star favourites and see the courses they have
 * started or attended. Each course shows its funding badges and validity, links
 * to register on our website or apply on MySkillsFuture, and opens the Grant
 * Calculator with the course filled in.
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
  fundingBadges: FundingBadge[];
  fundingValidity: { from: string | null; to: string | null; state: 'valid' | 'expiring' | 'expired' | 'unknown' };
  active: boolean;
  isFavourite: boolean;
  started: boolean;
  attended: boolean;
  upcomingRuns: BrowseCourseRun[];
}

type Tab = 'all' | 'favourites' | 'attended';
type SortKey = 'code' | 'title' | 'nextRun';

const PAGE_SIZE = 20;
const RUNS_PREVIEW = 4;
const TYPE_ORDER = ['WSQ', 'CASL', 'IBF', 'Non-WSQ'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2027-01-12" → "12 Jan 2027" without any time-zone shift. */
const fmtDay = (ymd: string | null, withYear = true): string => {
  if (!ymd) return '–';
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return withYear ? `${d} ${MONTHS[m - 1]} ${y}` : `${d} ${MONTHS[m - 1]}`;
};

const fmtRange = (start: string | null, end: string | null): string => {
  if (!start) return '–';
  if (!end || end === start) return fmtDay(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${fmtDay(start, false)} – ${fmtDay(end)}`;
  return `${fmtDay(start)} – ${fmtDay(end)}`;
};

const fmtHours = (h: number): string => (Number.isInteger(h) ? String(h) : h.toFixed(1));

const typeChip = (type: string): string => {
  switch (type) {
    case 'WSQ': return 'chip-info';
    case 'CASL': return 'chip-success';
    case 'IBF': return 'chip-warning';
    default: return 'chip-neutral';
  }
};

const StarIcon: React.FC<{ filled: boolean; className?: string }> = ({ filled, className }) => (
  <svg className={className} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.5a.56.56 0 011.04 0l2.13 5.11a.56.56 0 00.47.35l5.52.44c.5.04.7.66.32.99l-4.2 3.6a.56.56 0 00-.18.56l1.28 5.39a.56.56 0 01-.84.61l-4.73-2.89a.56.56 0 00-.59 0l-4.73 2.89a.56.56 0 01-.84-.61l1.28-5.39a.56.56 0 00-.18-.56l-4.2-3.6a.56.56 0 01.32-.99l5.52-.44a.56.56 0 00.47-.35L11.48 3.5z" />
  </svg>
);

const CourseActions: React.FC<{ course: BrowseCourse; onGrantCalculator: (c: BrowseCourse) => void }> = ({ course, onGrantCalculator }) => (
  <>
    {course.websiteUrl && (
      <a href={course.websiteUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary inline-flex items-center justify-center gap-1.5 text-sm">
        Register on Website
        <Icon name={IconName.ExternalLink} className="w-4 h-4" />
      </a>
    )}
    {course.ssgUrl && (
      <a href={course.ssgUrl} target="_blank" rel="noopener noreferrer" className="btn btn-outline inline-flex items-center justify-center gap-1.5 text-sm whitespace-nowrap" title="Apply directly on MySkillsFuture (SSG)">
        Apply on MySkillsFuture
        <Icon name={IconName.ExternalLink} className="w-4 h-4" />
      </a>
    )}
    {course.ssgUrl && (
      <button onClick={() => onGrantCalculator(course)} className="btn btn-ghost inline-flex items-center justify-center gap-1.5 text-sm" title="Estimate your course fee after grants">
        <Icon name={IconName.Calculator} className="w-4 h-4" />
        Grant Calculator
      </button>
    )}
  </>
);

const badgeChip = (key: string): string => (key === 'FREE_AI' ? 'chip-success' : 'chip-info');

const BrowseCoursesView: React.FC = () => {
  const { handleNavigation } = useLms();
  const [courses, setCourses] = useState<BrowseCourse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [withRunsOnly, setWithRunsOnly] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('code');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [favError, setFavError] = useState<string | null>(null);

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

  // Reset paging whenever the filters change.
  useEffect(() => { setVisible(PAGE_SIZE); }, [tab, typeFilter, search, withRunsOnly, sortKey]);

  const kpis = useMemo(() => ({
    attended: courses.filter(c => c.attended).length,
    started: courses.filter(c => c.started).length,
    favourites: courses.filter(c => c.isFavourite).length,
    active: courses.filter(c => c.active).length,
  }), [courses]);

  // Courses for the current tab; the type chips count within it.
  const tabCourses = useMemo(() => {
    if (tab === 'favourites') return courses.filter(c => c.isFavourite);
    if (tab === 'attended') return courses.filter(c => c.attended);
    return courses.filter(c => c.active);
  }, [courses, tab]);

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of tabCourses) counts.set(c.courseType, (counts.get(c.courseType) || 0) + 1);
    return counts;
  }, [tabCourses]);

  const typeOptions = useMemo(() => {
    const present = new Set<string>(['WSQ', 'CASL', 'IBF', ...Array.from(typeCounts.keys())]);
    return Array.from(present).sort((a, b) => {
      const ia = TYPE_ORDER.indexOf(a); const ib = TYPE_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }, [typeCounts]);

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = tabCourses.filter(c => {
      if (typeFilter !== 'all' && c.courseType !== typeFilter) return false;
      if (withRunsOnly && c.upcomingRuns.length === 0) return false;
      if (!words.length) return true;
      const hay = [
        c.title, c.courseCode, c.courseType, c.tscTitle, c.domain, c.skillsFramework,
        ...c.fundingBadges.map(b => b.label),
        ...c.upcomingRuns.map(r => r.courseRunId),
      ].filter(Boolean).join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
    if (sortKey === 'code') {
      // Newest course code first (TGS-YYYY...).
      return [...list].sort((a, b) => b.courseCode.localeCompare(a.courseCode) || a.title.localeCompare(b.title));
    }
    if (sortKey === 'title') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortKey === 'nextRun') {
      return [...list].sort((a, b) => {
        const na = a.upcomingRuns[0]?.startDate || '9999';
        const nb = b.upcomingRuns[0]?.startDate || '9999';
        return na.localeCompare(nb) || a.title.localeCompare(b.title);
      });
    }
    return list;
  }, [tabCourses, typeFilter, withRunsOnly, search, sortKey]);

  const toggleFavourite = async (course: BrowseCourse) => {
    if (savingIds.has(course.id)) return;
    const next = !course.isFavourite;
    setFavError(null);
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
    } catch {
      setCourses(prev => prev.map(c => (c.id === course.id ? { ...c, isFavourite: !next } : c)));
      setFavError(`Could not ${next ? 'add' : 'remove'} "${course.title}" ${next ? 'to' : 'from'} your favourites. Please try again.`);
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

  const toggleExpanded = (id: string) => {
    setExpanded(prev => {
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
    tab === 'favourites' && kpis.favourites === 0
      ? 'You have no favourite courses yet. Tap the star on a course to add it here.'
      : tab === 'attended' && kpis.attended === 0
        ? 'You have not attended a course yet.'
        : 'No courses match your search.';

  return (
    <div className="space-y-4">
      <div>
        <h2 className="page-title text-3xl font-bold text-on-surface">Browse Courses</h2>
        <p className="text-sm text-muted mt-1">Active WSQ, CASL and IBF courses and their upcoming classes.</p>
      </div>

      {/* KPI Stat Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="p-6 text-center">
          <p className="text-4xl font-bold text-success">{kpis.attended}</p>
          <p className="text-on-surface-secondary mt-1">Courses Attended</p>
        </Card>
        <Card className="p-6 text-center">
          <p className="text-4xl font-bold text-primary">{kpis.started}</p>
          <p className="text-on-surface-secondary mt-1">Courses Started</p>
        </Card>
        <Card className="p-6 text-center">
          <p className="text-4xl font-bold text-warning">{kpis.favourites}</p>
          <p className="text-on-surface-secondary mt-1">Favourite Courses</p>
        </Card>
        <Card className="p-6 text-center">
          <p className="text-4xl font-bold text-muted">{kpis.active}</p>
          <p className="text-on-surface-secondary mt-1">Active Courses</p>
        </Card>
      </div>

      {/* Tabs */}
      <div className="tabs w-fit">
        {([
          { key: 'all' as const, label: 'All Courses' },
          { key: 'favourites' as const, label: `Favourites (${kpis.favourites})` },
          { key: 'attended' as const, label: `Attended (${kpis.attended})` },
        ]).map(t => (
          <button key={t.key} onClick={() => setTab(t.key)} className={`tab ${tab === t.key ? 'tab-active' : ''}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Icon name={IconName.Search} className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          placeholder="Search by keyword, course title, course code or run ID..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="w-full pl-9 pr-9 py-2.5 text-sm text-on-surface bg-surface border border-default rounded-xl placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent shadow-sm"
          aria-label="Search courses"
        />
        {search && (
          <button
            onClick={() => setSearch('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-on-surface"
            aria-label="Clear search"
          >
            <Icon name={IconName.X} className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Type filter + options */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-on-surface-secondary mr-1">Course type:</span>
        {['all', ...typeOptions].map(t => {
          const count = t === 'all' ? tabCourses.length : (typeCounts.get(t) || 0);
          const active = typeFilter === t;
          return (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              aria-pressed={active}
              className={`rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
                active ? 'bg-primary text-on-primary border-primary' : 'bg-surface text-on-surface border-default hover:bg-surface-hover'
              }`}
            >
              {t === 'all' ? 'All' : t} <span className={active ? 'opacity-80' : 'text-muted'}>({count})</span>
            </button>
          );
        })}
        <div className="flex items-center gap-4 ml-auto">
          <label className="flex items-center gap-2 text-sm text-on-surface-secondary cursor-pointer">
            <input type="checkbox" checked={withRunsOnly} onChange={e => setWithRunsOnly(e.target.checked)} className="rounded border-strong text-primary focus:ring-primary" />
            With upcoming classes only
          </label>
          <label className="flex items-center gap-2 text-sm text-on-surface-secondary">
            Sort
            <select value={sortKey} onChange={e => setSortKey(e.target.value as SortKey)} className="input py-1.5 text-sm w-auto">
              <option value="code">Course code (newest first)</option>
              <option value="title">Title A–Z</option>
              <option value="nextRun">Next class date</option>
            </select>
          </label>
        </div>
      </div>

      {favError && (
        <div className="rounded-xl border border-default bg-danger-bg text-danger text-sm px-4 py-2" role="alert">{favError}</div>
      )}

      <p className="text-sm text-muted">
        Showing {Math.min(visible, filtered.length)} of {filtered.length} course{filtered.length === 1 ? '' : 's'}
      </p>

      {filtered.length === 0 ? (
        <Card className="p-10 text-center text-on-surface-secondary">{emptyMessage}</Card>
      ) : (
        <div className="space-y-3">
          {shown.map(course => {
            const isExpanded = expanded.has(course.id);
            const runs = isExpanded ? course.upcomingRuns : course.upcomingRuns.slice(0, RUNS_PREVIEW);
            const more = course.upcomingRuns.length - RUNS_PREVIEW;
            return (
              <Card key={course.id} className="p-5">
                <div className="flex items-start gap-3">
                  <button
                    onClick={() => toggleFavourite(course)}
                    disabled={savingIds.has(course.id)}
                    className={`flex h-9 w-9 flex-shrink-0 mt-0.5 items-center justify-center rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60 ${
                      course.isFavourite ? 'border-warning text-warning bg-warning-bg' : 'border-strong text-muted hover:border-warning hover:text-warning'
                    }`}
                    title={course.isFavourite ? 'Remove from favourites' : 'Add to favourites'}
                    aria-label={course.isFavourite ? `Remove ${course.title} from favourites` : `Add ${course.title} to favourites`}
                    aria-pressed={course.isFavourite}
                  >
                    <StarIcon filled={course.isFavourite} className="w-5 h-5" />
                  </button>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-semibold text-on-surface">{course.title}</h3>
                      <span className={`chip ${typeChip(course.courseType)}`}>{course.courseType}</span>
                      {course.attended && <span className="chip chip-success">Attended</span>}
                      {course.started && !course.attended && <span className="chip chip-info">In progress</span>}
                      {!course.active && <span className="chip chip-neutral">No longer offered</span>}
                    </div>

                    <div className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm text-on-surface-secondary">
                      <span><span className="text-muted">Course code:</span> <span className="font-mono">{course.courseCode || '–'}</span></span>
                      <span>
                        <span className="text-muted">Duration:</span>{' '}
                        {course.totalHours > 0 ? `${fmtHours(course.totalHours)} hrs` : '–'}
                        {course.numOfDays ? ` (${course.numOfDays} day${course.numOfDays === 1 ? '' : 's'})` : ''}
                        {course.assessmentHours > 0 && (
                          <span className="text-muted"> · {fmtHours(course.trainingHours)} h training + {fmtHours(course.assessmentHours)} h assessment</span>
                        )}
                      </span>
                    </div>

                    {course.fundingBadges.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Funding options">
                        {course.fundingBadges.map(b => (
                          <span key={b.key} className={`chip ${badgeChip(b.key)}`} title={b.title}>{b.label}</span>
                        ))}
                      </div>
                    )}

                    {course.fundingValidity.to && (
                      <p className="mt-1.5 text-sm">
                        <span className="text-muted">Funding validity:</span>{' '}
                        <span className={
                          course.fundingValidity.state === 'expired' ? 'text-danger font-medium'
                            : course.fundingValidity.state === 'expiring' ? 'text-warning font-medium'
                              : 'text-on-surface-secondary'
                        }>
                          {course.fundingValidity.from ? `${fmtDay(course.fundingValidity.from)} – ` : 'until '}
                          {fmtDay(course.fundingValidity.to)}
                          {course.fundingValidity.state === 'expired' && ' (expired)'}
                          {course.fundingValidity.state === 'expiring' && ' (ends soon)'}
                        </span>
                      </p>
                    )}

                    <div className="mt-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                        Upcoming classes ({course.upcomingRuns.length})
                      </p>
                      {course.upcomingRuns.length === 0 ? (
                        <p className="text-sm text-muted">No upcoming class scheduled yet.</p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {runs.map(run => (
                            <div
                              key={run.runId}
                              className={`rounded-lg border px-3 py-1.5 text-sm ${run.enrolled ? 'border-success bg-success-bg' : 'border-default bg-surface-elevated'}`}
                              title={run.registrationClosingDate ? `Registration closes ${fmtDay(run.registrationClosingDate)}` : undefined}
                            >
                              <span className="font-medium text-on-surface">{fmtRange(run.startDate, run.endDate)}</span>
                              <span className="text-muted"> · {run.classType || 'Physical'} · Run {run.courseRunId}</span>
                              {run.enrolled && <span className="ml-1 font-semibold text-success">· Enrolled</span>}
                              {!run.enrolled && run.ssgApplyUrl && (
                                <a
                                  href={run.ssgApplyUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-2 font-semibold text-primary hover:underline"
                                  title="Apply for this class on MySkillsFuture"
                                >
                                  Apply on SSG ↗
                                </a>
                              )}
                            </div>
                          ))}
                          {more > 0 && (
                            <button onClick={() => toggleExpanded(course.id)} className="rounded-lg px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/10">
                              {isExpanded ? 'Show fewer' : `+${more} more`}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="hidden sm:flex flex-col gap-2 flex-shrink-0 w-60">
                    <CourseActions course={course} onGrantCalculator={openGrantCalculator} />
                  </div>
                </div>
                <div className="sm:hidden mt-3 flex flex-col gap-2">
                  <CourseActions course={course} onGrantCalculator={openGrantCalculator} />
                </div>
              </Card>
            );
          })}
          {visible < filtered.length && (
            <div className="text-center pt-2">
              <button onClick={() => setVisible(v => v + PAGE_SIZE)} className="btn btn-outline">
                Show more ({filtered.length - visible} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default BrowseCoursesView;
