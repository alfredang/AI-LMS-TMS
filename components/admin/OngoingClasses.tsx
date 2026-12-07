import { getApiUrl, getFileUrl } from '@/lib/urlHelpers';
import React, { useState, useEffect, useRef } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { useLms } from '@contexts/LmsContext';
import { authService } from '@lib/services/authService';
import { AdminPage } from '@app-types';
import { ClassSessionsCard } from './ClassSessionsCard';
import ClassRecordsPanel from './ClassRecordsPanel';

/** In the expanded row, the class's records open in two steps (Singapore time):
 *  the enrolled learners at 1 PM on the first day, and the signed attendance sheet,
 *  signed ASRs and ASR folder at 7 PM on the last day, after the 6 PM ASR signing. */
const ROSTER_OPEN_HOUR_SGT = 13;
const DOWNLOADS_OPEN_HOUR_SGT = 19;
const sgtTimeOn = (dateText: string | undefined, hour: number): Date | null =>
  dateText && /^\d{4}-\d{2}-\d{2}$/.test(dateText)
    ? new Date(`${dateText}T${String(hour).padStart(2, '0')}:00:00+08:00`)
    : null;
const sgtDay = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Singapore' });

interface OngoingClass {
  id: string;
  courseRunId: string;
  courseTitle: string;
  courseCode: string;
  classStatus: string;
  classType: string;
  digitalAttendanceId: string;
  startDate: string;
  endDate: string;
  startDateText?: string; // YYYY-MM-DD, the class's first day
  endDateText?: string; // YYYY-MM-DD, the class's last day
  trainerName: string;
  numOfTrainee: string;
  assignedTrainerTpg?: string;
  assignedTrainerTpgEmail?: string;
  tpgSyncStatus?: string | null;
  assignedTrainerLocal?: string;
  assignedTrainerLocalEmail?: string;
}

interface Statistics {
  ongoingClassesFound: number;
  learnersInSession: number;
  activeTrainers: number;
}

interface ApiResponse {
  success: boolean;
  data: {
    statistics: Statistics;
    classes: OngoingClass[];
    totalCount: number;
    totalPages: number;
    currentPage: number;
    itemsPerPage: number;
  };
}

const StatCard: React.FC<{ title: string; value: string | number }> = ({ title, value }) => (
  <Card className="p-6 text-center">
    <p className="text-4xl font-bold text-primary">{value}</p>
    <p className="text-on-surface-secondary mt-1">{title}</p>
  </Card>
);

interface Trainer {
  trainer_name: string;
}

