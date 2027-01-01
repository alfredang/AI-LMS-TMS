import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { foldUidPlaceholders } from '../../../lib/attendance/foldPlaceholders';
import { resolveSsgAttendee } from '../../../lib/attendance/linkSsgAttendee';
import { ensureMarkedViaColumn, SSG_MARK_UPSERT_SQL } from '../../../lib/attendance/markSource';
import { sessionIsPastMasking, ssgMarkKey, type MarkClaims } from '../../../lib/attendance/maskedMark';
import { isMaskedValue } from '../../../lib/security/piiMaskRule';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Who set each mark (manual check-in / trainer vs the automated SSG tick): lib/attendance/markSource.ts
  await ensureMarkedViaColumn();
  const client = await pool.connect();
  try {
    if (req.method === 'GET') {
      const { sessionId } = req.query;
      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'sessionId is required' });
      }

      // One row per learner: fold `_uid_` placeholders into the learner's NRIC row first,
      // so a learner who signed in on SSG is not also listed as an absent manual learner.
      try {
        await foldUidPlaceholders(client, String(sessionId));
      } catch (e: any) {
        console.warn('attendance-records: could not fold placeholder rows:', e?.message);
      }

      // Return attendance records — join app_user to get name/email for manually added learners
      const result = await client.query(
        `SELECT ca.nric, ca.user_id, ca.is_present, ca.reason_of_absence, ca.marked_via,
                au.full_name, au.email
         FROM course_attendance ca
         LEFT JOIN app_user au ON au.id = ca.user_id
         WHERE ca.session_id = $1`,
        [sessionId]
      );

      const records = result.rows.map(row => ({
        nric: row.nric || '',
        userId: row.user_id,
        isPresent: row.is_present,
        reasonOfAbsence: row.reason_of_absence || '',
        markedVia: row.marked_via || null,
        fullName: row.full_name || '',
        email: row.email || '',
      }));

      return res.status(200).json({ success: true, data: records });
    }

    if (req.method === 'POST') {
      const { sessionId, records, source } = req.body as {
        sessionId: string;
        // 'ssg': the page's automatic copy of the session's SSG e-attendance. It fills in only rows
        // nobody marked by hand; anything else is the trainer's manual mark and always wins.
        source?: 'ssg';
        // email + fullName come with SSG e-attendance records only (to find the learner's account)
        records: { nric: string; isPresent: boolean; reasonOfAbsence?: string; email?: string; fullName?: string }[];
      };

      if (!sessionId || !Array.isArray(records)) {
        return res.status(400).json({ success: false, error: 'sessionId and records array are required' });
      }

      const classIsOld = await sessionIsPastMasking(client, sessionId);
      await client.query('BEGIN');
      let saved = 0;
      let skipped = 0;
      const claims: MarkClaims = new Map();

      for (const r of records) {
        if (!r.nric) {
          skipped++;
          continue;
        }

        // Resolve user_id: extract from _uid_ prefix (manually added learners) or look up by NRIC
        let userId: string | null = null;
        if (r.nric.startsWith('_uid_')) {
          userId = r.nric.slice(5);
        } else if (!isMaskedValue(r.nric)) { // a mask is not an ID: others can share its last 4, and the row knows its learner
          const lookup = await client.query(
            `SELECT user_id FROM learner_profile WHERE nric = $1 LIMIT 1`,
            [r.nric]
          );
          userId = lookup.rows[0]?.user_id ?? null;
          // SSG e-attendance of a learner who self-registered without an NRIC: find their account,
          // so this row and their placeholder row become one (folded below)
          if (!userId && r.isPresent) {
            userId = await resolveSsgAttendee(client, sessionId, r.nric, r.email, r.fullName);
          }
        }

        // A full NRIC from SSG on an old class belongs to the learner's masked row (lib/attendance/maskedMark.ts)
        const key = r.nric.startsWith('_uid_') || isMaskedValue(r.nric)
          ? r.nric
          : await ssgMarkKey(client, sessionId, r.nric, userId, claims, classIsOld);

        if (source === 'ssg') {
          await client.query(SSG_MARK_UPSERT_SQL, [sessionId, userId, key, !!r.isPresent]);
        } else {
          await client.query(
            `INSERT INTO course_attendance (session_id, nric, user_id, is_present, reason_of_absence, marked_via, updated_at)
             VALUES ($1, $2, $3, $4, $5, 'trainer', NOW())
             ON CONFLICT (session_id, nric)
             DO UPDATE SET is_present = EXCLUDED.is_present,
                           reason_of_absence = EXCLUDED.reason_of_absence,
                           marked_via = 'trainer',
                           user_id = COALESCE(EXCLUDED.user_id, course_attendance.user_id),
                           updated_at = NOW()`,
            [sessionId, key, userId, r.isPresent, r.isPresent ? null : (r.reasonOfAbsence || null)]
          );
        }
        saved++;
      }

      await client.query('COMMIT');

      // SSG e-attendance saved on the NRIC row: drop the same learner's placeholder row.
      let folded = 0;
      try {
        folded = await foldUidPlaceholders(client, sessionId);
      } catch (e: any) {
        console.warn('attendance-records: could not fold placeholder rows:', e?.message);
      }

      const msg = skipped > 0
        ? `Attendance saved (${saved} saved, ${skipped} skipped — missing NRIC)`
        : `Attendance saved successfully (${saved} records).`;
      return res.status(200).json({ success: true, message: msg, folded });
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error) {
    console.error('Error in attendance-records:', error);
    await client.query('ROLLBACK').catch(() => {});
    return res.status(500).json({ success: false, error: 'Internal server error' });
  } finally {
    client.release();
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
