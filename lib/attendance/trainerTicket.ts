import { createHmac, timingSafeEqual } from 'crypto';
import pool from '../db';
import { listRunTrainers, type RunTrainer } from './signatures';

// Trainer Check In QR (E-Attendance, trainer view): the QR the trainer scans with their own phone
// carries a short-lived ticket naming them, so the phone's check-in form opens as Trainer Check In
// with their name and email filled in, with no TMS sign-in on the phone. The ticket only fills the
// form: the check-in itself still matches the email against the class's trainers.
//
// Ticket: `<user id>.<expiry, epoch seconds>.<HMAC-SHA256 of "user.run.expiry", base64url>`,
// bound to one class, valid for 12 hours. Without a server secret no ticket is issued and the
// trainer types their email, as before.

const TTL_SECONDS = 12 * 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string | null {
  return process.env.JWT_SECRET || process.env.AI_OAUTH_ENCRYPTION_KEY || process.env.SCHEDULER_SECRET
    || process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT || null;
}

const mac = (key: string, userId: string, runUuid: string, exp: number) =>
  createHmac('sha256', key).update(`trainer-checkin.${userId}.${runUuid}.${exp}`).digest('base64url');

/** A ticket for `userId` on this class, or null without a server secret. */
export function makeTrainerTicket(userId: string, runUuid: string): string | null {
  const key = secret();
  if (!key || !UUID_RE.test(userId)) return null;
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  return `${userId}.${exp}.${mac(key, userId, runUuid, exp)}`;
}

/** The user id a valid, unexpired ticket for this class names, else null. */
export function readTrainerTicket(ticket: unknown, runUuid: string): string | null {
  const key = secret();
  const m = String(ticket ?? '').match(/^([0-9a-f-]{36})\.(\d{9,11})\.([A-Za-z0-9_-]{20,64})$/i);
  if (!key || !m || !UUID_RE.test(m[1])) return null;
  const exp = Number(m[2]);
  if (!(exp > Date.now() / 1000)) return null;
  const want = Buffer.from(mac(key, m[1].toLowerCase(), runUuid, exp));
  const got = Buffer.from(m[3]);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1].toLowerCase() : null;
}

/** The class trainer this signed-in user is (by user id or any of their emails), else null. */
export async function runTrainerForUser(userId: string, runUuid: string): Promise<RunTrainer | null> {
  const trainers = await listRunTrainers(runUuid).catch(() => [] as RunTrainer[]);
  const byId = trainers.find(t => t.userId === userId);
  if (byId) return byId;
  const r = await pool.query(
    `SELECT LOWER(TRIM(email)) AS email, LOWER(TRIM(secondary_email)) AS email2, COALESCE(additional_emails, '{}') AS more
       FROM app_user WHERE id = $1`,
    [userId]
  ).catch(() => null);
  const u = r?.rows[0];
  if (!u) return null;
  const emails = new Set([u.email, u.email2, ...(u.more as string[]).map(x => String(x).trim().toLowerCase())].filter(Boolean));
  return trainers.find(t => emails.has(t.email)) || null;
}

/** The ticket for the signed-in user when they are one of this class's trainers, else null. */
export async function trainerTicketFor(userId: string | undefined, runUuid: string): Promise<string | null> {
  if (!userId || !UUID_RE.test(userId)) return null;
  const t = await runTrainerForUser(userId, runUuid).catch(() => null);
  return t ? makeTrainerTicket(userId, runUuid) : null;
}