const OngoingClasses: React.FC = () => {
  const { setAdminPage, setSelectedCourseRunId, setEditingCourseRun, setClassListReturnTo, classListCurrentPage, setClassListCurrentPage } = useLms();
  const [ongoingClasses, setOngoingClasses] = useState<OngoingClass[]>([]);
  const [statistics, setStatistics] = useState<Statistics>({
    ongoingClassesFound: 0,
    learnersInSession: 0,
    activeTrainers: 0,
  });
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Search and filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [courseTitle, setCourseTitle] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [courseRunId, setCourseRunId] = useState('');
  const [selectedTrainer, setSelectedTrainer] = useState('');
  // Default to 'ActiveOnly' (Pending + Confirmed) so the Ongoing Classes
  // list doesn't clutter with cancelled runs. Admins can switch to 'all'
  // from the Advanced Filters dropdown to include cancelled classes.
  const [selectedClassStatus, setSelectedClassStatus] = useState<'all' | 'ActiveOnly' | 'Confirmed' | 'Pending' | 'Cancelled'>('ActiveOnly');
  const [selectedClassType, setSelectedClassType] = useState<'all' | 'Physical' | 'Virtual' | 'Hybrid' | 'External'>('all');
  const [selectedCourseType, setSelectedCourseType] = useState<'all' | 'WSQ' | 'CASL' | 'IBF' | 'Non-WSQ'>('all');
  const [selectedLearnerFilter, setSelectedLearnerFilter] = useState<'all' | 'withLearners' | 'noLearners'>('withLearners');
  const [selectedTrainerAssignmentFilter, setSelectedTrainerAssignmentFilter] = useState<'all' | 'withTrainers' | 'noTrainers'>('all');
  const [startDateFrom, setStartDateFrom] = useState('');
  const [endDateUntil, setEndDateUntil] = useState('');

  // Debounced filter values
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [debouncedCourseTitle, setDebouncedCourseTitle] = useState('');
  const [debouncedCourseCode, setDebouncedCourseCode] = useState('');
  const [debouncedCourseRunId, setDebouncedCourseRunId] = useState('');
  const [debouncedStartDate, setDebouncedStartDate] = useState('');
  const [debouncedEndDate, setDebouncedEndDate] = useState('');

  const [currentPage, setCurrentPage] = useState(() => classListCurrentPage);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // Clock for the 1 PM / 7 PM records cut-overs: an open page shows them without a reload.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Expandable per-class session breakdown (lazy-loaded, cached by run UUID).
  const [expandedSessionsId, setExpandedSessionsId] = useState<Set<string>>(new Set());
  const [sessionsCache, setSessionsCache] = useState<Record<string, any>>({});
  const [loadingSessions, setLoadingSessions] = useState<Set<string>>(new Set());

  const fetchClassSessions = async (courseRunUuid: string) => {
    if (sessionsCache[courseRunUuid]) return;
    setLoadingSessions(prev => new Set(prev).add(courseRunUuid));
    try {
      const response = await fetch(getApiUrl(`/api/admin/class-sessions?courseRunId=${encodeURIComponent(courseRunUuid)}`));
      const result = await response.json();
      setSessionsCache(prev => ({ ...prev, [courseRunUuid]: result.success ? result : { sessions: [] } }));
    } catch {
      setSessionsCache(prev => ({ ...prev, [courseRunUuid]: { sessions: [] } }));
    } finally {
      setLoadingSessions(prev => { const n = new Set(prev); n.delete(courseRunUuid); return n; });
    }
  };

  const toggleSessionExpand = (courseRunUuid: string) => {
    setExpandedSessionsId(prev => {
      const next = new Set(prev);
      if (next.has(courseRunUuid)) { next.delete(courseRunUuid); }
      else { next.add(courseRunUuid); fetchClassSessions(courseRunUuid); }
      return next;
    });
  };

  // Track initial mount to prevent filter-reset effects from overriding the restored page
  const isInitialMount = useRef(true);
  // Track current page in a ref to avoid closure bugs and sync with context
  const currentPageRef = useRef(currentPage);

  useEffect(() => {
    currentPageRef.current = currentPage;
    // Sync back to context so edit→return preserves the page
    setClassListCurrentPage(currentPage);
  }, [currentPage]);

  const ITEMS_PER_PAGE = 20;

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

  // Fetch ongoing classes from API
  const fetchOngoingClasses = async () => {
    try {
      console.log('🔄 Fetching ongoing classes...');
      setLoading(true);
      const params = new URLSearchParams({
        page: currentPageRef.current.toString(),
        limit: ITEMS_PER_PAGE.toString(),
        _t: Date.now().toString(),
      });

      // Add search and filter parameters (use debounced values for text inputs)
      if (debouncedSearch) params.append('search', debouncedSearch);
      if (debouncedCourseTitle) params.append('courseTitle', debouncedCourseTitle);
      if (debouncedCourseCode) params.append('courseCode', debouncedCourseCode);
      if (debouncedCourseRunId) params.append('courseRunId', debouncedCourseRunId);
      if (selectedTrainer) params.append('trainer', selectedTrainer);
      if (selectedClassStatus !== 'all') params.append('classStatus', selectedClassStatus);
      if (selectedClassType !== 'all') params.append('classType', selectedClassType);
      if (selectedCourseType !== 'all') params.append('courseType', selectedCourseType);
      if (selectedLearnerFilter !== 'all') params.append('learnerFilter', selectedLearnerFilter);
      if (selectedTrainerAssignmentFilter !== 'all') params.append('trainerAssignmentFilter', selectedTrainerAssignmentFilter);
      if (debouncedStartDate) params.append('startDateFrom', debouncedStartDate);
      if (debouncedEndDate) params.append('endDateUntil', debouncedEndDate);

      console.log('📝 Query params:', params.toString());

      const authToken = authService.getAuthToken();
      const response = await fetch(getApiUrl(`/api/admin/ongoing-classes?${params}`), {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken && { 'Authorization': `Bearer ${authToken}` }),
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data: ApiResponse = await response.json();

      if (data.success) {
        console.log('✅ Ongoing classes loaded:', data.data.classes.length);
        setOngoingClasses(data.data.classes);
        setStatistics(data.data.statistics);
        setTotalPages(data.data.totalPages);
        setTotal(data.data.totalCount);
        setCurrentPage(data.data.currentPage);
        setError(null);
      } else {
        throw new Error('API returned unsuccessful response');
      }
    } catch (error) {
      console.error('Error fetching ongoing classes:', error);
      setError(error instanceof Error ? error.message : 'Failed to fetch ongoing classes');
    } finally {
      setLoading(false);
    }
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

  // Reset page immediately for non-debounced filters (dropdowns)
  useEffect(() => {
    if (isInitialMount.current) {
      return;
    }
    setCurrentPage(0);
  }, [selectedTrainer, selectedClassStatus, selectedClassType, selectedCourseType, selectedLearnerFilter, selectedTrainerAssignmentFilter]);

  // Mark initial mount as done AFTER all other mount effects have executed
  useEffect(() => {
    isInitialMount.current = false;
    return () => { isInitialMount.current = true; }; // Reset for React StrictMode remount
  }, []);

  // Fetch data when debounced filters or pagination change
  useEffect(() => {
    fetchOngoingClasses();
  }, [currentPage, debouncedSearch, debouncedCourseTitle, debouncedCourseCode, debouncedCourseRunId, selectedTrainer, selectedClassStatus, selectedClassType, selectedCourseType, selectedLearnerFilter, selectedTrainerAssignmentFilter, debouncedStartDate, debouncedEndDate]);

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
    // Reset to the default view (Pending + Confirmed), not 'all' — 'all'
    // would surface cancelled runs which admins usually don't want to see.
    setSelectedClassStatus('ActiveOnly');
    setSelectedClassType('all');
    setSelectedCourseType('all');
    setSelectedLearnerFilter('withLearners');
    setSelectedTrainerAssignmentFilter('all');
    setStartDateFrom('');
    setEndDateUntil('');
    setCurrentPage(0);
  };

  const handleViewDetails = (classItem: any) => {
    setEditingCourseRun(classItem);
    setSelectedCourseRunId(classItem.courseRunId);
    setClassListCurrentPage(currentPage);
    setClassListReturnTo(AdminPage.OngoingClasses);
    setAdminPage(AdminPage.ClassDetail);
  };

  const handleEditClass = (classItem: OngoingClass) => {
    setClassListCurrentPage(currentPage);
    setClassListReturnTo(AdminPage.OngoingClasses);
    setAdminPage(AdminPage.EditClass);
  };

  const handleDelete = (classId: string, classTitle: string) => {
    if (window.confirm(`Are you sure you want to delete the class "${classTitle}"? This action cannot be undone.`)) {
      console.log('Delete class:', classId);
    }
  };

  const goToPage = (page: number) => {
    if (page >= 0 && page < totalPages) {
      setCurrentPage(page);
    }
  };

  const formatDate = (dateString: string) => {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    return date.toLocaleDateString('en-GB');
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Confirmed':
        return 'bg-green-100 text-green-800';
      case 'Pending':
      case 'In Progress':
        return 'bg-yellow-100 text-yellow-800';
      case 'Cancelled':
        return 'bg-danger-bg text-danger';
      default:
        return 'bg-surface-elevated text-gray-800 dark:text-gray-300';
    }
  };



  return (
    <div>
      <h2 className="text-3xl font-bold mb-6 dark:text-white">Ongoing Classes</h2>

      {/* Statistics Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <StatCard
          title="Ongoing Classes Found"
          value={statistics.ongoingClassesFound}
        />
        <StatCard
          title="Learners In Session"
          value={statistics.learnersInSession}
        />
        <StatCard
          title="Active Trainers"
          value={statistics.activeTrainers}
        />
      </div>

      <Card className="p-6 dark:bg-gray-800 dark:border-gray-700">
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

          {/* Advanced Filters */}
          {showAdvancedFilters && (
            <div className="bg-surface-elevated p-4 rounded-lg space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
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

                <div>
                  <label className="block text-sm font-medium text-on-surface-secondary mb-1">Trainer</label>
                  <select
                    value={selectedTrainer}
                    onChange={(e) => setSelectedTrainer(e.target.value)}
                    className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                  >
                    <option value="">All Trainers</option>
                    {trainers.map((trainer) => (
                      <option key={trainer.trainer_name} value={trainer.trainer_name}>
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

                <div>
                  <label className="block text-sm font-medium text-on-surface-secondary mb-1">Class Type</label>
                  <select
                    value={selectedClassType}
                    onChange={(e) => setSelectedClassType(e.target.value as 'all' | 'Physical' | 'Virtual' | 'Hybrid' | 'External')}
                    className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                  >
                    <option value="all">All</option>
                    <option value="Physical">Physical</option>
                    <option value="Virtual">Virtual</option>
                    <option value="Hybrid">Hybrid</option>
                    <option value="External">External</option>
                  </select>
                </div>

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

                <div>
                  <label className="block text-sm font-medium text-on-surface-secondary mb-1">Start Date (From)</label>
                  <input
                    type="text"
                    placeholder="DD/MM/YYYY"
                    value={startDateFrom}
                    onChange={handleStartDateChange}
                    className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-on-surface-secondary mb-1">End Date (Until)</label>
                  <input
                    type="text"
                    placeholder="DD/MM/YYYY"
                    value={endDateUntil}
                    onChange={handleEndDateChange}
                    className="w-full px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Classes Table */}
        {loading ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto mb-4"></div>
            <p className="text-muted text-lg">Loading ongoing classes...</p>
          </div>
        ) : ongoingClasses.length === 0 ? (
          <div className="text-center py-8">
            <Icon name={IconName.BookOpen} className="w-12 h-12 text-muted mx-auto mb-4" />
            <h3 className="text-lg font-medium text-on-surface mb-2">No ongoing classes found</h3>
            <p className="text-muted mb-6">
              {searchQuery || courseTitle || courseCode || courseRunId || selectedTrainer || (selectedClassStatus !== 'all' && selectedClassStatus !== 'ActiveOnly') || selectedClassType !== 'all' || selectedCourseType !== 'all' || selectedLearnerFilter !== 'withLearners' || selectedTrainerAssignmentFilter !== 'all' || startDateFrom || endDateUntil
                ? "No classes match your current search criteria."
                : "There are no ongoing classes in the system yet."}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="divide-y divide-default" style={{ tableLayout: 'fixed', width: '1850px' }}>
                <colgroup>
                  <col style={{ width: '90px' }} />
                  <col style={{ width: '420px' }} />
                  <col style={{ width: '160px' }} />
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '100px' }} />
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '80px' }} />
                  <col style={{ width: '200px' }} />
                  <col style={{ width: '200px' }} />
                  <col style={{ width: '70px' }} />
                </colgroup>
                <thead className="bg-surface-elevated">
                  <tr className="border-b dark:border-gray-700">
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Run ID</th>
                    <th className="px-4 py-3 text-center text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Title</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Ref Code</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Class Status</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Class Type</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Start Date</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">End Date</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Learners</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Trainer (TPG)</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Trainer (Local)</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider"></th>
                  </tr>
                </thead>
                <tbody className="bg-surface divide-y divide-default">
                  {ongoingClasses.map((classItem: any, index) => (
                    <React.Fragment key={classItem.courseRunId || index}>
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
                          value={classItem.classStatus === 'Cancelled' ? 'Cancelled' : 'auto'}
                          onChange={async (e) => {
                            // Two-option dropdown: "Pending/Confirmed" (auto-derived from local trainer)
                            // or "Cancelled" (manual sticky override).
                            const selection = e.target.value;
                            const hasLocalTrainer = !!(classItem.assignedTrainerLocal || '').trim();
                            const newStatus = selection === 'Cancelled'
                              ? 'Cancelled'
                              : (hasLocalTrainer ? 'Confirmed' : 'Pending');
                            try {
                              await fetch(getApiUrl('/api/admin/ongoing-classes'), {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ id: classItem.id, class_status: newStatus }),
                              });
                              setOngoingClasses(prev => prev.map(c => c.id === classItem.id ? { ...c, classStatus: newStatus } : c));
                            } catch { /* silent */ }
                          }}
                          className={`text-xs font-semibold rounded-full px-2 py-1 border-0 cursor-pointer focus:ring-2 focus:ring-blue-500 ${getStatusColor(classItem.classStatus)}`}
                        >
                          <option value="auto">{(classItem.assignedTrainerLocal || '').trim() ? 'Confirmed' : 'Pending'}</option>
                          <option value="Cancelled">Cancelled</option>
                        </select>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm">
                        <span className={`px-2 py-0.5 inline-flex text-xs leading-5 font-semibold rounded-full ${(classItem.classType || 'Physical') === 'Virtual' ? 'bg-info-bg text-info' : (classItem.classType || 'Physical') === 'Hybrid' ? 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300' : (classItem.classType || 'Physical') === 'External' ? 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300' : 'bg-surface-elevated text-on-surface-secondary'}`}>{classItem.classType || 'Physical'}</span>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.startDate)}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{formatDate(classItem.endDate)}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm text-center text-on-surface-secondary">{classItem.numOfTrainee}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">
                        {classItem.assignedTrainerTpg ? (
                          classItem.assignedTrainerTpg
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
                            <span className="cursor-pointer" title="Trainer not in TPG — click for steps to add" onClick={() => alert('How to add a trainer to TPG:\n\n1. Login to TPG via Singpass (need Dr. Ang to give you access)\n2. Click "Course Runs"\n3. Click "Trainers" in the header menu\n4. Click "Add Trainer"\n5. Fill in the details — for Expertise and Experience, search the course at tertiarycourses.com.sg (trainer section for reference). Education: if unknown, put First Degree.\n6. Click "Add Trainer"\n7. Try assigning to TPG again — it should work.')}>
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
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm text-on-surface-secondary">{classItem.assignedTrainerLocal || <span className="text-muted">—</span>}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm font-medium">
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleViewDetails(classItem)}
                        >
                          <Icon name={IconName.Eye} className="w-4 h-4 mr-1" />
                          View
                        </Button>
                      </td>
                    </tr>
                    {expandedSessionsId.has(classItem.id) && (
                    <tr className="bg-surface-elevated border-b dark:border-gray-700">
                      <td colSpan={11} className="px-6 py-3">
                        {(() => {
                          const rosterAt = sgtTimeOn(classItem.startDateText, ROSTER_OPEN_HOUR_SGT);
                          const downloadsAt = sgtTimeOn(classItem.endDateText, DOWNLOADS_OPEN_HOUR_SGT);
                          const showRoster = !!rosterAt && nowMs >= rosterAt.getTime();
                          const showDownloads = !!downloadsAt && nowMs >= downloadsAt.getTime();
                          const pending = [
                            rosterAt && !showRoster ? `Enrolled learners show from 1 PM on the first day (${sgtDay(rosterAt)}).` : '',
                            downloadsAt && !showDownloads ? `Signed Attendance Sheet, Signed ASR and ASR Folder Link open at 7 PM on the last day (${sgtDay(downloadsAt)}).` : '',
                          ].filter(Boolean);
                          return (
                            <>
                              {pending.length > 0 && <p className="mb-2 text-xs text-muted">{pending.join(' ')}</p>}
                              {(showRoster || showDownloads) && (
                                <div className="mb-4">
                                  <ClassRecordsPanel courseRunUuid={classItem.id} compact showRoster={showRoster} showDownloads={showDownloads} />
                                </div>
                              )}
                            </>
                          );
                        })()}
                        {loadingSessions.has(classItem.id) ? (
                          <div className="text-sm text-muted">Loading sessions…</div>
                        ) : (
                          <ClassSessionsCard sessions={sessionsCache[classItem.id]?.sessions || []} calendarChecked={sessionsCache[classItem.id]?.calendarChecked} ssgError={sessionsCache[classItem.id]?.ssgError} />
                        )}
                      </td>
                    </tr>
                    )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex justify-between items-center mt-6">
                <p className="text-sm text-muted">
                  Showing {currentPage * ITEMS_PER_PAGE + 1} to {Math.min((currentPage + 1) * ITEMS_PER_PAGE, total)} of {total} classes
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
          </>
        )}
      </Card>
    </div>
  );
};

export default OngoingClasses;
