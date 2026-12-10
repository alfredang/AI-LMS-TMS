import type { PoolClient } from 'pg';
import pool from '../db';
import { foldUidPlaceholders } from '../attendance/foldPlaceholders';
import { ensureMarkedViaColumn, isManualMark } from '../attendance/markSource';
import { cleanNric, nricsCompatible, type MatchKind } from './samePersonRule';

/**
 * Merge two learner accounts of the same person into one (user rule, 2026-12-10).
 *
 * The kept account receives everything of the other one: enrolments, attendance marks and
 * check-in signatures, assessment uploads, Assessment Summary Records, grading, Course Feedback,
 * TRAQOM, quizzes, profile fields, and every other row that points at the account (found from the
 * database's foreign keys at run time, plus the user columns that have none: NON_FK_USER_COLUMNS).
 * The other account's emails go onto the kept one (`secondary_email`, else `additional_emails`),
 * so the learner still signs in and checks in with either. The emptied account is then deleted and
 * its sessions end. One transaction; `account_merge` keeps a JSON backup of every row removed or
 * changed, and of the deleted account.
 *
 * Where both accounts hold a row that can exist only once:
 *   - enrolment in the same class: the SSG enrolment (TPGateway) stays, the other one's TRAQOM,
 *     competency, certificate and missing fields are copied onto it, then it is removed;
 *   - attendance in the same session: one mark, a manual mark (check-in or trainer) over an SSG
 *     tick, else present if either was (lib/attendance/markSource.ts);
 *   - Assessment Summary Record or grading for the same class: the signed / graded one stays; when
 *     both are signed or the grades differ the merge stops (an assessment record is never dropped,
 *     CLAUDE.md), and a person decides;
 *   - profile and saved signature: the kept one's values win, the other fills the gaps.
 *
 * Staff accounts (any role but Learner) are never merged here.
 */

export type MergeMode = 'auto' | 'manual';

export interface MergeOptions {
  keepUserId: string;
  mergeUserId: string;
  mode: MergeMode;
  matchKind?: MatchKind | null;
  courseRunId?: string | null;
  actorUserId?: string | null;
  dryRun?: boolean;
}

export interface MergeAccountRef { id: string; email: string | null; name: string | null }

export interface MergeResult {
  ok: boolean;
  dryRun: boolean;
  keep: MergeAccountRef | null;
  merged: MergeAccountRef | null;
  /** Rows moved or combined, by table. */
  counts: Record<string, number>;
  /** Why nothing was merged (ok = false). */
  refused?: string;
}

class MergeRefused extends Error {}

/** User columns without a foreign key to app_user (checked for existence at run time). */
export const NON_FK_USER_COLUMNS: [string, string][] = [
  ['enrolment_detail_request', 'user_id'],
  ['da_application', 'user_id'],
  ['invoice_jobs', 'user_id'],
  ['mailerlite_synced_email', 'user_id'],
  ['quiz_ticket', 'user_id'],
  ['search_log', 'user_id'],
  ['topic_completion', 'user_id'],
  ['subtopic_completion', 'user_id'],
];

/** Handled one by one below, so the generic move leaves them alone. */
const HANDLED = new Set([
  'app_user.id', 'enrollment.user_id', 'course_attendance.user_id', 'course_attendance_signature.user_id',
  'assessment_summary_record.learner_user_id', 'trainer_assessment_grading.learner_user_id',
  'learner_signature.user_id', 'learner_profile.user_id', 'user_session.user_id',
]);

const STAFF_ROLES = new Set(['admin', 'trainingprovider', 'finance', 'payroll', 'developer', 'trainer']);
const OFF_CLASS = ['admin removed', 'withdrawn', 'cancelled'];
const IDENT = /^[a-z_][a-z0-9_]*$/;
const q = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `"${name}"`;
};

