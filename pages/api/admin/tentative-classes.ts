import type { NextApiRequest, NextApiResponse } from 'next';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withAuth, type AuthedApiRequest } from '@/lib/auth/withAuth';
import { ensureTentativeClassBookings } from '@/lib/class/tentativeClassBooking';
import pool from '@/lib/db';
import { getLocalYMD } from '@/lib/dateHelpers';
import { currentCourseCodeSql } from '@/lib/google-drive/classFolderRule';
import { createSSGCourseAPI } from '@/lib/ssg/api/course-api';
import { extractCourseRun } from '@/lib/ssg/course-run-response';
import { parseSsgDate } from '@/lib/ssg/courseAvailabilityRules';
import { fetchExistingRunsByDate } from '@/lib/ssg/courseRunDuplicateGuard';
import { CourseRunPublishBusyError } from '@/lib/ssg/courseRunPublishLock';
import { fillBookedRunSessions } from '@/lib/ssg/fillBookedRunSessions';
import { OptionalSelector } from '@/lib/ssg/models/course-runs';
import { getSSGCredentialsService } from '@/lib/ssg/services/credentials-service';

const isoDay = z.iso.date();
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a valid session time.');
const ssgId = z.string().regex(/^\d{1,30}$/, 'Select an SSG course run.');
const venueFields = z.object({
  block: z.string().trim().max(30),
  street: z.string().trim().max(200),
  building: z.string().trim().max(200),
  floor: z.string().trim().regex(/^\d{1,3}$/, 'Enter the venue floor.'),
  unit: z.string().trim().regex(/^\d{1,6}$/, 'Enter the venue unit.'),
  postalCode: z.string().trim().regex(/^\d{6}$/, 'Enter a six-digit Singapore postal code.'),
});
const bookingInput = z.object({
  requestId: z.uuid(),
  courseId: z.uuid(),
  companyName: z.string().trim().min(1, 'Enter the company name.').max(200),
  companyUen: z.string().trim().max(30),
  contactName: z.string().trim().min(1, 'Enter the contact name.').max(200),
  contactEmail: z.string().trim().email().max(254),
  contactPhone: z.string().trim().max(50),
  quantity: z.number().int().min(1).max(10000),
  run: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('existing'), runId: ssgId }),
    z.object({
      kind: z.literal('new'),
      classType: z.enum(['Physical', 'Virtual', 'Hybrid', 'External']),
      venue: venueFields,
      sessions: z.array(z.object({
        date: isoDay, start: clockTime, end: clockTime, mode: z.enum(['1', '5', '8', '9']),
      })).min(1, 'Add at least one teaching session.').max(100),
    }),
  ]),
});
type Booking = z.infer<typeof bookingInput>;
type Api = ReturnType<typeof createSSGCourseAPI>;
type Course = { id: string; title: string; code: string };
type RunDetails = {
  id: string;
  startDate: string;
  endDate: string;
  classType: string;
  venue?: Record<string, unknown>;
  registrationOpening?: string | null;
  registrationClosing?: string | null;
  attendanceId?: string;
};

class BookingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function requireDate(value: unknown): string {
  const iso = parseSsgDate(value);
  if (!iso || !isoDay.safeParse(iso).success) throw new BookingError(502, 'SSG did not return valid run dates.');
  return iso;
}

const todayInSingapore = () => getLocalYMD(new Date());

async function getSsg() {
  const credentials = await getSSGCredentialsService().getSSGCredentials();
  if (!credentials?.uen || !credentials.certificateContent || !credentials.privateKeyContent) {
    throw new BookingError(503, 'SSG credentials are required. Check Company Settings.');
  }
  return { api: createSSGCourseAPI(credentials.ssgApiBaseUrl, credentials), credentials };
}

