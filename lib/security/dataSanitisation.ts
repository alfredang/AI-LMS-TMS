/**
 * Data Sanitisation Agentic Flow (Agentic Workflows → Security; user rule, 2026-12-22): once a learner's
 * data is older than the window in Company Settings → Security Setting → Auto Sanitise Data (default 6
 * months), every copy of their NRIC and phone number keeps only its last 4 characters, the front masked
 * with `*` (*****567A, ****4567), and a date of birth only its year (1985), inside saved JSON copies too. The tables and their dates are
 * ./dataSanitisationTargets.ts, the mask ./piiMaskRule.ts.
 *
 * Job `auto_sanitise_data` (Sunday 2 AM SGT, Scheduler), or POST /api/external/auto-sanitise-data
 * (`dryRun` default true: counts the rows to check and changes nothing). Off when the switch is off.
 * Masking cannot be undone: nothing is copied anywhere first, which is the point.
 *
 * Batches of BATCH rows, walked by key, so each row is read once a run. A mask that collides on a unique
 * index (two learners in one session with the same last 4) gets one more star. A run stops between
 * batches when staff press Stop, and after BUDGET_MINUTES (the rest carries on at the next run), so it
 * never reaches the 60-minute "hung" mark. Each table is logged in auto_sanitise_data_log.
 */
import pool from '../db';
import { runStopRequested } from '../sop/workflowStop';
import type { ExecutionStep } from '../sop/workflowExecutionRule';
import { SANITISE_TARGETS, type SanitiseTarget } from './dataSanitisationTargets';
import { dobTextNeedsMaskSql, jsonNeedsMaskSql, maskDob, maskJsonPii, maskNric, maskPhone, textNeedsMaskSql, withExtraStar } from './piiMaskRule';

const BATCH = 1000;
const BUDGET_MINUTES = 40;
const MAX_EXTRA_STARS = 6;
const UNIQUE_VIOLATION = '23505';

export interface SanitiseTableResult {
  table: string;
  label: string;
  /** Rows read this run (dry run: rows that may need a mask). */
  rowsScanned: number;
  rowsUpdated: number;
  /** Masks that took an extra star to stay unique. */
  extraStars: number;
  status: 'success' | 'error' | 'skipped' | 'dry run' | 'not finished';
  message: string | null;
}

export interface SanitiseSummary {
  success: boolean;
  dryRun: boolean;
  enabled: boolean;
  runId: string;
  retentionMonths: number;
  cutoffDate: string;
  totalScanned: number;
  totalUpdated: number;
  /** False when the time limit or a Stop ended the run before the last table. */
  finished: boolean;
  stopped: boolean;
  message: string;
  error?: string;
  results: SanitiseTableResult[];
  /** The Execution tab's steps for this run (stepsFromJobResult uses them as they are). */
  executionSteps: ExecutionStep[];
}

async function ensureLogTable(): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS auto_sanitise_data_log (
      id SERIAL PRIMARY KEY, run_id TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), table_name TEXT NOT NULL,
      rows_scanned INTEGER NOT NULL DEFAULT 0, rows_updated INTEGER NOT NULL DEFAULT 0, cutoff_date DATE,
      status TEXT NOT NULL, message TEXT)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_auto_sanitise_data_log_run ON auto_sanitise_data_log(run_id, created_at DESC)`);
}

async function log(runId: string, cutoff: string | null, r: Pick<SanitiseTableResult, 'table' | 'rowsScanned' | 'rowsUpdated' | 'status' | 'message'>): Promise<void> {
  await pool.query(`INSERT INTO auto_sanitise_data_log (run_id, table_name, rows_scanned, rows_updated, cutoff_date, status, message)
    VALUES ($1, $2, $3, $4, $5, $6, $7)`, [runId, r.table, r.rowsScanned, r.rowsUpdated, cutoff, r.status, r.message])
    .catch((e) => console.error('[data-sanitisation] log failed:', e instanceof Error ? e.message : e));
}

/** The columns of a target this database has, with their types (a tenant may not have every table). */
async function presentColumns(t: SanitiseTarget): Promise<{ name: string; kind: SanitiseTarget['columns'][number]['kind']; udt: string }[]> {
  const { rows } = await pool.query(`SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t.table]);
  const types = new Map(rows.map((r: { column_name: string; udt_name: string }) => [r.column_name, r.udt_name]));
  if (!types.has(t.key)) return [];
  return t.columns.filter((c) => types.has(c.name)).map((c) => ({ ...c, udt: String(types.get(c.name)) }));
}

