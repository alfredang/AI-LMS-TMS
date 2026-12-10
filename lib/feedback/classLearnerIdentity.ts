import type { NextApiRequest } from 'next';
import pool from '../db';
import { getAuthedUser } from '../auth/requireRole';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { readTraqomTicket } from '../traqom/scanTicket';

/**
 * The learner filling in a class's public QR form, from what their phone already holds, so
 * the form never asks for their name or email (user rule, 2026-12-10: "since they scan on
 * their phone, all the name and email should be able to auto load").
 *
 * In order:
 *  1. the signed class ticket their attendance check-in saved on the phone (`lmsTraqomTickets`,
 *     lib/traqom/scanTicket.ts, issued by pages/api/public/attendance-checkin.ts), or the one in
 *     the phone app's link; it names their TMS account for this class;
 *  2. the TMS session on the phone, when that account is a member of the class.
 *
 * Returns the account's own name and TMS sign-in email (the one they use to sign in, never a
 * typed one), or null. Only ever returns the caller's own details.
 */
export async function classLearnerIdentity(
  req: NextApiRequest,
  runUuid: string,
  ticket: unknown,
): Promise<{ userId: string; name: string; email: string } | null> {
  let userId = readTraqomTicket(ticket, runUuid);
  if (!userId) {
    const authed = await getAuthedUser(req).catch(() => null);
    if (authed && !authed.isService) {
      await ensureClassMembershipTables();
      const member = await pool.query(
        `SELECT 1 FROM enrollment e WHERE e.course_run_id = $1 AND e.user_id = $2 AND ${classMemberSql('e')} LIMIT 1`,
        [runUuid, authed.id],
      );
      if (member.rowCount) userId = authed.id;
    }
  }
  if (!userId) return null;
  const u = (await pool.query(`SELECT full_name, email FROM app_user WHERE id = $1`, [userId])).rows[0];
  if (!u) return null;
  return { userId, name: String(u.full_name || '').trim(), email: String(u.email || '').trim().toLowerCase() };
}