async function verifyRun(api: Api, course: Course, runId: string): Promise<RunDetails> {
  const result = await api.viewCourseRun(runId, OptionalSelector.YES);
  const run = extractCourseRun(result);
  const courseData = result.data?.course as { referenceNumber?: string; courseReferenceNumber?: string } | undefined;
  const code = courseData?.referenceNumber ?? courseData?.courseReferenceNumber;
  if (result.status !== 200 || result.error?.code || result.error?.message || result.error?.details?.length || !run) {
    throw new BookingError(502, 'Could not verify the selected course run with SSG.');
  }
  if (String(code ?? '').trim().toUpperCase() !== course.code.toUpperCase()) {
    throw new BookingError(409, 'The selected SSG run belongs to a different course reference.');
  }
  const status = String(run.status?.description ?? run.status ?? run.courseRunStatus?.description ?? run.courseRunStatus ?? '');
  if (run.deleted === true || /cancel|delet/i.test(status)) {
    throw new BookingError(409, 'This SSG run has been cancelled or deleted.');
  }
  const startDate = requireDate(run.courseDates?.start ?? run.courseStartDate);
  const endDate = requireDate(run.courseDates?.end ?? run.courseEndDate);
  if (startDate < todayInSingapore()) throw new BookingError(409, 'Choose a run starting today or later.');
  const mode = String(run.modeOfTraining?.code ?? run.modeOfTraining ?? '');
  return {
    id: runId, startDate, endDate, venue: run.venue, classType: ['2', '9'].includes(mode) ? 'Virtual' : 'Physical',
    registrationOpening: parseSsgDate(run.registrationDates?.opening ?? run.registrationOpeningDate),
    registrationClosing: parseSsgDate(run.registrationDates?.closing ?? run.registrationClosingDate),
    attendanceId: typeof run.qrCodeLink === 'string' ? run.qrCodeLink.split('/').at(-1) : undefined,
  };
}

