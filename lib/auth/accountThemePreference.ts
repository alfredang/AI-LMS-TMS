import pool from '../db';

/**
 * An account's Light / Dark / System theme choice, stored on
 * `app_user.theme_preference` (the same field the mobile app uses). Every account
 * starts on Light (column default; user rule 2026-12-08). NULL means no choice:
 * the browser keeps its own (Light by default).
 * The web app applies the account's choice at sign-in and saves it whenever the
 * user changes theme, so one choice follows the account across browsers and the app.
 */
export type AccountThemePreference = 'light' | 'dark' | 'system';

export const ACCOUNT_THEME_PREFERENCES: AccountThemePreference[] = ['light', 'dark', 'system'];

export const isAccountThemePreference = (v: unknown): v is AccountThemePreference =>
    typeof v === 'string' && (ACCOUNT_THEME_PREFERENCES as string[]).includes(v);

let columnReady: Promise<unknown> | undefined;
const ensureColumn = () =>
    (columnReady ||= pool
        .query(
            `ALTER TABLE app_user ADD COLUMN IF NOT EXISTS theme_preference text;
             ALTER TABLE app_user ALTER COLUMN theme_preference SET DEFAULT 'light';`,
        )
        .catch((e) => {
            columnReady = undefined;
            throw e;
        }));

/** The account's stored choice, or null when none (or the column is missing). */
export async function readAccountThemePreference(userId: string): Promise<AccountThemePreference | null> {
    try {
        const r = await pool.query('SELECT theme_preference FROM app_user WHERE id = $1', [userId]);
        const v = r.rows[0]?.theme_preference;
        return isAccountThemePreference(v) ? v : null;
    } catch {
        return null;
    }
}

export async function saveAccountThemePreference(userId: string, pref: AccountThemePreference): Promise<void> {
    await ensureColumn();
    await pool.query('UPDATE app_user SET theme_preference = $2, updated_at = now() WHERE id = $1', [userId, pref]);
}