const needsMask = (c: { name: string; kind: string }): string => {
  const col = `t.${c.name}`;
  if (c.kind === 'json') return jsonNeedsMaskSql(col);
  if (c.kind === 'dob') return dobTextNeedsMaskSql(col);
  if (c.kind === 'dobDate') return `(${col} IS NOT NULL)`;
  return textNeedsMaskSql(col);
};
const predicate = (cols: { name: string; kind: string }[]) => cols.map(needsMask).join(' OR ');
/** The text column beside a DATE date of birth that keeps its year once the date is cleared. */
export const dobYearColumn = (name: string): string => `${name}_year`;

/** The masked value of one column, or undefined when it does not change. */
function masked(kind: string, value: unknown): string | undefined {
  if (value == null) return undefined;
  if (kind === 'json') {
    const parsed = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return undefined; } })() : value;
    if (parsed === undefined) return undefined;
    const out = maskJsonPii(parsed);
    return out.changed ? JSON.stringify(out.value) : undefined;
  }
  if (kind === 'dobDate') return maskDob(value) ?? undefined;           // always changes: the date is cleared
  if (kind === 'dob') { const y = maskDob(value); return y != null && y !== String(value) ? y : undefined; }
  const next = kind === 'nric' ? maskNric(String(value)) : maskPhone(String(value));
  return next != null && next !== value ? String(next) : undefined;
}

