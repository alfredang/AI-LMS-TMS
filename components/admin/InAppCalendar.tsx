/**
 * InAppCalendar — Google-Calendar-like view of TMS class data (FullCalendar).
 *
 * All-classes view: one block per (course run, day with >=1 session), coloured by
 * status, labelled "<course> · Day k/n", earliest→latest time. Source: classes-by-date.
 *
 * Click an event → a popup modal with the **event details** (course run, trainer(s),
 * learners) PLUS that run's **sessions grouped by day** (like the "+ N more" popover).
 * Reschedule by DRAG: drag a run-day block (whole day) on the grid, or drag a session
 * out of the modal onto a day. While dragging, the modal + "+more" popover hide so the
 * target day is visible, and a coloured hint shows "release outside to cancel"; dropping
 * outside a cell cancels and re-shows the modal. Click a session = cancel it (guarded).
 *
 * All writes route through useSessionReschedule (SSG + opt-in calendar sync).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin, { Draggable } from '@fullcalendar/interaction';
import { HelpTip } from '@components/ui/HelpTip';
import type { EventClickArg, EventInput, DatesSetArg, SpecificViewContentArg } from '@fullcalendar/core';
import { AdminCalendarSchedule, SCHEDULE_DAYS, scheduleDates } from './AdminCalendarSchedule';
import { getApiUrl } from '@/lib/urlHelpers';
import { useLms } from '@contexts/LmsContext';
import { trainerClashes } from '@/lib/trainers/trainerClashOverlap';
import { AdminPage } from '@app-types/index';
import { useSessionReschedule } from '@/hooks/useSessionReschedule';
import SessionRescheduleModal from './SessionRescheduleModal';
import MoveClassModal from './MoveClassModal';
import StorefrontClassDialog, { storefrontDayRows, type StorefrontClassRow } from './StorefrontClassDialog';
import { useScheduleChangeConfirm } from '@/hooks/useScheduleChangeConfirm';
import { convertSsgDateToHtml, getModeLabel } from '@/lib/ssg/sessionEditHelpers';
import { ADMIN_CALENDAR_STATUSES, adminCalendarStatus } from '@/lib/calendar/myCalendarRule';
import { adminRangeKey, getAdminRange, setAdminRange } from '@/lib/calendar/adminRangeCache';
import {
  CALENDAR_DEFAULTS, CalendarCard, CalendarTheme, CalendarToolbar, renderClassEventContent, withPublicHolidays, type CalendarViewKey,
  classClashNote, classDayLabel, classEventClassNames, classEventSubtitle, classEventTitle, classStatusClass, to24h, uniqueTrainerNames, viewKeyOf,
  type SessionAttendance, SessionAttendancePanel,
} from '@components/calendar/ClassCalendarKit';
import { type TaggedTrainer } from '@/lib/trainers/taggedTrainers';
import CalendarAttendeesPanel from './CalendarAttendeesPanel';
import ProcessingOverlay from '../ui/ProcessingOverlay';

interface ClassDayEvent {
  courseRunUuid: string; courseRunId: string; courseCode: string; courseTitle: string;
  classType?: string;
  classStatus: string; sessionDate: string; startTime: string; endTime: string;
  dayNumber: number; allSessionDates: string[]; numLearners: number; calendarLearners?: number;
  hasLearners?: boolean; // shown: a learner, and once ended Cancelled or attendance taken (adminCalendarClassShownSql)
  classEnded?: boolean; // the class has ended (SGT): Confirmed or Cancelled only, never Pending
  storedStatus?: string; // course_run.class_status (classStatus is the Admin Calendar status)
  tpgTrainerName?: string; localTrainerName?: string; localTrainers?: Array<{ name: string; email: string }>;
  taggedTrainers?: TaggedTrainer[]; // merged LMS + accepted + TPG trainers with tags
  noSessions?: boolean; // run has no scheduled sessions (all-day block on its start date)
  endDate?: string;
  provisionalBookingCount?: number;
  provisionalBookingContacts?: { name: string; email: string }[];
  tentativeBookings?: import('@/lib/class/tentativeClassBooking').TentativeClassBooking[];
  cancelledBookingRun?: { uuid: string; id: string };
  storefront?: StorefrontClassRow; // a non-WSQ (C-code) class of the storefront (lib/storefrontClass/storefrontClassRule.ts)
}
interface MissingCalendarRun { courseRunUuid: string; dates: string[] }
const SYNC_MISSING_LABEL = 'Sync Missing to G Calendar';
const BULK_CHUNK_SIZE = 20;
interface DrillSession {
  ssgSessionId?: string; id?: string; sessionNumber?: string | number;
  startDate: string | null; endDate?: string | null; startTime?: string | null; endTime?: string | null;
  modeOfTraining?: string | number | null; venue?: any;
  calendarMatched?: boolean; calendarLink?: string | null;
}
interface Learner {
  learnerName: string; learnerEmail: string; learnerTel?: string | null; company?: string | null;
  sponsorship?: string; enrolmentId?: string | null; enrolmentStatus?: string | null;
}
/** Venue, Google Meet link and mode of training of the open class (from class-details). */
interface ClassFacts { classType: string; mode: string | null; venue: string | null; meetLink: string | null; }
const factsFrom = (d: any): ClassFacts | undefined => {
  const o = d?.operationalSummary;
  if (!o) return undefined;
  return { classType: o.classType || 'Physical', mode: o.mode || null, venue: o.venue || null, meetLink: o.virtualMeetingLink || null };
};
interface EventModalState {
  run: { courseRunUuid: string; courseRunId: string; courseCode: string; courseTitle: string; classStatus: string; storedStatus?: string; startDate?: string; endDate?: string; classEnded?: boolean };
  loading: boolean;
  taggedTrainers: TaggedTrainer[]; learners: Learner[];
  sessions: DrillSession[];
  cancelledBooking?: boolean;
  storefrontBooking?: { count: number; contacts: NonNullable<ClassDayEvent['provisionalBookingContacts']> };
  tentativeBookings?: ClassDayEvent['tentativeBookings'];
  facts?: ClassFacts;
  trainerInfo?: Record<string, TrainerInfo>;
  tpgSyncStatus?: string | null;
  /** Attendance per started session, keyed `<YYYY-MM-DD>|<HH:mm start>` (/api/calendar/class-info). */
  attendance?: Record<string, SessionAttendance>;
}

const ssgReferenceSessions = (raw: unknown): DrillSession[] => {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((session, index) => {
    if (!session || session.deleted === true || session.deleted === 'true') return [];
    const startDate = convertSsgDateToHtml(session.startDate);
    if (!startDate) return [];
    return [{
      ssgSessionId: String(session.id ?? session.sessionId ?? ''),
      sessionNumber: index + 1,
      startDate, startTime: to24h(session.startTime), endTime: to24h(session.endTime),
      modeOfTraining: typeof session.modeOfTraining === 'object' ? session.modeOfTraining?.code : session.modeOfTraining,
    }];
  }).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.startTime.localeCompare(b.startTime));
};
/** class-info sessions → attendance keyed by date and start time. */
const attendanceByKey = (info: any): Record<string, SessionAttendance> => {
  const out: Record<string, SessionAttendance> = {};
  for (const x of (info?.sessions || [])) if (x?.attendance) out[`${x.date}|${to24h(x.startTime)}`] = x.attendance;
  return out;
};
type PopupType = 'confirm' | 'success' | 'error';
interface PopupState { open: boolean; type: PopupType; title: string; message: string; confirmText: string; cancelText: string; onConfirm?: () => void; onCancel?: () => void; }

