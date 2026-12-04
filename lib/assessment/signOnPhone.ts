/**
 * Sign-on-phone tickets (rule: signOnPhoneRule.ts).
 *
 * The browser holds an opaque token; only its SHA-256 hash is stored, and it
 * stands for one person (and, optionally, one class) for SIGN_TICKET_MINUTES.
 * The computer that showed the QR code watches `signature_saved_at` and
 * `last_signed_at` to pick up what was done on the phone.
 */

import { createHash, randomBytes } from 'crypto';
import pool from '../db';
import { SIGN_TICKET_MINUTES, isWellFormedToken, type SignKind } from './signOnPhoneRule';

export interface SignTicket {
  id: string;
  userId: string;
  kind: SignKind;
  courseRunId: string | null;
  expiresAt: string;
  signatureSavedAt: string | null;
  lastSignedAt: string | null;
  signedCount: number;
}

let tableReady: Promise<void> | null = null;
export function ensureSignTicketTable(): Promise<void> {
  if (!tableReady) {
    tableReady = pool.query(`
      CREATE TABLE IF NOT EXISTS sign_on_phone_ticket (
        id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        token_hash          text NOT NULL UNIQUE,
        user_id             uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
        kind                text NOT NULL,
        course_run_id       uuid REFERENCES course_run(id) ON DELETE CASCADE,
        created_at          timestamptz NOT NULL DEFAULT now(),
        expires_at          timestamptz NOT NULL,
        signature_saved_at  timestamptz,
        last_signed_at      timestamptz,
        signed_count        integer NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_sign_on_phone_ticket_expires ON sign_on_phone_ticket (expires_at);
    `).then(() => undefined).catch(err => { tableReady = null; throw err; });
  }
  return tableReady;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const COLUMNS = `id, user_id, kind, course_run_id, expires_at, signature_saved_at, last_signed_at, signed_count`;

function toTicket(row: any): SignTicket {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    courseRunId: row.course_run_id || null,
    expiresAt: new Date(row.expires_at).toISOString(),
    signatureSavedAt: row.signature_saved_at ? new Date(row.signature_saved_at).toISOString() : null,
    lastSignedAt: row.last_signed_at ? new Date(row.last_signed_at).toISOString() : null,
    signedCount: Number(row.signed_count) || 0,
  };
}

/** Issues a ticket for the signed-in caller; returns the token (never stored). */
export async function issueSignTicket(params: { userId: string; kind: SignKind; courseRunId: string | null }): Promise<{ token: string; ticket: SignTicket }> {
  await ensureSignTicketTable();
  const token = randomBytes(24).toString('base64url');
  const r = await pool.query(
    `INSERT INTO sign_on_phone_ticket (token_hash, user_id, kind, course_run_id, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
     RETURNING ${COLUMNS}`,
    [hashToken(token), params.userId, params.kind, params.courseRunId, SIGN_TICKET_MINUTES],
  );
  // Housekeeping: expired tickets are useless.
  pool.query(`DELETE FROM sign_on_phone_ticket WHERE expires_at < now() - interval '1 day'`).catch(() => {});
  return { token, ticket: toTicket(r.rows[0]) };
}

/** The ticket behind a token, or null when unknown or expired. */
export async function readSignTicket(token: unknown): Promise<SignTicket | null> {
  if (!isWellFormedToken(token)) return null;
  await ensureSignTicketTable();
  const r = await pool.query(
    `SELECT ${COLUMNS} FROM sign_on_phone_ticket WHERE token_hash = $1 AND expires_at > now()`,
    [hashToken(token)],
  );
  return r.rows[0] ? toTicket(r.rows[0]) : null;
}

/** Owner's view of a ticket for the computer that showed the QR code (expired ones too). */
export async function readOwnSignTicket(token: unknown, userId: string): Promise<(SignTicket & { expired: boolean }) | null> {
  if (!isWellFormedToken(token)) return null;
  await ensureSignTicketTable();
  const r = await pool.query(
    `SELECT ${COLUMNS}, expires_at <= now() AS expired FROM sign_on_phone_ticket WHERE token_hash = $1 AND user_id = $2`,
    [hashToken(token), userId],
  );
  return r.rows[0] ? { ...toTicket(r.rows[0]), expired: r.rows[0].expired === true } : null;
}

export async function markSignatureSaved(ticketId: string): Promise<void> {
  await pool.query(`UPDATE sign_on_phone_ticket SET signature_saved_at = now() WHERE id = $1`, [ticketId]);
}

export async function markRecordSigned(ticketId: string): Promise<void> {
  await pool.query(
    `UPDATE sign_on_phone_ticket SET last_signed_at = now(), signed_count = signed_count + 1 WHERE id = $1`,
    [ticketId],
  );
}