async function sweepTarget(t: SanitiseTarget, cutoff: string, dryRun: boolean, deadline: number): Promise<SanitiseTableResult & { stopped?: boolean }> {
  const base = { table: t.table, label: t.label, rowsScanned: 0, rowsUpdated: 0, extraStars: 0 };
  const { rows: [exists] } = await pool.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${t.table}`]);
  if (!exists?.ok) return { ...base, status: 'skipped', message: 'Table not on this system' };
  // The age test reads other tables (a learner's recent forms, a claim's class): without one of them nothing
  // can show the row is old enough, so the table is left alone.
  for (const other of t.requires ?? []) {
    const { rows: [has] } = await pool.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${other}`]);
    if (!has?.ok) return { ...base, status: 'skipped', message: `Needs table ${other}, not on this system` };
  }
  const cols = await presentColumns(t);
  if (!cols.length) return { ...base, status: 'skipped', message: 'Columns not on this system' };
  const from = `FROM ${t.table} t ${t.join ?? ''} WHERE (${t.aged}) AND (${predicate(cols)})`;

  if (dryRun) {
    const { rows: [c] } = await pool.query(`SELECT count(*)::int AS n ${from}`, [cutoff]);
    return { ...base, rowsScanned: c.n, status: 'dry run', message: c.n ? `${c.n} row(s) to check` : null };
  }

  // A DATE date of birth keeps its year beside it, in a text column made here on first use.
  // The date itself is cleared, so it must allow NULL (the Personal Form table was created with NOT NULL;
  // left on, the sweep of the whole table fails and its NRIC and phone numbers stay unmasked too).
  for (const c of cols) {
    if (c.kind !== 'dobDate') continue;
    await pool.query(`ALTER TABLE ${t.table} ADD COLUMN IF NOT EXISTS ${dobYearColumn(c.name)} TEXT`);
    await pool.query(`ALTER TABLE ${t.table} ALTER COLUMN ${c.name} DROP NOT NULL`);
  }
  let last: string | number = t.keyType === 'uuid' ? '00000000-0000-0000-0000-000000000000' : -2147483648;
  let firstError: string | null = null;
  const setList = cols.map((c, i) => (c.kind === 'dobDate'
    ? `${c.name} = CASE WHEN v.c${i} IS NULL THEN t.${c.name} END, ${dobYearColumn(c.name)} = COALESCE(v.c${i}, t.${dobYearColumn(c.name)})`
    : `${c.name} = CASE WHEN v.c${i} IS NULL THEN t.${c.name} ELSE v.c${i}::${c.udt} END`)).join(', ');
  const unnestCols = cols.map((_, i) => `$${i + 2}::text[]`).join(', ');
  const vCols = cols.map((_, i) => `c${i}`).join(', ');
  const batchUpdate = `UPDATE ${t.table} t SET ${setList} FROM unnest($1::${t.keyType}[], ${unnestCols}) AS v(k, ${vCols}) WHERE t.${t.key} = v.k`;
  const rowUpdate = `UPDATE ${t.table} t SET ${cols.map((c, i) => (c.kind === 'dobDate'
    ? `${c.name} = CASE WHEN $${i + 2}::text IS NULL THEN t.${c.name} END, ${dobYearColumn(c.name)} = COALESCE($${i + 2}::text, t.${dobYearColumn(c.name)})`
    : `${c.name} = COALESCE($${i + 2}::text::${c.udt}, t.${c.name})`)).join(', ')} WHERE t.${t.key} = $1`;

  for (;;) {
    if (Date.now() > deadline) return { ...base, status: 'not finished', message: `Time limit reached: ${base.rowsUpdated} masked so far, the rest carries on at the next run` };
    if (await runStopRequested()) return { ...base, status: 'not finished', message: 'Stopped by staff', stopped: true };
    const { rows } = await pool.query(
      `SELECT t.${t.key} AS k, ${cols.map((c) => `t.${c.name}`).join(', ')} ${from} AND t.${t.key} > $2::${t.keyType} ORDER BY t.${t.key} LIMIT ${BATCH}`,
      [cutoff, last]);
    if (!rows.length) break;
    base.rowsScanned += rows.length;
    last = rows[rows.length - 1].k;
    const changes = rows.map((r: Record<string, unknown>) => ({ k: r.k, values: cols.map((c) => masked(c.kind, r[c.name])) }))
      .filter((ch) => ch.values.some((v) => v !== undefined));
    if (changes.length) {
      try {
        await pool.query(batchUpdate, [changes.map((ch) => ch.k), ...cols.map((_, i) => changes.map((ch) => ch.values[i] ?? null))]);
        base.rowsUpdated += changes.length;
      } catch (e) {
        if ((e as { code?: string }).code !== UNIQUE_VIOLATION) throw e;
        // Two masks collide on a unique index: one row at a time, with one more star until it is unique.
        for (const ch of changes) {
          let values = ch.values.map((v) => v ?? null);
          for (let extra = 0; ; extra++) {
            try {
              await pool.query(rowUpdate, [ch.k, ...values]);
              base.rowsUpdated += 1;
              if (extra) base.extraStars += 1;
              break;
            } catch (rowErr) {
              const code = (rowErr as { code?: string }).code;
              if (code !== UNIQUE_VIOLATION || extra >= MAX_EXTRA_STARS) {
                firstError ??= rowErr instanceof Error ? rowErr.message : String(rowErr);
                break;
              }
              values = values.map((v, i) => (v != null && cols[i].kind === 'nric' ? withExtraStar(v) : v));
            }
          }
        }
      }
    }
    if (rows.length < BATCH) break;
  }
  const note = [base.extraStars ? `${base.extraStars} with an extra * to stay unique` : '', firstError ?? ''].filter(Boolean).join('; ');
  return { ...base, status: firstError ? 'error' : 'success', message: note || null };
}

function stepFor(r: SanitiseTableResult): ExecutionStep {
  const counts = r.status === 'dry run' ? `${r.rowsScanned} row(s) to check` : `${r.rowsUpdated} masked of ${r.rowsScanned} checked`;
  const detail = [counts, r.message].filter(Boolean).join(' · ');
  if (r.status === 'error') return { name: r.label, status: 'failed', detail };
  if (r.status === 'skipped') return { name: r.label, status: 'skipped', detail: r.message ?? '' };
  if (r.status === 'not finished') return { name: r.label, status: 'skipped', detail };
  return { name: r.label, status: 'completed', detail };
}