let ensured: Promise<void> | null = null;
/** The merge log (also database/migrations/create_account_merge.sql). */
export function ensureAccountMergeTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS account_merge (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kept_user_id   uuid NOT NULL,
        merged_user_id uuid NOT NULL,
        merged_email   text,
        merged_name    text,
        course_run_id  uuid,
        mode           text NOT NULL CHECK (mode IN ('auto', 'manual')),
        match_kind     text,
        actor_user_id  uuid,
        counts         jsonb NOT NULL DEFAULT '{}'::jsonb,
        backup         jsonb NOT NULL DEFAULT '{}'::jsonb,
        merged_at      timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS account_merge_kept_idx ON account_merge (kept_user_id);
      CREATE INDEX IF NOT EXISTS account_merge_run_idx ON account_merge (course_run_id);
      CREATE INDEX IF NOT EXISTS account_merge_email_idx ON account_merge (lower(merged_email));
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

interface Backup {
  mergedUser?: unknown;
  removed: { table: string; row: unknown }[];
  updated: { table: string; before: unknown }[];
}

async function tableColumns(db: PoolClient, table: string): Promise<Set<string>> {
  const r = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`,
    [table],
  );
  return new Set(r.rows.map((x: any) => x.column_name));
}

async function removeRows(db: PoolClient, backup: Backup, table: string, where: string, params: unknown[]): Promise<number> {
  const r = await db.query(`DELETE FROM ${q(table)} t WHERE ${where} RETURNING to_jsonb(t.*) AS row`, params);
  for (const x of r.rows) backup.removed.push({ table, row: x.row });
  return r.rowCount || 0;
}

async function snapshot(db: PoolClient, backup: Backup, table: string, where: string, params: unknown[]): Promise<void> {
  const r = await db.query(`SELECT to_jsonb(t.*) AS row FROM ${q(table)} t WHERE ${where}`, params);
  for (const x of r.rows) backup.updated.push({ table, before: x.row });
}

/** UPDATE where the user column moves; on a unique clash the clashing row of the merged account is removed. */
async function moveColumn(db: PoolClient, backup: Backup, table: string, column: string, keep: string, dup: string): Promise<number> {
  await db.query('SAVEPOINT merge_move');
  try {
    const r = await db.query(`UPDATE ${q(table)} SET ${q(column)} = $1 WHERE ${q(column)} = $2`, [keep, dup]);
    await db.query('RELEASE SAVEPOINT merge_move');
    return r.rowCount || 0;
  } catch (err: any) {
    await db.query('ROLLBACK TO SAVEPOINT merge_move');
    if (err?.code !== '23505') throw err;
  }
  // Row by row: rows that would duplicate one the kept account already has are dropped.
  const rows = await db.query(`SELECT ctid::text AS c FROM ${q(table)} WHERE ${q(column)} = $1`, [dup]);
  let moved = 0;
  for (const { c } of rows.rows) {
    await db.query('SAVEPOINT merge_row');
    try {
      await db.query(`UPDATE ${q(table)} SET ${q(column)} = $1 WHERE ctid = $2::tid`, [keep, c]);
      await db.query('RELEASE SAVEPOINT merge_row');
      moved++;
    } catch (err: any) {
      await db.query('ROLLBACK TO SAVEPOINT merge_row');
      if (err?.code !== '23505') throw err;
      await removeRows(db, backup, table, 't.ctid = $1::tid', [c]);
    }
  }
  return moved;
}

/** `col = kept value, or the other one when the kept value is NULL or blank`. */
const fillGap = (kept: string, other: string, c: string) =>
  `${q(c)} = CASE WHEN ${kept}.${q(c)} IS NULL OR TRIM(${kept}.${q(c)}::text) = '' THEN ${other}.${q(c)} ELSE ${kept}.${q(c)} END`;

const active = (status: unknown) => !OFF_CLASS.includes(String(status || '').toLowerCase());

async function mergeEnrolments(db: PoolClient, backup: Backup, keep: string, dup: string, counts: Record<string, number>) {
  const cols = await tableColumns(db, 'enrollment');
  const rows = (await db.query(`SELECT * FROM enrollment WHERE user_id = ANY($1::uuid[])`, [[keep, dup]])).rows;
  const byRun = new Map<string, any[]>();
  for (const r of rows) byRun.set(r.course_run_id, [...(byRun.get(r.course_run_id) || []), r]);

  // Rows pointing at an enrolment (found from foreign keys) follow the enrolment that stays.
  const refs = (await db.query(
    `SELECT cl.relname AS t, a.attname AS c
       FROM pg_constraint k
       JOIN pg_class cl ON cl.oid = k.conrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.contype = 'f' AND k.confrelid = 'enrollment'::regclass AND array_length(k.conkey, 1) = 1`,
  )).rows.map((x: any) => [x.t, x.c] as [string, string]);
  if ((await tableColumns(db, 'enrolment_detail_request')).has('enrollment_uuid')) refs.push(['enrolment_detail_request', 'enrollment_uuid']);

  const fill = ['nric', 'email', 'certificate', 'completion_date', 'traqom_completed_at', 'enrolment_date', 'course_reference', 'training_partner_code', 'grant_id', 'grant_amount']
    .filter(c => cols.has(c));
  for (const list of byRun.values()) {
    const mine = list.find(r => r.user_id === keep);
    const theirs = list.find(r => r.user_id === dup);
    if (!theirs) continue;
    if (!mine) {
      await db.query(`UPDATE enrollment SET user_id = $1 WHERE id = $2`, [keep, theirs.id]);
      counts.enrollment = (counts.enrollment || 0) + 1;
      continue;
    }
    if (mine.enrolment_id && theirs.enrolment_id && mine.enrolment_id !== theirs.enrolment_id
        && active(mine.enrolment_status) && active(theirs.enrolment_status)) {
      throw new MergeRefused(`Both accounts have their own SSG enrolment in one class (${mine.enrolment_id}, ${theirs.enrolment_id}). Ask staff to cancel one on TPGateway first.`);
    }
    const score = (r: any) => (r.enrolment_id && active(r.enrolment_status) ? 4 : 0) + (r.enrolment_id ? 2 : 0) + (active(r.enrolment_status) ? 1 : 0);
    const [winner, loser] = score(theirs) > score(mine) ? [theirs, mine] : [mine, theirs];
    await snapshot(db, backup, 'enrollment', 't.id = $1', [winner.id]);
    const sets = fill.map(c => fillGap('w', 'l', c));
    if (cols.has('traqom_completed')) sets.push(`traqom_completed = COALESCE(w.traqom_completed, false) OR COALESCE(l.traqom_completed, false)`);
    sets.push(`assessment_status = CASE WHEN w.assessment_status IN ('Competent', 'Passed') THEN w.assessment_status
                                        WHEN l.assessment_status IN ('Competent', 'Passed') THEN l.assessment_status
                                        ELSE COALESCE(w.assessment_status, l.assessment_status) END`);
    await db.query(`UPDATE enrollment w SET ${sets.join(', ')} FROM enrollment l WHERE w.id = $1 AND l.id = $2`, [winner.id, loser.id]);
    for (const [t, c] of refs) {
      await moveColumn(db, backup, t, c, winner.id, loser.id);
    }
    await removeRows(db, backup, 'enrollment', 't.id = $1', [loser.id]);
    if (winner.user_id !== keep) await db.query(`UPDATE enrollment SET user_id = $1 WHERE id = $2`, [keep, winner.id]);
    counts.enrollment = (counts.enrollment || 0) + 1;
  }
}

/** The kept account's full NRIC for a class: its enrolment there, else its profile. */
async function keepNricFor(db: PoolClient, keep: string, courseRunId: string): Promise<string | null> {
  const r = await db.query(
    `SELECT e.nric AS en, lp.nric AS pn
       FROM app_user u
       LEFT JOIN enrollment e ON e.user_id = u.id AND e.course_run_id = $2
       LEFT JOIN learner_profile lp ON lp.user_id = u.id
      WHERE u.id = $1`,
    [keep, courseRunId],
  );
  for (const v of [r.rows[0]?.en, r.rows[0]?.pn]) {
    const n = cleanNric(v);
    if (n && !/[X*]/.test(n.slice(1, -1))) return n;
  }
  return null;
}

async function mergeAttendance(db: PoolClient, backup: Backup, keep: string, dup: string, counts: Record<string, number>): Promise<string[]> {
  await ensureMarkedViaColumn();
  const dupRows = (await db.query(
    `SELECT ca.*, cs.course_run_id
       FROM course_attendance ca JOIN course_session cs ON cs.id = ca.session_id
      WHERE ca.user_id = $1 OR ca.nric = '_uid_' || $1::text
      ORDER BY ca.session_id, (LEFT(ca.nric, 5) = '_uid_'), ca.updated_at DESC NULLS LAST`,
    [dup],
  )).rows;
  const sessions = new Set<string>();
  for (const d of dupRows) {
    sessions.add(d.session_id);
    const nric = await keepNricFor(db, keep, d.course_run_id);
    const k = (await db.query(
      `SELECT * FROM course_attendance
        WHERE session_id = $1 AND id <> $2
          AND (user_id = $3 OR nric = '_uid_' || $3::text OR ($4::text IS NOT NULL AND UPPER(nric) = $4))
        ORDER BY (LEFT(nric, 5) = '_uid_'), updated_at DESC NULLS LAST LIMIT 1`,
      [d.session_id, d.id, keep, nric],
    )).rows[0];
    if (!k) {
      let key = d.nric;
      if (String(d.nric).startsWith('_uid_')) {
        const taken = nric && (await db.query(`SELECT 1 FROM course_attendance WHERE session_id = $1 AND UPPER(nric) = $2`, [d.session_id, nric])).rowCount;
        key = nric && !taken ? nric : `_uid_${keep}`;
      }
      await db.query(`UPDATE course_attendance SET user_id = $1, nric = $2, updated_at = NOW() WHERE id = $3`, [keep, key, d.id]);
    } else {
      // One mark per session: a manual mark beats an automated one; otherwise present wins.
      const dm = isManualMark(d.marked_via), km = isManualMark(k.marked_via);
      const present = dm && !km ? d.is_present : km && !dm ? k.is_present : (k.is_present || d.is_present);
      const via = dm && !km ? d.marked_via : (k.marked_via ?? d.marked_via);
      await snapshot(db, backup, 'course_attendance', 't.id = $1', [k.id]);
      await db.query(
        `UPDATE course_attendance
            SET is_present = $2, marked_via = $3, user_id = $4, updated_at = NOW(),
                reason_of_absence = CASE WHEN $2 THEN NULL ELSE COALESCE(reason_of_absence, $5) END
          WHERE id = $1`,
        [k.id, present, via, keep, d.reason_of_absence],
      );
      await removeRows(db, backup, 'course_attendance', 't.id = $1', [d.id]);
    }
    counts.course_attendance = (counts.course_attendance || 0) + 1;
  }
  return Array.from(sessions);
}

async function mergeSignatures(db: PoolClient, keep: string, dup: string, counts: Record<string, number>) {
  if (!(await tableColumns(db, 'course_attendance_signature')).has('user_id')) return;
  // Check-in signatures follow the learner's attendance row (the sheet matches them by account and key).
  const r = await db.query(
    `UPDATE course_attendance_signature s
        SET user_id = $1,
            attendance_key = CASE WHEN s.attendance_key IS NULL OR s.attendance_key = '_uid_' || $2::text
                                  THEN COALESCE((SELECT ca.nric FROM course_attendance ca
                                                  WHERE ca.session_id = s.session_id AND ca.user_id = $1
                                                  ORDER BY (LEFT(ca.nric, 5) = '_uid_') LIMIT 1), '_uid_' || $1::text)
                                  ELSE s.attendance_key END
      WHERE s.signer_role = 'learner' AND (s.user_id = $2 OR s.attendance_key = '_uid_' || $2::text)`,
    [keep, dup],
  );
  if (r.rowCount) counts.course_attendance_signature = r.rowCount;
}

async function mergeAssessmentRecords(db: PoolClient, backup: Backup, keep: string, dup: string, counts: Record<string, number>) {
  // Assessment Summary Record: one per learner per class.
  if ((await tableColumns(db, 'assessment_summary_record')).has('learner_user_id')) {
    const rows = (await db.query(
      `SELECT id, course_run_id, learner_user_id,
              (learner_signed_at IS NOT NULL OR trainer_signed_at IS NOT NULL) AS signed, file_id
         FROM assessment_summary_record WHERE learner_user_id = ANY($1::uuid[])`, [[keep, dup]])).rows;
    for (const d of rows.filter((x: any) => x.learner_user_id === dup)) {
      const k = rows.find((x: any) => x.learner_user_id === keep && x.course_run_id === d.course_run_id);
      if (k) {
        if (k.signed && d.signed) throw new MergeRefused('Both accounts have a signed Assessment Summary Record for the same class. Ask staff which one to keep.');
        const [winner, loser] = d.signed && !k.signed ? [d, k] : [k, d];
        await removeRows(db, backup, 'assessment_summary_record', 't.id = $1', [loser.id]);
        if (winner.learner_user_id !== keep) await db.query(`UPDATE assessment_summary_record SET learner_user_id = $1 WHERE id = $2`, [keep, winner.id]);
      } else {
        await db.query(`UPDATE assessment_summary_record SET learner_user_id = $1 WHERE id = $2`, [keep, d.id]);
      }
      counts.assessment_summary_record = (counts.assessment_summary_record || 0) + 1;
    }
  }
  // Trainer grading: one per learner per class.
  if ((await tableColumns(db, 'trainer_assessment_grading')).has('learner_user_id')) {
    const rows = (await db.query(
      `SELECT id, course_run_id, learner_user_id, grade FROM trainer_assessment_grading WHERE learner_user_id = ANY($1::uuid[])`, [[keep, dup]])).rows;
    for (const d of rows.filter((x: any) => x.learner_user_id === dup)) {
      const k = rows.find((x: any) => x.learner_user_id === keep && x.course_run_id === d.course_run_id);
      if (k) {
        if (k.grade && d.grade && k.grade !== d.grade) throw new MergeRefused(`The two accounts were graded differently for the same class (${k.grade} / ${d.grade}). Ask staff which grade stands.`);
        const [winner, loser] = d.grade && !k.grade ? [d, k] : [k, d];
        await removeRows(db, backup, 'trainer_assessment_grading', 't.id = $1', [loser.id]);
        if (winner.learner_user_id !== keep) await db.query(`UPDATE trainer_assessment_grading SET learner_user_id = $1 WHERE id = $2`, [keep, winner.id]);
      } else {
        await db.query(`UPDATE trainer_assessment_grading SET learner_user_id = $1 WHERE id = $2`, [keep, d.id]);
      }
      counts.trainer_assessment_grading = (counts.trainer_assessment_grading || 0) + 1;
    }
  }
}

/** One row per user (profile, saved signature): the kept values stay, the other row fills gaps. */
async function mergeOneToOne(db: PoolClient, backup: Backup, table: string, keep: string, dup: string, counts: Record<string, number>) {
  const cols = await tableColumns(db, table);
  if (!cols.has('user_id')) return;
  const has = async (id: string) => !!(await db.query(`SELECT 1 FROM ${q(table)} WHERE user_id = $1`, [id])).rowCount;
  if (!(await has(dup))) return;
  if (!(await has(keep))) {
    await db.query(`UPDATE ${q(table)} SET user_id = $1 WHERE user_id = $2`, [keep, dup]);
  } else {
    const fill = Array.from(cols).filter(c => c !== 'user_id' && IDENT.test(c));
    await snapshot(db, backup, table, 't.user_id = $1', [keep]);
    if (fill.length) {
      await db.query(
        `UPDATE ${q(table)} k SET ${fill.map(c => fillGap('k', 'd', c)).join(', ')}
           FROM ${q(table)} d WHERE k.user_id = $1 AND d.user_id = $2`,
        [keep, dup],
      );
    }
    await removeRows(db, backup, table, 't.user_id = $1', [dup]);
  }
  counts[table] = 1;
}

/** Every user column to move: foreign keys to app_user found now, plus the known ones without. */
async function userColumns(db: PoolClient): Promise<[string, string][]> {
  const fk = (await db.query(
    `SELECT cl.relname AS t, a.attname AS c
       FROM pg_constraint k
       JOIN pg_class cl ON cl.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = cl.relnamespace
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.contype = 'f' AND k.confrelid = 'app_user'::regclass AND array_length(k.conkey, 1) = 1
        AND n.nspname = current_schema()`,
  )).rows.map((x: any) => [x.t, x.c] as [string, string]);
  const out = new Map<string, [string, string]>();
  for (const pair of fk) out.set(pair.join('.'), pair);
  for (const [t, c] of NON_FK_USER_COLUMNS) {
    if ((await tableColumns(db, t)).has(c)) out.set(`${t}.${c}`, [t, c]);
  }
  return Array.from(out.values()).filter(([t, c]) => !HANDLED.has(`${t}.${c}`) && IDENT.test(t) && IDENT.test(c));
}

const lower = (s: unknown) => String(s || '').trim().toLowerCase();

export async function mergeLearnerAccounts(opts: MergeOptions): Promise<MergeResult> {
  const keep = opts.keepUserId, dup = opts.mergeUserId;
  const dryRun = !!opts.dryRun;
  const counts: Record<string, number> = {};
  const backup: Backup = { removed: [], updated: [] };
  if (!keep || !dup || keep === dup) {
    return { ok: false, dryRun, keep: null, merged: null, counts, refused: 'Pick two different accounts.' };
  }
  await ensureAccountMergeTable();
  const db = await pool.connect();
  let keepRef: MergeAccountRef | null = null, dupRef: MergeAccountRef | null = null;
  try {
    await db.query('BEGIN');
    await db.query(`SET LOCAL lock_timeout = '10s'`);
    const users = (await db.query(
      `SELECT * FROM app_user WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [[keep, dup]])).rows;
    const k = users.find((u: any) => u.id === keep), d = users.find((u: any) => u.id === dup);
    if (!k || !d) throw new MergeRefused('One of the accounts no longer exists (it may have been merged already).');
    keepRef = { id: k.id, email: k.email, name: k.full_name };
    dupRef = { id: d.id, email: d.email, name: d.full_name };
    backup.mergedUser = d;

    const roles = (await db.query(`SELECT user_id, role::text AS role FROM user_role_map WHERE user_id = ANY($1::uuid[])`, [[keep, dup]])).rows;
    const staff = roles.find((r: any) => STAFF_ROLES.has(lower(r.role)));
    if (staff) {
      throw new MergeRefused(`${staff.user_id === keep ? k.full_name : d.full_name} has a ${staff.role} role. Only learner accounts can be merged here.`);
    }
    const nrics = async (id: string) => (await db.query(
      `SELECT nric FROM learner_profile WHERE user_id = $1 UNION SELECT nric FROM enrollment WHERE user_id = $1`, [id])).rows.map((r: any) => r.nric);
    if (!nricsCompatible({ userId: keep, name: k.full_name, emails: [], nrics: await nrics(keep) },
                         { userId: dup, name: d.full_name, emails: [], nrics: await nrics(dup) })) {
      throw new MergeRefused(`${k.full_name} and ${d.full_name} have different NRICs, so they are different people.`);
    }

    await mergeEnrolments(db, backup, keep, dup, counts);
    await mergeAssessmentRecords(db, backup, keep, dup, counts);
    const sessions = await mergeAttendance(db, backup, keep, dup, counts);
    await mergeSignatures(db, keep, dup, counts);
    await mergeOneToOne(db, backup, 'learner_profile', keep, dup, counts);
    await mergeOneToOne(db, backup, 'learner_signature', keep, dup, counts);

    for (const [t, c] of await userColumns(db)) {
      const n = await moveColumn(db, backup, t, c, keep, dup);
      if (n) counts[t] = (counts[t] || 0) + n;
    }
    await db.query(`DELETE FROM user_session WHERE user_id = $1`, [dup]).catch(() => undefined);
    await db.query(`UPDATE account_merge SET kept_user_id = $1 WHERE kept_user_id = $2`, [keep, dup]);

    // The other account's emails stay usable: sign-in reads secondary_email, check-in additional_emails.
    const have = new Set([k.email, k.secondary_email, ...(k.additional_emails || [])].map(lower).filter(Boolean));
    const extra = Array.from(new Set([d.email, d.secondary_email, ...(d.additional_emails || [])].map(lower)))
      .filter(e => e && e.includes('@') && !have.has(e));
    let secondary = k.secondary_email;
    if (!secondary && extra.length) secondary = extra.shift();
    const additional = Array.from(new Set([...(k.additional_emails || []), ...extra]));
    const placeholderName = !k.full_name || lower(k.full_name) === lower(k.email).split('@')[0];
    await db.query(
      `UPDATE app_user SET secondary_email = $2, additional_emails = $3::text[],
              full_name = CASE WHEN $4 AND COALESCE($5, '') <> '' THEN $5 ELSE full_name END, updated_at = NOW()
        WHERE id = $1`,
      [keep, secondary, additional, placeholderName, d.full_name],
    );

    // Nothing of the learner's may go with the deleted account.
    const left = (await db.query(
      `SELECT (SELECT COUNT(*) FROM enrollment WHERE user_id = $1)
            + (SELECT COUNT(*) FROM course_attendance WHERE user_id = $1 OR nric = '_uid_' || $1::text)
            + (SELECT COUNT(*) FROM link_assessment_submission WHERE user_id = $1)
            + (SELECT COUNT(*) FROM assessment_summary_record WHERE learner_user_id = $1) AS n`, [dup])).rows[0];
    if (Number(left?.n) > 0) throw new Error(`Merge left ${left.n} learner record(s) on the old account; nothing was changed.`);

    for (const s of sessions) await foldUidPlaceholders(db, s, keep);
    await db.query(`DELETE FROM app_user WHERE id = $1`, [dup]);
    await db.query(
      `INSERT INTO account_merge (kept_user_id, merged_user_id, merged_email, merged_name, course_run_id, mode, match_kind, actor_user_id, counts, backup)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [keep, dup, d.email, d.full_name, opts.courseRunId || null, opts.mode, opts.matchKind || null,
       opts.actorUserId || null, JSON.stringify(counts), JSON.stringify(backup)],
    );
    await db.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    return { ok: true, dryRun, keep: keepRef, merged: dupRef, counts };
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    if (err instanceof MergeRefused) return { ok: false, dryRun, keep: keepRef, merged: dupRef, counts: {}, refused: err.message };
    throw err;
  } finally {
    db.release();
  }
}
