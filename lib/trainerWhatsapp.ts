import pool from './db';

/**
 * WhatsApp nudges for trainer invitations/reminders — queue side.
 *
 * The LMS never talks to WhatsApp directly. Per the architecture invariant
 * (only the LMS touches the DB; every other system integrates over the HTTPS
 * API), the email senders QUEUE a notification row here, and the OpenClaw
 * agent (Tael) polls /api/external/whatsapp-notifications with its x-api-key,
 * delivers each message from the WhatsApp Business number +65 8866 6375, and
 * POSTs the outcome back. Rows therefore go:
 *
 *   pending → sent | failed        (reported by the agent)
 *   no_phone                       (trainer has no usable number on file)
 *
 * Queued fire-and-forget from the invitation sender and the 3-day
 * reminder — a failure here never blocks the email path.
 */

export type TrainerWhatsAppKind = 'invitation' | 'reminder';

export async function ensureTrainerWhatsappTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS trainer_whatsapp_notification (
      id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
      course_run_id UUID REFERENCES course_run(id) ON DELETE CASCADE,
      trainer_name TEXT NOT NULL,
      trainer_email TEXT,
      trainer_phone TEXT,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sent_at TIMESTAMPTZ
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_trainer_whatsapp_status
     ON trainer_whatsapp_notification(status, created_at)`
  );
  // Stamped when a row is RELEASED to the agent (dispatch mode). The
  // Facebook-safety rate limits (max 5/day, 15 min apart) are computed from
  // this timestamp so every release counts, whatever its final outcome.
  await pool.query(
    `ALTER TABLE trainer_whatsapp_notification ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ`
  );
  // The specific class date this reminder is for. A multi-week recurring run
  // (one course_run, several course_session dates weeks apart) needs one
  // reminder per session block, not just one ever — without this, the old
  // (run, trainer)-only dedup below silently ate every reminder after the
  // run's first block. NULL on rows written before this column existed.
  await pool.query(
    `ALTER TABLE trainer_whatsapp_notification ADD COLUMN IF NOT EXISTS class_date DATE`
  );
}

/**
 * HARD anti-ban limits for the WhatsApp Business number (+65 8866 6375).
 * Facebook can ban numbers that blast messages, so the dispatch endpoint
 * enforces per-CHANNEL daily caps + sending windows, and a GLOBAL minimum
 * gap between any two releases (both channels share the same number).
 * Server-side, independent of how often the agent polls.
 *
 *   invitation      — trainer invitation/reminder nudges: ≤5/day, 10:00–13:00 SGT
 *   class_reminder  — upcoming-class reminders (3 days ahead): ≤7/day, 13:00–17:00 SGT
 *
 * The windows deliberately do NOT overlap (invitation nudges finish by 1pm,
 * class reminders start at 1pm) so the two streams never interleave on the
 * Business number.
 */
export interface WhatsappChannelConfig {
  kinds: string[];
  maxPerDay: number;
  windowStartHourSgt: number;
  windowEndHourSgt: number;
}
export const WHATSAPP_CHANNELS: Record<string, WhatsappChannelConfig> = {
  invitation: { kinds: ['invitation', 'reminder'], maxPerDay: 5, windowStartHourSgt: 10, windowEndHourSgt: 13 },
  class_reminder: { kinds: ['class_reminder'], maxPerDay: 7, windowStartHourSgt: 13, windowEndHourSgt: 17 },
};
export const WHATSAPP_MIN_GAP_MINUTES = 15; // global, across ALL channels
/** Pending rows older than this are expired unsent — a stale nudge is worse than none. */
export const WHATSAPP_PENDING_TTL_HOURS = 72;

/**
 * Sending-window check for a channel. Returns null when inside the window,
 * else the number of seconds until the window next opens (today or tomorrow).
 */
export function secondsUntilWhatsappWindow(
  startHour: number,
  endHour: number,
  now: Date = new Date()
): number | null {
  // Derive SGT wall-clock from UTC (SGT = UTC+8, no DST).
  const sgtMs = now.getTime() + 8 * 60 * 60 * 1000;
  const sgt = new Date(sgtMs);
  const hour = sgt.getUTCHours();
  if (hour >= startHour && hour < endHour) return null;
  const next = new Date(sgtMs);
  next.setUTCHours(startHour, 0, 0, 0);
  if (hour >= endHour) next.setUTCDate(next.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next.getTime() - sgtMs) / 1000));
}

/**
 * Normalize a stored phone to E.164 (+65XXXXXXXX for local numbers).
 * Returns null when the value can't plausibly be a real number — the row is
 * then queued as 'no_phone' so the gap is visible instead of silently lost.
 */
export function normalizeSgPhone(tel: string | null | undefined): string | null {
  if (!tel) return null;
  const digits = String(tel).replace(/\D/g, '');
  if (!digits) return null;
  let formatted: string;
  if (digits.startsWith('65') && digits.length === 10) formatted = `+${digits}`;
  else if (digits.length === 8) formatted = `+65${digits}`;
  else if (String(tel).trim().startsWith('+')) formatted = `+${digits}`;
  else formatted = `+${digits}`;
  const len = formatted.replace(/\D/g, '').length;
  return len >= 8 && len <= 15 ? formatted : null;
}

const fmtDate = (v: any): string => {
  if (!v) return 'N/A';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? 'N/A' : d.toLocaleDateString('en-GB');
};

/**
 * Queue one WhatsApp nudge for a trainer about a course run. Resolves the
 * phone from trainer_profile.tel via the trainer's email. Never throws.
 */
/**
 * True when a class reminder for this run/trainer/class date was already queued
 * — whatever its outcome (pending, sent, failed, expired, cancelled, no_phone).
 * Nothing is ever re-queued for the same date, so failures can't turn into
 * repeat sends.
 */
export async function classReminderExists(
  courseRunUuid: string,
  trainerEmail: string | null,
  trainerName: string,
  classDate: string
): Promise<boolean> {
  await ensureTrainerWhatsappTable();
  const dup = await pool.query(
    `SELECT 1 FROM trainer_whatsapp_notification
      WHERE course_run_id = $1
        AND kind = 'class_reminder'
        AND LOWER(COALESCE(trainer_email, trainer_name)) = LOWER(COALESCE($2, $3))
        AND (
          class_date = $4::date
          -- Rows written before class_date existed have no exact date to compare —
          -- fall back to a short recency window (guards against re-running the
          -- same day's cron twice) rather than the old 10-day window, which is
          -- long enough to wrongly treat a genuinely distinct later occurrence
          -- of a multi-week recurring run as a duplicate of an earlier one.
          OR (class_date IS NULL AND created_at > NOW() - INTERVAL '2 days')
        )
      LIMIT 1`,
    [courseRunUuid, trainerEmail, trainerName, classDate]
  );
  return dup.rows.length > 0;
}

/**
 * Queue the "upcoming class in 3 days" reminder for one trainer of a
 * CONFIRMED class. The LMS composes the message from its own record (the
 * single source of truth) — this replaced Tael's self-assembled reminders,
 * which had wrong/blank Course Duration and Mode of Training fields.
 * Deduped per (run, trainer, class date): queued at most once per
 * run/trainer/session-date. A specific classDate is required so a multi-week
 * recurring run gets a fresh reminder for each of its session blocks instead
 * of only ever firing for the first one. Rows written before class_date
 * existed are NULL, so they still fall back to the old 10-day window check.
 * Never throws.
 */
export async function queueClassReminderWhatsApp(opts: {
  courseRunUuid: string;
  trainerName: string;
  trainerEmail: string | null;
  trainerPhone: string | null; // already E.164-normalized, or null
  message: string;
  classDate: string; // YYYY-MM-DD, the specific session date this reminder is for
}): Promise<'queued' | 'skipped_duplicate' | 'error'> {
  const { courseRunUuid, trainerName, trainerEmail, trainerPhone, message, classDate } = opts;
  try {
    if (await classReminderExists(courseRunUuid, trainerEmail, trainerName, classDate)) return 'skipped_duplicate';

    await pool.query(
      `INSERT INTO trainer_whatsapp_notification
         (course_run_id, trainer_name, trainer_email, trainer_phone, kind, message, status, error, class_date)
       VALUES ($1, $2, $3, $4, 'class_reminder', $5, $6, $7, $8::date)`,
      [
        courseRunUuid,
        trainerName,
        trainerEmail,
        trainerPhone,
        message,
        trainerPhone ? 'pending' : 'no_phone',
        trainerPhone ? null : 'No usable phone number on trainer profile',
        classDate,
      ]
    );
    return 'queued';
  } catch (err) {
    console.error('❌ [trainerWhatsapp] class-reminder queue failed:', err);
    return 'error';
  }
}

export async function queueTrainerWhatsAppNotification(opts: {
  courseRunUuid: string;
  trainerName: string;
  trainerEmail: string;
  kind: TrainerWhatsAppKind;
  /** The day the invitation's links stop working, e.g. "Monday, 21 Dec 2026" (formatSgtDay). */
  expiresOn?: string;
  /** The course's default last trainer: no expiry, reminded every 3 days until they answer. */
  lastTrainer?: boolean;
}): Promise<void> {
  const { courseRunUuid, trainerName, trainerEmail, kind, expiresOn } = opts;
  try {
    await ensureTrainerWhatsappTable();

    const runRes = await pool.query(
      `SELECT cr.course_run_id, cr.start_date, cr.end_date, c.title, c.course_code
         FROM course_run cr JOIN course c ON c.id = cr.course_id
        WHERE cr.id = $1 LIMIT 1`,
      [courseRunUuid]
    );
    const run = runRes.rows[0];
    if (!run) return;

    const phoneRes = await pool.query(
      `SELECT tp.tel FROM app_user au
       JOIN trainer_profile tp ON tp.user_id = au.id
       WHERE LOWER(au.email) = LOWER($1) OR LOWER(au.secondary_email) = LOWER($1)
       ORDER BY au.created_at ASC LIMIT 1`,
      [trainerEmail]
    );
    const phone = normalizeSgPhone(phoneRes.rows[0]?.tel);

    const classLine =
      `${run.title} (Run ${run.course_run_id})\n` +
      `${fmtDate(run.start_date)} - ${fmtDate(run.end_date)}`;
    // The expiry date, as in the email (user rule, 2026-12-17: the link expires in 7 days).
    const expiryLine = opts.lastTrainer
      ? ' You are the backup trainer for this course, so we will remind you every 3 days until you accept or decline.'
      : expiresOn ? ` The invitation expires on ${expiresOn}.` : '';
    const message =
      kind === 'invitation'
        ? `Hi ${trainerName}, Tertiary Infotech Academy has just emailed you a trainer invitation for:\n\n${classLine}\n\nPlease check your email (${trainerEmail}) and click Accept or Decline.${expiryLine} Thank you!`
        : `Hi ${trainerName}, gentle reminder from Tertiary Infotech Academy — we are still awaiting your response to the trainer invitation for:\n\n${classLine}\n\nPlease check your email (${trainerEmail}) and click Accept or Decline.${expiryLine} Thank you!`;

    await pool.query(
      `INSERT INTO trainer_whatsapp_notification
         (course_run_id, trainer_name, trainer_email, trainer_phone, kind, message, status, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        courseRunUuid,
        trainerName,
        trainerEmail,
        phone,
        kind,
        message,
        phone ? 'pending' : 'no_phone',
        phone ? null : 'No usable phone number on trainer profile',
      ]
    );
    console.log(
      `📱 [trainerWhatsapp] queued ${kind} for ${trainerName} (${phone || 'NO PHONE'}) run=${run.course_run_id}`
    );
  } catch (err) {
    // Never let the WhatsApp queue break the email path.
    console.error('❌ [trainerWhatsapp] queue failed:', err);
  }
}
