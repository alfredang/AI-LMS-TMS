import React, { useState, useEffect, useRef } from 'react';
import { UPCOMING_LIST_DEFAULTS } from '@lib/class/classListDefaults';
import { CLASS_TYPES, UPCOMING_COLUMNS, upcomingColumnOptionLabel, type UpcomingColumn, type UpcomingColumnFilters, type UpcomingColumnOptions } from '@lib/class/upcomingClassColumns';
import { saveClassType } from '@lib/class/saveClassType';
import ReactDOM from 'react-dom';
import { useLms } from '@contexts/LmsContext';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Icon, IconName } from './ui/Icon';
import { AdminPage } from '@app-types';
import { getApiUrl } from '@/lib/urlHelpers';
import { getLocalYMD } from '@/lib/dateHelpers';
import { deriveClassStatus } from '@/lib/class/confirmedClassRule';
import ClassExpandedRecords from './admin/ClassExpandedRecords';
import TentativeClassModal, { type SavedTentativeClass } from './admin/TentativeClassModal';

/**
 * Fixed horizontal scrollbar pinned to the bottom of the viewport.
 * Syncs scroll position bidirectionally with the table container.
 */
const StickyScrollbar: React.FC<{ tableRef: React.RefObject<HTMLDivElement | null> }> = ({ tableRef }) => {
  const scrollbarRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ display: 'none' });

  useEffect(() => {
    const el = document.createElement('div');
    el.id = 'upcoming-sticky-scrollbar-portal';
    document.body.appendChild(el);
    setPortalTarget(el);
    return () => { if (document.body.contains(el)) document.body.removeChild(el); };
  }, []);

  useEffect(() => {
    const table = tableRef.current;
    const scrollbar = scrollbarRef.current;
    const inner = innerRef.current;
    if (!table || !scrollbar || !inner) return;

    const update = () => {
      const rect = table.getBoundingClientRect();
      const scrollW = table.scrollWidth;
      const clientW = table.clientWidth;
      inner.style.width = `${scrollW}px`;

      const overflows = scrollW > clientW;
      const nativeScrollbarVisible = rect.bottom <= window.innerHeight;

      if (overflows && !nativeScrollbarVisible) {
        setStyle({
          position: 'fixed',
          bottom: 0,
          left: rect.left,
          width: rect.width,
          height: 18,
          zIndex: 9999,
          overflowX: 'auto',
          overflowY: 'hidden',
          background: 'rgb(var(--c-surface-elevated))', // design-system token
        });
      } else {
        setStyle({ display: 'none' });
      }
    };

    const syncToScrollbar = () => {
      if (syncing.current) return;
      syncing.current = true;
      scrollbar.scrollLeft = table.scrollLeft;
      requestAnimationFrame(() => { syncing.current = false; });
    };

    const syncToTable = () => {
      if (syncing.current) return;
      syncing.current = true;
      table.scrollLeft = scrollbar.scrollLeft;
      requestAnimationFrame(() => { syncing.current = false; });
    };

    table.addEventListener('scroll', syncToScrollbar);
    scrollbar.addEventListener('scroll', syncToTable);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();

    return () => {
      table.removeEventListener('scroll', syncToScrollbar);
      scrollbar.removeEventListener('scroll', syncToTable);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [tableRef, portalTarget]);

  if (!portalTarget) return null;

  return ReactDOM.createPortal(
    <div ref={scrollbarRef} style={style}>
      <div ref={innerRef} style={{ height: 1 }} />
    </div>,
    portalTarget
  );
};

/**
 * Fixed header clone pinned below the site nav (64px).
 * Renders the same interactive header at the measured column widths.
 */
const StickyHeader: React.FC<{
  tableRef: React.RefObject<HTMLDivElement | null>;
  theadRef: React.RefObject<HTMLTableSectionElement | null>;
  children: React.ReactNode;
}> = ({ tableRef, theadRef, children }) => {
  const stickyTableRef = useRef<HTMLTableElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<{ left: number; width: number; tableWidth: number; columns: number[] } | null>(null);

  useEffect(() => {
    const el = document.createElement('div');
    el.id = 'upcoming-sticky-header-portal';
    document.body.appendChild(el);
    setPortalTarget(el);
    return () => { if (document.body.contains(el)) document.body.removeChild(el); };
  }, []);

  useEffect(() => {
    const table = tableRef.current;
    const thead = theadRef.current;
    if (!table || !thead || !portalTarget) return;

    const SITE_HEADER_HEIGHT = 64;

    const update = () => {
      const tableRect = table.getBoundingClientRect();
      const theadRect = thead.getBoundingClientRect();

      const shouldShow = theadRect.top < SITE_HEADER_HEIGHT && tableRect.bottom > SITE_HEADER_HEIGHT + 100;

      setLayout(shouldShow ? {
        left: tableRect.left,
        width: tableRect.width,
        tableWidth: table.scrollWidth,
        columns: Array.from(thead.querySelectorAll('th'), cell => cell.getBoundingClientRect().width),
      } : null);
    };

    const syncScroll = () => {
      if (stickyTableRef.current) stickyTableRef.current.style.marginLeft = `-${table.scrollLeft}px`;
    };

    table.addEventListener('scroll', syncScroll);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = new ResizeObserver(update);
    observer.observe(thead);
    update();

    return () => {
      table.removeEventListener('scroll', syncScroll);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  }, [tableRef, theadRef, portalTarget]);

  if (!portalTarget || !layout) return null;

  return ReactDOM.createPortal(
    <div
      style={{
        position: 'fixed', top: 64, left: layout.left, width: layout.width, zIndex: 25, overflow: 'hidden',
        background: 'rgb(var(--c-surface))',
        boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
      }}
    >
      <table ref={stickyTableRef} className="text-sm border-collapse" style={{
        width: layout.tableWidth, marginLeft: -(tableRef.current?.scrollLeft || 0), tableLayout: 'fixed',
      }}>
        <colgroup>{layout.columns.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
        <thead className="bg-surface-elevated">{children}</thead>
      </table>
    </div>,
    portalTarget
  );
};

const getStatusColor = (status: string) => {
    switch (status) {
        case 'Paid':
        case 'Claimed':
        case 'Approved':
        case 'Completed':
        case 'Competent':
        case 'Pass':
        case 'Success':
        case 'Successful':
        case 'Full Payment':
        case 'Confirmed':
            return 'bg-green-100 text-green-800';
        case 'Processing':
        case 'Reschedule':
            return 'bg-blue-100 text-blue-800';
        case 'Pending':
        case 'In Progress':
            return 'bg-yellow-100 text-yellow-800';
        case 'Overdue':
        case 'Rejected':
        case 'Unpaid':
        case 'Not Yet Competent':
        case 'Fail':
        case 'Failed':
        case 'Cancelled':
            return 'bg-danger-bg text-danger';
        case 'Unconfirmed':
            return 'bg-purple-100 text-purple-800 dark:bg-purple-900/50 dark:text-purple-200';
        default:
            return 'bg-surface-elevated text-gray-800 dark:text-gray-300';
    }
};

interface UpcomingClass {
    id: string; // UUID of the course run
    courseRunId: string;
    courseTitle: string;
    courseCode: string;
    classStatus: string;
    digitalAttendanceId: string;
    startDate: string;
    endDate: string;
    startDateText?: string; // YYYY-MM-DD, the class's first day
    endDateText?: string; // YYYY-MM-DD, the class's last day
    assignedTrainerTpg: string;
    assignedTrainerTpgEmail: string;
    tpgSyncStatus: string | null;
    assignedTrainerLocal: string;
    assignedTrainerLocalEmail: string;
    nextAvailableTrainer: string;
    nextAvailableTrainerEmail: string;
    latestInvitationStatus: string;
    latestInvitationTrainer: string;
    numOfTrainee: number;
    enrolledLearners: number;
    provisionalLearners: number;
    hasLearners?: boolean;
    modeOfTraining: string;
    classType: string;
    invitationPaused: boolean;
    trainerInCalendar: boolean | null;
    calendarNameMismatch: boolean;
    attendanceScore: number | null;
    trainersList: string;
    invitationOutcome?: {
        state: 'accepted' | 'pending' | 'exhausted' | 'open' | 'none';
        pendingTrainer: string;
        pendingSince: string | null;
        acceptedTrainer: string;
        acceptedAt: string | null;
        declinedCount: number;
        resolvableCount: number;
        listCount: number;
    };
    attentionIssue?: 'exhausted' | 'no_lms' | 'no_tpg' | null;
    invitationChain?: Array<{
        name: string;
        resolved: boolean;
        assigned: boolean;
        status: string;
        sentAt: string | null;
        respondedAt: string | null;
    }>;
    virtualMeetingLink?: string;
    virtualMeetingHostLink?: string;
    virtualMeetingProvider?: string;
    virtualMeetingExternalId?: string;
    virtualMeetingStatus?: string;
}

interface Trainer {
    trainer_name: string;
}

const splitTrainerList = (list: string): string[] => {
    const s = (list || '').trim();
    if (!s) return [];
    if (s.includes('|')) return s.split('|').map(x => x.trim()).filter(Boolean);
    return s.split(',').map(x => x.trim()).filter(Boolean);
};

function EnrolmentCountHeader() {
    return <th scope="col" className="px-3 py-3 text-center text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap"
        title="Enrolled learners / provisional learners">Enrolled (Y/N)</th>;
}

const upcomingColumnEntries = Object.entries(UPCOMING_COLUMNS) as [UpcomingColumn, string][];

function UpcomingColumnHeader({ column, label, value, options, onChange }: {
    column: UpcomingColumn;
    label: string;
    value: string;
    options: readonly string[];
    onChange?: (value: string) => void;
}) {
    const values = value && !options.includes(value) ? [value, ...options] : options;
    const title = column === 'calendar' ? 'On the TMS Admin Calendar with a trainer'
        : column === 'enrolment' ? 'Enrolled learners / provisional learners' : undefined;
    return <th scope="col" className={`px-3 py-2 text-xs font-medium text-muted whitespace-nowrap ${column === 'courseTitle' ? 'text-center' : 'text-left'}`}>
        <span className="block uppercase tracking-wider" title={title}>{label}</span>
        {onChange && <select aria-label={`Filter ${label}`} value={value} onChange={e => onChange(e.target.value)}
            className={`mt-1 w-full min-w-[4rem] max-w-[12rem] rounded border px-1.5 py-1 text-xs bg-surface ${value ? 'border-primary text-primary' : 'border-default text-on-surface-secondary'}`}>
            <option value="">All</option>
            {values.map(option => <option key={option} value={option}>{upcomingColumnOptionLabel(column, option)}</option>)}
        </select>}
    </th>;
}

function LearnerCountCells({ run }: { run: UpcomingClass }) {
    return <>
        <td className="px-4 py-2 text-sm text-center text-on-surface-secondary">{run.enrolledLearners + run.provisionalLearners}</td>
        <td className="px-3 py-2 whitespace-nowrap text-sm text-center font-medium tabular-nums">
            <span className="text-success" title="Enrolled"><span className="sr-only">Enrolled: </span>{run.enrolledLearners}</span>
            <span className="text-muted px-0.5" aria-hidden="true">/</span>
            <span className="text-danger" title="Provisional"><span className="sr-only">Provisional: </span>{run.provisionalLearners}</span>
        </td>
    </>;
}

function ClassTypeSelect({ run, onSaved }: { run: UpcomingClass; onSaved: (type: string, warning?: string) => void }) {
    const [saving, setSaving] = useState('');
    const [message, setMessage] = useState('');
    const value = saving || run.classType || 'Physical';
    const colour = value === 'Virtual' ? 'bg-info-bg text-info'
        : value === 'Hybrid' ? 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300'
        : value === 'External' ? 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300'
        : 'bg-surface-elevated text-on-surface-secondary';
    return <>
        <select
            aria-label={`Class type for ${run.courseRunId || run.courseTitle}`}
            value={value}
            disabled={!!saving}
            aria-busy={!!saving}
            className={`text-xs font-semibold rounded-full pl-2 pr-6 py-1 border-0 cursor-pointer focus:ring-2 focus:ring-blue-500 disabled:cursor-wait disabled:opacity-60 ${colour}`}
            onChange={async e => {
                const type = e.target.value;
                setSaving(type);
                setMessage('');
                try {
                    const warning = await saveClassType(run.id, type);
                    setMessage(warning || '');
                    onSaved(type, warning);
                } catch (error) {
                    setMessage(error instanceof Error ? error.message : 'Could not save the class type.');
                } finally {
                    setSaving('');
                }
            }}
        >
            {CLASS_TYPES.map(type => <option key={type} value={type} className="bg-surface text-on-surface">{type}</option>)}
        </select>
        {message && <div role="alert" className="mt-1 w-44 whitespace-normal text-xs text-danger">{message}</div>}
    </>;
}

interface UpcomingClassesTableProps {
    showTitle?: boolean;
    showFilters?: boolean;
    includeOngoing?: boolean;
}

export const UpcomingClassesTable: React.FC<UpcomingClassesTableProps> = ({
    showTitle = true,
    showFilters = true,
    includeOngoing = false,
}) => {
    const {
        setAdminPage,
        setEditingCourseRun,
        setSelectedCourseRunId,
        classListCurrentPage,
        setClassListCurrentPage,
        setClassListReturnTo,
    } = useLms();
    const [currentPage, setCurrentPage] = useState(() => classListCurrentPage);

    // Track initial mount to prevent filter-reset effects from overriding the restored page
    const isInitialMount = useRef(true);
    // Track current page in a ref for the visibilitychange listener to avoid closure bugs
    const currentPageRef = useRef(currentPage);

    useEffect(() => {
        currentPageRef.current = currentPage;
        // Sync back to context so edit→return preserves the page
        setClassListCurrentPage(currentPage);
    }, [currentPage]);
    const [searchQuery, setSearchQuery] = useState('');
    const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

    // Advanced filter states
    const [courseTitle, setCourseTitle] = useState('');
    const [courseCode, setCourseCode] = useState('');
    const [courseRunId, setCourseRunId] = useState('');
    const [selectedTrainer, setSelectedTrainer] = useState('');
    // Default to 'ActiveOnly' (Pending + Confirmed) so the Upcoming Classes
    // list doesn't clutter with cancelled runs. Admins can switch to 'all' or
    // 'Cancelled' from the Advanced Filters dropdown to see cancelled classes.
    const [selectedClassStatus, setSelectedClassStatus] = useState<'all' | 'ActiveOnly' | 'Confirmed' | 'Pending' | 'Cancelled'>(UPCOMING_LIST_DEFAULTS.classStatus);
    const [selectedClassType, setSelectedClassType] = useState<'all' | 'Physical' | 'Virtual' | 'Hybrid' | 'External'>('all');
    const [selectedCourseType, setSelectedCourseType] = useState<'all' | 'WSQ' | 'CASL' | 'IBF' | 'Non-WSQ'>('all');
    const [selectedLearnerFilter, setSelectedLearnerFilter] = useState<'all' | 'withLearners' | 'noLearners'>(UPCOMING_LIST_DEFAULTS.learnerFilter);
    const [columnFilters, setColumnFilters] = useState<UpcomingColumnFilters>({});
    const [columnOptions, setColumnOptions] = useState<UpcomingColumnOptions | null>(null);
    const filterableHeaders = showFilters && !includeOngoing;
    const [selectedTrainerAssignmentFilter, setSelectedTrainerAssignmentFilter] = useState<'all' | 'withTrainers' | 'noTrainers'>('all');
    const [selectedUpcomingWindow, setSelectedUpcomingWindow] = useState<'30' | '60' | '90' | 'custom'>(UPCOMING_LIST_DEFAULTS.thresholdDays);
    const [customUpcomingWindowDays, setCustomUpcomingWindowDays] = useState('');
    const [debouncedCustomUpcomingWindowDays, setDebouncedCustomUpcomingWindowDays] = useState('');
    const [startDateFrom, setStartDateFrom] = useState('');
    const [endDateUntil, setEndDateUntil] = useState('');

    // Debounced filter values
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [debouncedCourseTitle, setDebouncedCourseTitle] = useState('');
    const [debouncedCourseCode, setDebouncedCourseCode] = useState('');
    const [debouncedCourseRunId, setDebouncedCourseRunId] = useState('');
    const [debouncedStartDate, setDebouncedStartDate] = useState('');
    const [debouncedEndDate, setDebouncedEndDate] = useState('');

    // Data states
    const [upcomingClasses, setUpcomingClasses] = useState<UpcomingClass[]>([]);
    const [trainers, setTrainers] = useState<Trainer[]>([]);
    const [loading, setLoading] = useState(true);
    const [totalCount, setTotalCount] = useState(0);
    const [totalPages, setTotalPages] = useState(0);
    const [stats, setStats] = useState({
        totalClasses: 0,
        totalConfirmedClasses: 0,
        totalPendingClasses: 0,
        totalAssignedTpgClasses: 0,
        totalAssignedLocalClasses: 0,
        totalNeedsAttention: 0,
        attentionNoLms: 0,
        attentionNoLmsWithTpg: 0,
        attentionNoTpg: 0,
        attentionExhausted: 0,
    });
    // Trainer-invite triage: when on, show only runs that need attention
    // (no trainer + approaching start, or invite list exhausted).
    const [attentionOnly, setAttentionOnly] = useState(false);
    // Optional drill-down to one issue type (banner chips): all | no_lms | no_tpg | exhausted.
    const [attentionType, setAttentionType] = useState<'all' | 'no_lms' | 'no_tpg' | 'exhausted'>('all');
    // "Approaching start" window for the needs-attention count/filter (days).
    // Default 7; adjustable in the advanced filter. Clamped server-side 1..365.
    const [atRiskDays, setAtRiskDays] = useState(7);

    // Import Run modal states
    const [showImportModal, setShowImportModal] = useState(false);
    const [showTentativeModal, setShowTentativeModal] = useState(false);
    const [importRunId, setImportRunId] = useState('');
    const [importLoading, setImportLoading] = useState(false);
    const [importResult, setImportResult] = useState<{ success: boolean; message: string; detail?: string } | null>(null);

    // Calendar sync state
    const [showCalendarModal, setShowCalendarModal] = useState(false);
    const [calSyncStartDate, setCalSyncStartDate] = useState(() => getLocalYMD(new Date()));
    const [calSyncEndDate, setCalSyncEndDate] = useState(() => {
        const d = new Date(); d.setMonth(d.getMonth() + 1); return getLocalYMD(d);
    });
    const [calSyncing, setCalSyncing] = useState(false);
    const [calSyncResult, setCalSyncResult] = useState<any>(null);
    const [sendingInvitationFor, setSendingInvitationFor] = useState<string | null>(null);
    const [checkingCalendar, setCheckingCalendar] = useState(false);
    const [bulkSending, setBulkSending] = useState(false);
    const [showBulkPreview, setShowBulkPreview] = useState(false);
    const [bulkPreviewData, setBulkPreviewData] = useState<any[]>([]);
    const [bulkPreviewLoading, setBulkPreviewLoading] = useState(false);
    const [bulkSelected, setBulkSelected] = useState<Set<string>>(new Set());
    const [bulkDateFrom, setBulkDateFrom] = useState('');
    const [bulkDateTo, setBulkDateTo] = useState('');
    const [showTpgPreview, setShowTpgPreview] = useState(false);
    const [tpgPreviewData, setTpgPreviewData] = useState<any[]>([]);
    const [tpgPreviewLoading, setTpgPreviewLoading] = useState(false);
    const [tpgSelected, setTpgSelected] = useState<Set<string>>(new Set());
    const [tpgSending, setTpgSending] = useState(false);
    const [tpgDateFrom, setTpgDateFrom] = useState('');
    const [tpgDateTo, setTpgDateTo] = useState('');
    const [revealedNrics, setRevealedNrics] = useState<Set<string>>(new Set());
    const tableScrollRef = useRef<HTMLDivElement>(null);
    const theadRef = useRef<HTMLTableSectionElement>(null);
    const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    // Per-row next trainer overrides (courseRun UUID → selected trainer name)
    const [nextTrainerOverrides, setNextTrainerOverrides] = useState<Record<string, string>>({});
    // Rows opened to show the class's records and sessions (courseRun UUID keyed)
    const [expandedSessionsId, setExpandedSessionsId] = useState<Set<string>>(new Set());

    const ITEMS_PER_PAGE = 20;
    const totalUnassignedTrainers = Math.max(stats.totalClasses - stats.totalAssignedLocalClasses, 0);
    // Only the latest request may set the list: dragging the days slider fires
    // several fetches, and an older answer must not land after a newer one.
    const fetchSeqRef = useRef(0);
    // Upcoming window as a number of days (the slider shows 1–30; the Advanced
    // Filters' 60 / 90 / custom windows can go further).
    const UPCOMING_SLIDER_MAX = 30;
    const upcomingWindowDays = (() => {
        if (selectedUpcomingWindow !== 'custom') return parseInt(selectedUpcomingWindow, 10);
        const parsed = parseInt(customUpcomingWindowDays, 10);
        return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 730) : 30;
    })();
    const setUpcomingWindowDays = (days: number) => {
        const n = Math.min(Math.max(Math.round(days), 1), UPCOMING_SLIDER_MAX);
        if (n === 30) {
            setSelectedUpcomingWindow('30');
            setCustomUpcomingWindowDays('');
        } else {
            setSelectedUpcomingWindow('custom');
            setCustomUpcomingWindowDays(String(n));
        }
    };
    const upcomingWindowEndLabel = (() => {
        const d = new Date();
        d.setDate(d.getDate() + upcomingWindowDays);
        return d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    })();
    const getUpcomingThresholdDays = () => {
        if (selectedUpcomingWindow !== 'custom') return selectedUpcomingWindow;
        const parsed = parseInt(debouncedCustomUpcomingWindowDays, 10);
        return Number.isFinite(parsed) && parsed > 0 ? String(Math.min(parsed, 730)) : '30';
    };

    // Fetch trainers from API
    const fetchTrainers = async () => {
        try {
            console.log('🔄 Fetching trainers...');
            const response = await fetch(getApiUrl('/api/admin/trainers'));
            const result = await response.json();

            console.log('📊 Trainers API response:', result);

            if (result.success) {
                console.log('✅ Trainers loaded:', result.data.trainers.length);
                setTrainers(result.data.trainers);
            } else {
                console.error('❌ Error fetching trainers:', result.message);
            }
        } catch (error) {
            console.error('❌ Error fetching trainers:', error);
        }
    };

    // Fetch upcoming classes from API
    const fetchUpcomingClasses = async () => {
        try {
            console.log('🔄 Fetching upcoming classes...');
            const seq = ++fetchSeqRef.current;
            setLoading(true);
            const params = new URLSearchParams({
                page: currentPageRef.current.toString(),
                limit: ITEMS_PER_PAGE.toString(),
                _t: Date.now().toString(),
            });

            // Include ongoing classes if requested
            if (includeOngoing) params.append('includeOngoing', 'true');

            // Add search and filter parameters (use debounced values for text inputs)
            if (debouncedSearch) params.append('search', debouncedSearch);
            if (debouncedCourseTitle) params.append('courseTitle', debouncedCourseTitle);
            if (debouncedCourseCode) params.append('courseCode', debouncedCourseCode);
            if (debouncedCourseRunId) params.append('courseRunId', debouncedCourseRunId);
            if (selectedTrainer) params.append('trainer', selectedTrainer);
            // Pass classStatus through unless the admin explicitly picks 'all'
            // (which means "no filter — include cancelled"). 'ActiveOnly' is
            // the new default and maps to "Confirmed OR Pending" server-side.
            if (selectedClassStatus !== 'all') params.append('classStatus', selectedClassStatus);
            if (selectedClassType !== 'all') params.append('classType', selectedClassType);
            if (selectedCourseType !== 'all') params.append('courseType', selectedCourseType);
            if (selectedLearnerFilter !== 'all') params.append('learnerFilter', selectedLearnerFilter);
            if (filterableHeaders) params.set('columnFilters', JSON.stringify(columnFilters));
            if (selectedTrainerAssignmentFilter !== 'all') params.append('trainerAssignmentFilter', selectedTrainerAssignmentFilter);
            if (attentionOnly) {
                params.append('attentionFilter', 'needsAttention');
                if (attentionType !== 'all') params.append('attentionType', attentionType);
            }
            params.append('atRiskDays', String(atRiskDays || 7));
            params.append('thresholdDays', getUpcomingThresholdDays());
            if (debouncedStartDate) params.append('startDateFrom', debouncedStartDate);
            if (debouncedEndDate) params.append('endDateUntil', debouncedEndDate);

            console.log('📝 Query params:', params.toString());

            const response = await fetch(getApiUrl(`/api/admin/upcoming-classes?${params}`));
            const result = await response.json();
            if (seq !== fetchSeqRef.current) return; // a newer request is on its way

            console.log('📊 Upcoming classes API response:', result);

            if (result.success) {
                console.log('✅ Upcoming classes loaded:', result.data.classes.length);
                setUpcomingClasses(result.data.classes);
                setColumnOptions(result.data.columns ?? null);
                setTotalCount(result.data.totalCount);
                setTotalPages(result.data.totalPages);
                if (result.data.stats) {
                    setStats({
                        totalClasses: result.data.stats.totalClasses ?? 0,
                        totalConfirmedClasses: result.data.stats.totalConfirmedClasses ?? 0,
                        totalPendingClasses: result.data.stats.totalPendingClasses ?? 0,
                        totalAssignedTpgClasses: result.data.stats.totalAssignedTpgClasses ?? 0,
                        totalAssignedLocalClasses: result.data.stats.totalAssignedLocalClasses ?? 0,
                        totalNeedsAttention: result.data.stats.totalNeedsAttention ?? 0,
                        attentionNoLms: result.data.stats.attentionNoLms ?? 0,
                        attentionNoLmsWithTpg: result.data.stats.attentionNoLmsWithTpg ?? 0,
                        attentionNoTpg: result.data.stats.attentionNoTpg ?? 0,
                        attentionExhausted: result.data.stats.attentionExhausted ?? 0,
                    });
                }
            } else {
                console.error('❌ Error fetching upcoming classes:', result.message);
            }
        } catch (error) {
            console.error('❌ Error fetching upcoming classes:', error);
        } finally {
            setLoading(false);
        }
    };

    const toggleSessionExpand = (courseRunUuid: string) => {
        setExpandedSessionsId(prev => {
            const next = new Set(prev);
            if (next.has(courseRunUuid)) { next.delete(courseRunUuid); return next; }
            next.add(courseRunUuid);
            return next;
        });
    };

    // Fetch trainers on mount
    useEffect(() => {
        fetchTrainers();
    }, []);

    // Debounce text filter inputs (300ms) and reset page
    useEffect(() => {
        if (isInitialMount.current) {
            return; // Skip first run — debounced values already default to '' and page is restored from context
        }
        const timer = setTimeout(() => {
            setDebouncedSearch(searchQuery);
            setDebouncedCourseTitle(courseTitle);
            setDebouncedCourseCode(courseCode);
            setDebouncedCourseRunId(courseRunId);
            setDebouncedStartDate(startDateFrom);
            setDebouncedEndDate(endDateUntil);
            setCurrentPage(0);
        }, 300);
        return () => clearTimeout(timer);
    }, [searchQuery, courseTitle, courseCode, courseRunId, startDateFrom, endDateUntil]);

    useEffect(() => {
        if (isInitialMount.current) {
            return;
        }
        const timer = setTimeout(() => {
            setDebouncedCustomUpcomingWindowDays(customUpcomingWindowDays);
        }, 300);
        return () => clearTimeout(timer);
    }, [customUpcomingWindowDays]);

    // Reset page immediately for non-debounced filters (dropdowns)
    useEffect(() => {
        if (isInitialMount.current) {
            return;
        }
        setCurrentPage(0);
    }, [selectedTrainer, selectedClassStatus, selectedClassType, selectedCourseType, selectedLearnerFilter, selectedTrainerAssignmentFilter, attentionOnly, attentionType, selectedUpcomingWindow, debouncedCustomUpcomingWindowDays]);

    // Mark initial mount as done AFTER all other mount effects have executed
    useEffect(() => {
        isInitialMount.current = false;
        return () => { isInitialMount.current = true; }; // Reset for React StrictMode remount
    }, []);

    // Fetch data when debounced filters or pagination change
    useEffect(() => {
        fetchUpcomingClasses();
    }, [currentPage, debouncedSearch, debouncedCourseTitle, debouncedCourseCode, debouncedCourseRunId, selectedTrainer, selectedClassStatus, selectedClassType, selectedCourseType, selectedLearnerFilter, columnFilters, filterableHeaders, selectedTrainerAssignmentFilter, attentionOnly, attentionType, atRiskDays, selectedUpcomingWindow, debouncedCustomUpcomingWindowDays, debouncedStartDate, debouncedEndDate]);

    // Auto-refresh when the tab becomes visible again. Common flow: admin
    // sends an invitation, switches to email to test, then comes back — this
    // picks up any trainer accept/decline that happened while away.
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible' && !isInitialMount.current) {
                console.log('👁️ Tab visible again — refetching upcoming classes from page', currentPageRef.current);
                fetchUpcomingClasses();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Date formatting function
    const formatDateInput = (value: string) => {
        const numeric = value.replace(/\D/g, '');
        if (numeric.length <= 2) {
            return numeric;
        } else if (numeric.length <= 4) {
            return `${numeric.slice(0, 2)}/${numeric.slice(2)}`;
        } else {
            return `${numeric.slice(0, 2)}/${numeric.slice(2, 4)}/${numeric.slice(4, 8)}`;
        }
    };

    const handleStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const formatted = formatDateInput(e.target.value);
        setStartDateFrom(formatted);
    };

    const handleEndDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const formatted = formatDateInput(e.target.value);
        setEndDateUntil(formatted);
    };

    const clearFilters = () => {
        setSearchQuery('');
        setCourseTitle('');
        setCourseCode('');
        setCourseRunId('');
        setSelectedTrainer('');
        // Reset to the default view (Pending + Confirmed), not 'all' —
        // 'all' would surface cancelled runs which admins usually don't want.
        setSelectedClassStatus(UPCOMING_LIST_DEFAULTS.classStatus);
        setSelectedClassType('all');
        setSelectedCourseType('all');
        setSelectedLearnerFilter(UPCOMING_LIST_DEFAULTS.learnerFilter);
        setColumnFilters({});
        setSelectedTrainerAssignmentFilter('all');
        setAttentionOnly(false);
        setAttentionType('all');
        setSelectedUpcomingWindow(UPCOMING_LIST_DEFAULTS.thresholdDays);
        setCustomUpcomingWindowDays('');
        setDebouncedCustomUpcomingWindowDays('');
        setStartDateFrom('');
        setEndDateUntil('');
        setCurrentPage(0);
    };

    const showSavedTentativeClass = (saved: SavedTentativeClass) => {
        setShowTentativeModal(false);
        clearFilters();
        setCourseRunId(saved.runId);
        const daysAhead = Math.round((Date.parse(saved.startDate) - Date.parse(getLocalYMD(new Date()))) / 86400000);
        if (daysAhead > 30) {
            const days = String(Math.min(daysAhead, 730));
            setSelectedUpcomingWindow('custom');
            setCustomUpcomingWindowDays(days);
            setDebouncedCustomUpcomingWindowDays(days);
        }
        setActionMessage({ type: 'success', text: [`Tentative booking saved for run ${saved.runId}.`, saved.warning].filter(Boolean).join(' ') });
    };

    const handleEditClass = (classItem: UpcomingClass) => {
        setEditingCourseRun(classItem);
        setClassListCurrentPage(currentPage);
        setClassListReturnTo(AdminPage.UpcomingClasses);
        setAdminPage(AdminPage.EditClass);
    };

    const handleViewDetails = (classItem: UpcomingClass) => {
        setEditingCourseRun(classItem);
        setSelectedCourseRunId(classItem.courseRunId);
        setClassListCurrentPage(currentPage);
        setClassListReturnTo(AdminPage.UpcomingClasses);
        setAdminPage(AdminPage.ClassDetail);
    };

    const handleDelete = (classId: string, classTitle: string) => {
        if (window.confirm(`Are you sure you want to delete the class "${classTitle}"? This action cannot be undone.`)) {
            console.log('Delete class:', classId);
        }
    };

    const formatDate = (dateString: string) => {
        if (!dateString) return 'N/A';
        return new Date(dateString).toLocaleDateString('en-GB');
    };

    const daysSince = (dateString: string | null | undefined): number | null => {
        if (!dateString) return null;
        const t = new Date(dateString).getTime();
        if (Number.isNaN(t)) return null;
        return Math.floor((Date.now() - t) / 86400000);
    };

    // At-a-glance invite outcome badge (the per-trainer list/history lives in
    // Edit → Trainer Management; this is just the cross-run triage signal).
    const renderInvitationOutcome = (classItem: UpcomingClass) => {
        const outcome = classItem.invitationOutcome;
        if (!outcome) return null;
        let badge: { label: string; cls: string; title?: string } | null = null;
        if (outcome.state === 'accepted') {
            const when = outcome.acceptedAt ? ` · ${formatDate(outcome.acceptedAt)}` : '';
            const who = outcome.acceptedTrainer ? `: ${outcome.acceptedTrainer}` : '';
            badge = {
                label: `Accepted${who}${when}`,
                cls: 'bg-success-bg text-success',
                title: outcome.acceptedAt ? `Trainer accepted on ${formatDate(outcome.acceptedAt)}` : 'Trainer assigned',
            };
        }
        else if (outcome.state === 'pending') {
            const d = daysSince(outcome.pendingSince);
            const since = d === null ? '' : ` · ${d}d`;
            badge = { label: `Pending: ${outcome.pendingTrainer || 'trainer'}${since}`, cls: 'bg-warning-bg text-warning', title: 'Awaiting this trainer’s response. Open Edit → Trainer Management for the full list.' };
        }
        else if (outcome.state === 'exhausted') badge = { label: `All declined (${outcome.declinedCount}) — needs action`, cls: 'bg-danger-bg text-danger', title: 'Every approved trainer with an account has declined. Add/reorder trainers or assign manually.' };
        else if (outcome.state === 'open') badge = { label: 'Not yet invited', cls: 'bg-surface-elevated text-on-surface-secondary' };
        else badge = { label: 'No approved trainers', cls: 'bg-surface-elevated text-muted', title: 'This course has no approved-trainer list configured.' };

        // Subtle triage tag on flagged rows. 'exhausted' is already conveyed by
        // the red "All declined" badge, so only tag no_lms / no_tpg.
        const issue = classItem.attentionIssue;
        const hasTpgName = !!(classItem.assignedTrainerTpg || '').trim();
        const issueTag = issue === 'no_lms'
            ? (hasTpgName
                ? { label: '⚠ Not in LMS · TPG set', cls: 'bg-danger-bg text-danger', title: `Trainer is on TPG (${classItem.assignedTrainerTpg}) but not assigned in the LMS — just assign them in Edit → Trainer Management to confirm + grant access.` }
                : { label: '⚠ Not in LMS', cls: 'bg-danger-bg text-danger', title: 'No trainer assigned anywhere — class shows Pending and no trainer can access the run.' })
            : issue === 'no_tpg'
            ? { label: '⚠ Not in TPG', cls: 'bg-warning-bg text-warning', title: 'Assigned in the LMS but not pushed to TPG/SSG.' }
            : null;

        if (!badge && !issueTag) return null;
        return (
            <span className="inline-flex flex-wrap items-center gap-1">
                {badge && <span className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded-full ${badge.cls}`} title={badge.title}>{badge.label}</span>}
                {issueTag && <span className={`inline-flex px-1.5 py-0.5 text-[11px] font-semibold rounded ${issueTag.cls}`} title={issueTag.title}>{issueTag.label}</span>}
            </span>
        );
    };

    const handleImportRun = async () => {
        if (!importRunId.trim()) return;
        setImportLoading(true);
        setImportResult(null);
        try {
            const response = await fetch(getApiUrl('/api/admin/import-course-run'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ course_run_id: importRunId.trim() }),
            });
            const result = await response.json();
            if (result.success) {
                const {
                    courseTitle, courseRunId: runId, startDate, endDate, action,
                    enrolmentsFetched, enrolmentsAddedFromLocal, enrolmentsAddedToClass, enrolmentSyncError,
                } = result.data;
                const learnerCount = (enrolmentsFetched ?? 0) + (enrolmentsAddedFromLocal ?? 0);
                const enrolPart = enrolmentSyncError
                    ? ` SSG enrolment pull failed (${enrolmentSyncError}); ${enrolmentsAddedFromLocal ?? 0} learner(s) added to Consolidated Finance from LMS data.`
                    : ` ${learnerCount} learner(s) synced to Consolidated Finance.`;
                const classPart = (enrolmentsAddedToClass ?? 0) > 0
                    ? ` ${enrolmentsAddedToClass} new learner(s) added to the class.`
                    : '';
                setImportResult({
                    success: true,
                    message: `Course run ${action === 'created' ? 'added' : 'updated'} successfully.${enrolPart}${classPart}`,
                    detail: `${courseTitle} (Run ID: ${runId}, ${startDate ?? 'N/A'} → ${endDate ?? 'N/A'})`,
                });
                fetchUpcomingClasses();
            } else {
                setImportResult({ success: false, message: result.error || 'Import failed.' });
            }
        } catch {
            setImportResult({ success: false, message: 'Network error. Please try again.' });
        } finally {
            setImportLoading(false);
        }
    };

    const handleCalendarSync = async () => {
        setCalSyncing(true);
        setCalSyncResult(null);
        try {
            const response = await fetch(getApiUrl('/api/external/sync-google-calendar'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ startDate: calSyncStartDate, endDate: calSyncEndDate }),
            });
            const data = await response.json();
            setCalSyncResult(data);
            if (data.success) fetchUpcomingClasses();
        } catch {
            setCalSyncResult({ success: false, error: 'Network error. Please try again.' });
        } finally {
            setCalSyncing(false);
        }
    };

    const renderTrainerCell = (name: string, email?: string) => {
        if (!name) {
            return <span className="text-muted text-xs">N/A</span>;
        }
        return (
            <span className="text-sm text-on-surface" title={email || ''}>{name}</span>
        );
    };

    const handleSendTrainerInvitation = async (classItem: UpcomingClass) => {
        if (classItem.invitationPaused) {
            setActionMessage({ type: 'error', text: 'Invitations are paused for this course run. Unpause from Edit Class to send.' });
            return;
        }
        setSendingInvitationFor(classItem.id);
        setActionMessage(null);
        try {
            // Send what the dropdown is showing (default = nextAvailableTrainer, or admin's selection).
            // Without this fallback, clicking RESEND without touching the dropdown sent
            // overrideTrainerName=undefined, which made the backend auto-escalate to a
            // different trainer than the one shown — emails went to the wrong person.
            const overrideTrainerName = nextTrainerOverrides[classItem.id] || classItem.nextAvailableTrainer || undefined;
            const response = await fetch(getApiUrl('/api/admin/send-trainer-invitation'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseRunUuid: classItem.id, overrideTrainerName }),
            });
            const result = await response.json();
            if (!result.success) {
                throw new Error(result.error || 'Failed to send trainer invitation.');
            }
            setActionMessage({ type: 'success', text: result.message || 'Trainer invitation sent.' });
            await fetchUpcomingClasses();
        } catch (error) {
            setActionMessage({ type: 'error', text: error instanceof Error ? error.message : 'Failed to send trainer invitation.' });
        } finally {
            setSendingInvitationFor(null);
            setTimeout(() => setActionMessage(null), 4000);
        }
    };

    const hasColumnFilters = Object.values(columnFilters).some(Boolean);
    const classTypeCell = (run: UpcomingClass) => (
        <ClassTypeSelect run={run} onSaved={(classType, warning) => {
            setUpcomingClasses(prev => prev.map(row => row.id === run.id ? { ...row, classType } : row));
            if (selectedClassType !== 'all' || columnFilters.classType) {
                // The edited row will leave the filtered list. Keep its warning visible.
                if (warning) setActionMessage({ type: 'error', text: `${run.courseRunId || run.courseTitle} — ${warning}` });
                void fetchUpcomingClasses();
            }
        }} />
    );
    const showFilterTable = filterableHeaders && (columnOptions !== null || hasColumnFilters);
    const headerRow = (
        <tr className="border-b dark:border-gray-700">
            {upcomingColumnEntries.map(([column, label]) => (
                <UpcomingColumnHeader key={column} column={column} label={label}
                    value={columnFilters[column] ?? ''} options={columnOptions?.[column] ?? []}
                    onChange={filterableHeaders ? (value) => {
                        setColumnFilters(previous => ({ ...previous, [column]: value }));
                        setCurrentPage(0);
                    } : undefined}
                />
            ))}
            <th scope="col" aria-label="Actions" />
        </tr>
    );

    return (
        <div>
            {showTitle && (
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
                    <h3 className="text-3xl font-bold dark:text-white">Upcoming Classes</h3>
                    <div className="flex gap-2">
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => fetchUpcomingClasses()}
                            disabled={loading}
                            title="Pull the latest data (use this after a trainer accepts/declines an invitation)"
                        >
                            <svg
                                xmlns="http://www.w3.org/2000/svg"
                                fill="none"
                                viewBox="0 0 24 24"
                                strokeWidth={2}
                                stroke="currentColor"
                                className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`}
                            >
                                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992V4.356m0 4.992-3.181-3.183a8.25 8.25 0 0 0-13.803 3.7M4.031 9.865a8.25 8.25 0 0 0 13.803 3.7l3.181-3.182m-4.991 0h4.991v-4.99" />
                            </svg>
                            Refresh
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => { setShowCalendarModal(true); setCalSyncResult(null); }}
                        >
                            Check Meet Recording
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={checkingCalendar}
                            onClick={async () => {
                                setCheckingCalendar(true);
                                try {
                                    const res = await fetch(getApiUrl('/api/admin/check-calendar-trainers'), {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({}),
                                    });
                                    const json = await res.json();
                                    if (json.success) {
                                        setActionMessage({ type: 'success', text: `Admin Calendar: ${json.onAdminCalendar} of ${json.totalProcessed} class(es) shown, ${json.trainerInCalendar} with a trainer, ${json.trainerNotInCalendar} without` });
                                        fetchUpcomingClasses();
                                    } else {
                                        setActionMessage({ type: 'error', text: json.error || 'Admin Calendar check failed' });
                                    }
                                } catch {
                                    setActionMessage({ type: 'error', text: 'Failed to check the Admin Calendar' });
                                } finally {
                                    setCheckingCalendar(false);
                                }
                            }}
                            title="Check which classes are on the TMS Admin Calendar, and whether each has a trainer"
                        >
                            {checkingCalendar ? 'Checking...' : 'Check Admin Calendar'}
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={bulkPreviewLoading}
                            onClick={async () => {
                                setBulkPreviewLoading(true);
                                setBulkDateFrom('');
                                setBulkDateTo('');
                                try {
                                    const res = await fetch(getApiUrl('/api/admin/preview-bulk-trainer-invitations'));
                                    const data = await res.json();
                                    if (data.success) {
                                        setBulkPreviewData(data.preview || []);
                                        const sendable = (data.preview || []).filter((p: any) => p.canSend && p.confirmedEnrolments > 0);
                                        setBulkSelected(new Set(sendable.map((p: any) => p.courseRunUuid)));
                                        setShowBulkPreview(true);
                                    } else {
                                        setActionMessage({ type: 'error', text: data.error || 'Failed to load preview' });
                                    }
                                } catch {
                                    setActionMessage({ type: 'error', text: 'Failed to load preview' });
                                } finally {
                                    setBulkPreviewLoading(false);
                                }
                            }}
                        >
                            <Icon name={IconName.Send} className="w-4 h-4 mr-1" />
                            {bulkPreviewLoading ? 'Loading...' : 'Invite All Pending'}
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={tpgPreviewLoading}
                            onClick={async () => {
                                setTpgPreviewLoading(true);
                                setTpgDateFrom('');
                                setTpgDateTo('');
                                setRevealedNrics(new Set());
                                try {
                                    const res = await fetch(getApiUrl('/api/admin/preview-bulk-tpg-assign'));
                                    const data = await res.json();
                                    if (data.success) {
                                        setTpgPreviewData(data.preview || []);
                                        const assignable = (data.preview || []).filter((p: any) => p.canAssign);
                                        setTpgSelected(new Set(assignable.map((p: any) => p.courseRunUuid)));
                                        setShowTpgPreview(true);
                                    } else {
                                        setActionMessage({ type: 'error', text: data.error || 'Failed to load TPG preview' });
                                    }
                                } catch {
                                    setActionMessage({ type: 'error', text: 'Failed to load TPG preview' });
                                } finally {
                                    setTpgPreviewLoading(false);
                                }
                            }}
                        >
                            {tpgPreviewLoading ? 'Loading...' : 'Assign to TPG'}
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            onClick={() => setShowTentativeModal(true)}
                        >
                            <Icon name={IconName.Add} className="w-4 h-4 mr-2" />
                            Add Tentative Class
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            onClick={() => { setShowImportModal(true); setImportResult(null); setImportRunId(''); }}
                        >
                            <Icon name={IconName.Add} className="w-4 h-4 mr-2" />
                            Import Course Run
                        </Button>
                    </div>
                </div>
            )}

            {/* KPI Stats */}
            {showTitle && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6 gap-6 mb-8">
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-primary">{stats.totalClasses}</p>
                        <p className="text-on-surface-secondary mt-1">Upcoming Classes</p>
                    </Card>
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-success">{stats.totalConfirmedClasses}</p>
                        <p className="text-on-surface-secondary mt-1">Confirmed Classes</p>
                    </Card>
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-warning">{stats.totalPendingClasses}</p>
                        <p className="text-on-surface-secondary mt-1">Pending Classes</p>
                    </Card>
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-success">{stats.totalAssignedLocalClasses}</p>
                        <p className="text-on-surface-secondary mt-1">Trainer (Local)</p>
                    </Card>
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-cyan-700 dark:text-cyan-300">{stats.totalAssignedTpgClasses}</p>
                        <p className="text-on-surface-secondary mt-1">Trainer (TPG)</p>
                    </Card>
                    <Card className="p-6 text-center">
                        <p className="text-4xl font-bold text-purple-700 dark:text-purple-300">{totalUnassignedTrainers}</p>
                        <p className="text-on-surface-secondary mt-1">Unassigned Trainers</p>
                    </Card>
                </div>
            )}

            {/* Upcoming Classes Section */}
            <Card className="p-6 dark:bg-gray-800 dark:border-gray-700">
                {showFilters && (
                    <>
                        <p className="text-sm mb-1 dark:text-gray-300">General Search</p>
                        {/* Search and Filters */}
                        <div className="mb-6">
                            <div className="flex flex-col sm:flex-row gap-4 mb-4">
                                <div className="flex-1 relative">
                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                        <svg className="w-5 h-5 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                        </svg>
                                    </div>
                                    <input
                                        type="text"
                                        placeholder="Search title..."
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        className="w-full pl-10 pr-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white dark:placeholder-gray-400"
                                    />
                                </div>
                                <div className="flex gap-2">
                                    <Button
                                        variant="primary"
                                        size="sm"
                                        onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
                                    >
                                        {showAdvancedFilters ? 'Hide Advanced Filters' : 'Show Advanced Filters'}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={clearFilters}
                                    >
                                        Clear
                                    </Button>
                                </div>
                            </div>

                            {/* Upcoming window slider, below the search: the KPI cards and the list both follow it */}
                            {showTitle && !includeOngoing && (
                                <div className="rounded-lg border border-default p-4 mb-4">
                                    <div className="flex flex-col md:flex-row md:items-center gap-3 md:gap-6">
                                        <label htmlFor="upcoming-window-slider" className="text-sm font-medium text-on-surface whitespace-nowrap">
                                            Classes starting in the next{' '}
                                            <span className="inline-block min-w-[2.5rem] text-center px-2 py-0.5 rounded-md bg-primary text-on-primary font-bold">
                                                {upcomingWindowDays}
                                            </span>{' '}
                                            day{upcomingWindowDays === 1 ? '' : 's'}
                                        </label>
                                        <div className="flex-1 flex items-center gap-3">
                                            <span className="text-xs text-muted">1</span>
                                            <input
                                                id="upcoming-window-slider"
                                                type="range"
                                                min={1}
                                                max={UPCOMING_SLIDER_MAX}
                                                step={1}
                                                value={Math.min(upcomingWindowDays, UPCOMING_SLIDER_MAX)}
                                                onChange={(e) => setUpcomingWindowDays(Number(e.target.value))}
                                                className="flex-1 h-2 cursor-pointer accent-primary"
                                                aria-valuetext={`${upcomingWindowDays} days`}
                                                title="Show only classes starting within this many days (1–30)"
                                            />
                                            <span className="text-xs text-muted">{UPCOMING_SLIDER_MAX}</span>
                                        </div>
                                        <div className="flex items-center gap-1">
                                            {[7, 14, 21, 30].map(d => (
                                                <button
                                                    key={d}
                                                    type="button"
                                                    onClick={() => setUpcomingWindowDays(d)}
                                                    className={`px-2 py-1 text-xs rounded-md border ${upcomingWindowDays === d ? 'bg-primary text-on-primary border-primary' : 'border-default text-on-surface-secondary hover:bg-surface-hover'}`}
                                                >
                                                    {d}d
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    <p className="text-xs text-muted mt-2">
                                        From tomorrow to {upcomingWindowEndLabel}.
                                        {upcomingWindowDays > UPCOMING_SLIDER_MAX && ' Set to a longer window in Advanced Filters; move the slider to return to 1–30 days.'}
                                    </p>
                                </div>
                            )}

                            {/* Advanced Filters */}
                            {showAdvancedFilters && (
                                <div className="bg-surface-elevated p-4 rounded-lg space-y-4">

                                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                        {/* Course Title */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Course Title</label>
                                            <input
                                                type="text"
                                                placeholder="Enter course title..."
                                                value={courseTitle}
                                                onChange={(e) => setCourseTitle(e.target.value)}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            />
                                        </div>

                                        {/* Course Code */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Course Code</label>
                                            <input
                                                type="text"
                                                placeholder="Enter course code..."
                                                value={courseCode}
                                                onChange={(e) => setCourseCode(e.target.value)}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            />
                                        </div>

                                        {/* Course Run ID */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Course Run ID</label>
                                            <input
                                                type="text"
                                                placeholder="Enter run ID..."
                                                value={courseRunId}
                                                onChange={(e) => setCourseRunId(e.target.value)}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            />
                                        </div>

                                        {/* Trainer Dropdown */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Trainer</label>
                                            <select
                                                value={selectedTrainer}
                                                onChange={(e) => setSelectedTrainer(e.target.value)}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="">Select a trainer...</option>
                                                {trainers.map((trainer, index) => (
                                                    <option key={index} value={trainer.trainer_name}>
                                                        {trainer.trainer_name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Class Status</label>
                                            <select
                                                value={selectedClassStatus}
                                                onChange={(e) => setSelectedClassStatus(e.target.value as 'all' | 'ActiveOnly' | 'Confirmed' | 'Pending' | 'Cancelled')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="ActiveOnly">Active (Pending + Confirmed)</option>
                                                <option value="all">All (incl. Cancelled)</option>
                                                <option value="Confirmed">Confirmed only</option>
                                                <option value="Pending">Pending only</option>
                                                <option value="Cancelled">Cancelled only</option>
                                            </select>
                                        </div>

                                        {/* Class Type */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Class Type</label>
                                            <select
                                                value={selectedClassType}
                                                onChange={(e) => setSelectedClassType(e.target.value as 'all' | 'Physical' | 'Virtual' | 'Hybrid' | 'External')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="all">All</option>
                                                {CLASS_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                                            </select>
                                        </div>

                                        {/* Course Type */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Course Type</label>
                                            <select
                                                value={selectedCourseType}
                                                onChange={(e) => setSelectedCourseType(e.target.value as 'all' | 'WSQ' | 'CASL' | 'IBF' | 'Non-WSQ')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="all">All</option>
                                                <option value="WSQ">WSQ</option>
                                                <option value="IBF">IBF</option>
                                                <option value="Non-WSQ">Non-WSQ</option>
                                            </select>
                                        </div>

                                        {/* Learner Filter */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Learners</label>
                                            <select
                                                value={selectedLearnerFilter}
                                                onChange={(e) => setSelectedLearnerFilter(e.target.value as 'all' | 'withLearners' | 'noLearners')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="all">All</option>
                                                <option value="withLearners">With Learners</option>
                                                <option value="noLearners">No Learners Only</option>
                                            </select>
                                        </div>

                                        {/* Trainer Assignment Filter */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Trainer Assignment</label>
                                            <select
                                                value={selectedTrainerAssignmentFilter}
                                                onChange={(e) => setSelectedTrainerAssignmentFilter(e.target.value as 'all' | 'withTrainers' | 'noTrainers')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="all">All</option>
                                                <option value="withTrainers">With Trainers</option>
                                                <option value="noTrainers">No Trainers Only</option>
                                            </select>
                                        </div>

                                        {/* Trainer-invite triage toggle: runs needing attention
                                            (no trainer + approaching start, or invite list exhausted). */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Trainer Invites</label>
                                            <button
                                                type="button"
                                                onClick={() => setAttentionOnly(v => !v)}
                                                className={`w-full px-3 py-2 rounded-md text-sm font-medium border flex items-center justify-center gap-1.5 transition-colors ${
                                                    attentionOnly
                                                        ? 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                                                        : stats.totalNeedsAttention > 0
                                                            ? 'bg-danger-bg border-red-300 text-danger hover:bg-red-100 dark:border-red-700'
                                                            : 'bg-surface border-strong text-on-surface-secondary hover:bg-surface-hover'
                                                }`}
                                                title={`Show only runs needing trainer attention: no LMS-assigned trainer + starting within ${atRiskDays} day(s), or the invite list is exhausted (all declined). TPG-only assignments are included because the trainer still can't access the run.`}
                                            >
                                                <span aria-hidden>⚠</span>
                                                <span>{attentionOnly ? 'Showing: Needs attention' : 'Needs attention'}</span>
                                                {stats.totalNeedsAttention > 0 && (
                                                    <span className={`ml-0.5 px-1.5 rounded-full text-xs font-bold ${attentionOnly ? 'bg-white text-danger' : 'bg-red-600 text-white'}`}>{stats.totalNeedsAttention}</span>
                                                )}
                                            </button>
                                            <div className="flex items-center gap-1.5 mt-1.5">
                                                <span className="text-xs text-muted">Approaching start within</span>
                                                <input
                                                    type="number"
                                                    min={1}
                                                    max={365}
                                                    value={atRiskDays}
                                                    onChange={(e) => {
                                                        const n = parseInt(e.target.value, 10);
                                                        setAtRiskDays(Number.isFinite(n) ? Math.min(Math.max(n, 1), 365) : 7);
                                                    }}
                                                    className="w-14 px-1.5 py-0.5 border border-strong rounded text-xs text-center focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                                                    title="Days-to-start window that counts as 'needs attention' when no trainer is assigned"
                                                />
                                                <span className="text-xs text-muted">days</span>
                                            </div>
                                        </div>

                                        {/* Upcoming Window Filter */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Upcoming Window</label>
                                            <select
                                                value={selectedUpcomingWindow}
                                                onChange={(e) => setSelectedUpcomingWindow(e.target.value as '30' | '60' | '90' | 'custom')}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            >
                                                <option value="30">Next 30 days</option>
                                                <option value="60">Next 60 days</option>
                                                <option value="90">Next 90 days</option>
                                                <option value="custom">Next custom days</option>
                                            </select>
                                        </div>

                                        {selectedUpcomingWindow === 'custom' && (
                                            <div>
                                                <label className="block text-sm font-medium text-on-surface-secondary mb-1">Next Days</label>
                                                <input
                                                    type="number"
                                                    min={1}
                                                    max={730}
                                                    placeholder="Enter days..."
                                                    value={customUpcomingWindowDays}
                                                    onChange={(e) => setCustomUpcomingWindowDays(e.target.value)}
                                                    className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                                />
                                            </div>
                                        )}

                                        {/* Start Date From */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">Start Date (From)</label>
                                            <input
                                                type="text"
                                                placeholder="DD/MM/YYYY"
                                                value={startDateFrom}
                                                onChange={handleStartDateChange}
                                                maxLength={10}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            />
                                        </div>

                                        {/* End Date Until */}
                                        <div>
                                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">End Date (Until)</label>
                                            <input
                                                type="text"
                                                placeholder="DD/MM/YYYY"
                                                value={endDateUntil}
                                                onChange={handleEndDateChange}
                                                maxLength={10}
                                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </>
                )}

                {/* Classes Table */}
                {actionMessage && (
                    <div className={`mb-4 p-3 rounded-md text-sm ${actionMessage.type === 'success' ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>
                        {actionMessage.text}
                    </div>
                )}
                {stats.totalNeedsAttention > 0 && (() => {
                    const chips = [
                        { type: 'no_lms' as const, label: 'Not in LMS', count: stats.attentionNoLms },
                        { type: 'no_tpg' as const, label: 'Not in TPG', count: stats.attentionNoTpg },
                        { type: 'exhausted' as const, label: 'List exhausted', count: stats.attentionExhausted },
                    ];
                    return (
                    <div className="mb-4 rounded-lg border border-red-300 bg-danger-bg px-4 py-3 dark:border-red-700/60">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-600 text-white text-sm font-bold" aria-hidden>⚠</span>
                                <div>
                                    <p className="text-sm font-semibold text-danger">
                                        {stats.totalNeedsAttention} class{stats.totalNeedsAttention === 1 ? '' : 'es'} need trainer attention
                                    </p>
                                    <p className="text-xs text-danger">
                                        No LMS trainer + starting within {atRiskDays} day{atRiskDays === 1 ? '' : 's'}, assigned in LMS but not pushed to TPG, or the invite list is exhausted (all declined).
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => { setAttentionOnly(v => !v); setAttentionType('all'); }}
                                className={`shrink-0 rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${
                                    attentionOnly
                                        ? 'bg-surface text-danger border border-red-300 hover:bg-red-50 dark:border-red-700'
                                        : 'bg-red-600 text-white hover:bg-red-700'
                                }`}
                            >
                                {attentionOnly ? 'Show all classes' : 'Review them →'}
                            </button>
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-2 pl-9">
                            {chips.map(ch => {
                                const active = attentionOnly && attentionType === ch.type;
                                const disabled = ch.count === 0;
                                return (
                                    <button
                                        key={ch.type}
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => { setAttentionOnly(true); setAttentionType(active ? 'all' : ch.type); }}
                                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                                            disabled ? 'border-default text-muted cursor-default'
                                            : active ? 'border-red-600 bg-red-600 text-white'
                                            : 'border-red-300 bg-surface text-danger hover:bg-red-100 dark:border-red-700'
                                        }`}
                                        title={disabled ? `No "${ch.label}" classes` : active ? 'Showing this type — click to show all attention types' : `Show only "${ch.label}" classes`}
                                    >
                                        <span>{ch.label}</span>
                                        <span className={`rounded-full px-1.5 text-[11px] font-bold ${active ? 'bg-white text-danger' : disabled ? 'bg-surface-elevated text-muted' : 'bg-danger-bg text-danger'}`}>{ch.count}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    );
                })()}
                {loading && (upcomingClasses.length > 0 || showFilterTable) && (
                    <div className="mb-3 inline-flex items-center rounded-md bg-info-bg px-3 py-1.5 text-xs font-medium text-primary">
                        <div className="mr-2 h-3 w-3 animate-spin rounded-full border-2 border-blue-300 border-t-blue-700 dark:border-blue-700 dark:border-t-blue-200" />
                        Updating results...
                    </div>
                )}
                {loading && upcomingClasses.length === 0 && !showFilterTable ? (
                    <div className="text-center py-8">
                        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto mb-4"></div>
                        <p className="text-muted text-lg">Loading upcoming classes...</p>
                    </div>
                ) : upcomingClasses.length === 0 && !showFilterTable ? (
                    <div className="text-center py-8">
                        <Icon name={IconName.BookOpen} className="w-12 h-12 text-muted mx-auto mb-4" />
                        <p className="text-muted text-lg">No upcoming classes found</p>
                        <p className="text-muted text-sm mt-2">
                            {/* 'ActiveOnly' is the default — don't count it as a user-applied filter */}
                            {searchQuery || courseTitle || courseCode || courseRunId || selectedTrainer || (selectedClassStatus !== 'all' && selectedClassStatus !== 'ActiveOnly') || selectedClassType !== 'all' || selectedCourseType !== 'all' || selectedLearnerFilter !== 'withLearners' || hasColumnFilters || selectedTrainerAssignmentFilter !== 'all' || selectedUpcomingWindow !== '30' || startDateFrom || endDateUntil
                                ? 'Try adjusting your search filters'
                                : 'No classes are scheduled for the future'}
                        </p>
                    </div>
                ) : (
                    <>
                        <div className="overflow-x-auto" ref={tableScrollRef}>
                          {includeOngoing ? (
                            <table className="min-w-full divide-y divide-default">
                                <thead className="bg-surface-elevated">
                                    <tr className="border-b dark:border-gray-700">
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider">Course Run ID</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider text-center">Course Title</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Ref Code</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Class Type</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Start Date</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">End Date</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Class Status</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider">Learners</th>
                                        <EnrolmentCountHeader />
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Trainer (TPG)</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Trainer (Local)</th>
                                        <th className="px-4 py-3 text-center text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap" title="On the TMS Admin Calendar with a trainer">Cal</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider">Attendance</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider"></th>
                                    </tr>
                                </thead>
                                <tbody className="bg-surface divide-y divide-default">
                                    {upcomingClasses.map((classItem) => {
                                        // Use API-derived status directly (considers junction table, legacy scalar, and TPG trainer).
                                        const status = classItem.classStatus;
                                        return (
                                            <React.Fragment key={classItem.id}>
                                            <tr className="border-b dark:border-gray-700 hover:bg-surface-hover">
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">
                                                    <button type="button" onClick={() => toggleSessionExpand(classItem.id)} title="Show sessions for this class" className={`mr-2 inline-flex items-center justify-center w-5 h-5 rounded border align-middle transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400 ${expandedSessionsId.has(classItem.id) ? 'bg-info-bg border-blue-300 text-primary dark:border-blue-700' : 'bg-surface-elevated border-strong text-on-surface-secondary hover:bg-blue-50 hover:text-blue-600 hover:border-blue-300'}`}>
                                                        <svg className={`w-3.5 h-3.5 transition-transform ${expandedSessionsId.has(classItem.id) ? 'rotate-90' : ''}`} viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" /></svg>
                                                    </button>
                                                    {classItem.courseRunId}
                                                </td>
                                                <td className="px-4 py-2 text-sm font-medium min-w-[350px]"><button type="button" onClick={() => handleViewDetails(classItem)} className="text-left text-primary hover:underline">{classItem.courseTitle}</button></td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{classItem.courseCode}</td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm">
                                                    {classTypeCell(classItem)}
                                                </td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.startDate)}</td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.endDate)}</td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm">
                                                    <span className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getStatusColor(status)}`}>{status}</span>
                                                </td>
                                                <LearnerCountCells run={classItem} />
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">
                                                    {classItem.assignedTrainerTpg ? (
                                                        renderTrainerCell(classItem.assignedTrainerTpg, classItem.assignedTrainerTpgEmail)
                                                    ) : classItem.tpgSyncStatus === 'no_nric' ? (
                                                        <span
                                                            className="text-warning text-xs cursor-pointer inline-flex items-center gap-1"
                                                            title="To find the trainer's NRIC: 1) Check Google Drive 2) Search TPG Trainer Management 3) Ask someone with access (e.g. Ms. Tan and Dr. Ang) 4) Contact the trainer directly, or collect it on class day if physical"
                                                            onClick={() => alert('To find the trainer\'s NRIC:\n\n1. Check Google Drive for their records\n2. Search TPG Trainer Management — their NRIC may be listed there\n3. Ask someone with access to their NRIC (e.g. Ms. Tan and Dr. Ang)\n4. Contact the trainer directly, or collect it on class day if physical')}
                                                        >
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />
                                                            No NRIC
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'no_tpg_profile' ? (
                                                        <span className="text-red-400 text-xs inline-flex items-center gap-1">
                                                            <span className="cursor-pointer" title="Trainer not in the SSG TP Profile, and the automatic submission to it failed — click for the manual steps" onClick={() => alert('How to add a trainer to TPG:\n\n1. Login to TPG via Singpass (need Dr. Ang to give you access)\n2. Click "Course Runs"\n3. Click "Trainers" in the header menu\n4. Click "Add Trainer"\n5. Fill in the details — for Expertise and Experience, search the course at tertiarycourses.com.sg (trainer section for reference). Education: if unknown, put First Degree.\n6. Click "Add Trainer"\n7. Try assigning to TPG again — it should work.')}>
                                                                No TPG Profile
                                                            </span>
                                                            <a href="https://www.tpgateway.gov.sg/" target="_blank" rel="noopener noreferrer" title="Open TPG">
                                                                <Icon name={IconName.ExternalLink} className="w-3.5 h-3.5 hover:text-red-300" />
                                                            </a>
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'reg_date_passed' ? (
                                                        <span className="text-amber-400 text-xs inline-flex items-center gap-1" title="Registration date passed — assign directly via TPG.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Reg Date Passed
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'course_cancelled' ? (
                                                        <span className="text-muted text-xs inline-flex items-center gap-1" title="Course run cancelled on SSG.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Cancelled (SSG)
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'course_expired' ? (
                                                        <span className="text-muted text-xs inline-flex items-center gap-1" title="Course run expired/completed on SSG.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Expired (SSG)
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'not_editable' ? (
                                                        <span className="text-amber-400 text-xs inline-flex items-center gap-1" title="Not editable on SSG — assign directly via TPG.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Not Editable
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'course_code_mismatch' ? (
                                                      <span className="text-red-400 text-xs inline-flex items-center gap-1" title="SSG says this run is not under the course code sent (renewed course?). Check the course's new TGS code.">
                                                        <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Course Code Mismatch
                                                      </span>
                                                    ) : classItem.tpgSyncStatus === 'run_not_found_ssg' ? (
                                                        <span className="text-red-400 text-xs inline-flex items-center gap-1" title="Course run not found on SSG.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Not Found (SSG)
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'ssg_timeout' ? (
                                                        <span className="text-amber-400 text-xs inline-flex items-center gap-1" title="SSG timed out — will retry next run.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />SSG Timeout
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'ssg_auth_error' ? (
                                                        <span className="text-red-400 text-xs inline-flex items-center gap-1" title="SSG auth failed — check certificates.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Auth Error
                                                        </span>
                                                    ) : classItem.tpgSyncStatus === 'ssg_decrypt_error' ? (
                                                        <span className="text-red-400 text-xs inline-flex items-center gap-1" title="SSG decryption failed — check encryption key.">
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Decrypt Error
                                                        </span>
                                                    ) : classItem.tpgSyncStatus?.startsWith('error:') ? (
                                                        <span className="text-red-400 text-xs cursor-pointer inline-flex items-center gap-1"
                                                            title={classItem.tpgSyncStatus.replace('error:', '')}>
                                                            <Icon name={IconName.Warning} className="w-3.5 h-3.5" />Sync Error
                                                        </span>
                                                    ) : (
                                                        renderTrainerCell('', '')
                                                    )}
                                                </td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{renderTrainerCell(classItem.assignedTrainerLocal, classItem.assignedTrainerLocalEmail)}</td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-center">
                                                    {classItem.trainerInCalendar === true ? (
                                                        <span>
                                                            <span className="text-green-500" title="On the Admin Calendar with a trainer">✓</span>
                                                            {classItem.calendarNameMismatch && (
                                                                <span className="text-warning ml-0.5" title="Course name might have changed (matched by course code)">⚠</span>
                                                            )}
                                                        </span>
                                                    ) : classItem.trainerInCalendar === false ? (
                                                        <span className="text-danger" title="Not on the Admin Calendar, or no trainer yet">✗</span>
                                                    ) : (
                                                        <span className="text-muted" title="Not checked yet">—</span>
                                                    )}
                                                </td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm text-center">
                                                    {classItem.attendanceScore != null ? (
                                                        <span className={`font-semibold ${classItem.attendanceScore >= 75 ? 'text-success' : classItem.attendanceScore >= 50 ? 'text-warning' : 'text-danger'}`}>
                                                            {classItem.attendanceScore}%
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted">—</span>
                                                    )}
                                                </td>
                                                <td className="px-4 py-2 whitespace-nowrap text-sm font-medium">
                                                    <Button
                                                        variant="primary"
                                                        size="sm"
                                                        onClick={() => handleEditClass(classItem)}
                                                    >
                                                        <Icon name={IconName.Edit} className="w-4 h-4 mr-1" />
                                                        Edit
                                                    </Button>
                                                </td>
                                            </tr>
                                            {expandedSessionsId.has(classItem.id) && (
                                            <tr className="bg-surface-elevated border-b dark:border-gray-700">
                                                <td colSpan={14} className="px-6 py-4">
                                                    <ClassExpandedRecords courseRunUuid={classItem.id} endDateText={classItem.endDateText} />
                                                </td>
                                            </tr>
                                            )}
                                            </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                          ) : (
                            <table className="w-full divide-y divide-default" aria-busy={loading} style={{ tableLayout: 'auto' }}>
                                <colgroup>
                                    <col style={{ minWidth: '80px', width: '5%' }} />
                                    <col style={{ minWidth: '300px', width: '25%' }} />
                                    <col style={{ minWidth: '120px', width: '8%' }} />
                                    <col style={{ minWidth: '90px', width: '6%' }} />
                                    <col style={{ minWidth: '70px', width: '5%' }} />
                                    <col style={{ minWidth: '80px', width: '6%' }} />
                                    <col style={{ minWidth: '80px', width: '6%' }} />
                                    <col style={{ minWidth: '50px', width: '4%' }} />
                                    <col style={{ minWidth: '92px' }} />
                                    <col style={{ minWidth: '120px', width: '9%' }} />
                                    <col style={{ minWidth: '120px', width: '9%' }} />
                                    <col style={{ minWidth: '30px', width: '2%' }} />
                                    <col style={{ minWidth: '120px', width: '9%' }} />
                                    <col style={{ minWidth: '120px', width: '9%' }} />
                                    <col style={{ minWidth: '40px', width: '3%' }} />
                                </colgroup>
                                <thead ref={theadRef} className="bg-surface-elevated">{headerRow}</thead>
                                <tbody className="bg-surface divide-y divide-default">
                                    {!loading && upcomingClasses.length === 0 && <tr>
                                        <td colSpan={15} className="px-4 py-8 text-center text-muted">No upcoming classes match these filters.</td>
                                    </tr>}
                                    {upcomingClasses.map((classItem) => {
                                        return (
                                        <React.Fragment key={classItem.id}>
                                        <tr className="border-b dark:border-gray-700 hover:bg-surface-hover">
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">
                                                <button type="button" onClick={() => toggleSessionExpand(classItem.id)} title="Show sessions for this class" className={`mr-2 inline-flex items-center justify-center w-5 h-5 rounded border align-middle transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400 ${expandedSessionsId.has(classItem.id) ? 'bg-info-bg border-blue-300 text-primary dark:border-blue-700' : 'bg-surface-elevated border-strong text-on-surface-secondary hover:bg-blue-50 hover:text-blue-600 hover:border-blue-300'}`}>
                                                    <svg className={`w-3.5 h-3.5 transition-transform ${expandedSessionsId.has(classItem.id) ? 'rotate-90' : ''}`} viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" /></svg>
                                                </button>
                                                {classItem.courseRunId}
                                            </td>
                                            <td className="px-4 py-2 text-sm font-medium overflow-hidden text-ellipsis"><button type="button" onClick={() => handleViewDetails(classItem)} className="text-left text-primary hover:underline">{classItem.courseTitle}</button></td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{classItem.courseCode}</td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm">
                                                <select
                                                    value={classItem.classStatus === 'Cancelled' ? 'Cancelled' : classItem.classStatus === 'Unconfirmed' ? 'Unconfirmed' : 'auto'}
                                                    onChange={async (e) => {
                                                        // Two-option dropdown: "Pending/Confirmed" (auto-derived from local trainer)
                                                        // or "Cancelled" (manual sticky override). When switching off Cancelled,
                                                        // compute the auto-derived value client-side so the UI updates optimistically.
                                                        const selection = e.target.value;
                                                        const hasLocalTrainer = !!(classItem.assignedTrainerLocal || '').trim();
                                                        const hasTpgTrainer = !!(classItem.assignedTrainerTpg || '').trim();
                                                        // Confirmed only with learners (lib/class/confirmedClassRule.ts);
                                                        // the database has the last word, so show what it stored.
                                                        const newStatus = (selection === 'Cancelled' || selection === 'Unconfirmed')
                                                            ? selection
                                                            : deriveClassStatus({
                                                                current: 'Pending',
                                                                hasTrainer: hasLocalTrainer || hasTpgTrainer,
                                                                hasLearners: classItem.hasLearners ?? classItem.numOfTrainee > 0,
                                                            });
                                                        try {
                                                            const resp = await fetch(getApiUrl('/api/admin/upcoming-classes'), {
                                                                method: 'PUT',
                                                                headers: { 'Content-Type': 'application/json' },
                                                                body: JSON.stringify({ id: classItem.id, class_status: newStatus }),
                                                            });
                                                            const saved = await resp.json().catch(() => null);
                                                            const stored: string = saved?.data?.class_status || newStatus;
                                                            setUpcomingClasses(prev => prev.map(c => c.id === classItem.id ? { ...c, classStatus: stored } : c));
                                                        } catch { /* silent */ }
                                                    }}
                                                    className={`text-xs font-semibold rounded-full px-2 py-1 border-0 cursor-pointer focus:ring-2 focus:ring-blue-500 text-center ${getStatusColor(classItem.classStatus)}`}
                                                    style={{ width: '120px', textAlignLast: 'center' }}
                                                >
                                                    {classItem.classStatus === 'Cancelled' ? (
                                                        <>
                                                            <option value="Cancelled" className="text-left">Cancelled</option>
                                                            <option value="auto" className="text-left">Confirmed/Pending</option>
                                                            <option value="Unconfirmed" className="text-left">Unconfirmed</option>
                                                        </>
                                                    ) : classItem.classStatus === 'Unconfirmed' ? (
                                                        <>
                                                            <option value="Unconfirmed" className="text-left">Unconfirmed</option>
                                                            <option value="auto" className="text-left">Confirmed/Pending</option>
                                                            <option value="Cancelled" className="text-left">Cancelled</option>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <option value="auto" className="text-left">{classItem.classStatus}</option>
                                                            <option value="Cancelled" className="text-left">Cancelled</option>
                                                            <option value="Unconfirmed" className="text-left">Unconfirmed</option>
                                                        </>
                                                    )}
                                                </select>
                                            </td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm">
                                                {classTypeCell(classItem)}
                                            </td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.startDate)}</td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.endDate)}</td>
                                            <LearnerCountCells run={classItem} />
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">
                                                {classItem.assignedTrainerTpg ? (
                                                    renderTrainerCell(classItem.assignedTrainerTpg, classItem.assignedTrainerTpgEmail)
                                                ) : classItem.tpgSyncStatus === 'no_nric' ? (
                                                    <span
                                                        className="text-warning text-xs cursor-pointer inline-flex items-center gap-1"
                                                        title="To find the trainer's NRIC: 1) Check Google Drive 2) Search TPG Trainer Management 3) Ask someone with access (e.g. Ms. Tan and Dr. Ang) 4) Contact the trainer directly, or collect it on class day if physical"
                                                        onClick={() => alert('To find the trainer\'s NRIC:\n\n1. Check Google Drive for their records\n2. Search TPG Trainer Management — their NRIC may be listed there\n3. Ask someone with access to their NRIC (e.g. Ms. Tan and Dr. Ang)\n4. Contact the trainer directly, or collect it on class day if physical')}
                                                    >
                                                        <Icon name={IconName.Warning} className="w-3.5 h-3.5" />
                                                        No NRIC
                                                    </span>
                                                ) : classItem.tpgSyncStatus === 'no_tpg_profile' ? (
                                                    <span className="text-red-400 text-xs inline-flex items-center gap-1">
                                                        <span className="cursor-pointer" title="Trainer not in the SSG TP Profile, and the automatic submission to it failed — click for the manual steps" onClick={() => alert('How to add a trainer to TPG:\n\n1. Login to TPG via Singpass (need Dr. Ang to give you access)\n2. Click "Course Runs"\n3. Click "Trainers" in the header menu\n4. Click "Add Trainer"\n5. Fill in the details — for Expertise and Experience, search the course at tertiarycourses.com.sg (trainer section for reference). Education: if unknown, put First Degree.\n6. Click "Add Trainer"\n7. Try assigning to TPG again — it should work.')}>
                                                            No TPG Profile
                                                        </span>
                                                        <a href="https://www.tpgateway.gov.sg/" target="_blank" rel="noopener noreferrer" title="Open TPG">
                                                            <Icon name={IconName.ExternalLink} className="w-3.5 h-3.5 hover:text-red-300" />
                                                        </a>
                                                    </span>
                                                ) : classItem.tpgSyncStatus?.startsWith('error:') ? (
                                                    <span
                                                        className="text-red-400 text-xs cursor-pointer inline-flex items-center gap-1"
                                                        title={classItem.tpgSyncStatus.replace('error:', '')}
                                                    >
                                                        <Icon name={IconName.Warning} className="w-3.5 h-3.5" />
                                                        Sync Error
                                                    </span>
                                                ) : (
                                                    renderTrainerCell('', '')
                                                )}
                                            </td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{renderTrainerCell(classItem.assignedTrainerLocal, classItem.assignedTrainerLocalEmail)}</td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm text-center">
                                                {classItem.trainerInCalendar === true ? (
                                                    <span>
                                                        <span className="text-green-500" title="On the Admin Calendar with a trainer">✓</span>
                                                        {classItem.calendarNameMismatch && (
                                                            <span className="text-warning ml-0.5" title="Course name might have changed (matched by course code)">⚠</span>
                                                        )}
                                                    </span>
                                                ) : classItem.trainerInCalendar === false ? (
                                                    <span className="text-danger" title="Not on the Admin Calendar, or no trainer yet">✗</span>
                                                ) : (
                                                    <span className="text-muted" title="Not checked yet">—</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-2 text-sm text-on-surface-secondary">
                                                {classItem.invitationOutcome?.state === 'accepted' ? (
                                                    // A trainer has accepted (or is assigned): nobody is next, so the
                                                    // picker is greyed out and empty, and Send Invite is off.
                                                    <select
                                                        value=""
                                                        disabled
                                                        title="A trainer has already accepted this class"
                                                        className="w-full min-w-[160px] border border-default rounded-md px-2 py-1 text-xs bg-surface-elevated text-muted cursor-not-allowed opacity-60"
                                                    >
                                                        <option value=""></option>
                                                    </select>
                                                ) : classItem.nextAvailableTrainer ? (() => {
                                                    const courseTrainers = splitTrainerList(classItem.trainersList);
                                                    return (
                                                        <select
                                                            value={nextTrainerOverrides[classItem.id] ?? classItem.nextAvailableTrainer}
                                                            onChange={e => setNextTrainerOverrides(prev => ({ ...prev, [classItem.id]: e.target.value }))}
                                                            className="w-full min-w-[160px] border border-strong rounded-md px-2 py-1 text-xs bg-surface dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                                        >
                                                            <option value="">-- Reassign Trainer --</option>
                                                            {courseTrainers.map(name => (
                                                                <option key={name} value={name}>{name}</option>
                                                            ))}
                                                        </select>
                                                    );
                                                })() : (
                                                    <span className="text-muted text-xs italic">—</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-2 align-top text-sm text-on-surface-secondary">
                                                <div className="flex flex-col gap-1.5">
                                                    {/* A confirmed/accepted class has its trainer: no invite to send. */}
                                                    {classItem.invitationOutcome?.state !== 'accepted' && (
                                                    <Button
                                                        variant="secondary"
                                                        size="sm"
                                                        onClick={() => handleSendTrainerInvitation(classItem)}
                                                        disabled={!(nextTrainerOverrides[classItem.id] || classItem.nextAvailableTrainer) || sendingInvitationFor === classItem.id}
                                                        title={classItem.latestInvitationStatus === 'pending' ? 'Resend invitation (overwrites the previous pending one)' : 'Send trainer invitation'}
                                                        className="self-start"
                                                    >
                                                        {sendingInvitationFor === classItem.id ? (
                                                            <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />
                                                        ) : (
                                                            <>
                                                                <Icon name={IconName.Send} className="w-3.5 h-3.5 mr-1" />
                                                                {classItem.latestInvitationStatus === 'pending' ? 'RESEND' : 'SEND INVITE'}
                                                            </>
                                                        )}
                                                    </Button>
                                                    )}
                                                    {renderInvitationOutcome(classItem)}
                                                </div>
                                            </td>
                                            <td className="px-4 py-2 whitespace-nowrap text-sm font-medium">
                                                <Button
                                                    variant="primary"
                                                    size="sm"
                                                    onClick={() => handleEditClass(classItem)}
                                                >
                                                    <Icon name={IconName.Edit} className="w-4 h-4 mr-1" />
                                                    Edit
                                                </Button>
                                            </td>
                                        </tr>
                                        {expandedSessionsId.has(classItem.id) && (
                                        <tr className="bg-surface-elevated border-b dark:border-gray-700">
                                            <td colSpan={15} className="px-6 py-4">
                                                <ClassExpandedRecords courseRunUuid={classItem.id} endDateText={classItem.endDateText} />
                                            </td>
                                        </tr>
                                        )}
                                        </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                          )}
                        </div>

                        {/* Pagination */}
                        {totalPages > 1 && (
                            <div className="flex justify-between items-center mt-6">
                                <p className="text-sm text-muted">
                                    Showing {currentPage * ITEMS_PER_PAGE + 1} to {Math.min((currentPage + 1) * ITEMS_PER_PAGE, totalCount)} of {totalCount} classes
                                </p>
                                <div className="flex items-center gap-1">
                                    <Button variant="ghost" size="sm" onClick={() => setCurrentPage(0)} disabled={currentPage === 0}>First</Button>
                                    <Button variant="ghost" size="sm" onClick={() => setCurrentPage(currentPage - 1)} disabled={currentPage === 0}>Prev</Button>
                                    {(() => {
                                        const pages: number[] = [];
                                        const maxVisible = 5;
                                        let start = Math.max(0, currentPage - Math.floor(maxVisible / 2));
                                        let end = Math.min(totalPages - 1, start + maxVisible - 1);
                                        if (end - start < maxVisible - 1) start = Math.max(0, end - maxVisible + 1);
                                        if (start > 0) pages.push(0);
                                        if (start > 1) pages.push(-1);
                                        for (let i = start; i <= end; i++) pages.push(i);
                                        if (end < totalPages - 2) pages.push(-2);
                                        if (end < totalPages - 1) pages.push(totalPages - 1);
                                        return pages.map((p, idx) =>
                                            p < 0 ? (
                                                <span key={`ellipsis-${idx}`} className="px-1 text-muted">...</span>
                                            ) : (
                                                <button key={p} onClick={() => setCurrentPage(p)} className={`px-3 py-1 text-sm rounded-md ${p === currentPage ? 'bg-blue-600 text-white font-semibold' : 'text-on-surface-secondary hover:bg-surface-hover'}`}>{p + 1}</button>
                                            )
                                        );
                                    })()}
                                    <Button variant="ghost" size="sm" onClick={() => setCurrentPage(currentPage + 1)} disabled={currentPage >= totalPages - 1}>Next</Button>
                                    <Button variant="ghost" size="sm" onClick={() => setCurrentPage(totalPages - 1)} disabled={currentPage >= totalPages - 1}>Last</Button>
                                </div>
                            </div>
                        )}
                        {/* Sticky header + scrollbar */}
                        {!includeOngoing && <StickyHeader tableRef={tableScrollRef} theadRef={theadRef}>{headerRow}</StickyHeader>}
                        <StickyScrollbar tableRef={tableScrollRef} />
                    </>
                )}
            </Card>
            {/* Bulk Invite Preview Modal */}
            {showBulkPreview && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
                    <div className="bg-surface rounded-lg shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col border dark:border-gray-700">
                        <div className="p-4 border-b dark:border-gray-700">
                            <div className="flex items-center justify-between mb-3">
                                <div>
                                    <h3 className="text-lg font-semibold text-on-surface">Preview: Bulk Trainer Invitations</h3>
                                    <p className="text-sm text-muted mt-0.5">
                                        {bulkPreviewData.filter(p => p.canSend).length} sendable / {bulkPreviewData.length} total course runs with no local trainer
                                    </p>
                                </div>
                                <button onClick={() => setShowBulkPreview(false)} className="text-muted hover:text-gray-600 dark:hover:text-gray-300 text-xl">&times;</button>
                            </div>
                            <div className="flex items-center gap-3">
                                <label className="text-xs text-muted">From</label>
                                <input
                                    type="date"
                                    value={bulkDateFrom}
                                    onChange={(e) => {
                                        setBulkDateFrom(e.target.value);
                                        // Auto-refresh on date change
                                        const from = e.target.value;
                                        const to = bulkDateTo;
                                        setBulkPreviewLoading(true);
                                        const params = new URLSearchParams();
                                        if (from) params.set('dateFrom', from);
                                        if (to) params.set('dateTo', to);
                                        fetch(getApiUrl(`/api/admin/preview-bulk-trainer-invitations?${params.toString()}`))
                                            .then(r => r.json())
                                            .then(data => {
                                                if (data.success) {
                                                    setBulkPreviewData(data.preview || []);
                                                    const sendable = (data.preview || []).filter((p: any) => p.canSend && p.confirmedEnrolments > 0);
                                                    setBulkSelected(new Set(sendable.map((p: any) => p.courseRunUuid)));
                                                }
                                            })
                                            .catch(() => {})
                                            .finally(() => setBulkPreviewLoading(false));
                                    }}
                                    className="px-2 py-1 text-sm border border-strong rounded bg-surface text-on-surface"
                                />
                                <label className="text-xs text-muted">To</label>
                                <input
                                    type="date"
                                    value={bulkDateTo}
                                    onChange={(e) => {
                                        setBulkDateTo(e.target.value);
                                        const from = bulkDateFrom;
                                        const to = e.target.value;
                                        setBulkPreviewLoading(true);
                                        const params = new URLSearchParams();
                                        if (from) params.set('dateFrom', from);
                                        if (to) params.set('dateTo', to);
                                        fetch(getApiUrl(`/api/admin/preview-bulk-trainer-invitations?${params.toString()}`))
                                            .then(r => r.json())
                                            .then(data => {
                                                if (data.success) {
                                                    setBulkPreviewData(data.preview || []);
                                                    const sendable = (data.preview || []).filter((p: any) => p.canSend && p.confirmedEnrolments > 0);
                                                    setBulkSelected(new Set(sendable.map((p: any) => p.courseRunUuid)));
                                                }
                                            })
                                            .catch(() => {})
                                            .finally(() => setBulkPreviewLoading(false));
                                    }}
                                    className="px-2 py-1 text-sm border border-strong rounded bg-surface text-on-surface"
                                />
                            </div>
                        </div>
                        <div className="flex-1 overflow-auto p-4">
                            {bulkPreviewData.length === 0 ? (
                                <p className="text-sm text-muted">No eligible course runs found in the lookahead window.</p>
                            ) : (
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="text-left text-xs text-muted border-b dark:border-gray-700">
                                            <th className="pb-2 pr-2 w-8">
                                                <input
                                                    type="checkbox"
                                                    checked={bulkSelected.size === bulkPreviewData.filter(p => p.canSend && p.confirmedEnrolments > 0).length && bulkSelected.size > 0}
                                                    onChange={(e) => {
                                                        if (e.target.checked) {
                                                            setBulkSelected(new Set(bulkPreviewData.filter(p => p.canSend && p.confirmedEnrolments > 0).map(p => p.courseRunUuid)));
                                                        } else {
                                                            setBulkSelected(new Set());
                                                        }
                                                    }}
                                                    className="rounded"
                                                />
                                            </th>
                                            <th className="pb-2 pr-2">Course Run</th>
                                            <th className="pb-2 pr-2">Course Title</th>
                                            <th className="pb-2 pr-2">Start Date</th>
                                            <th className="pb-2 pr-2 text-center">Enrolments</th>
                                            <th className="pb-2 pr-2">Trainer</th>
                                            <th className="pb-2">Email</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {bulkPreviewData.map((item: any) => (
                                            <tr
                                                key={item.courseRunUuid}
                                                className={`border-b dark:border-gray-700/50 ${!item.canSend ? 'opacity-50' : ''}`}
                                            >
                                                <td className="py-2 pr-2">
                                                    <input
                                                        type="checkbox"
                                                        checked={bulkSelected.has(item.courseRunUuid)}
                                                        disabled={!item.canSend}
                                                        onChange={(e) => {
                                                            const next = new Set(bulkSelected);
                                                            if (e.target.checked) next.add(item.courseRunUuid);
                                                            else next.delete(item.courseRunUuid);
                                                            setBulkSelected(next);
                                                        }}
                                                        className="rounded"
                                                    />
                                                </td>
                                                <td className="py-2 pr-2 font-mono text-xs">{item.courseRunId}</td>
                                                <td className="py-2 pr-2 max-w-[200px] truncate" title={item.courseTitle}>{item.courseTitle}</td>
                                                <td className="py-2 pr-2 whitespace-nowrap">{item.startDate ? new Date(item.startDate).toLocaleDateString('en-SG') : '—'}</td>
                                                <td className="py-2 pr-2 text-center">
                                                    {item.confirmedEnrolments > 0 ? (
                                                        <span className="text-on-surface">{item.confirmedEnrolments}</span>
                                                    ) : (
                                                        <span className="text-xs text-warning" title="No confirmed enrolments">0</span>
                                                    )}
                                                </td>
                                                <td className="py-2 pr-2">
                                                    {item.canSend ? (
                                                        <span className="text-on-surface">{item.nextTrainer}</span>
                                                    ) : (
                                                        <span className="text-xs text-muted italic">{item.reason}</span>
                                                    )}
                                                </td>
                                                <td className="py-2 text-xs text-muted">{item.nextEmail || '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                        <div className="p-4 border-t dark:border-gray-700 flex items-center justify-between">
                            <span className="text-sm text-muted">
                                {bulkSelected.size} selected
                            </span>
                            <div className="flex items-center gap-2">
                                <Button variant="secondary" size="sm" onClick={() => setShowBulkPreview(false)}>Cancel</Button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={bulkSelected.size === 0 || bulkSending}
                                    onClick={async () => {
                                        setBulkSending(true);
                                        setActionMessage(null);
                                        try {
                                            const res = await fetch(getApiUrl('/api/admin/run-auto-send-trainer-invitations'), {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ courseRunUuids: Array.from(bulkSelected) }),
                                            });
                                            const data = await res.json();
                                            if (data.success) {
                                                setActionMessage({ type: 'success', text: `Sent ${data.sent || 0} invitation(s), skipped ${data.skipped || 0}, errors ${data.errors || 0}` });
                                                setShowBulkPreview(false);
                                                fetchUpcomingClasses();
                                            } else {
                                                setActionMessage({ type: 'error', text: data.error || 'Failed to send invitations' });
                                            }
                                        } catch {
                                            setActionMessage({ type: 'error', text: 'Failed to send invitations' });
                                        } finally {
                                            setBulkSending(false);
                                        }
                                    }}
                                >
                                    <Icon name={IconName.Send} className="w-4 h-4 mr-1" />
                                    {bulkSending ? 'Sending...' : `Send ${bulkSelected.size} Invitation${bulkSelected.size !== 1 ? 's' : ''}`}
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Bulk TPG Assign Preview Modal */}
            {showTpgPreview && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
                    <div className="bg-surface rounded-lg shadow-xl w-full max-w-5xl max-h-[85vh] flex flex-col border dark:border-gray-700">
                        <div className="p-4 border-b dark:border-gray-700">
                            <div className="flex items-center justify-between mb-3">
                                <div>
                                    <h3 className="text-lg font-semibold text-on-surface">Preview: Assign Trainers to TPG</h3>
                                    <p className="text-sm text-muted mt-0.5">
                                        {tpgPreviewData.filter(p => p.canAssign).length} actionable / {tpgPreviewData.length} total course runs
                                    </p>
                                </div>
                                <button onClick={() => setShowTpgPreview(false)} className="text-muted hover:text-gray-600 dark:hover:text-gray-300 text-xl">&times;</button>
                            </div>
                            <div className="flex items-center gap-3">
                                <label className="text-xs text-muted">From</label>
                                <input type="date" value={tpgDateFrom} onChange={(e) => {
                                    setTpgDateFrom(e.target.value);
                                    setTpgPreviewLoading(true);
                                    const params = new URLSearchParams();
                                    if (e.target.value) params.set('dateFrom', e.target.value);
                                    if (tpgDateTo) params.set('dateTo', tpgDateTo);
                                    fetch(getApiUrl(`/api/admin/preview-bulk-tpg-assign?${params.toString()}`))
                                        .then(r => r.json())
                                        .then(data => {
                                            if (data.success) {
                                                setTpgPreviewData(data.preview || []);
                                                setTpgSelected(new Set((data.preview || []).filter((p: any) => p.canAssign).map((p: any) => p.courseRunUuid)));
                                            }
                                        })
                                        .catch(() => {})
                                        .finally(() => setTpgPreviewLoading(false));
                                }} className="px-2 py-1 text-sm border border-strong rounded bg-surface text-on-surface" />
                                <label className="text-xs text-muted">To</label>
                                <input type="date" value={tpgDateTo} onChange={(e) => {
                                    setTpgDateTo(e.target.value);
                                    setTpgPreviewLoading(true);
                                    const params = new URLSearchParams();
                                    if (tpgDateFrom) params.set('dateFrom', tpgDateFrom);
                                    if (e.target.value) params.set('dateTo', e.target.value);
                                    fetch(getApiUrl(`/api/admin/preview-bulk-tpg-assign?${params.toString()}`))
                                        .then(r => r.json())
                                        .then(data => {
                                            if (data.success) {
                                                setTpgPreviewData(data.preview || []);
                                                setTpgSelected(new Set((data.preview || []).filter((p: any) => p.canAssign).map((p: any) => p.courseRunUuid)));
                                            }
                                        })
                                        .catch(() => {})
                                        .finally(() => setTpgPreviewLoading(false));
                                }} className="px-2 py-1 text-sm border border-strong rounded bg-surface text-on-surface" />
                            </div>
                        </div>
                        <div className="flex-1 overflow-auto p-4">
                            {tpgPreviewData.length === 0 ? (
                                <p className="text-sm text-muted">No eligible course runs found.</p>
                            ) : (
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="text-left text-xs text-muted border-b dark:border-gray-700">
                                            <th className="pb-2 pr-2 w-8">
                                                <input type="checkbox"
                                                    checked={tpgSelected.size === tpgPreviewData.filter(p => p.canAssign).length && tpgSelected.size > 0}
                                                    onChange={(e) => {
                                                        if (e.target.checked) setTpgSelected(new Set(tpgPreviewData.filter(p => p.canAssign).map(p => p.courseRunUuid)));
                                                        else setTpgSelected(new Set());
                                                    }}
                                                    className="rounded"
                                                />
                                            </th>
                                            <th className="pb-2 pr-2">Course Run</th>
                                            <th className="pb-2 pr-2">Course Title</th>
                                            <th className="pb-2 pr-2">Start Date</th>
                                            <th className="pb-2 pr-2">Status</th>
                                            <th className="pb-2 pr-2">Trainer (Local)</th>
                                            <th className="pb-2 pr-2">Trainer (TPG)</th>
                                            <th className="pb-2 pr-2">Action</th>
                                            <th className="pb-2">NRIC</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {tpgPreviewData.map((item: any) => {
                                            const primary = item.localTrainers?.[0];
                                            const nricKey = item.courseRunUuid;
                                            const isRevealed = revealedNrics.has(nricKey);
                                            return (
                                                <tr key={item.courseRunUuid} className={`border-b dark:border-gray-700/50 ${!item.canAssign ? 'opacity-50' : ''}`}>
                                                    <td className="py-2 pr-2">
                                                        <input type="checkbox" checked={tpgSelected.has(item.courseRunUuid)} disabled={!item.canAssign}
                                                            onChange={(e) => {
                                                                const next = new Set(tpgSelected);
                                                                if (e.target.checked) next.add(item.courseRunUuid);
                                                                else next.delete(item.courseRunUuid);
                                                                setTpgSelected(next);
                                                            }}
                                                            className="rounded"
                                                        />
                                                    </td>
                                                    <td className="py-2 pr-2 font-mono text-xs">{item.courseRunId}</td>
                                                    <td className="py-2 pr-2 max-w-[200px] truncate" title={item.courseTitle}>{item.courseTitle}</td>
                                                    <td className="py-2 pr-2 whitespace-nowrap">{item.startDate ? new Date(item.startDate).toLocaleDateString('en-SG') : '—'}</td>
                                                    <td className="py-2 pr-2">
                                                        <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                                            item.classStatus === 'Confirmed' ? 'bg-success-bg text-success' :
                                                            item.classStatus === 'Pending' ? 'bg-warning-bg text-warning' :
                                                            'bg-surface-elevated text-muted'
                                                        }`}>{item.classStatus || '—'}</span>
                                                    </td>
                                                    <td className="py-2 pr-2">
                                                        {item.localTrainers?.length > 0 ? (
                                                            <div>
                                                                {item.localTrainers.map((t: any, i: number) => (
                                                                    <div key={i} className={`${i === 0 ? 'font-medium text-on-surface' : 'text-xs text-muted'}`}>
                                                                        {t.name}{i === 0 && item.localTrainers.length > 1 && ' (primary)'}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-muted italic">None</span>
                                                        )}
                                                    </td>
                                                    <td className="py-2 pr-2 text-xs">
                                                        {item.tpgTrainerName ? (
                                                            <span className="text-on-surface-secondary">{item.tpgTrainerName}</span>
                                                        ) : (
                                                            <span className="text-muted">—</span>
                                                        )}
                                                    </td>
                                                    <td className="py-2 pr-2">
                                                        <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                                            item.syncAction === 'assign' ? 'bg-info-bg text-info' :
                                                            item.syncAction === 'override' ? 'bg-warning-bg text-warning' :
                                                            item.syncAction === 'clear' ? 'bg-danger-bg text-danger' :
                                                            'bg-surface-elevated text-muted'
                                                        }`}>{
                                                            item.syncAction === 'assign' ? 'Assign' :
                                                            item.syncAction === 'override' ? 'Override' :
                                                            item.syncAction === 'clear' ? 'Clear' :
                                                            item.reason || '—'
                                                        }</span>
                                                    </td>
                                                    <td className="py-2">
                                                        {primary?.hasNric ? (
                                                            <div className="flex items-center gap-1.5">
                                                                <span className="font-mono text-xs">{isRevealed ? primary.nric : primary.maskedNric}</span>
                                                                <button
                                                                    onClick={() => {
                                                                        const next = new Set(revealedNrics);
                                                                        if (isRevealed) next.delete(nricKey);
                                                                        else next.add(nricKey);
                                                                        setRevealedNrics(next);
                                                                    }}
                                                                    className="text-muted hover:text-gray-200 text-xs"
                                                                    title={isRevealed ? 'Hide NRIC' : 'Reveal NRIC'}
                                                                >
                                                                    {isRevealed ? '🙈' : '👁️'}
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-warning">{primary ? 'No NRIC' : '—'}</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>
                        <div className="p-4 border-t dark:border-gray-700 flex items-center justify-between">
                            <span className="text-sm text-muted">{tpgSelected.size} selected</span>
                            <div className="flex items-center gap-2">
                                <Button variant="secondary" size="sm" onClick={() => setShowTpgPreview(false)}>Cancel</Button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={tpgSelected.size === 0 || tpgSending}
                                    onClick={async () => {
                                        setTpgSending(true);
                                        setActionMessage(null);
                                        try {
                                            const items = tpgPreviewData
                                                .filter(p => tpgSelected.has(p.courseRunUuid) && p.canAssign)
                                                .map(p => ({
                                                    courseRunUuid: p.courseRunUuid,
                                                    trainerName: p.localTrainers?.[0]?.name || '',
                                                    trainerEmail: p.localTrainers?.[0]?.email || '',
                                                    nric: p.localTrainers?.[0]?.nric || '',
                                                    syncAction: p.syncAction,
                                                }));
                                            const res = await fetch(getApiUrl('/api/admin/run-bulk-tpg-assign'), {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ items }),
                                            });
                                            const data = await res.json();
                                            if (data.success) {
                                                setActionMessage({ type: 'success', text: `TPG assigned: ${data.sent || 0} success, ${data.skipped || 0} skipped, ${data.errors || 0} errors` });
                                                setShowTpgPreview(false);
                                                fetchUpcomingClasses();
                                            } else {
                                                setActionMessage({ type: 'error', text: data.error || 'Failed to assign to TPG' });
                                            }
                                        } catch {
                                            setActionMessage({ type: 'error', text: 'Failed to assign to TPG' });
                                        } finally {
                                            setTpgSending(false);
                                        }
                                    }}
                                >
                                    {tpgSending ? 'Syncing...' : `Sync ${tpgSelected.size} to TPG`}
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {showTentativeModal && (
                <TentativeClassModal onClose={() => setShowTentativeModal(false)} onSaved={showSavedTentativeClass} />
            )}

            {/* Import Run Modal */}
            {showImportModal && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
                    <div className="bg-surface rounded-lg shadow-xl w-full max-w-md">
                        <div className="p-6">
                            <h3 className="text-lg font-semibold text-on-surface mb-1">Import Course Run</h3>
                            <p className="text-sm text-muted mb-4">
                                Enter a Course Run ID to fetch its details from SSG and save it to the database.
                            </p>

                            <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                                Course Run ID
                            </label>
                            <input
                                type="text"
                                value={importRunId}
                                onChange={e => { setImportRunId(e.target.value); setImportResult(null); }}
                                onKeyDown={e => e.key === 'Enter' && !importLoading && handleImportRun()}
                                placeholder="e.g. 1067907"
                                className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white dark:placeholder-gray-400 mb-4"
                                autoFocus
                            />

                            {/* Result banner */}
                            {importResult && (
                                <div className={`rounded-md p-3 mb-4 text-sm ${importResult.success ? 'bg-success-bg border border-green-200 text-success dark:border-green-700' : 'bg-danger-bg border border-red-200 text-danger dark:border-red-700'}`}>
                                    <p className="font-medium">{importResult.message}</p>
                                    {importResult.detail && <p className="mt-1 text-xs opacity-80">{importResult.detail}</p>}
                                </div>
                            )}

                            <div className="flex gap-3 justify-end">
                                <Button
                                    variant="ghost"
                                    onClick={() => { setShowImportModal(false); setImportRunId(''); setImportResult(null); }}
                                    disabled={importLoading}
                                >
                                    {importResult?.success ? 'Close' : 'Cancel'}
                                </Button>
                                <Button
                                    variant="primary"
                                    onClick={handleImportRun}
                                    disabled={importLoading || !importRunId.trim()}
                                >
                                    {importLoading ? (
                                        <>
                                            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                                            Fetching...
                                        </>
                                    ) : 'Import'}
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Calendar Sync Modal */}
            {showCalendarModal && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget && !calSyncing) setShowCalendarModal(false); }}>
                    <div className="bg-surface rounded-lg shadow-xl w-full max-w-lg">
                        <div className="p-6">
                            <div className="flex justify-between items-center mb-4">
                                <h3 className="text-lg font-semibold text-on-surface">Check Meet Recording</h3>
                                <button onClick={() => !calSyncing && setShowCalendarModal(false)} className="text-muted hover:text-gray-600 dark:hover:text-gray-200 text-2xl leading-none">&times;</button>
                            </div>
                            <p className="text-sm text-muted mb-4">
                                Turns Google Meet auto-recording on for the Virtual and Hybrid classes in the date range, and lists where a Google Calendar event differs from its class. Nothing on Google Calendar changes a class: correct the class on the Admin Calendar.
                            </p>

                            <div className="grid grid-cols-2 gap-4 mb-4">
                                <div>
                                    <label className="block text-sm font-medium text-on-surface-secondary mb-1">Start Date</label>
                                    <input
                                        type="date"
                                        value={calSyncStartDate}
                                        onChange={e => setCalSyncStartDate(e.target.value)}
                                        disabled={calSyncing}
                                        className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white text-sm disabled:opacity-50"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-on-surface-secondary mb-1">End Date</label>
                                    <input
                                        type="date"
                                        value={calSyncEndDate}
                                        onChange={e => setCalSyncEndDate(e.target.value)}
                                        disabled={calSyncing}
                                        className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white text-sm disabled:opacity-50"
                                    />
                                </div>
                            </div>

                            {/* Sync progress */}
                            {calSyncing && (
                                <div className="flex items-center gap-3 mb-4 p-3 bg-info-bg rounded-md">
                                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600"></div>
                                    <span className="text-sm text-primary">Syncing calendar events...</span>
                                </div>
                            )}

                            {/* Results */}
                            {calSyncResult && (
                                <div className="mb-4">
                                    {calSyncResult.success ? (
                                        <>
                                            <div className="grid grid-cols-3 gap-3 mb-3">
                                                <div className="bg-info-bg rounded-lg p-2 text-center">
                                                    <p className="text-lg font-bold text-primary">{calSyncResult.summary?.totalEvents || 0}</p>
                                                    <p className="text-[10px] text-muted">Total Events</p>
                                                </div>
                                                <div className="bg-purple-50 dark:bg-purple-900/30 rounded-lg p-2 text-center">
                                                    <p className="text-lg font-bold text-purple-700 dark:text-purple-300">{calSyncResult.summary?.virtualEvents || 0}</p>
                                                    <p className="text-[10px] text-muted">Virtual Events</p>
                                                </div>
                                                <div className="bg-success-bg rounded-lg p-2 text-center">
                                                    <p className="text-lg font-bold text-success">{calSyncResult.summary?.autoRecording?.turnedOn || 0}</p>
                                                    <p className="text-[10px] text-muted">Recording Turned On</p>
                                                </div>
                                            </div>

                                            {calSyncResult.results?.length > 0 && (
                                                <div className="max-h-48 overflow-y-auto border dark:border-gray-700 rounded-md">
                                                    <table className="w-full text-xs">
                                                        <thead className="bg-surface-elevated sticky top-0">
                                                            <tr>
                                                                <th className="px-2 py-1.5 text-left text-muted">Run ID</th>
                                                                <th className="px-2 py-1.5 text-left text-muted">Course</th>
                                                                <th className="px-2 py-1.5 text-center text-muted">Status</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody className="divide-y divide-default">
                                                            {calSyncResult.results.map((r: any, i: number) => (
                                                                <tr key={i}>
                                                                    <td className="px-2 py-1 text-on-surface-secondary font-mono">{r.courseRunId || '—'}</td>
                                                                    <td className="px-2 py-1 text-on-surface-secondary truncate max-w-[200px]">{r.courseTitle || r.event || '—'}</td>
                                                                    <td className="px-2 py-1 text-center">
                                                                        {r.changes ? (
                                                                            <span className="text-success font-medium">Updated</span>
                                                                        ) : r.status === 'no_match' ? (
                                                                            <span className="text-yellow-500">No match</span>
                                                                        ) : (
                                                                            <span className="text-muted">Already virtual</span>
                                                                        )}
                                                                    </td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            )}

                                            {calSyncResult.summary?.virtualEvents === 0 && (
                                                <p className="text-sm text-muted text-center py-2">No [VIRTUAL] events found in the date range.</p>
                                            )}
                                        </>
                                    ) : (
                                        <div className="bg-danger-bg border border-red-200 dark:border-red-700 rounded-md p-3 text-sm text-danger">
                                            {calSyncResult.error || calSyncResult.message || 'Sync failed.'}
                                        </div>
                                    )}
                                </div>
                            )}

                            <div className="flex gap-3 justify-end">
                                <Button variant="ghost" onClick={() => setShowCalendarModal(false)} disabled={calSyncing}>
                                    {calSyncResult?.success ? 'Done' : 'Cancel'}
                                </Button>
                                {!calSyncResult && (
                                    <Button variant="primary" onClick={handleCalendarSync} disabled={calSyncing}>
                                        {calSyncing ? 'Checking...' : 'Check Now'}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
