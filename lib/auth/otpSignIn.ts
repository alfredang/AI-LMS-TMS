import { createHash, timingSafeEqual } from 'crypto';
import pool from '../db';
import { attemptsUsedUp, countAttempt } from './attemptLimit';
import { SIGN_IN_LIMITS } from './attemptLimitRule';

export type OtpCheck = 'ok' | 'none' | 'wrong' | 'void' | 'too_many';

function same(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest()
  );
}

/**
 * Check a sign-in code and use it up. The one place a code in otp_codes is
 * checked: each code takes a limited number of tries, then it is void, and a
 * code signs in once only.
 */
export async function redeemSignInCode(emailInput: string, typed: unknown, address: string): Promise<OtpCheck> {
  const email = emailInput.trim().toLowerCase();
  const code = String(typed ?? '').trim();
  const emailKey = `otp-wrong:${email}`;
  const addressKey = `sign-in-wrong:${address}`;
  if (await attemptsUsedUp(emailKey, SIGN_IN_LIMITS.otpWrongPerEmail)) return 'too_many';
  if (await attemptsUsedUp(addressKey, SIGN_IN_LIMITS.wrongPerIp)) return 'too_many';

  const found = await pool.query(
    `SELECT id, otp_code FROM public.otp_codes
      WHERE LOWER(email) = $1 AND used = FALSE AND expires_at > NOW()
      ORDER BY created_at DESC LIMIT 1`,
    [email]
  );
  const held = found.rows[0];
  if (!held) return 'none';

  // Every try counts before the code is compared, so tries sent at the same time cannot pass the limit.
  const overLimit = await countAttempt(`otp-code:${held.id}`, SIGN_IN_LIMITS.otpWrongPerCode);
  if (overLimit) {
    await pool.query(`UPDATE public.otp_codes SET used = TRUE WHERE id = $1`, [held.id]);
    return 'void';
  }

  if (!same(code, String(held.otp_code))) {
    await countAttempt(emailKey, SIGN_IN_LIMITS.otpWrongPerEmail);
    await countAttempt(addressKey, SIGN_IN_LIMITS.wrongPerIp);
    if (await attemptsUsedUp(`otp-code:${held.id}`, SIGN_IN_LIMITS.otpWrongPerCode)) {
      await pool.query(`UPDATE public.otp_codes SET used = TRUE WHERE id = $1`, [held.id]);
      return 'void';
    }
    return 'wrong';
  }

  const used = await pool.query(
    `UPDATE public.otp_codes SET used = TRUE WHERE id = $1 AND used = FALSE RETURNING id`,
    [held.id]
  );
  return used.rowCount ? 'ok' : 'none';
}

export const OTP_MESSAGES: Record<Exclude<OtpCheck, 'ok'>, string> = {
  none: 'OTP has expired or is invalid. Please request a new one.',
  wrong: 'Invalid OTP',
  void: 'Too many wrong tries, so this OTP no longer works. Please request a new one.',
  too_many: 'Too many wrong tries. Please wait 15 minutes, then request a new OTP.',
};