export async function runDataSanitisation(options: { dryRun?: boolean; budgetMinutes?: number } = {}): Promise<SanitiseSummary> {
  const dryRun = options.dryRun !== false;
  const deadline = Date.now() + (options.budgetMinutes ?? BUDGET_MINUTES) * 60_000;
  await ensureLogTable();
  const runId = `sanitise_${Date.now()}`;
  const { rows: [tp] } = await pool.query(`SELECT auto_mask_sensitive_data, sanitise_after_months FROM training_provider LIMIT 1`);
  const enabled = !!tp?.auto_mask_sensitive_data;
  const retentionMonths = Math.max(1, Number(tp?.sanitise_after_months ?? 6) || 6);
  const { rows: [c] } = await pool.query(
    `SELECT to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date - make_interval(months => $1), 'YYYY-MM-DD') AS cutoff`, [retentionMonths]);
  const cutoffDate: string = c.cutoff;
  const head: ExecutionStep[] = [
    { name: 'Auto Sanitise Data switch on?', status: enabled ? 'completed' : 'skipped', detail: enabled ? 'On' : 'Off in Company Settings → Security Setting' },
  ];
  const empty = { dryRun, enabled, runId, retentionMonths, cutoffDate, totalScanned: 0, totalUpdated: 0, results: [] as SanitiseTableResult[] };

  if (!enabled && !dryRun) {
    await log(runId, cutoffDate, { table: '(toggle off)', rowsScanned: 0, rowsUpdated: 0, status: 'skipped', message: 'auto_mask_sensitive_data is disabled' });
    return { ...empty, success: true, finished: true, stopped: false, message: 'Skipped: Auto Sanitise Data is off', executionSteps: head };
  }
  head.push({ name: `Cutoff: ${cutoffDate}`, status: 'completed', detail: `Data of classes that ended over ${retentionMonths} month(s) ago` });

  const results: SanitiseTableResult[] = [];
  let stopped = false;
  let outOfTime = false;
  for (const target of SANITISE_TARGETS) {
    if (stopped || outOfTime) {
      results.push({ table: target.table, label: target.label, rowsScanned: 0, rowsUpdated: 0, extraStars: 0, status: 'not finished',
        message: stopped ? 'Not reached: stopped by staff' : 'Not reached: time limit, carries on at the next run' });
      continue;
    }
    let r: SanitiseTableResult & { stopped?: boolean };
    try {
      r = await sweepTarget(target, cutoffDate, dryRun, deadline);
    } catch (e) {
      r = { table: target.table, label: target.label, rowsScanned: 0, rowsUpdated: 0, extraStars: 0, status: 'error', message: e instanceof Error ? e.message : String(e) };
      console.error(`[data-sanitisation] ${target.table}:`, r.message);
    }
    if (r.stopped) stopped = true;
    else if (r.status === 'not finished') outOfTime = true;
    const { stopped: _s, ...result } = r;
    results.push(result);
    if (!dryRun) await log(runId, cutoffDate, result);
  }

  const totalScanned = results.reduce((n, r) => n + r.rowsScanned, 0);
  const totalUpdated = results.reduce((n, r) => n + r.rowsUpdated, 0);
  const failed = results.filter((r) => r.status === 'error');
  const finished = !stopped && !outOfTime;
  const message = dryRun
    ? `Dry run: ${totalScanned} row(s) to check before ${cutoffDate}; nothing changed`
    : `${totalUpdated} row(s) masked of ${totalScanned} checked${finished ? '' : stopped ? '; stopped by staff' : '; time limit reached, the rest carries on at the next run'}`;
  console.log(`🧹 [data-sanitisation] ${runId} ${message}`);
  return {
    ...empty, totalScanned, totalUpdated, results, finished, stopped, message,
    success: failed.length === 0,
    ...(failed.length ? { error: failed.map((r) => `${r.label}: ${r.message}`).join('; ').slice(0, 1000) } : {}),
    executionSteps: [...head, ...results.map(stepFor), dryRun
      ? { name: `Total: ${totalScanned.toLocaleString('en-SG')} record(s) to check`, status: 'completed' as const, detail: 'Dry run: nothing changed' }
      : { name: `Total: ${totalUpdated.toLocaleString('en-SG')} record(s) sanitised`, status: 'completed' as const, detail: `of ${totalScanned.toLocaleString('en-SG')} checked` }],
  };
}
