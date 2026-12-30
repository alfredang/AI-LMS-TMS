import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { withAuth } from '../../../lib/auth/withAuth';
import { refusePasswordsWhenOff } from '../../../lib/auth/signInPolicy';
import { TEMP_PASSWORD_HOURS, newTemporaryPassword, saveTemporaryPassword } from '../../../lib/auth/temporaryPassword';

/**
 * Reset a user's password: the old one stops working, every session ends, and the
 * administrator is shown a temporary one, once, to give to the person.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (await refusePasswordsWhenOff(res)) return;

  const { userId } = req.body || {};
  if (!userId || typeof userId !== 'string') {
    return res.status(400).json({ success: false, error: 'userId is required' });
  }

  try {
    const user = (await pool.query('SELECT id, email, full_name FROM app_user WHERE id::text = $1', [userId])).rows[0];
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const temporaryPassword = newTemporaryPassword();
    await saveTemporaryPassword(user.id, temporaryPassword);
    await pool.query('UPDATE app_user SET password = NULL, password_hash = NULL, updated_at = now() WHERE id = $1', [user.id]);
    await pool.query('DELETE FROM user_session WHERE user_id = $1', [user.id]);

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      temporaryPassword,
      message: `Temporary password for ${user.full_name || user.email}: ${temporaryPassword} (shown once, works once, for ${TEMP_PASSWORD_HOURS / 24} days). They choose their own password after signing in, or sign in with an OTP.`
    });
  } catch (error) {
    console.error('Admin reset password failed:', (error as Error)?.message);
    return res.status(500).json({ success: false, error: 'Failed to reset password' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
