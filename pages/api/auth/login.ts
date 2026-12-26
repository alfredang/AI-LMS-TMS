import { NextApiRequest, NextApiResponse } from 'next';
import { cors } from '../../../lib/cors';
import { randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import pool from '../../../lib/db';
import { getTrainingPartnerIdentifiers } from '../../../lib/trainingPartnerIdentifiers';
import { isPayrollEnabled } from '../../../lib/payroll/featureFlag';
import { createSession, pruneExpiredSessions } from '../../../lib/auth/session';
import { attemptsUsedUp, countAttempt } from '../../../lib/auth/attemptLimit';
import { SIGN_IN_LIMITS, cleanEmail, clientAddress } from '../../../lib/auth/attemptLimitRule';
import { OTP_MESSAGES, redeemSignInCode } from '../../../lib/auth/otpSignIn';
import { redeemTemporaryPassword } from '../../../lib/auth/temporaryPassword';
import { readAccountThemePreference, AccountThemePreference } from '../../../lib/auth/accountThemePreference';


interface LoginRequest {
  email: string;
  password?: string;
  otp?: string;
  role?: string; // Make role optional as it will be determined automatically
  loginType: 'password' | 'otp';
}

interface LoginResponse {
  success: boolean;
  data?: {
    user: {
      id: string;
      email: string;
      fullName: string;
      profilePictureUrl?: string;
      role: string;
      roles: string[]; // All roles the user has
      themePreference?: AccountThemePreference | null;
    };
    role: string; // Primary/selected role
    roles: string[]; // All available roles for role selection
    token?: string;
    forcePasswordChange?: boolean;
    requiresProfileSetup?: boolean;
  };
  error?: string;
}

// A hash no password matches, compared when there is no account.
const NO_ACCOUNT_HASH = bcrypt.hashSync(randomBytes(24).toString('hex'), 10);
const WRONG_PASSWORD = 'Invalid email or password. If you have not set a password, please sign in with an OTP.';

async function handler(req: NextApiRequest, res: NextApiResponse<LoginResponse>) {
  // Handle CORS
  if (cors(req, res)) {
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { password, otp, loginType }: LoginRequest = req.body || {};
  const email = cleanEmail(req.body?.email);
  const address = clientAddress(req.headers, req.socket?.remoteAddress);
  const tp = await getTrainingPartnerIdentifiers();

  if (!email || !loginType) {
    return res.status(400).json({
      success: false,
      error: 'Missing required fields: email and loginType'
    });
  }

  if (loginType !== 'password' && loginType !== 'otp') {
    return res.status(400).json({ success: false, error: 'Unknown sign-in method' });
  }

  if (loginType === 'password' && (!password || typeof password !== 'string')) {
    return res.status(400).json({
      success: false,
      error: 'Password is required for password login'
    });
  }

  if (loginType === 'otp' && (!otp || typeof otp !== 'string')) {
    return res.status(400).json({
      success: false,
      error: 'OTP is required for OTP login'
    });
  }

  try {
    console.log(`🔐 Login attempt for email: ${email}, type: ${loginType}`);

    // Check if DATABASE_URL is configured
    if (!process.env.DATABASE_URL) {
      console.error('❌ DATABASE_URL environment variable is not set');
      return res.status(500).json({
        success: false,
        error: 'Database configuration error. Please check environment variables.'
      });
    }

    // Check once whether secondary_email column exists (safety net before migration is run)
    const colCheck = await pool.query(`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'app_user' AND column_name = 'secondary_email'
    `);
    const hasSecondaryEmail = colCheck.rows.length > 0;

    // Handle different login types
    if (loginType === 'password') {
      const passwordKey = `password-wrong:${email}`;
      const addressKey = `sign-in-wrong:${address}`;
      if (
        (await attemptsUsedUp(passwordKey, SIGN_IN_LIMITS.passwordWrongPerEmail)) ||
        (await attemptsUsedUp(addressKey, SIGN_IN_LIMITS.wrongPerIp))
      ) {
        return res.status(429).json({
          success: false,
          error: 'Too many wrong passwords. Please wait 15 minutes, or sign in with an OTP instead.'
        });
      }

      // For password login, user MUST exist
      const userQuery = hasSecondaryEmail
        ? `SELECT id, email, password_hash as password, full_name, profile_picture_url, account_status
           FROM public.app_user WHERE LOWER(email) = LOWER($1) OR LOWER(secondary_email) = LOWER($1)
              OR LOWER($1) = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(additional_emails, '{}')) AS x)
           ORDER BY (LOWER(email) = LOWER($1)) DESC LIMIT 1`
        : `SELECT id, email, password_hash as password, full_name, profile_picture_url, account_status
           FROM public.app_user WHERE LOWER(email) = LOWER($1)`;
      const userResult = await pool.query(userQuery, [email]);

      // The same answer, after the same work, whether or not the account exists.
      const user = userResult.rows[0];
      const isPasswordValid = await bcrypt.compare(password as string, user?.password || NO_ACCOUNT_HASH);
      if (
        !(user?.password && isPasswordValid) &&
        !(user?.account_status === 'active' && (await redeemTemporaryPassword(user.id, password as string)))
      ) {
        await countAttempt(passwordKey, SIGN_IN_LIMITS.passwordWrongPerEmail);
        await countAttempt(addressKey, SIGN_IN_LIMITS.wrongPerIp);
        return res.status(401).json({ success: false, error: WRONG_PASSWORD });
      }

      // Check if account is disabled
      if (user.account_status !== 'active') {
        console.log('Password sign-in refused: account disabled');
        return res.status(403).json({
          success: false,
          error: `Your account has been disabled. Please contact ${tp.name || 'your training provider'} to request reactivation.`
        });
      }

    } else if (loginType === 'otp') {
      // For OTP login, verify OTP first, then create user if needed
      // First check if OTP login is enabled for the training provider
      const settingsQuery = `
        SELECT enable_otp_login
        FROM training_provider
        LIMIT 1
      `;
      const settingsResult = await pool.query(settingsQuery);

      if (settingsResult.rows.length > 0 && !settingsResult.rows[0].enable_otp_login) {
        console.log(`❌ OTP login is disabled for training provider`);
        return res.status(401).json({
          success: false,
          error: 'OTP login is not enabled'
        });
      }

      // One place checks a code: limited tries, then the code is void; a code signs in once.
      const checked = await redeemSignInCode(email, otp, address);
      if (checked !== 'ok') {
        return res.status(checked === 'too_many' ? 429 : 401).json({ success: false, error: OTP_MESSAGES[checked] });
      }
    }

    // After authentication, check if user exists (or create for OTP login)
    const userQuery2 = hasSecondaryEmail
      ? `SELECT id, email, password_hash as password, full_name, profile_picture_url, account_status
         FROM public.app_user WHERE LOWER(email) = LOWER($1) OR LOWER(secondary_email) = LOWER($1)
              OR LOWER($1) = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(additional_emails, '{}')) AS x)
           ORDER BY (LOWER(email) = LOWER($1)) DESC LIMIT 1`
      : `SELECT id, email, password_hash as password, full_name, profile_picture_url, account_status
         FROM public.app_user WHERE LOWER(email) = LOWER($1)`;
    const userResult = await pool.query(userQuery2, [email]);

    let user: any;
    let requiresProfileSetup = false;

    if (userResult.rows.length === 0 && loginType === 'otp') {
      // Create new user for OTP login (similar to OAuth flow)
      console.log(`🆕 Creating new user via OTP login: ${email}`);

      const insertQuery = `
        INSERT INTO public.app_user (
          email,
          full_name,
          password,
          password_hash
        )
        VALUES ($1, $2, NULL, NULL)
        RETURNING id, email, full_name, profile_picture_url, account_status
      `;

      const insertResult = await pool.query(insertQuery, [
        email,
        email.split('@')[0] // Use email prefix as default name
      ]);

      user = insertResult.rows[0];

      // Assign default "Learner" role to new OTP users
      await pool.query(`
        INSERT INTO public.user_role_map (user_id, role)
        VALUES ($1, 'Learner')
      `, [user.id]);

      console.log(`✅ Created new user and assigned Learner role: ${email}`);
      requiresProfileSetup = true;
    } else {
      user = userResult.rows[0];

      // Check if account is disabled (for existing users)
      if (user.account_status !== 'active') {
        console.log(`❌ Account disabled for user: ${email}`);
        return res.status(403).json({
          success: false,
          error: `Your account has been disabled. Please contact ${tp.name || 'your training provider'} to request reactivation.`
        });
      }
    }

    // Get ALL user roles from user_role_map table
    const rolesQuery = `
      SELECT role FROM public.user_role_map
      WHERE user_id = $1
      ORDER BY
        CASE role
          WHEN 'Learner' THEN 1
          WHEN 'Trainer' THEN 2
          WHEN 'Developer' THEN 3
          WHEN 'Admin' THEN 4
          WHEN 'Finance' THEN 5
          WHEN 'Training Provider' THEN 6
          ELSE 7
        END
    `;

    const rolesResult = await pool.query(rolesQuery, [user.id]);

    // Filter out tenant-disabled roles (Payroll is opt-in per training_provider)
    const payrollEnabled = await isPayrollEnabled();
    const dbRoleStrings = rolesResult.rows
      .map((row: { role: string }) => row.role)
      .filter((r) => payrollEnabled || r !== 'Payroll');

    // Convert database roles to lowercase for consistency
    const userRoles: string[] = dbRoleStrings.map((dbRole: string) => {
      if (dbRole === 'Training Provider') return 'trainingProvider';
      return dbRole.toLowerCase();
    });

    // If no roles found in user_role_map, default to learner
    if (userRoles.length === 0) {
      userRoles.push('learner');
    }

    // Primary role is the first one (highest priority based on ORDER BY)
    const primaryRole = userRoles[0];

    console.log(`✅ User roles determined: ${userRoles.join(', ')}, primary: ${primaryRole}`);

    // Check if forced password change is needed:
    // 1. Per-user flag (admin reset or forgot password)
    // 2. Global setting (force first password change when using default password)
    let forcePasswordChange = false;
    if (loginType === 'password') {
      // Check per-user must_change_password flag first
      try {
        const flagResult = await pool.query('SELECT must_change_password FROM app_user WHERE id = $1', [user.id]);
        if (flagResult.rows.length > 0 && flagResult.rows[0].must_change_password) {
          forcePasswordChange = true;
          console.log(`🔐 User ${email} has must_change_password flag set`);
        }
      } catch (e) {
        // Column may not exist yet, skip
      }

      // Also check global force_first_password_change setting
      if (!forcePasswordChange) {
        try {
          const tpSettingsQuery = `SELECT force_first_password_change, default_password FROM training_provider LIMIT 1`;
          const tpSettings = await pool.query(tpSettingsQuery);
          if (tpSettings.rows.length > 0 && tpSettings.rows[0].force_first_password_change) {
            const defaultPwd = tpSettings.rows[0].default_password;
            if (defaultPwd) {
              const isDefaultPassword = await bcrypt.compare(defaultPwd, user.password);
              if (isDefaultPassword) {
                forcePasswordChange = true;
                console.log(`🔐 User ${email} still has default password, forcing change`);
              }
            }
          }
        } catch (e) {
          // Column may not exist yet, skip
        }
      }
    }

    // The account's Light / Dark / System choice (shared with the mobile app);
    // the browser applies it at sign-in. NULL = no choice, the browser keeps its own.
    const themePreference = await readAccountThemePreference(user.id);

    // Issue a real server-side session token (opaque, hashed at rest).
    const sessionToken = await createSession(user.id);
    pruneExpiredSessions();

    // Successful login response
    const loginResponse = {
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name || 'Unknown User',
          profilePictureUrl: user.profile_picture_url,
          role: primaryRole,
          roles: userRoles,
          themePreference
        },
        role: primaryRole,
        roles: userRoles,
        token: sessionToken,
        forcePasswordChange,
        requiresProfileSetup
      }
    };

    console.log(`✅ Login successful for user: ${email}, roles: ${userRoles.join(', ')}`);
    return res.status(200).json(loginResponse);

  } catch (error: any) {
    console.error('❌ Login error:', error);

    // Check for specific database connection errors
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
      return res.status(500).json({
        success: false,
        error: 'Unable to connect to database. Please try again later.'
      });
    }

    if (error.code === 'ETIMEDOUT') {
      return res.status(500).json({
        success: false,
        error: 'Database connection timed out. Please try again.'
      });
    }

    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

export default handler;