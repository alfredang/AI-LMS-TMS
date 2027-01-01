import pool from '../db';
import { ensureSoftwareDownloadsColumn } from '../course/softwareDownloads';
import { readSoftwareDownloads } from '../course/softwareDownloadRule';
import { runStopRequested } from '../sop/workflowStop';
import { getLahLahPostConfig, registerLahLahPostLearners, type LahLahPostConfig } from './lahlahPostApi';
import {
  LAHLAH_POST_HOST, LAHLAH_POST_LEARNERS_SQL, inBatches, isEmail, usesLahLahPost, type LahLahPostLearner,
} from './lahlahPostRule';

/**
 * Job `register_lahlahpost_learners` (rule: lahlahPostRule.ts): a free LahLah Post account for each learner
 * of the current and upcoming classes of a course that uses LahLah Post. Each address is recorded in
 * lahlahpost_registration once LahLah Post has answered for it, so it is sent once. A failed call records
 * nobody; the next run sends them again. No key set = nothing happens.
 */
export interface LahLahPostRunSummary {
  enabled: boolean;
  dryRun: boolean;
  /** Courses whose software list has LahLah Post. */
  courses: number;
  /** Learners not registered yet. */
  candidates: number;
  created: number;
  existing: number;
  invalid: number;
  message: string | null;
}

let ensured: Promise<void> | null = null;
/** Migrations don't run on deploy. Twin: database/migrations/lahlahpost_learners.sql. */
function ensureRegistrationTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS lahlahpost_registration (
        email         TEXT PRIMARY KEY,
        status        TEXT NOT NULL CHECK (status IN ('registered', 'invalid')),
        registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

/** Whether this person's own account email is registered. Any doubt is "no": the page then says how to sign up. */
export async function hasLahLahPostAccount(userId: string | undefined): Promise<boolean> {
  try {
    await ensureRegistrationTable();
    const r = await pool.query(
      `SELECT 1 FROM app_user au JOIN lahlahpost_registration r ON r.email = LOWER(TRIM(au.email))
        WHERE au.id::text = $1 AND r.status = 'registered'`,
      [userId ?? '']
    );
    return (r.rowCount ?? 0) > 0;
  } catch (err) {
    console.error('[lahlahpost] registration not read:', err instanceof Error ? err.message : err);
    return false;
  }
}

async function coursesUsingLahLahPost(): Promise<string[]> {
  await ensureSoftwareDownloadsColumn();
  const { rows } = await pool.query<{ id: string; software_downloads: unknown }>(
    'SELECT id, software_downloads FROM course WHERE software_downloads::text ILIKE $1',
    [`%${LAHLAH_POST_HOST}%`]
  );
  return rows.filter((r) => usesLahLahPost(readSoftwareDownloads(r.software_downloads))).map((r) => r.id);
}

async function registerBatch(cfg: LahLahPostConfig, batch: LahLahPostLearner[], summary: LahLahPostRunSummary): Promise<void> {
  const answer = await registerLahLahPostLearners(cfg, batch);
  await pool.query(
    `INSERT INTO lahlahpost_registration (email, status)
     SELECT email, CASE WHEN email = ANY($2::text[]) THEN 'invalid' ELSE 'registered' END FROM unnest($1::text[]) AS email
     ON CONFLICT (email) DO NOTHING`,
    [batch.map((l) => l.email), answer.invalid]
  );
  summary.created += answer.created;
  summary.existing += answer.existing;
  summary.invalid += answer.invalid.length;
}

export async function registerLahLahPostClassLearners(options: { dryRun?: boolean } = {}): Promise<LahLahPostRunSummary> {
  const summary: LahLahPostRunSummary = {
    enabled: false, dryRun: options.dryRun !== false, courses: 0, candidates: 0, created: 0, existing: 0, invalid: 0, message: null,
  };
  const cfg = await getLahLahPostConfig();
  if (!cfg.apiKey) {
    summary.message = 'LahLah Post API key not set (Company Settings → Integrations → LahLah Post)';
    return summary;
  }
  summary.enabled = true;

  const courseIds = await coursesUsingLahLahPost();
  summary.courses = courseIds.length;
  if (!courseIds.length) {
    summary.message = 'No course lists LahLah Post under Software Download';
    return summary;
  }
  await ensureRegistrationTable();
  const { rows } = await pool.query<LahLahPostLearner>(LAHLAH_POST_LEARNERS_SQL, [courseIds]);
  const learners = rows.filter((l) => isEmail(l.email));
  summary.candidates = learners.length;
  if (summary.dryRun) return summary;

  for (const batch of inBatches(learners)) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    await registerBatch(cfg, batch, summary);
  }
  console.log(`[lahlahpost] created=${summary.created} existing=${summary.existing} invalid=${summary.invalid}`);
  return summary;
}
