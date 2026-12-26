/**
 * Keep what a learner tells us on their TMS account (user rule, 2026-12-13).
 *
 * When a learner checks in (digital attendance QR) or is imported from a Google
 * Calendar guest list, the name, email and phone they give are captured on the
 * account they already have, never on a second one:
 *   - name: filled when the account has none, or only a placeholder (an email, a
 *     name made from the email, "Learner"); a real name is never overwritten;
 *   - email: an address the account does not have yet is added to
 *     app_user.additional_emails, so every later lookup finds this account
 *     (the primary email is never changed); skipped when another account uses it,
 *     and never on an account that also has a trainer or staff role;
 *   - phone: saved to learner_profile.tel when none is saved (never overwritten);
 *   - NRIC: from the SSG enrolment, when the profile has none (a masked one, Data Sanitisation, counts as none).
 */
import pool from '../db';
import { isEmailAddress, isPlaceholderName } from '../email/fundedClassEmailRule';
import { maskedValueSql } from '../security/piiMaskRule';

export interface CaptureResult { name: boolean; email: boolean; phone: boolean; nric: boolean }

export async function captureLearnerDetails(
  userId: string,
  input: { name?: string | null; email?: string | null; phone?: string | null; nric?: string | null },
): Promise<CaptureResult> {
  const out: CaptureResult = { name: false, email: false, phone: false, nric: false };
  const acct = (await pool.query(
    `SELECT au.full_name, LOWER(TRIM(au.email)) AS email, LOWER(TRIM(au.secondary_email)) AS email2,
            COALESCE(au.additional_emails, '{}') AS more,
            CASE WHEN ${maskedValueSql('lp.tel')} THEN NULL ELSE lp.tel END AS tel,
            CASE WHEN ${maskedValueSql('lp.nric')} THEN NULL ELSE NULLIF(TRIM(lp.nric), '') END AS nric,
            EXISTS (SELECT 1 FROM user_role_map rm WHERE rm.user_id = au.id AND rm.role::text <> 'Learner') AS staff
       FROM app_user au LEFT JOIN learner_profile lp ON lp.user_id = au.id
      WHERE au.id = $1`,
    [userId],
  )).rows[0];
  if (!acct) return out;
  const known: string[] = [acct.email, acct.email2, ...(acct.more || []).map((x: string) => String(x).trim().toLowerCase())].filter(Boolean);

  const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (name.length >= 2 && !name.includes('@') && isPlaceholderName(acct.full_name, known)) {
    await pool.query(`UPDATE app_user SET full_name = $2, updated_at = NOW() WHERE id = $1`, [userId, name]);
    out.name = true;
  }

  const email = String(input.email ?? '').trim().toLowerCase();
  if (isEmailAddress(email) && !known.includes(email) && !acct.staff) {
    const taken = (await pool.query(
      `SELECT 1 FROM app_user
        WHERE id <> $1 AND (LOWER(email) = $2 OR LOWER(secondary_email) = $2
              OR $2 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(additional_emails, '{}')) AS x))
        LIMIT 1`,
      [userId, email],
    )).rowCount;
    if (!taken) {
      await pool.query(
        `UPDATE app_user SET additional_emails = array_append(COALESCE(additional_emails, '{}'), $2), updated_at = NOW()
          WHERE id = $1 AND NOT ($2 = ANY (COALESCE(additional_emails, '{}')))`,
        [userId, email],
      );
      out.email = true;
    }
  }

  const phone = String(input.phone ?? '').replace(/\D+/g, '');
  if (phone.length >= 8 && !String(acct.tel || '').trim()) {
    await pool.query(
      `INSERT INTO learner_profile (user_id, tel) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET tel = CASE WHEN ${maskedValueSql('learner_profile.tel')} THEN EXCLUDED.tel
                                                        ELSE COALESCE(NULLIF(learner_profile.tel, ''), EXCLUDED.tel) END`,
      [userId, phone],
    );
    out.phone = true;
  }

  const nric = String(input.nric ?? '').trim().toUpperCase();
  if (/^[STFGM]\d{7}[A-Z]$/.test(nric) && !acct.nric) {
    await pool.query(
      `INSERT INTO learner_profile (user_id, nric) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET nric = CASE WHEN ${maskedValueSql('learner_profile.nric')} THEN EXCLUDED.nric
                                                         ELSE COALESCE(NULLIF(TRIM(learner_profile.nric), ''), EXCLUDED.nric) END`,
      [userId, nric],
    );
    out.nric = true;
  }
  return out;
}
