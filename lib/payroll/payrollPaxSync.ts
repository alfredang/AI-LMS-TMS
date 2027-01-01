/**
 * Before payroll counts a class's attendees, copy the class's SSG e-attendance into the TMS
 * (the same sync the attendance sheet uses, lib/ssg/syncRunSsgAttendance.ts). It reads
 * TPGateway and writes only the TMS attendance table; nothing on TPGateway changes, and no
 * payout is touched. Used by the class-completed trigger, the payroll sanity check and the
 * pax recalculation (lib/payroll/payrollPaxRule.ts).
 */
import pool from '../db';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { createSsgSyncClients, syncRunSsgAttendance, SsgSyncClients } from '../ssg/syncRunSsgAttendance';

export interface PayrollAttendanceSync {
  synced: boolean;
  errors: string[];
}

export async function syncClassAttendanceForPayroll(
  courseRunUuid: string,
  clients?: SsgSyncClients,
): Promise<PayrollAttendanceSync> {
  try {
    const q = await pool.query(
      `SELECT cr.id AS uuid, cr.course_run_id AS ssg_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, cr.digital_attendance_id,
              (cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date) AS in_progress
         FROM course_run cr JOIN course c ON c.id = cr.course_id
        WHERE cr.id = $1 AND cr.course_run_id IS NOT NULL AND c.course_code IS NOT NULL`,
      [courseRunUuid],
    );
    const r = q.rows[0];
    if (!r) return { synced: false, errors: ['class has no TPGateway run ID or course code'] };
    // The SSG app this tenant uses by default (Company Settings), never a value fixed in code.
    const app = (await pool.query(`SELECT ssg_default_app FROM training_provider ORDER BY id LIMIT 1`)).rows[0]?.ssg_default_app || 'app1';
    const res = await syncRunSsgAttendance(
      { uuid: r.uuid, ssgRunId: r.ssg_run_id, courseCode: r.course_code, digitalAttendanceId: r.digital_attendance_id, inProgress: !!r.in_progress },
      clients ?? (await createSsgSyncClients(app)),
      { pauseMs: 200 },
    );
    return { synced: true, errors: res.errors };
  } catch (e) {
    return { synced: false, errors: [e instanceof Error ? e.message : 'unknown error'] };
  }
}