async function saveBooking(db: PoolClient, booking: Booking, course: Course, run: RunDetails, staffId: string | null) {
  await db.query('BEGIN');
  try {
    const venue = run.venue ?? {};
    const { rows: [saved] } = await db.query<{ id: string }>(`
      INSERT INTO course_run (course_id, course_run_id, start_date, end_date, class_status, class_type,
                              venue_block, venue_street, venue_building, venue_floor, venue_unit, venue_postal_code,
                              registration_opening_date, registration_closing_date, digital_attendance_id)
      VALUES ($1, $2, $3, $4, 'Pending', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (course_id, course_run_id) DO NOTHING RETURNING id
    `, [course.id, run.id, run.startDate, run.endDate, run.classType, venue.block, venue.street,
      venue.building, venue.floor, venue.unit, venue.postalCode,
      run.registrationOpening, run.registrationClosing, run.attendanceId]);
    const { rows: [existing] } = saved ? { rows: [] } : await db.query<{ id: string; available: boolean }>(`
      SELECT id, (is_deleted IS NOT TRUE AND class_status IS DISTINCT FROM 'Cancelled') AS available
        FROM course_run WHERE course_id = $1 AND course_run_id = $2 FOR UPDATE
    `, [course.id, run.id]);
    const runUuid = saved?.id ?? (existing?.available ? existing.id : undefined);
    if (!runUuid) throw new BookingError(409, 'This run is cancelled or deleted in TMS. Select another run.');
    await db.query(`
      INSERT INTO tentative_class_booking
        (id, course_run_uuid, company_name, company_uen, contact_name, contact_email, contact_phone, quantity, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `, [booking.requestId, runUuid, booking.companyName, booking.companyUen, booking.contactName,
      booking.contactEmail.toLowerCase(), booking.contactPhone, booking.quantity, staffId]);
    await db.query('COMMIT');
    return { runUuid, runId: run.id, startDate: run.startDate };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function refreshSchedule(api: Api, course: Course, runId: string, runUuid: string) {
  try {
    const result = await api.viewCourseSessions(course.code, runId, OptionalSelector.YES);
    const data = result.data as { sessions?: unknown; result?: { sessions?: unknown } } | undefined;
    const sessions = data?.sessions ?? data?.result?.sessions;
    if (result.status === 200 && !result.error?.code && !result.error?.message && Array.isArray(sessions) && sessions.length) {
      if (await fillBookedRunSessions(pool, runUuid, sessions, 'tentative')) return undefined;
    }
  } catch (error) {
    console.error('Tentative class session sync failed:', runId, error);
  }
  const { rows: [schedule] } = await pool.query(`
    SELECT 1 FROM course_session WHERE course_run_id = $1 AND deleted IS NOT TRUE
      AND NULLIF(BTRIM(start_date), '') IS NOT NULL LIMIT 1
  `, [runUuid]);
  return schedule ? undefined : 'The booking is saved. Admin Calendar will show an all-day span until SSG sessions are available.';
}

async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  try {
    if (req.method === 'GET' && req.query.courseId === undefined) {
      const { rows: courses } = await pool.query<Course>(`
        SELECT c.id, c.title, ${currentCourseCodeSql()} AS code FROM course c
         WHERE ${currentCourseCodeSql()} ILIKE 'TGS-%'
         ORDER BY c.title, code
      `);
      return res.json({ courses });
    }
    const booking = req.method === 'POST' ? bookingInput.parse(req.body) : null;
    const courseId = booking?.courseId ?? z.uuid().parse(req.query.courseId);
    const { rows: [course] } = await pool.query<Course>(`
      SELECT c.id, c.title, ${currentCourseCodeSql()} AS code FROM course c
       WHERE c.id = $1 AND ${currentCourseCodeSql()} ILIKE 'TGS-%'
    `, [courseId]);
    if (!course) throw new BookingError(404, 'Select an SSG-funded course from TMS.');
    const { api, credentials } = await getSsg();

    if (!booking) {
      const byDate = await fetchExistingRunsByDate(api, course.code, credentials.uen);
      const { rows: unavailable } = await pool.query<{ id: string }>(`
        SELECT course_run_id AS id FROM course_run WHERE course_id = $1 AND (is_deleted OR class_status = 'Cancelled')
      `, [courseId]);
      const blocked = new Set(unavailable.map(({ id }) => id));
      const today = todayInSingapore();
      const runs = [...byDate].flatMap(([dates, ids]) => {
        const [startDate, endDate] = dates.split('|');
        return startDate >= today ? ids.split('/').filter(id => ssgId.safeParse(id).success && !blocked.has(id))
          .map(id => ({ id, startDate, endDate })) : [];
      }).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
      return res.json({ runs });
    }

    await ensureTentativeClassBookings();
    const selected = booking.run;
    const staffId = req.authUser?.isService ? null : req.authUser?.id ?? null;
    const saved = await api.withCourseRunPublisher(course.code, OptionalSelector.NO, async (publish, db) => {
      const { rows: [previous] } = await db.query<{ runUuid: string; runId: string; startDate: string; courseId: string }>(`
        SELECT cr.id AS "runUuid", cr.course_run_id AS "runId", cr.start_date::text AS "startDate", cr.course_id AS "courseId"
          FROM tentative_class_booking b JOIN course_run cr ON cr.id = b.course_run_uuid
         WHERE b.id = $1
      `, [booking.requestId]);
      if (previous) {
        if (previous.courseId !== course.id) throw new BookingError(409, 'This booking was already saved for another course.');
        const { runUuid, runId, startDate } = previous;
        return { runUuid, runId, startDate };
      }
      if (selected.kind === 'existing') {
        return saveBooking(db, booking, course, await verifyRun(api, course, selected.runId), staffId);
      }
      if (!credentials.encryptionKey) throw new BookingError(503, 'SSG publishing needs an encryption key in Company Settings.');

      const sessions = [...selected.sessions].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
      const today = todayInSingapore();
      const startDate = sessions[0].date;
      const endDate = sessions[sessions.length - 1].date;
      if (startDate < today) throw new BookingError(400, 'The first session must start today or later.');
      for (const [i, session] of sessions.entries()) {
        const preceding = sessions[i - 1];
        if (session.end <= session.start || (preceding?.date === session.date && preceding.end > session.start)) {
          throw new BookingError(400, 'Check session times. Each session must end after it starts and sessions cannot overlap.');
        }
      }

      // A matching course and start date identifies the same class even when its end date differs.
      const existing = await fetchExistingRunsByDate(api, course.code, credentials.uen);
      const sameStart = [...existing].filter(([dates]) => dates.startsWith(`${startDate}|`)).map(([, ids]) => ids);
      if (sameStart.length) {
        throw new BookingError(409, `SSG already has a run starting on ${startDate} (${sameStart.join(', ')}). Select that run to save the booking.`);
      }
      const { rows: [provider] } = await db.query<{ company_email: string }>(
        'SELECT company_email FROM training_provider ORDER BY created_at LIMIT 1',
      );
      if (!provider?.company_email) throw new BookingError(503, 'Set the company email in Company Settings before publishing a run.');
      const dayNumber = (date: string) => Number(date.replace(/-/g, ''));
      const dayBefore = new Date(Date.parse(startDate) - 86400000).toISOString().slice(0, 10);
      const closing = dayBefore > today ? dayBefore : today;
      const venue = { ...selected.venue, room: '' };
      const result = await publish([{
        sequenceNumber: 1,
        registrationDates: { opening: dayNumber(today), closing: dayNumber(closing) },
        courseDates: { start: dayNumber(startDate), end: dayNumber(endDate) },
        scheduleInfoType: { code: '01', description: 'Description' },
        scheduleInfo: 'Contact the training provider for course schedule details.',
        venue,
        modeOfTraining: sessions[0].mode,
        courseAdminEmail: provider.company_email,
        courseVacancy: { code: 'A', description: 'Available' },
        registeredUserCount: 0,
        sessions: sessions.map(session => ({
          startDate: session.date.replace(/-/g, ''), endDate: session.date.replace(/-/g, ''),
          startTime: session.start, endTime: session.end, modeOfTraining: session.mode, venue,
        })),
      }]);
      if (result.status < 200 || result.status >= 300 || result.error?.code || result.error?.message || result.error?.details?.length) {
        throw new BookingError(502, result.error?.details?.[0]?.message || result.error?.message || 'SSG did not confirm the new run.');
      }
      const data = result.data as any;
      const runId = String(data?.course?.runs?.[0]?.runId ?? data?.data?.course?.runs?.[0]?.runId
        ?? data?.runs?.[0]?.runId ?? data?.runs?.[0]?.id ?? data?.runId ?? '');
      if (!ssgId.safeParse(runId).success) {
        throw new BookingError(502, 'SSG did not return a run ID. Reload the run list and check whether it was created before trying again.');
      }
      try {
        return await saveBooking(db, booking, course, {
          id: runId, startDate, endDate, venue, classType: selected.classType,
          registrationOpening: today, registrationClosing: closing,
        }, staffId);
      } catch (error) {
        console.error('Tentative booking local save failed after publishing', runId, error);
        throw new BookingError(503, `SSG created run ${runId}. Reload the run list and select it to finish saving the booking.`);
      }
    });
    const warning = await refreshSchedule(api, course, saved.runId, saved.runUuid).catch(() =>
      'The booking is saved. The session schedule could not be refreshed.');
    return res.json({ ...saved, warning });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message ?? 'Check the booking details.' });
    if (error instanceof BookingError || error instanceof CourseRunPublishBusyError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Tentative class booking error:', error);
    return res.status(502).json({ error: 'Could not load or save the booking. Reload the run list before retrying.' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