// Non-WSQ courses (no TGS- prefix) never go through TPGateway/SSG, so their chip carries
// a yellow left edge (.tms-ev-nonwsq) on top of the status colour, so staff can spot them.
const isNonWsq = (courseCode: string) => !/^TGS-/i.test((courseCode || '').trim());
const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDay = (iso: string) => {
  const x = new Date(String(iso).slice(0, 10) + 'T00:00:00');
  return isNaN(x.getTime()) ? iso : x.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
};
const STATUS_TABS: string[] = [...ADMIN_CALENDAR_STATUSES];
// course_run start/end dates arrive as UTC timestamps of SGT midnight; show the SGT date.
const sgtDate = (v: string): string => {
  const d = new Date(v);
  return isNaN(d.getTime()) ? v : d.toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric' });
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A class's ASSIGNED trainer: assigned on the TMS (course_run_trainer), else the trainer on
// SSG TPGateway. A trainer who only accepted an invitation is not assigned yet.
const assignedTrainersOf = (ts: TaggedTrainer[] | undefined): TaggedTrainer[] => {
  const list = ts || [];
  const tms = list.filter((t) => t.tags.includes('lms'));
  return tms.length ? tms : list.filter((t) => t.tags.includes('tpg'));
};
// Where each trainer comes from, in words (popup).
// Per-trainer facts from /api/admin/class-details (keyed by lower-case email).
interface TrainerInfo { tel: string | null; invitationStatus: string | null; calendarStatus: string | null; cohostStatus: string | null; cohostMessage: string | null; }
// The trainer's place on the class, in words.
const trainerStatusOf = (t: TaggedTrainer): string =>
  t.tags.includes('lms') ? 'Assigned' : t.tags.includes('tpg') ? 'TPGateway only' : 'Accepted, not assigned';
// What each co-host state means (class_trainer_setup.cohost_status, lib/trainers/classTrainerSetupRule.ts).
const COHOST_WORDS: Record<string, string> = {
  cohost: 'Co-host of the class Google Meet',
  added: 'Co-host of the class Google Meet',
  would_add: 'Not a co-host yet',
  removed: 'Not a co-host yet: taken off when they left the class, added again at the next hourly set-up',
  no_meet: 'The class has no Google Meet yet',
  scope_missing: 'Not a co-host: the app lacks the Google Meet permission (Google Admin, Domain-wide delegation)',
  api_unavailable: 'Not a co-host: the Google Meet API is not available',
  not_owner: "Not a co-host: the app's Google account does not own the Meet",
  not_found: 'Not a co-host: Google Meet does not know the room',
  error: 'Not a co-host: Google Meet returned an error',
};

/** The address keeps its parameters while the user moves around, so the linked class opens once per page load. */
let storefrontLinkOpened = false;
const INITIAL_VIEW = 'schedule';

const InAppCalendar: React.FC = () => {
  const calRef = useRef<FullCalendar>(null);
  const { currentUser, setEditingCourseRun, setSelectedCourseRunId, setClassListReturnTo, setAdminPage } = useLms();
  const currentUserEmail = currentUser?.email || '';
  // Go to Class: open the class in Admin → Class Detail, as the class lists do
  // (user request, 2026-12-14); its Back button returns to the Admin Calendar.
  const [goingToClass, setGoingToClass] = useState(false);
  const [goToClassError, setGoToClassError] = useState('');

  const [rawEvents, setRawEvents] = useState<ClassDayEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const currentRange = useRef(range);

  // Google-Calendar match map for the visible range: "<runUuid>|<YYYY-MM-DD>" → matched.
  // null = not checked (calendar off/unreachable) → no highlights (fail soft).
  const [gcalMatches, setGcalMatches] = useState<Record<string, boolean> | null>(null);
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const eventsReqSeq = useRef(0); // the latest classes-by-date request: an older answer is dropped
  const shownRangeKey = useRef(''); // the range rawEvents belongs to

  // Click-the-title month/year quick-jump.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [calTitle, setCalTitle] = useState('');
  const [calView, setCalView] = useState<CalendarViewKey>(INITIAL_VIEW);
  const scheduleLayout = calView === 'schedule' || calView === 'table' ? calView : null;
  const scheduleActive = scheduleLayout !== null;
  const scheduleStart = scheduleActive ? range?.start : null;
  const toolbarRef = useRef<HTMLDivElement>(null);

  // The toolbar wraps as the sidebar or viewport changes. Keep sticky dates just below it.
  useEffect(() => {
    const bar = toolbarRef.current;
    const card = bar?.parentElement;
    if (!scheduleActive || !bar || !card) return;
    const observer = new ResizeObserver(() => {
      card.style.setProperty('--schedule-toolbar-height', `${bar.offsetHeight}px`);
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, [scheduleActive]);

  // Return to the first date when paging through a scrolled schedule.
  useEffect(() => {
    const card = toolbarRef.current?.parentElement;
    if (card && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start' });
  }, [scheduleStart, scheduleLayout]);

  const [viewYM, setViewYM] = useState<{ y: number; m: number }>(() => { const n = new Date(); return { y: n.getFullYear(), m: n.getMonth() }; });
  const jumpTo = (y: number, m: number) => { calRef.current?.getApi().gotoDate(new Date(y, m, 1)); setPickerOpen(false); };
  const pickerYears = useMemo(() => {
    const nowY = new Date().getFullYear();
    const s = new Set<number>(); for (let y = nowY - 5; y <= nowY + 5; y++) s.add(y); s.add(viewYM.y);
    return Array.from(s).sort((a, b) => a - b);
  }, [viewYM.y]);

  // Unified filters — every facet NARROWS; an empty facet imposes NO constraint. The default
  // (Admin Calendar rule, 2026-12-14, lib/calendar/myCalendarRule.ts) shows every scheduled
  // class, Confirmed, Pending and Cancelled, with or without a trainer or learners.
  // "Show all" also adds runs with no sessions and any other status.
  const [enabledStatuses, setEnabledStatuses] = useState<Set<string>>(new Set(STATUS_TABS));
  const [trainerAssign, setTrainerAssign] = useState<'all' | 'assigned' | 'none'>('all');
  const [trainerFilter, setTrainerFilter] = useState('');
  const [search, setSearch] = useState('');
  const [trainers, setTrainers] = useState<{ trainer_name: string }[]>([]);

  const [eventModal, setEventModal] = useState<EventModalState | null>(null);
  const eventModalRef = useRef<EventModalState | null>(null);
  useEffect(() => { eventModalRef.current = eventModal; }, [eventModal]);

  const [dragging, setDragging] = useState(false);
  // Page-level "parent" defaults — each reschedule/cancel step inherits these but
  // can override them in its confirmation. Sync defaults ON so the TMS Calendar
  // stays the control point without admins remembering to tick it. The page-level
  // "Notify attendees" default was removed (user request, 2026-12-16): no email is
  // prepared unless the admin asks for one inside a confirmation.
  // Every change made here is written to the class's Google Calendar event (user rule, 2026-12-21:
  // the TMS Admin Calendar controls Google Calendar, one way; there is no switch to leave Google out).
  const syncCalendar = true;
  const notifyAttendees = false;
  // This admin's signed calendar feed (lib/calendar/calendarFeedRule.ts), behind the
  // add-to-calendar buttons; null = not available (no server secret) → buttons hidden.
  const [feedUrl, setFeedUrl] = useState<string | null>(null);
  const [feedCopied, setFeedCopied] = useState(false);
  // A storefront (non-WSQ) class has its own dialog; `moveDay` is the day being moved after a drag.
  const [storefrontOpen, setStorefrontOpen] = useState<{ row: StorefrontClassRow; moveDay?: { from: string; to: string } } | null>(null);
  const [storefrontMissing, setStorefrontMissing] = useState(false);
  // Opened from the storefront's class page (?date=YYYY-MM-DD&storefrontClass=C######): that class's dialog, once.
  const [linkedDate] = useState(() => (typeof window === 'undefined' ? '' : /^\d{4}-\d{2}-\d{2}$/.exec(new URLSearchParams(window.location.search).get('date') || '')?.[0] || ''));
  useEffect(() => {
    const classId = storefrontLinkOpened ? '' : new URLSearchParams(window.location.search).get('storefrontClass');
    const row = classId ? rawEvents.find((e) => e.storefront?.classId === classId)?.storefront : null;
    if (row) { storefrontLinkOpened = true; setStorefrontOpen({ row }); }
  }, [rawEvents]);
  const [moveTarget, setMoveTarget] = useState<{ id: string; courseRunId: string; courseTitle: string; courseCode: string } | null>(null);
  // A translucent "where it's trying to go" preview shown while a reschedule is pending
  // (through the confirmation modals). The original event stays put until applied.
  const [pendingGhost, setPendingGhost] = useState<{ date: string; title: string; status: string } | null>(null);

  const [popup, setPopup] = useState<PopupState>({ open: false, type: 'success', title: '', message: '', confirmText: 'OK', cancelText: '' });
  const closePopup = () => setPopup((p) => ({ ...p, open: false }));
  const showConfirmPopup = (message: string, onConfirm: () => void, title = 'Confirm', confirmText = 'Confirm', cancelText = 'Cancel', onCancel?: () => void) =>
    setPopup({ open: true, type: 'confirm', title, message, confirmText, cancelText, onConfirm, onCancel });
  const showSuccessPopup = (message: string) => { setPendingGhost(null); setPopup({ open: true, type: 'success', title: 'Success', message, confirmText: 'OK', cancelText: '' }); };
  const showErrorPopup = (message: string) => { setPendingGhost(null); setPopup({ open: true, type: 'error', title: 'Error', message, confirmText: 'OK', cancelText: '' }); };

  // Standardized per-step confirm (Sync + Notify toggles + composer), shared with the Reschedule & Cancel page.
  const { confirm: showStepConfirm, node: stepConfirmNode } = useScheduleChangeConfirm();
  const { reschedulePrompt, rescheduleSession, rescheduleDay, cancelSession, cancelDay } = useSessionReschedule({ showConfirmPopup, showSuccessPopup, showErrorPopup, setBusy, showStepConfirm });

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(getApiUrl('/api/admin/trainers'));
        const d = await res.json();
        if (d?.success) setTrainers(d.data?.trainers || []);
      } catch { /* non-fatal */ }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(getApiUrl('/api/calendar/feed-link'));
        const d = await res.json();
        if (d?.success && d.path) setFeedUrl(new URL(d.path, window.location.origin).toString());
      } catch { /* non-fatal: the buttons stay hidden */ }
    })();
  }, []);

  const copyFeedUrl = useCallback(async () => {
    if (!feedUrl) return;
    try {
      await navigator.clipboard.writeText(feedUrl);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = feedUrl; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
    }
    setFeedCopied(true);
    setTimeout(() => setFeedCopied(false), 1800);
  }, [feedUrl]);

  const fetchRange = useCallback(async (startIso: string, endIso: string) => {
    // Always asks the server (staff change classes here). While it answers, a range seen
    // before shows its last copy (lib/calendar/adminRangeCache) instead of an empty grid; a
    // slower answer for a range the user has already left is dropped (req).
    const req = ++eventsReqSeq.current;
    setGcalMatches(null);
    const key = adminRangeKey(startIso, endIso);
    const lastCopy = getAdminRange<ClassDayEvent>(key);
    if (lastCopy && shownRangeKey.current !== key) setRawEvents(lastCopy);
    shownRangeKey.current = key;
    setLoading(true);
    let hasFreshRows = false;
    try {
      const params = new URLSearchParams({ monthStart: startIso, monthEnd: endIso, includeProvisional: '1' });
      // The storefront's non-WSQ classes are their own list: when it cannot be read, the funded classes still show.
      const [res, storefront] = await Promise.all([
        fetch(getApiUrl(`/api/admin/classes-by-date?${params}`)),
        fetch(getApiUrl(`/api/admin/storefront-classes?start=${startIso}&end=${endIso}`)).then((r) => r.json()).catch(() => null),
      ]);
      const data = await res.json();
      if (req === eventsReqSeq.current) setStorefrontMissing(!storefront?.success);
      const fresh: ClassDayEvent[] | null = data?.success
        ? [...(data.data?.events || []), ...storefrontDayRows(storefront?.classes || [], startIso, endIso)] : null;
      hasFreshRows = fresh !== null;
      if (fresh) setAdminRange(key, fresh);
      if (req === eventsReqSeq.current) setRawEvents(fresh || lastCopy || []);
    } catch {
      if (req === eventsReqSeq.current) setRawEvents(lastCopy || []);
    } finally {
      if (req === eventsReqSeq.current) setLoading(false);
    }
    // Google-Calendar match for the same range — fire-and-forget so the grid never
    // waits on Google; a stale response (fast month-hopping) is dropped via seq.
    if (!hasFreshRows || req !== eventsReqSeq.current) return;
    fetch(getApiUrl(`/api/admin/calendar-match?start=${startIso}&end=${endIso}`))
      .then((r) => r.json())
      .then((d) => { if (req === eventsReqSeq.current) setGcalMatches(d?.success && d?.calendarChecked ? (d.matches || {}) : null); })
      .catch(() => { if (req === eventsReqSeq.current) setGcalMatches(null); });
  }, []);

  const handleDatesSet = useCallback((arg: DatesSetArg) => {
    const start = arg.startStr.slice(0, 10);
    const end = arg.endStr.slice(0, 10);
    const nextRange = { start, end };
    currentRange.current = nextRange;
    setRange(nextRange);
    const cur = arg.view.currentStart;
    setViewYM({ y: cur.getFullYear(), m: cur.getMonth() });
    setCalTitle(arg.view.title);
    setPickerOpen(false);
    setCalView(viewKeyOf(arg.view.type));
    void fetchRange(start, end);
  }, [fetchRange]);

  // A WSQ/IBF run-day the calendar sweep checked and found NO Google event for.
  // The Admin Calendar drives and Google Calendar follows, so these are days Google has not caught up on.
  // FullCalendar's month grid always draws 6 full weeks (fixedWeekCount), so a
  // "July" view actually renders a handful of trailing June days and a week+ of
  // August padding. Without this, those padding-month rows silently dominated
  // the "not on GCal" badge — e.g. viewing July showed hundreds flagged, nearly
  // all of them really June/August, with barely any of it actually July. Scope
  // both the badge and the per-event red-dashed flag to the month actually being
  // viewed; the same padding dates still get flagged correctly once you navigate
  // to June or August, where they're the "current" month.
  const isInViewedMonth = useCallback((dateIso: string): boolean => {
    const d = new Date(dateIso + 'T00:00:00');
    return d.getFullYear() === viewYM.y && d.getMonth() === viewYM.m;
  }, [viewYM]);

  // Upcoming bookings can appear before learners join; Cancelled = red,
  // a class with a learner and assigned trainer = green Confirmed, otherwise
  // orange Pending; a past class (shown only when Cancelled or attendance was taken) is
  // Confirmed or Cancelled, never Pending. classStatus becomes that status; the stored one
  // stays in storedStatus.
  const calendarRows = useMemo<ClassDayEvent[]>(() => rawEvents.flatMap((r) => {
    const tentative = Boolean(r.tentativeBookings?.length) && !r.hasLearners && !r.classEnded;
    const status = adminCalendarStatus({
      classStatus: r.classStatus,
      hasLearners: tentative || Boolean(r.provisionalBookingCount) || (r.hasLearners ?? (r.numLearners || 0) > 0),
      hasTrainer: !tentative && !r.provisionalBookingCount && assignedTrainersOf(r.taggedTrainers).length > 0,
      ended: r.classEnded === true,
    });
    return status ? [{ ...r, storedStatus: r.classStatus, classStatus: status, statusOrder: ADMIN_CALENDAR_STATUSES.indexOf(status) }] : [];
  }), [rawEvents]);

  const isGcalUnmatched = useCallback((r: ClassDayEvent): boolean => (
    !!gcalMatches && !!range && !r.noSessions && !isNonWsq(r.courseCode) && r.classStatus !== 'Cancelled' &&
    r.sessionDate >= range.start && r.sessionDate < range.end &&
    (calView !== 'month' || isInViewedMonth(r.sessionDate)) &&
    gcalMatches[`${r.courseRunUuid}|${r.sessionDate}`] === false
  ), [gcalMatches, range, calView, isInViewedMonth]);

  // A trainer teaches one class at a time (user rule, 2026-12-14): class days whose
  // assigned trainer has another class at overlapping times that day are marked
  // (red dashed chip, "Clash" line). Cancelled classes never count.
  const clashes = useMemo(() => trainerClashes(calendarRows
    .filter((r) => !r.noSessions && r.classStatus !== 'Cancelled' && r.hasLearners !== false)
    .map((r) => ({
      key: `${r.courseRunUuid}|${r.sessionDate}`,
      runId: r.courseRunId,
      date: r.sessionDate,
      startTime: to24h(r.startTime) || '',
      endTime: to24h(r.endTime) || '',
      trainers: assignedTrainersOf(r.taggedTrainers).map((x) => (x.email || x.name || '').trim().toLowerCase()).filter(Boolean),
    }))), [calendarRows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Each facet NARROWS; an empty facet imposes no constraint. A run shows iff it passes all.
    return calendarRows
      .filter((r) => !onlyUnmatched || isGcalUnmatched(r))
      .filter((r) => enabledStatuses.size === 0 || enabledStatuses.has(r.classStatus))
      .filter((r) => {
        if (trainerAssign === 'all') return true;
        const has = assignedTrainersOf(r.taggedTrainers).length > 0;
        return trainerAssign === 'assigned' ? has : !has;
      })
      .filter((r) => !trainerFilter || (r.taggedTrainers || []).some((t) => t.name === trainerFilter))
      .filter((r) => !q || r.courseTitle.toLowerCase().includes(q) || (r.courseRunId || r.cancelledBookingRun?.id || '').toLowerCase().includes(q));
  }, [calendarRows, enabledStatuses, trainerAssign, trainerFilter, search, onlyUnmatched, isGcalUnmatched]);

  const missingRows = useMemo(() => visibleRows.filter(isGcalUnmatched), [visibleRows, isGcalUnmatched]);
  const unmatchedCount = missingRows.length;

  const allEvents = useMemo<EventInput[]>(() => {
    const evs = visibleRows.map((r) => {
        const clashWith = clashes.get(`${r.courseRunUuid}|${r.sessionDate}`);
        const clashNote = classClashNote(clashWith);
        const te = to24h(r.endTime);
        const t = r.tentativeBookings?.length && !te ? '' : to24h(r.startTime);
        const teachingTime = t && te ? `${t}–${te}` : t;
        const trainerNames = uniqueTrainerNames(assignedTrainersOf(r.taggedTrainers).map((x) => x.name));
        const bookingLabel = r.tentativeBookings?.length && !r.hasLearners
          ? 'Tentative corporate booking'
          : r.provisionalBookingCount
          ? `${r.provisionalBookingCount} storefront ${r.provisionalBookingCount === 1 ? 'booking' : 'bookings'}` : '';
        const subtitle = bookingLabel ? [teachingTime, bookingLabel]
          : classEventSubtitle(trainerNames, r.calendarLearners ?? r.numLearners, r.classType || 'Physical');
        const extendedProps = { kind: 'runDay', ...r, subtitle, trainerNames, bookingLabel };
        if (r.noSessions) {
          const isCancelledBooking = Boolean(r.cancelledBookingRun);
          const end = !isCancelledBooking && r.endDate ? new Date(Date.parse(r.endDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) : undefined;
          const suffix = isCancelledBooking ? ' (cancelled run)' : r.provisionalBookingCount ? ' (provisional booking)' : ' (no sessions)';
          return {
            id: `${r.courseRunUuid}|nosession`,
            title: classEventTitle(r.courseRunId, r.courseTitle, suffix),
            start: r.sessionDate, end, allDay: true,
            editable: false, startEditable: false, durationEditable: false,
            classNames: classEventClassNames(r.classStatus, isCancelledBooking ? '' : 'fc-nosession'),
            extendedProps,
          } as EventInput;
        }
        const unmatched = isGcalUnmatched(r);
        return {
          id: `${r.courseRunUuid}|${r.sessionDate}`,
          title: `${unmatched ? '⚠ ' : ''}${classEventTitle(r.courseRunId, r.courseTitle)}`,
          start: t ? `${r.sessionDate}T${t}` : r.sessionDate,
          end: t && te ? `${r.sessionDate}T${te}` : undefined,
          allDay: !t,
          ...(r.provisionalBookingCount ? { editable: false } : {}),
          classNames: classEventClassNames(r.classStatus, unmatched ? 'fc-gcal-unmatched' : '', isNonWsq(r.courseCode) ? 'tms-ev-nonwsq' : '', clashWith ? 'tms-ev-clash' : ''),
          extendedProps: { ...extendedProps, clashNote, dayLabel: classDayLabel(r.dayNumber, r.allSessionDates?.length) },
        } as EventInput;
      });
    // Pending-move preview: translucent dashed block at the target while the
    // confirmation is open. The real event stays in its original cell until applied.
    if (pendingGhost) {
      evs.push({
        id: '__pending_ghost__',
        title: `${pendingGhost.title} (pending…)`,
        start: pendingGhost.date,
        allDay: true,
        editable: false,
        startEditable: false,
        durationEditable: false,
        classNames: classEventClassNames(pendingGhost.status, 'fc-ghost-pending'),
        extendedProps: { kind: 'ghost' },
      } as EventInput);
    }
    return evs;
  }, [visibleRows, pendingGhost, isGcalUnmatched, clashes]);
  const calendarEvents = useMemo(() => withPublicHolidays(allEvents), [allEvents]);

  // Confirmed / total classes of each day, shown at the bottom right of the day box (user
  // request, 2026-12-14). Counted from the classes on screen, so the filters apply.
  const dayCounts = useMemo(() => {
    const m = new Map<string, { confirmed: number; total: number }>();
    for (const e of allEvents) {
      const x = e.extendedProps as { kind?: string; sessionDate?: string; classStatus?: string } | undefined;
      if (x?.kind !== 'runDay' || !x.sessionDate) continue;
      const c = m.get(x.sessionDate) || { confirmed: 0, total: 0 };
      c.total += 1;
      if (x.classStatus === 'Confirmed') c.confirmed += 1;
      m.set(x.sessionDate, c);
    }
    return m;
  }, [allEvents]);
  const renderDayCell = useCallback((arg: { date: Date; dayNumberText: string; view: { type: string } }) => {
    const d = arg.date;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const c = arg.view.type === 'dayGridMonth' ? dayCounts.get(key) : undefined;
    return (
      <>
        {arg.dayNumberText}
        {c ? (
          <span className="tms-day-count" title={`${c.confirmed} Confirmed of ${c.total} class${c.total === 1 ? '' : 'es'} on screen`}>
            {c.confirmed}/{c.total}
          </span>
        ) : null}
      </>
    );
  }, [dayCounts]);

  // ── Open the event details + sessions modal ─────────────────────────────────
  const openEventModal = useCallback(async (ev: ClassDayEvent) => {
    if (ev.storefront) {
      setStorefrontOpen({ row: ev.storefront });
      return;
    }
    const cancelledBookingRun = ev.cancelledBookingRun;
    const courseRunId = cancelledBookingRun?.id ?? ev.courseRunId;
    const courseRunUuid = cancelledBookingRun?.uuid ?? ev.courseRunUuid;
    if (ev.provisionalBookingCount && !courseRunId) {
      const bookedDates = [ev.sessionDate, ev.endDate && ev.endDate !== ev.sessionDate ? ev.endDate : null]
        .filter((date): date is string => Boolean(date)).map(sgtDate).join(' – ');
      setPopup({ open: true, type: 'success', title: ev.courseTitle,
        message: [
          `${ev.provisionalBookingCount} storefront ${ev.provisionalBookingCount === 1 ? 'booking' : 'bookings'}`,
          `Course code ${ev.courseCode}`,
          `Booking dates ${bookedDates}`,
          'Teaching times are unavailable for this booking.',
          ...(ev.provisionalBookingContacts || []).map(contact => `${contact.name} · ${contact.email}`),
        ].join('\n'),
        confirmText: 'Close', cancelText: '' });
      return;
    }
    setEventModal({
      run: { courseRunUuid, courseRunId, courseCode: ev.courseCode, courseTitle: ev.courseTitle, classStatus: ev.classStatus, storedStatus: ev.storedStatus, classEnded: ev.classEnded },
      loading: true, taggedTrainers: ev.taggedTrainers || [], learners: [], sessions: [],
      cancelledBooking: Boolean(cancelledBookingRun),
      tentativeBookings: ev.tentativeBookings,
      storefrontBooking: ev.provisionalBookingCount
        ? { count: ev.provisionalBookingCount, contacts: ev.provisionalBookingContacts ?? [] }
        : undefined,
    });
    try {
      const sessionUrl = cancelledBookingRun
        ? `/api/ssg/courses/runs/${encodeURIComponent(courseRunId)}/sessions?courseCode=${encodeURIComponent(ev.courseCode)}`
        : `/api/admin/class-sessions?courseRunId=${encodeURIComponent(courseRunId)}`;
      const [detRes, sesRes, infoRes] = await Promise.all([
        fetch(getApiUrl(`/api/admin/class-details?courseRunId=${encodeURIComponent(courseRunId)}`)).then((r) => r.json()).catch(() => null),
        fetch(getApiUrl(sessionUrl)).then((r) => r.json()).catch(() => null),
        // Session attendance (SSG e-attendance, Manual Attendance, trainer check-in; user rule 2026-12-14).
        cancelledBookingRun ? null : fetch(getApiUrl(`/api/calendar/class-info?courseRunUuid=${encodeURIComponent(courseRunUuid)}`)).then((r) => r.json()).catch(() => null),
      ]);
      const d = detRes?.data;
      setEventModal((prev) => prev?.run.courseRunId === courseRunId ? {
        ...prev,
        loading: false,
        taggedTrainers: d?.taggedTrainers || ev.taggedTrainers || [],
        learners: d?.enrolledLearners || [],
        trainerInfo: d?.trainerInfo || {},
        tpgSyncStatus: d?.tpgSyncStatus ?? null,
        facts: factsFrom(d),
        run: { ...prev.run, startDate: d?.operationalSummary?.startDate, endDate: d?.operationalSummary?.endDate },
        sessions: cancelledBookingRun ? ssgReferenceSessions(sesRes?.data?.result?.sessions) : sesRes?.sessions || [],
        attendance: attendanceByKey(infoRes?.data),
      } : prev);
    } catch {
      setEventModal((prev) => prev?.run.courseRunId === courseRunId ? { ...prev, loading: false } : prev);
    }
    if (cancelledBookingRun) return;
    // Freshness: refresh THIS run's TPG assignment live (per-run, on-demand) and update the tags.
    try {
      const pr = await fetch(getApiUrl('/api/admin/pull-run-trainer'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseRunId: ev.courseRunId }),
      });
      const pd = await pr.json();
      if (pd?.success) {
        setEventModal((prev) => (prev && prev.run.courseRunId === ev.courseRunId) ? { ...prev, taggedTrainers: pd.taggedTrainers || prev.taggedTrainers } : prev);
      }
    } catch { /* keep cached tags */ }
    // If this was a "no sessions" run, viewing just synced its SSG sessions into local —
    // refresh the grid so it now renders as a normal scheduled block.
    const shown = currentRange.current;
    if (ev.noSessions && shown) void fetchRange(shown.start, shown.end);
  }, [fetchRange]);

  const calendarViews = useMemo(() => {
    const sevenDays = (layout: 'schedule' | 'table') => ({
      duration: { days: SCHEDULE_DAYS },
      dateAlignment: 'day',
      dateIncrement: { days: SCHEDULE_DAYS },
      content: (view: SpecificViewContentArg) => (
        <AdminCalendarSchedule layout={layout} view={view} onOpen={props => void openEventModal(props as ClassDayEvent)} />
      ),
    });
    return { schedule: sevenDays('schedule'), table: sevenDays('table') };
  }, [openEventModal]);

  const refetchModalSessions = useCallback(async () => {
    const m = eventModalRef.current;
    if (!m) return;
    try {
      const r = await fetch(getApiUrl(`/api/admin/class-sessions?courseRunId=${encodeURIComponent(m.run.courseRunId)}`));
      const data = await r.json();
      setEventModal((prev) => prev && { ...prev, sessions: data?.sessions || [] });
    } catch { /* keep */ }
  }, []);

  // Create any missing Google Calendar events for this run's sessions (+ sync attendees), like the rescheduler.
  const [creatingEvents, setCreatingEvents] = useState(false);
  const createMissingEvents = useCallback(async () => {
    const m = eventModalRef.current;
    if (!m) return;
    setCreatingEvents(true);
    try {
      const r = await fetch(getApiUrl('/api/admin/reconcile-run-calendar'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseRunId: m.run.courseRunId }),
      });
      const j = await r.json();
      if (j?.success && j?.status === 'ok') showSuccessPopup(`Google Calendar updated — ${j.created ?? 0} event(s) created, ${j.attendeesAdded ?? 0} added, ${j.attendeesRemoved ?? 0} removed.`);
      else showErrorPopup(`Google Calendar not updated: ${j?.reason || j?.error || 'unknown'}`);
      await refetchModalSessions();
      if (range) void fetchRange(range.start, range.end);
    } catch (e) { showErrorPopup('Calendar sync failed: ' + (e instanceof Error ? e.message : 'unknown error')); }
    finally { setCreatingEvents(false); }
  }, [refetchModalSessions, range, fetchRange]);

  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  const processBulkList = async (runs: MissingCalendarRun[], totalDays: number) => {
    setBulkSyncing(true);
    setBulkProgress({ done: 0, total: totalDays });
    let done = 0, verified = 0, eventsCreated = 0, attendeesAdded = 0;
    const reasons = new Set<string>();
    try {
      for (let i = 0; i < runs.length; i += BULK_CHUNK_SIZE) {
        const chunk = runs.slice(i, i + BULK_CHUNK_SIZE);
        try {
          const response = await fetch(getApiUrl('/api/admin/bulk-reconcile-calendar'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ runs: chunk }),
          });
          const result = await response.json();
          if (!result?.success) throw new Error(result?.error || 'Calendar request failed');
          verified += result.verifiedDays;
          eventsCreated += result.totalEventsCreated;
          attendeesAdded += result.totalAttendeesAdded;
          for (const outcome of result.results) {
            if (outcome.reason) reasons.add(outcome.reason);
          }
        } catch {
          reasons.add('Calendar request failed');
        }
        done += chunk.reduce((count, run) => count + run.dates.length, 0);
        setBulkProgress({ done, total: totalDays });
      }
      const message = `Verified ${verified} of ${totalDays} class days on Google Calendar. ${eventsCreated} events created and ${attendeesAdded} attendees added.`;
      if (verified < totalDays) {
        const reasonText = [...reasons].join('. ');
        showErrorPopup(`${message}${reasonText ? ` ${reasonText}.` : ''}`);
      } else {
        showSuccessPopup(message);
      }
      const shown = currentRange.current;
      if (shown) void fetchRange(shown.start, shown.end);
    } finally {
      setBulkSyncing(false);
      setBulkProgress(null);
    }
  };

  const prepareBulkSync = () => {
    const datesByRun = new Map<string, Set<string>>();
    for (const row of missingRows) {
      const dates = datesByRun.get(row.courseRunUuid) ?? new Set<string>();
      dates.add(row.sessionDate);
      datesByRun.set(row.courseRunUuid, dates);
    }
    const runs = [...datesByRun].map(([courseRunUuid, dates]) => ({ courseRunUuid, dates: [...dates] }));
    const totalDays = runs.reduce((count, run) => count + run.dates.length, 0);
    if (!totalDays) return;
    const days = totalDays === 1 ? '1 class day' : `${totalDays} class days`;
    const classes = runs.length === 1 ? '1 run' : `${runs.length} runs`;
    showConfirmPopup(
      `Sync ${days} across ${classes} flagged on this Admin Calendar view. Google Calendar won't send emails.`,
      () => void processBulkList(runs, totalDays),
      SYNC_MISSING_LABEL,
      'Sync now',
      'Cancel'
    );
  };

  const goToClass = useCallback(async () => {
    const m = eventModalRef.current;
    if (!m) return;
    setGoingToClass(true);
    setGoToClassError('');
    try {
      // Same class object as the Class Detail deep link (LmsContext restoreStateFromURL).
      const r = await fetch(getApiUrl(`/api/admin/lookup-course-run?courseRunCode=${encodeURIComponent(m.run.courseRunId)}`));
      const j = await r.json().catch(() => null);
      const cr = j?.success ? j.data : null;
      setEditingCourseRun({
        id: cr?.courseRunId || m.run.courseRunUuid,
        courseRunId: cr?.courseRunCode || m.run.courseRunId,
        courseTitle: cr?.title || m.run.courseTitle,
        courseCode: cr?.courseCode || m.run.courseCode,
        startDate: cr?.startDate,
        endDate: cr?.endDate,
        classType: cr?.classType,
        virtualMeetingLink: cr?.virtualMeetingLink,
        virtualMeetingProvider: cr?.virtualMeetingProvider,
        virtualMeetingExternalId: cr?.virtualMeetingExternalId,
        virtualMeetingStatus: cr?.virtualMeetingStatus,
        virtualMeetingSyncedAt: cr?.virtualMeetingSyncedAt,
      } as any);
      setSelectedCourseRunId(m.run.courseRunId);
      setClassListReturnTo(AdminPage.Calendar);
      setEventModal(null);
      setAdminPage(AdminPage.ClassDetail);
    } catch {
      setGoToClassError('Could not open the class. Please try again.');
    } finally {
      setGoingToClass(false);
    }
  }, [setEditingCourseRun, setSelectedCourseRunId, setClassListReturnTo, setAdminPage]);

  // Re-pull the open modal's learners + trainers (e.g. after the attendee reconcile changes the LMS roster).
  const refreshModalDetails = useCallback(async () => {
    const m = eventModalRef.current;
    if (!m) return;
    try {
      const r = await fetch(getApiUrl(`/api/admin/class-details?courseRunId=${encodeURIComponent(m.run.courseRunId)}`));
      const d = (await r.json())?.data;
      setEventModal((prev) => (prev && prev.run.courseRunId === m.run.courseRunId)
        ? { ...prev, run: { ...prev.run, ...(d?.classStatus ? { storedStatus: d.classStatus, classStatus: adminCalendarStatus({ classStatus: d.classStatus, hasLearners: true, hasTrainer: assignedTrainersOf(d?.taggedTrainers || prev.taggedTrainers).length > 0, ended: prev.run.classEnded === true }) || prev.run.classStatus } : {}) }, taggedTrainers: d?.taggedTrainers || prev.taggedTrainers, learners: d?.enrolledLearners || prev.learners, trainerInfo: d?.trainerInfo || prev.trainerInfo, tpgSyncStatus: d ? (d.tpgSyncStatus ?? null) : prev.tpgSyncStatus, facts: factsFrom(d) || prev.facts }
        : prev);
    } catch { /* keep */ }
  }, []);

  // Quick "assign a TPG-only trainer into the LMS" from the modal's Trainers list (confirm-gated).
  const handleEventClick = useCallback((arg: EventClickArg) => {
    const props: any = arg.event.extendedProps;
    if (props?.kind === 'runDay') void openEventModal(props as ClassDayEvent);
  }, [openEventModal]);

  // ── Grid drag: a run-day block → reschedule the whole day ───────────────────
  const handleRunDayDrop = useCallback(async (arg: any) => {
    const p: any = arg.event.extendedProps;
    if (p?.kind !== 'runDay' || !arg.event?.start) { arg.revert?.(); return; }
    const oldDate = p.sessionDate;
    const newDate = ymd(arg.event.start);
    arg.revert?.();
    if (oldDate === newDate) return;
    // A storefront (non-WSQ) class is never on SSG: its own dialog opens with the new date filled in.
    if (p.storefront) { setStorefrontOpen({ row: p.storefront, moveDay: { from: oldDate, to: newDate } }); return; }
    try {
      const res = await fetch(getApiUrl(`/api/admin/class-sessions?courseRunId=${encodeURIComponent(p.courseRunId)}`));
      const data = await res.json();
      const sessions: DrillSession[] = data?.sessions || [];
      const onDay = sessions.filter((s) => convertSsgDateToHtml(s.startDate || '') === oldDate);
      if (onDay.length === 0) { showErrorPopup('No sessions found on that day to move.'); return; }
      setPendingGhost({ date: newDate, title: `${p.courseTitle} · Day move`, status: p.classStatus });
      await rescheduleDay({
        courseRunId: p.courseRunId, courseReferenceNumber: p.courseCode, currentUserEmail, oldDate, newDate,
        sessionsOnDay: onDay.map((s) => ({ id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || ''), endDate: convertSsgDateToHtml(s.endDate || s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue })),
        allSessions: sessions.map((s) => ({ id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || '') })),
        syncCalendar, notifyAttendees,
        onApplied: () => { setPendingGhost(null); if (range) void fetchRange(range.start, range.end); },
      });
    } catch (e: any) { showErrorPopup('Failed to reschedule the day: ' + (e?.message || 'unknown error')); }
    finally { setPendingGhost(null); }
  }, [rescheduleDay, currentUserEmail, syncCalendar, notifyAttendees, range, fetchRange]);

  // ── External drag: a session from the modal → reschedule that session ───────
  const sessionListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!eventModal || !sessionListRef.current) return;
    const d = new Draggable(sessionListRef.current, {
      itemSelector: '.fc-ext-session, .fc-ext-day',
      eventData: (el) => ({ title: (el as HTMLElement).dataset.title || 'Session', duration: '01:00' }),
    });
    return () => d.destroy();
  }, [eventModal]);

  const handleExternalDrop = useCallback(async (info: any) => {
    const el: HTMLElement = info.draggedEl;
    const m = eventModalRef.current;
    if (!m) return;
    const newDate = String(info.dateStr || '').slice(0, 10);
    if (!newDate) return;

    // Whole-day row dropped → move every session on that day (mirrors the grid day-drag).
    const dayDate = el?.dataset?.dayDate;
    if (dayDate) {
      if (dayDate === newDate) return;
      const onDay = m.sessions.filter((x) => convertSsgDateToHtml(x.startDate || '') === dayDate);
      if (!onDay.length) return;
      setPendingGhost({ date: newDate, title: `${m.run.courseTitle} · Day move`, status: m.run.classStatus });
      await rescheduleDay({
        courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail, oldDate: dayDate, newDate,
        sessionsOnDay: onDay.map((s) => ({ id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || ''), endDate: convertSsgDateToHtml(s.endDate || s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue })),
        allSessions: m.sessions.map((x) => ({ id: x.ssgSessionId || x.id, startDate: convertSsgDateToHtml(x.startDate || '') })),
        syncCalendar, notifyAttendees,
        onApplied: () => { setPendingGhost(null); void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
      });
      setPendingGhost(null);
      return;
    }

    const sid = el?.dataset?.sessionId;
    if (!sid) return;
    const s = m.sessions.find((x) => String(x.ssgSessionId || x.id) === sid);
    if (!s) return;
    setPendingGhost({ date: newDate, title: `${m.run.courseTitle} · Session ${s.sessionNumber ?? ''}`.trim(), status: m.run.classStatus });
    await rescheduleSession({
      courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail,
      session: { id: s.ssgSessionId || s.id, startDate: newDate, endDate: newDate, startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue },
      originalSession: { startDate: convertSsgDateToHtml(s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '' },
      allSessions: m.sessions.map((x) => ({ id: x.ssgSessionId || x.id, startDate: convertSsgDateToHtml(x.startDate || '') })),
      syncCalendar, notifyAttendees,
      sessionLabel: `Session ${s.sessionNumber ?? ''}`.trim(),
      onApplied: () => { setPendingGhost(null); void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
    });
    setPendingGhost(null);
  }, [rescheduleSession, rescheduleDay, currentUserEmail, syncCalendar, notifyAttendees, refetchModalSessions, range, fetchRange]);

  // Reschedule a session to an explicitly picked date — the reliable way to move
  // across months (drag, in any calendar, can only reach currently-visible cells).
  // Routes through the same confirm + notify-composer flow as drag.
  const rescheduleSessionToDate = useCallback(async (s: DrillSession, newDate: string) => {
    const m = eventModalRef.current;
    if (!m || !newDate) return;
    const cur = convertSsgDateToHtml(s.startDate || '');
    if (cur === newDate) return;
    setPendingGhost({ date: newDate, title: `${m.run.courseTitle} · Session ${s.sessionNumber ?? ''}`.trim(), status: m.run.classStatus });
    await rescheduleSession({
      courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail,
      session: { id: s.ssgSessionId || s.id, startDate: newDate, endDate: newDate, startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue },
      originalSession: { startDate: cur, startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '' },
      allSessions: m.sessions.map((x) => ({ id: x.ssgSessionId || x.id, startDate: convertSsgDateToHtml(x.startDate || '') })),
      syncCalendar, notifyAttendees,
      sessionLabel: `Session ${s.sessionNumber ?? ''}`.trim(),
      onApplied: () => { setPendingGhost(null); void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
    });
    setPendingGhost(null);
  }, [rescheduleSession, currentUserEmail, syncCalendar, notifyAttendees, refetchModalSessions, range, fetchRange]);

  // Reschedule an ENTIRE day to an explicitly picked date (the day counterpart of the
  // per-session date picker — reaches any month, unlike drag).
  const rescheduleDayToDate = useCallback(async (oldDate: string, items: DrillSession[], newDate: string) => {
    const m = eventModalRef.current;
    if (!m || !newDate || newDate === oldDate || !items.length) return;
    setPendingGhost({ date: newDate, title: `${m.run.courseTitle} · Day move`, status: m.run.classStatus });
    await rescheduleDay({
      courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail, oldDate, newDate,
      sessionsOnDay: items.map((s) => ({ id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || ''), endDate: convertSsgDateToHtml(s.endDate || s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue })),
      allSessions: m.sessions.map((x) => ({ id: x.ssgSessionId || x.id, startDate: convertSsgDateToHtml(x.startDate || '') })),
      syncCalendar, notifyAttendees,
      onApplied: () => { setPendingGhost(null); void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
    });
    setPendingGhost(null);
  }, [rescheduleDay, currentUserEmail, syncCalendar, notifyAttendees, refetchModalSessions, range, fetchRange]);

  // Hide modal while dragging a session out of it; restore on release (outside = cancel).
  const onSessionPointerDown = useCallback((e: React.PointerEvent) => {
    if (!(e.target as HTMLElement).closest('.fc-ext-session, .fc-ext-day')) return;
    const sx = e.clientX, sy = e.clientY;
    const move = (ev: PointerEvent) => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) { setDragging(true); window.removeEventListener('pointermove', move); } };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setTimeout(() => setDragging(false), 0); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  const cancelWholeDay = useCallback((date: string, items: DrillSession[]) => {
    const m = eventModalRef.current;
    if (!m || !items.length) return;
    void cancelDay({
      courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail,
      date,
      sessionsOnDay: items.map((s) => ({ id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || ''), endDate: convertSsgDateToHtml(s.endDate || s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue })),
      syncCalendar, notifyAttendees,
      onApplied: () => { void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
    });
  }, [cancelDay, currentUserEmail, syncCalendar, notifyAttendees, refetchModalSessions, range, fetchRange]);

  const cancelOneSession = useCallback((s: DrillSession) => {
    const m = eventModalRef.current;
    if (!m) return;
    void cancelSession({
      courseRunId: m.run.courseRunId, courseReferenceNumber: m.run.courseCode, currentUserEmail,
      session: { id: s.ssgSessionId || s.id, startDate: convertSsgDateToHtml(s.startDate || ''), endDate: convertSsgDateToHtml(s.endDate || s.startDate || ''), startTime: s.startTime || '', endTime: s.endTime || '', modeOfTraining: s.modeOfTraining ?? '', venue: s.venue },
      sessionLabel: `Session ${s.sessionNumber ?? ''}`.trim(), syncCalendar, notifyAttendees,
      onApplied: () => { void refetchModalSessions(); if (range) void fetchRange(range.start, range.end); },
    });
  }, [cancelSession, currentUserEmail, syncCalendar, notifyAttendees, refetchModalSessions, range, fetchRange]);

  const toggleStatus = (s: string) => setEnabledStatuses((prev) => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  // Reset = the default view: every scheduled class (Confirmed, Pending, Cancelled), no other filter.
  const resetFilters = () => { setEnabledStatuses(new Set(STATUS_TABS)); setTrainerAssign('all'); setTrainerFilter(''); setSearch(''); setOnlyUnmatched(false); };
  const filtersAreDefault = enabledStatuses.size === STATUS_TABS.length && trainerAssign === 'all' && !trainerFilter && !search && !onlyUnmatched;
  const inputCls = 'input py-1.5 text-sm';
  const labelCls = 'text-xs font-medium text-on-surface-secondary';

  // Group modal sessions by day.
  const sessionGroups = useMemo(() => {
    const out: { date: string; items: DrillSession[] }[] = [];
    for (const s of (eventModal?.sessions || [])) {
      const d = convertSsgDateToHtml(s.startDate || '') || '—';
      const g = out.find((x) => x.date === d);
      if (g) g.items.push(s); else out.push({ date: d, items: [s] });
    }
    return out;
  }, [eventModal]);

  return (
    <div className="space-y-3">
      <CalendarTheme />
      <style jsx global>{`
        /* Admin-only markers on top of the shared calendar theme (ClassCalendarKit). */
        .fc-tms.is-dragging .fc-popover { display: none !important; }
        /* Keep black text on light calendar surfaces. Status stays on the fill, edge or dot. */
        .fc-tms, .admin-calendar-filters {
          --c-text: 0 0 0; --c-text-2: 0 0 0; --c-muted: 0 0 0; --c-primary-text: 0 0 0;
          color: black;
        }
        .fc-tms .fc, .fc-tms .fc *, .fc-tms .btn, .admin-calendar-filters button { color: black !important; }
        .admin-calendar-page .page-title, .admin-calendar-page .calendar-help { color: black; }
        [data-theme="dark"] .admin-calendar-page .page-title,
        [data-theme="dark"] .admin-calendar-page .calendar-help { color: rgb(var(--c-text)); }
        .fc-tms .fc-day-other .fc-daygrid-day-top, .fc-tms .tms-ev-sub { opacity: 1; }
        .fc-tms .btn-primary, .fc-tms .fc-day-today .fc-daygrid-day-number,
        .fc-tms .admin-schedule time[aria-current] b {
          background: rgb(var(--c-primary) / .14); box-shadow: inset 0 0 0 1px rgb(var(--c-primary) / .55);
        }
        .fc-tms .btn-primary:hover { background: rgb(var(--c-primary) / .22); }
        .fc-tms .calendar-status button { color: black !important; }
        .fc-tms .calendar-status button[aria-pressed="true"] { font-weight: 600; }
        .admin-calendar-filters .only-unmatched { background: rgb(var(--c-danger-bg)); }
        .fc-tms .tms-ev-facts { column-gap: 0.35em; }
        .fc-tms .tms-ev-facts strong { color: rgb(var(--c-danger)) !important; } /* [Virtual] */
        .fc-tms .tms-ev-facts > span:first-child { white-space: normal; overflow-wrap: anywhere; }
        /* Non-WSQ course: yellow left edge on the status chip. */
        .fc-tms .tms-ev.tms-ev-nonwsq { border-left-color: #eab308 !important; border-left-width: 4px !important; }

        /* Pending-move preview block (translucent + dashed, non-interactive). */
        .fc-tms .fc-ghost-pending { opacity: 0.85; pointer-events: none; border-style: dashed !important; border-width: 2px !important;
          background: repeating-linear-gradient(45deg, rgb(var(--c-muted) / 0.18), rgb(var(--c-muted) / 0.18) 5px, transparent 5px, transparent 10px) !important; }
        .fc-tms .fc-ghost-pending .fc-event-title { font-style: italic; }

        /* WSQ run-day with NO matching Google Calendar event yet: Google has not caught up with the Admin Calendar. */
        .fc-tms .fc-gcal-unmatched { outline: 2px dashed rgb(var(--c-danger)); outline-offset: 1px; }
        .fc-tms .fc-gcal-unmatched .fc-event-title { font-weight: 600; }

        /* All-day entries use a dashed border and keep their class status colour. */
        .fc-tms .tms-ev.fc-nosession { border-style: dashed !important; }
        .fc-tms .fc-nosession .fc-event-title { font-style: italic; }

        /* Schedule uses the page scroller so the filters and application header can scroll away. */
        .admin-layout:has(.fc-tms.is-schedule) > header { position: relative; }
        .admin-layout:has(.fc-tms.is-schedule) aside { top: 0; height: 100dvh; }
        .fc-tms:not(.is-schedule) { scroll-margin-top: 4rem; }
        .fc-tms.is-schedule { padding: 0 .5rem; }
        .fc-tms .admin-calendar-toolbar { container-type: inline-size; }
        .fc-tms.is-schedule .admin-calendar-toolbar {
          position: sticky; top: 0; z-index: 10; padding-block: .5rem;
          background: rgb(var(--c-surface)); border-bottom: 1px solid rgb(var(--c-border));
        }
        .fc-tms .calendar-toolbar { gap: .5rem; justify-content: flex-start; }
        .fc-tms.is-schedule .calendar-toolbar { margin-bottom: 0; }
        .fc-tms .calendar-selectors { margin-left: auto; }
        .fc-tms .calendar-status, .fc-tms .calendar-view-options { flex-wrap: wrap; }
        .fc-tms .calendar-view-options [aria-pressed="true"] { font-weight: 700; background: rgb(var(--c-primary) / .2); }
        .fc-tms .admin-schedule { container-type: inline-size; }
        .fc-tms .schedule-table table { min-width: 48rem; border-collapse: separate; border-spacing: 0; }
        .fc-tms .schedule-table th, .fc-tms .schedule-table td {
          padding: .5rem .625rem; vertical-align: top; border-bottom: 1px solid rgb(var(--c-border));
        }
        .fc-tms .schedule-table th {
          background: rgb(var(--c-surface-elevated)); text-align: left; font-size: .75rem; font-weight: 600;
        }
        .fc-tms .schedule-table thead th { position: sticky; top: var(--schedule-toolbar-height, 3rem); z-index: 1; }
        .fc-tms .schedule-table tbody th { width: 8rem; }
        .fc-tms .schedule-table time { white-space: nowrap; }
        .fc-tms .schedule-table time b { padding: .125rem .25rem; border-radius: .25rem; }
        .fc-tms .schedule-table .schedule-holiday { margin-top: .375rem; padding: .25rem; font-size: .75rem; }
        .fc-tms .schedule-table tbody tr:hover td { background: rgb(var(--c-surface-hover)); }
        .fc-tms .schedule-table td { overflow-wrap: anywhere; }
        .fc-tms .schedule-table button { scroll-margin-top: calc(var(--schedule-toolbar-height, 3rem) + 3rem); }
        @container (max-width: 48rem) {
          .fc-tms .schedule-table { overflow-x: auto; }
          .fc-tms .schedule-table thead th { position: static; }
          .fc-tms .schedule-table th, .fc-tms .schedule-table td { padding: .5rem .375rem; }
          .fc-tms .schedule-table tbody th { width: 5.25rem; }
          .fc-tms .schedule-table time { white-space: normal; }
          .fc-tms .schedule-table table { min-width: 40rem; }
          .fc-tms .schedule-table td.whitespace-nowrap { white-space: normal; width: 4.5rem; }
        }
        .fc-tms .schedule-day {
          display: grid; grid-template-columns: 8rem minmax(0, 1fr);
          padding-block: .25rem; border-bottom: 1px solid rgb(var(--c-border));
        }
        .fc-tms .schedule-day:last-child { border-bottom: 0; }
        .fc-tms .schedule-day h3 {
          position: sticky; top: var(--schedule-toolbar-height, 3rem); align-self: start; padding: .25rem;
          font-size: .75rem; font-weight: 600; text-transform: uppercase;
          letter-spacing: .03em; background: rgb(var(--c-surface)); z-index: 1;
        }
        .fc-tms .schedule-day time { display: flex; align-items: center; gap: .4rem; }
        .fc-tms .schedule-day b {
          display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%;
          font-size: 1.125rem; font-weight: 600; font-variant-numeric: tabular-nums;
        }
        .fc-tms .schedule-rows { display: grid; gap: .25rem; min-width: 0; padding: 2px; }
        .fc-tms .schedule-row.tms-ev {
          display: grid; grid-template-columns: 10rem 6rem minmax(0, 1fr); align-items: start;
          text-align: left; width: 100%; min-width: 0; cursor: pointer;
          border: 1px solid; border-left-width: 3px; border-radius: .5rem;
          padding: .25rem .625rem; font-size: .875rem; line-height: 1.35;
          scroll-margin-top: calc(var(--schedule-toolbar-height, 3rem) + .25rem);
        }
        .fc-tms .schedule-progress { font-weight: 600; font-variant-numeric: tabular-nums; }
        .fc-tms .schedule-row:focus-visible, .fc-tms .admin-schedule:focus-visible {
          outline: 2px solid rgb(var(--c-primary)); outline-offset: -2px;
        }
        .fc-tms .schedule-when {
          display: grid; grid-template-columns: .75rem 1fr; gap: .125rem 1rem;
          font-variant-numeric: tabular-nums; white-space: nowrap;
        }
        .fc-tms .schedule-dot { width: .7rem; height: .7rem; border-radius: 50%; margin-top: .3rem; }
        .fc-tms .tms-ev-confirmed .schedule-dot { background: rgb(var(--c-success)); }
        .fc-tms .tms-ev-pending .schedule-dot { background: rgb(var(--c-warning)); }
        .fc-tms .tms-ev-cancelled .schedule-dot { background: rgb(var(--c-danger)); }
        .fc-tms .schedule-status { grid-column: 2; font-size: .75rem; }
        .fc-tms .schedule-row .fc-event-title { white-space: normal; overflow-wrap: anywhere; }
        .fc-tms .schedule-row .tms-ev-sub { font-size: .8125rem; margin-top: .125rem; white-space: normal; overflow-wrap: anywhere; }
        .fc-tms .schedule-holiday, .fc-tms .schedule-empty { font-size: .875rem; padding: .65rem .75rem; }
        .fc-tms .schedule-holiday { font-weight: 600; background: rgb(var(--c-danger-bg)); border-radius: .5rem; }
        @container (max-width: 42rem) {
          .fc-tms .schedule-day { grid-template-columns: minmax(0, 1fr); padding-top: 0; }
          .fc-tms .schedule-day h3 { background: rgb(var(--c-surface-elevated)); }
          .fc-tms .schedule-row.tms-ev { grid-template-columns: minmax(0, 1fr) auto; gap: .125rem; padding: .375rem .5rem; scroll-margin-top: calc(var(--schedule-toolbar-height, 3rem) + 2.5rem); }
          .fc-tms .schedule-when { column-gap: .5rem; white-space: normal; }
          .fc-tms .schedule-row .tms-ev-body { grid-column: 1 / -1; }
        }
        @container (max-width: 90rem) {
          .fc-tms .calendar-toolbar .btn, .fc-tms .calendar-status button { padding-inline: .4rem; }
          .fc-tms .calendar-navigation, .fc-tms .calendar-view-options, .fc-tms .calendar-feed, .fc-tms .schedule-period { gap: .25rem; }
          .fc-tms .schedule-period { font-size: .8125rem; }
          .fc-tms .schedule-period .input { padding-inline: .25rem; }
        }
        @container (max-width: 79rem) {
          .fc-tms .calendar-feed .feed-extra { display: none; }
        }
        @container (min-width: 54rem) and (max-width: 71rem) {
          .fc-tms .calendar-toolbar .btn, .fc-tms .calendar-status button { padding-inline: .275rem; }
          .fc-tms .schedule-period, .fc-tms .schedule-period .input { font-size: .75rem; }
          .fc-tms .schedule-from { display: none; }
          .fc-tms .calendar-toolbar { gap: .375rem; }
          .fc-tms .calendar-selectors { gap: .5rem; }
        }
        @container (min-width: 54rem) and (max-width: 63rem) {
          .fc-tms .calendar-navigation .nav-text { display: none; }
          .fc-tms .calendar-navigation button[aria-label] { min-width: 1.625rem; }
          .fc-tms .calendar-toolbar { gap: .25rem; }
        }
        @container (max-width: 32rem) {
          .fc-tms .calendar-selectors { margin-left: 0; }
          .fc-tms .calendar-toolbar, .fc-tms .calendar-selectors { gap: .25rem; }
          .fc-tms .calendar-toolbar .btn, .fc-tms .calendar-status button { padding: .25rem .375rem; }
          .fc-tms .schedule-period { flex-wrap: wrap; font-size: .75rem; }
          .fc-tms .schedule-period .input { max-width: 8rem; font-size: .75rem; }
        }
      `}</style>

      {/* Filters — each one narrows the classes shown; Reset returns to the default view. */}
      <div className="card p-3 space-y-3 admin-calendar-filters" data-theme="light">
        <div className="flex items-end gap-3 flex-wrap">
          <label className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <span className={labelCls}>Search</span>
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Course title or run ID" className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 min-w-[180px]">
            <span className={labelCls}>Trainer</span>
            <select value={trainerFilter} onChange={(e) => setTrainerFilter(e.target.value)} className={inputCls}>
              <option value="">All trainers</option>
              {trainers.map((t, i) => <option key={t.trainer_name || i} value={t.trainer_name}>{t.trainer_name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Trainer assigned?</span>
            <select value={trainerAssign} onChange={(e) => setTrainerAssign(e.target.value as typeof trainerAssign)} className={inputCls}
              title="Assigned = a trainer is assigned to the class on the TMS (or on SSG TPGateway)">
              <option value="all">All classes</option>
              <option value="assigned">Trainer assigned</option>
              <option value="none">No trainer yet</option>
            </select>
          </label>
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap border-t border-default pt-3">
          <div className="flex items-center gap-4 flex-wrap">
            {!filtersAreDefault && (
              <button type="button" onClick={resetFilters} className="text-xs text-primary hover:underline">Reset filters</button>
            )}
            {storefrontMissing && !loading && <span className="text-xs text-danger">Non-WSQ classes could not be loaded. Reload the page to see them.</span>}
            {(loading || busy) && <span className="text-xs text-primary flex items-center gap-1"><span className="animate-spin rounded-full h-3 w-3 border-b-2 border-primary" /> {busy ? 'Working…' : 'Loading…'}</span>}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
        {gcalMatches !== null && (
            <button type="button" onClick={() => setOnlyUnmatched((v) => !v)}
            title="Class days on this Admin Calendar that Google Calendar has not caught up with yet, in the visible range. Click to show only these."
            className={`px-2 py-1 rounded-md text-xs font-medium border transition-colors ${onlyUnmatched
              ? 'only-unmatched border-red-600'
              : unmatchedCount > 0
                ? 'border-red-300 dark:border-red-700 text-danger hover:bg-red-50 dark:hover:bg-red-900/20'
                : 'border-green-300 dark:border-green-700 text-success'}`}>
            {unmatchedCount > 0 ? `⚠ ${unmatchedCount} not on GCal` : '✓ All on GCal'}
          </button>
        )}
          {gcalMatches !== null && (
            <button type="button" onClick={prepareBulkSync} disabled={bulkSyncing || !unmatchedCount}
            title="Sync the flagged class days shown with the current Calendar filters. No emails are sent."
            className="px-2 py-1 rounded-md text-xs font-medium border border-blue-300 dark:border-blue-700 text-primary hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50 flex items-center gap-1">
            {bulkSyncing && <span className="animate-spin rounded-full h-3 w-3 border-b-2 border-blue-500" />}
            {bulkProgress ? `Syncing ${bulkProgress.done}/${bulkProgress.total}…` : SYNC_MISSING_LABEL}
          </button>
        )}

          </div>
        </div>

      </div>

      <CalendarCard className={`fc-tms ${scheduleActive ? 'is-schedule' : ''} ${dragging ? 'is-dragging' : ''}`} data-theme="light">
        <div ref={toolbarRef} className="admin-calendar-toolbar">
          <CalendarToolbar calRef={calRef} title={calTitle} view={calView} onTitleClick={() => setPickerOpen((o) => !o)} views={['day', 'week', 'month', 'schedule', 'table']}
            beforeViews={(
              <div className="calendar-status flex items-center gap-1" role="group" aria-label="Class status">
                {STATUS_TABS.map((s) => (
                  <button key={s} type="button" onClick={() => toggleStatus(s)} aria-pressed={enabledStatuses.has(s)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${enabledStatuses.has(s) ? classStatusClass(s) : 'border-default text-muted line-through'}`}>{s}</button>
                ))}
              </div>
            )}
            periodControl={scheduleActive && range ? (
              <label className="schedule-period flex items-center gap-2 text-sm font-medium">
                <span className="schedule-from">From</span>
                <input type="date" aria-label="Schedule start date" value={range.start}
                  className="input py-1 text-sm w-auto"
                  onChange={e => { if (e.target.value) calRef.current?.getApi().gotoDate(e.target.value); }} />
                <span className="whitespace-nowrap">to {sgtDate(scheduleDates(range.start)[SCHEDULE_DAYS - 1])}</span>
              </label>
            ) : undefined}
            center={feedUrl ? (
              <div className="calendar-feed flex items-center gap-2 flex-wrap" role="group" aria-label="Add this calendar to another calendar">
                <a className="btn btn-primary btn-sm" target="_blank" rel="noopener noreferrer"
                  href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(feedUrl.replace(/^https?:\/\//i, 'webcal://'))}`}
                  aria-label="Add all to Google Calendar"
                  title="Subscribe in Google Calendar: every class on the Admin Calendar shows there and stays up to date"><span><span className="feed-extra">Add all to </span>Google<span className="feed-extra"> Calendar</span></span></a>
                <a className="btn btn-secondary btn-sm" href={feedUrl.replace(/^https?:\/\//i, 'webcal://')}
                  title="Subscribe in Apple Calendar or Outlook">Apple or Outlook</a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={copyFeedUrl}
                  title="Copy the calendar feed link, to paste into any calendar app">{feedCopied ? 'Link copied' : <span>Copy ICS<span className="feed-extra"> link</span></span>}</button>
              </div>
            ) : undefined} />
        </div>
        {/* Month/year quick-jump (click the title) */}
        {pickerOpen && (
          <>
            <div className="fixed inset-0 z-20" onClick={() => setPickerOpen(false)} />
            <div className="absolute z-30 left-3 top-14 bg-surface border border-default rounded-lg shadow-xl p-3 flex items-center gap-2">
              <select value={viewYM.m} onChange={(e) => jumpTo(viewYM.y, Number(e.target.value))} className={inputCls}>
                {MONTHS.map((mn, i) => <option key={mn} value={i}>{mn}</option>)}
              </select>
              <select value={viewYM.y} onChange={(e) => jumpTo(Number(e.target.value), viewYM.m)} className={inputCls}>
                {pickerYears.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <button type="button" onClick={() => { calRef.current?.getApi().today(); setPickerOpen(false); }}
                className="px-2 py-1 text-xs rounded-md border border-strong text-on-surface-secondary hover:bg-surface-hover">Today</button>
            </div>
          </>
        )}
        <FullCalendar
          ref={calRef}
          {...CALENDAR_DEFAULTS}
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView={INITIAL_VIEW}
          {...(linkedDate ? { initialDate: linkedDate } : {})}
          views={calendarViews}
          navLinks
          navLinkDayClick={date => calRef.current?.getApi().changeView('schedule', date)}
          events={calendarEvents}
          eventOrder="statusOrder,start,title,id"
          eventOrderStrict
          eventClick={handleEventClick}
          eventContent={renderClassEventContent}
          dayCellContent={renderDayCell}
          datesSet={handleDatesSet}
          editable
          eventStartEditable
          eventDurationEditable={false}
          droppable
          eventDragStart={() => setDragging(true)}
          eventDragStop={() => setDragging(false)}
          eventDrop={handleRunDayDrop}
          drop={handleExternalDrop}
          eventReceive={(info) => info.event.remove()}
        />
      </CalendarCard>
      {!scheduleActive && <>
        <p className="calendar-help text-xs flex items-center gap-1">
          How to use this calendar
          <HelpTip>Drag a day to reschedule it, or click a class to see details and move single sessions (use a session&apos;s <strong>date picker</strong> to reach another month). It shows classes with learners and upcoming bookings: <strong>green Confirmed</strong> = a trainer is assigned, <strong>orange Pending</strong> = no trainer yet, <strong>red Cancelled</strong> = the class is cancelled; a <strong>yellow left edge</strong> marks a non-WSQ course. Each chip's second line is the class's <strong>assigned trainer</strong> (assigned on the TMS, else on TPGateway) or <em>No trainer assigned</em>. Each filter narrows the view; <strong>Reset filters</strong> returns to the default. A <strong>red dashed border + ⚠</strong> marks a WSQ class day with <strong>no matching Google Calendar event</strong> (drift from the source of truth) — open the class and use <strong>Create missing calendar events</strong>, or fix the date via reschedule.</HelpTip>
        </p>
        <p className="calendar-help text-xs leading-relaxed">
          Select a date on the calendar to open a seven-day schedule. Use <strong>Previous</strong> or <strong>Next</strong> to move by seven days.
          {' '}Open a class to see its details. A non-WSQ class (yellow left edge) is changed or deleted here too, and the storefront follows. Class changes flow from TMS to Google Calendar without emailing guests.
          {' '}Calendar subscription links are personal. Keep yours private.
        </p>
      </>}

      {storefrontOpen && (
        <StorefrontClassDialog key={`${storefrontOpen.row.site}-${storefrontOpen.row.runId}`} row={storefrontOpen.row} moveDay={storefrontOpen.moveDay}
          onClose={() => setStorefrontOpen(null)}
          onChanged={() => { const shown = currentRange.current; if (shown) void fetchRange(shown.start, shown.end); }} />
      )}

      {/* Drag hint */}
      {dragging && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-full bg-amber-700 text-white text-sm font-medium shadow-lg pointer-events-none">
          Drop on any visible day to reschedule · for another month, use a session's date picker · release outside the calendar to cancel
        </div>
      )}

      {/* Event details + sessions modal (hidden while dragging so the grid is reachable) */}
      {eventModal && (
        <div className={`fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4 ${dragging ? 'hidden' : ''}`}>
          <div className="bg-surface rounded-lg shadow-xl max-w-4xl w-full border dark:border-gray-700 max-h-[88vh] overflow-auto">
            <div className="p-4 border-b border-default flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-on-surface truncate">{eventModal.run.courseTitle}</h3>
                <p className="text-xs text-muted">
                  {eventModal.run.courseCode} · run {eventModal.run.courseRunId}
                  {eventModal.run.startDate ? ` · ${sgtDate(eventModal.run.startDate)}${eventModal.run.endDate ? ` – ${sgtDate(eventModal.run.endDate)}` : ''}` : ''}
                  {' · '}<span className={`${classStatusClass(eventModal.run.classStatus)} text-[11px] font-medium px-1.5 py-0.5 rounded-full border`}>{eventModal.run.classStatus}</span>
                  {eventModal.run.storedStatus && eventModal.run.storedStatus !== eventModal.run.classStatus ? <span className="text-muted"> (TMS class status: {eventModal.run.storedStatus})</span> : null}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {goToClassError && <span className="text-xs text-danger">{goToClassError}</span>}
                <button type="button" onClick={() => void goToClass()} disabled={goingToClass}
                  className="btn btn-primary px-2 py-1 text-xs">{goingToClass ? 'Opening…' : 'Go to Class'}</button>
                {!eventModal.cancelledBooking && <button type="button" onClick={() => setMoveTarget({ id: eventModal.run.courseRunUuid, courseRunId: eventModal.run.courseRunId, courseTitle: eventModal.run.courseTitle, courseCode: eventModal.run.courseCode })}
                  className="px-2 py-1 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700">Move class to another course run</button>}
                <button type="button" onClick={() => setEventModal(null)} className="text-muted hover:text-gray-600 dark:hover:text-gray-200 text-xl leading-none">×</button>
              </div>
            </div>

            <div className="p-4 space-y-4">
              {eventModal.cancelledBooking && <p className="text-sm text-danger">This storefront booking is still linked to a run marked Cancelled in TMS.</p>}
              {eventModal.loading ? (
                <div className="text-sm text-muted flex items-center gap-2"><span className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500" /> Loading…</div>
              ) : (
                <>
                  {/* Course and class facts — run ID, title, code, mode of training, venue, Google Meet link */}
                  <div>
                    <h4 className="text-sm font-semibold text-on-surface mb-1">Course and class</h4>
                    <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm border border-default rounded-md px-3 py-2">
                      <dt className="text-muted">Course run ID</dt>
                      <dd className="text-on-surface font-mono">{eventModal.run.courseRunId || '—'}</dd>
                      <dt className="text-muted">Course title</dt>
                      <dd className="text-on-surface break-words">{eventModal.run.courseTitle || '—'}</dd>
                      <dt className="text-muted">Course code</dt>
                      <dd className="text-on-surface font-mono">{eventModal.run.courseCode || '—'}</dd>
                      <dt className="text-muted">Class dates</dt>
                      <dd className="text-on-surface">
                        {eventModal.run.startDate ? `${sgtDate(eventModal.run.startDate)}${eventModal.run.endDate && sgtDate(eventModal.run.endDate) !== sgtDate(eventModal.run.startDate) ? ` – ${sgtDate(eventModal.run.endDate)}` : ''}` : '—'}
                        {sessionGroups.length ? <span className="text-muted"> ({sessionGroups.length} day{sessionGroups.length === 1 ? '' : 's'}, {eventModal.sessions.length} session{eventModal.sessions.length === 1 ? '' : 's'})</span> : null}
                      </dd>
                      <dt className="text-muted">Mode of training</dt>
                      <dd className="text-on-surface">
                        {eventModal.facts?.classType || 'Physical'}
                        {(() => {
                          const modes = Array.from(new Set(eventModal.sessions.map((x) => x.modeOfTraining).filter((x) => x !== null && x !== undefined && String(x).trim() !== '').map((x) => getModeLabel(x as string).replace(/^\d+\s*-\s*/, ''))));
                          return modes.length ? <span className="text-muted"> ({modes.join(', ')})</span> : null;
                        })()}
                      </dd>
                      <dt className="text-muted">Venue</dt>
                      <dd className="text-on-surface break-words">{/virtual/i.test(eventModal.facts?.classType || '') ? 'Online' : (eventModal.facts?.venue || '—')}</dd>
                      <dt className="text-muted">Google Meet</dt>
                      <dd className="min-w-0">
                        {eventModal.facts?.meetLink ? (
                          <a href={eventModal.facts.meetLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">{eventModal.facts.meetLink.replace(/^https?:\/\//, '')}</a>
                        ) : <span className="text-muted">Not added yet</span>}
                      </dd>
                    </dl>
                  </div>

                  {/* Trainer — same layout as Learners: assigned trainer(s) first, then TPGateway-only /
                      accepted-only trainers; three read-only ticks show the trainer's set-up on the class. */}
                  {(() => {
                    const assigned = assignedTrainersOf(eventModal.taggedTrainers);
                    const rows = [...assigned, ...eventModal.taggedTrainers.filter((t) => !assigned.includes(t))];
                    const info = (t: TaggedTrainer): TrainerInfo | undefined => (t.email ? eventModal.trainerInfo?.[t.email.trim().toLowerCase()] : undefined);
                    const tick = (done: boolean, note: string, label: string) => (
                      <input
                        type="checkbox" checked={done} readOnly aria-readonly="true" aria-label={`${label}: ${note}`} title={note}
                        onClick={(e) => e.preventDefault()}
                        className="h-4 w-4 accent-primary cursor-default align-middle"
                      />
                    );
                    return (
                      <div>
                        <h4 className="text-sm font-semibold text-on-surface mb-1">Trainer{rows.length > 1 ? `s (${rows.length})` : ''}</h4>
                        {rows.length > 0 ? (
                          <div className="overflow-auto border border-default rounded-md">
                            <table className="w-full text-sm">
                              <thead className="bg-surface-elevated">
                                <tr className="text-left text-xs text-on-surface-secondary">
                                  <th className="px-3 py-1.5 font-medium">Name</th>
                                  <th className="px-3 py-1.5 font-medium">Status</th>
                                  <th className="px-3 py-1.5 font-medium">Contact</th>
                                  <th className="px-3 py-1.5 font-medium">Email</th>
                                  <th className="px-3 py-1.5 font-medium text-center">Accept Invite</th>
                                  <th className="px-3 py-1.5 font-medium text-center">TPG Sync</th>
                                  <th className="px-3 py-1.5 font-medium text-center">Co-host Google Calendar</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-default">
                                {rows.map((t, i) => {
                                  const f = info(t);
                                  const isAssigned = assigned.includes(t);
                                  const accepted = t.tags.includes('accepted') || f?.invitationStatus === 'accepted';
                                  const inviteNote = accepted ? 'Accepted the invitation'
                                    : f?.invitationStatus ? `Invitation ${f.invitationStatus}` : 'No invitation sent for this class';
                                  const onTpg = t.tags.includes('tpg');
                                  const syncErr = eventModal.tpgSyncStatus && eventModal.tpgSyncStatus !== 'synced' ? eventModal.tpgSyncStatus : null;
                                  const tpgNote = onTpg ? 'The trainer on TPGateway for this run'
                                    : syncErr ? `Not on TPGateway (last push: ${syncErr})` : 'Not on TPGateway';
                                  const cohost = f?.cohostStatus === 'cohost' || f?.cohostStatus === 'added';
                                  const calNote = f?.calendarStatus === 'ok' ? 'On the Google Calendar events' : f?.calendarStatus ? `Google Calendar: ${f.calendarStatus.replace(/_/g, ' ')}` : null;
                                  const cohostNote = [f?.cohostStatus ? (COHOST_WORDS[f.cohostStatus] || f.cohostStatus) : 'Not set up yet (the hourly trainer set-up does it for a Confirmed class)', calNote].filter(Boolean).join('; ');
                                  return (
                                    <tr key={`${t.email || t.name}-${i}`} className="align-top">
                                      <td className={`px-3 py-1.5 ${isAssigned ? 'text-on-surface' : 'text-on-surface-secondary'}`}>{t.name || '—'}</td>
                                      <td className="px-3 py-1.5 text-on-surface-secondary whitespace-nowrap">{trainerStatusOf(t)}</td>
                                      <td className="px-3 py-1.5 whitespace-nowrap">
                                        {f?.tel ? <a href={`tel:${String(f.tel).replace(/\s+/g, '')}`} className="text-primary hover:underline">{f.tel}</a> : <span className="text-muted">—</span>}
                                      </td>
                                      <td className="px-3 py-1.5 break-all">
                                        {t.email ? <a href={`mailto:${t.email}`} className="text-primary hover:underline">{t.email}</a> : <span className="text-muted">—</span>}
                                      </td>
                                      <td className="px-3 py-1.5 text-center">{tick(accepted, inviteNote, 'Accept Invite')}</td>
                                      <td className="px-3 py-1.5 text-center">{tick(onTpg, tpgNote, 'TPG Sync')}</td>
                                      <td className="px-3 py-1.5 text-center">{tick(cohost, cohostNote, 'Co-host Google Calendar')}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : <div className="text-sm text-muted border border-dashed border-default rounded-md px-3 py-1.5">No trainer assigned yet.</div>}
                      </div>
                    );
                  })()}

                  {eventModal.storefrontBooking && (
                    <div>
                      <h4 className="text-sm font-semibold text-on-surface mb-1">Storefront bookings ({eventModal.storefrontBooking.count})</h4>
                      {eventModal.storefrontBooking.contacts.length > 0 && (
                        <ul className="rounded-md border border-default divide-y divide-default text-sm text-on-surface">
                          {eventModal.storefrontBooking.contacts.map(({ name, email }) => (
                            <li key={email} className="px-3 py-1.5 break-words">{name === email ? email : `${name} · ${email}`}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {!!eventModal.tentativeBookings?.length && (
                    <div>
                      <h4 className="text-sm font-semibold text-on-surface mb-1">Tentative corporate bookings ({eventModal.tentativeBookings.length})</h4>
                      <ul className="rounded-md border border-default divide-y divide-default text-sm text-on-surface">
                        {eventModal.tentativeBookings.map(booking => (
                          <li key={booking.id} className="px-3 py-1.5 break-words">
                            <p>{booking.companyName}{booking.companyUen && ` (${booking.companyUen})`} · {booking.quantity} {booking.quantity === 1 ? 'seat' : 'seats'}</p>
                            <p className="text-on-surface-secondary">
                              {[booking.contactName, booking.contactEmail, booking.contactPhone].filter(Boolean).join(' · ')}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Learners */}
                  <div>
                    <h4 className="text-sm font-semibold text-on-surface mb-1">Learners ({eventModal.learners.length})</h4>
                    {eventModal.learners.length > 0 ? (
                      <div className="max-h-72 overflow-auto border border-default rounded-md">
                        <table className="w-full text-sm">
                          <thead className="bg-surface-elevated sticky top-0">
                            <tr className="text-left text-xs text-on-surface-secondary">
                              <th className="px-3 py-1.5 font-medium">Name</th>
                              <th className="px-3 py-1.5 font-medium">Enrolment ID</th>
                              <th className="px-3 py-1.5 font-medium">Status</th>
                              <th className="px-3 py-1.5 font-medium">Contact</th>
                              <th className="px-3 py-1.5 font-medium">Email</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-default">
                            {eventModal.learners.map((l, i) => (
                              <tr key={i} className="align-top">
                                <td className="px-3 py-1.5 text-on-surface">
                                  {l.learnerName || '—'}
                                  {l.company || l.sponsorship ? (
                                    <div className="text-xs text-muted">{[l.company, l.sponsorship].filter(Boolean).join(' · ')}</div>
                                  ) : null}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-xs text-on-surface-secondary whitespace-nowrap">{l.enrolmentId || '—'}</td>
                                <td className="px-3 py-1.5 text-on-surface-secondary whitespace-nowrap">{l.enrolmentStatus || '—'}</td>
                                <td className="px-3 py-1.5 whitespace-nowrap">
                                  {l.learnerTel ? <a href={`tel:${String(l.learnerTel).replace(/\s+/g, '')}`} className="text-primary hover:underline">{l.learnerTel}</a> : <span className="text-muted">—</span>}
                                </td>
                                <td className="px-3 py-1.5 break-all">
                                  {l.learnerEmail ? <a href={`mailto:${l.learnerEmail}`} className="text-primary hover:underline">{l.learnerEmail}</a> : <span className="text-muted">—</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : <div className="text-sm text-muted border border-dashed border-default rounded-md px-3 py-1.5">No learners enrolled.</div>}
                  </div>

                  {/* Sessions grouped by day — draggable onto the calendar */}
                  <div ref={sessionListRef} onPointerDown={eventModal.cancelledBooking ? undefined : onSessionPointerDown}>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <h4 className="text-sm font-semibold text-on-surface">{eventModal.cancelledBooking ? 'SSG reference sessions' : 'Sessions'} ({eventModal.sessions.length})</h4>
                      {!eventModal.cancelledBooking && <button type="button" onClick={() => void createMissingEvents()} disabled={creatingEvents}
                        className="text-xs px-2 py-1 rounded-md border border-blue-300 dark:border-blue-700 text-primary hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50 whitespace-nowrap"
                        title="Add Google Calendar events for any sessions that don't have one (and update attendees)">{creatingEvents ? 'Creating…' : '🗓️ Create missing calendar events'}</button>}
                    </div>
                    {!eventModal.cancelledBooking && <p className="text-xs text-muted mb-2 flex items-center gap-1">
                      How to move sessions
                      <HelpTip>Drag a session (or the whole-day row) onto a day to reschedule — or use the <strong>date picker</strong> on a day or session to move it to any month · ✕ cancels.</HelpTip>
                    </p>}
                    {sessionGroups.length === 0 ? (
                      <div className="text-sm text-muted">{eventModal.cancelledBooking ? 'SSG session details are unavailable.' : 'No sessions found.'}</div>
                    ) : (
                      <div className="space-y-2">
                        {sessionGroups.map((g) => (
                          <div key={g.date} className="rounded-md border border-default overflow-hidden">
                            <div className="px-3 py-1.5 bg-surface-elevated text-xs font-medium text-on-surface-secondary flex items-center justify-between gap-2">
                              <span className="flex items-center gap-2 min-w-0">
                                {/* Drag the whole-day row onto a calendar day to move every session on this day. */}
                                <span className={eventModal.cancelledBooking ? 'whitespace-nowrap' : 'fc-ext-day cursor-grab active:cursor-grabbing rounded px-1 -mx-1 hover:bg-blue-50 dark:hover:bg-blue-900/20 whitespace-nowrap'}
                                  data-day-date={g.date} data-title={`${eventModal.run.courseTitle} · ${fmtDay(g.date)} (${g.items.length} session${g.items.length === 1 ? '' : 's'})`}
                                  title={eventModal.cancelledBooking ? undefined : 'Drag onto a day to reschedule ALL sessions on this day'}>
                                  📅 {fmtDay(g.date)} · {g.items.length} session{g.items.length === 1 ? '' : 's'}
                                </span>
                                {!eventModal.cancelledBooking && (() => {
                                  const link = g.items.find((it) => it.calendarMatched && it.calendarLink)?.calendarLink;
                                  const matched = g.items.some((it) => it.calendarMatched);
                                  return link ? (
                                    <a href={link} target="_blank" rel="noopener noreferrer" onPointerDown={(e) => e.stopPropagation()}
                                      className="text-[11px] font-normal text-success hover:underline whitespace-nowrap" title="Opens under the class calendar's Google account">On calendar ↗</a>
                                  ) : matched ? (
                                    <span className="text-[11px] font-normal text-success whitespace-nowrap">On calendar</span>
                                  ) : (
                                    <span className="text-[11px] font-normal text-warning whitespace-nowrap">Not on calendar</span>
                                  );
                                })()}
                              </span>
                              {!eventModal.cancelledBooking && <span className="flex items-center gap-2 shrink-0">
                                <input type="date" defaultValue={g.date} onPointerDown={(e) => e.stopPropagation()}
                                  onChange={(e) => { const v = e.target.value; if (v) void rescheduleDayToDate(g.date, g.items, v); }}
                                  className="text-xs border border-strong rounded px-1 py-0.5 dark:bg-gray-700 dark:text-white w-36" title="Reschedule the whole day to any date (works across months)" />
                                <button type="button" onClick={() => cancelWholeDay(g.date, g.items)} className="text-xs text-danger hover:bg-red-50 dark:hover:bg-red-900/20 rounded px-1.5 py-0.5 w-32 text-left whitespace-nowrap" title="Cancel all sessions on this day">✕ Cancel day</button>
                              </span>}
                            </div>
                            <ul>
                              {g.items.map((s, i) => {
                                const sid = String(s.ssgSessionId || s.id || i);
                                const label = `${eventModal.run.courseTitle} · Session ${s.sessionNumber ?? i + 1}`;
                                // Once the session has started: Trainer check-in and the learners'
                                // Present / SSG e-Attendance / Manual Attendance ticks (user rule, 2026-12-14).
                                const att = eventModal.attendance?.[`${g.date}|${to24h(s.startTime)}`];
                                return (
                                  <React.Fragment key={sid}>
                                  <li className="flex items-center justify-between px-3 py-2 text-sm border-t border-default">
                                    {/* Only this label is the draggable item, so the drag mirror shows just the session info. */}
                                    <span className={eventModal.cancelledBooking ? 'text-on-surface' : 'fc-ext-session flex-1 min-w-0 rounded px-1 -mx-1 cursor-grab active:cursor-grabbing hover:bg-blue-50 dark:hover:bg-blue-900/20 text-on-surface'}
                                      data-session-id={sid} data-title={label} title={eventModal.cancelledBooking ? undefined : 'Drag onto a day to reschedule'}>
                                      Session {s.sessionNumber ?? i + 1}
                                      <span className="text-muted"> · {s.startTime || '—'}{s.endTime ? `–${s.endTime}` : ''}{s.modeOfTraining ? ` · ${getModeLabel(s.modeOfTraining).replace(/^\d+\s*-\s*/, '')}` : ''}</span>
                                    </span>
                                    {!eventModal.cancelledBooking && <span className="flex items-center gap-2 ml-2 shrink-0">
                                      <input type="date" defaultValue={convertSsgDateToHtml(s.startDate || '')} onPointerDown={(e) => e.stopPropagation()}
                                        onChange={(e) => { const v = e.target.value; if (v) void rescheduleSessionToDate(s, v); }}
                                        className="text-xs border border-strong rounded px-1 py-0.5 dark:bg-gray-700 dark:text-white w-36" title="Reschedule to any date (works across months)" />
                                      <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={() => cancelOneSession(s)} className="text-xs text-danger hover:bg-red-50 dark:hover:bg-red-900/20 rounded px-1.5 py-0.5 w-32 text-left whitespace-nowrap" title="Cancel this session">✕ Cancel session</button>
                                    </span>}
                                  </li>
                                  {att && (
                                    <li className="px-3 pb-2 pt-1">
                                      <SessionAttendancePanel attendance={att} />
                                    </li>
                                  )}
                                  </React.Fragment>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}
                    {!eventModal.cancelledBooking && <p className="text-xs text-muted mt-2 flex items-center gap-1">
                      About this panel
                      <HelpTip side="left">Shows the LMS (local) trainer/enrolment. Rescheduling pushes the session to SSG; cancelling deletes the session from SSG. (Enrolments stay on the run — see the move flow to change those.)</HelpTip>
                    </p>}
                  </div>

                  {/* Google Calendar attendees — view + confirmation-gated adjust */}
                  {!eventModal.cancelledBooking && <div className="pt-2 border-t border-default">
                    <CalendarAttendeesPanel
                      courseRunId={eventModal.run.courseRunId}
                      onChanged={() => { void refreshModalDetails(); if (range) void fetchRange(range.start, range.end); }}
                    />
                  </div>}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Move class to another run */}
      {moveTarget && (
        <MoveClassModal run={moveTarget} defaultSyncCalendar={syncCalendar} defaultNotify={notifyAttendees}
          onClose={() => setMoveTarget(null)}
          onDone={() => { setEventModal(null); if (range) void fetchRange(range.start, range.end); }}
          showConfirmPopup={showConfirmPopup} showSuccessPopup={showSuccessPopup} showErrorPopup={showErrorPopup} />
      )}

      {/* Calendar-resolution modal (shared, calendar choice only) */}
      <SessionRescheduleModal prompt={reschedulePrompt} />

      {/* Standardized step confirmation (Sync + Notify toggles + email composer) */}
      {stepConfirmNode}

      {/* Pending overlay while a reschedule/cancel/sync is in flight */}
      <ProcessingOverlay show={busy} />

      {/* Popup (confirm / success / error) */}
      {popup.open && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[55] p-4">
          <div className="bg-surface rounded-lg shadow-xl w-full max-w-lg border dark:border-gray-700 p-6 max-h-[90vh] overflow-auto">
            <h3 className={`text-lg font-semibold mb-2 ${popup.type === 'error' ? 'text-danger' : 'text-on-surface'}`}>{popup.title}</h3>
            <p className="text-sm text-on-surface-secondary mb-4 whitespace-pre-line">{popup.message}</p>
            <div className="flex justify-end gap-2">
              {popup.type === 'confirm' && popup.cancelText && (
                <button type="button" onClick={() => { const fn = popup.onCancel; closePopup(); setPendingGhost(null); fn?.(); }} className="px-4 py-2 text-on-surface-secondary hover:bg-surface-hover rounded-md">{popup.cancelText}</button>
              )}
              <button type="button"
                onClick={() => { const fn = popup.onConfirm; closePopup(); if (popup.type === 'confirm' && fn) fn(); }}
                className={`px-4 py-2 rounded-md text-white ${popup.type === 'error' ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}>{popup.confirmText}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InAppCalendar;
