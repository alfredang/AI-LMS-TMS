import fs from 'fs';
import crypto from 'crypto';
import type { GrantImportBatchPreview } from './tpGatewayDisbursementTypes';
import { stage1UploadParseValidateMatchAndPersist } from './grantImportStage1';
import { acquireGrantImportRunLock, releaseGrantImportRunLock, withGrantImportRunLock } from './grantImportRunLock';
import os from 'os';
import path from 'path';

export type GrantImportUploadJobStatus = 'queued' | 'running' | 'done' | 'failed';

export type GrantImportUploadJobSnapshot = {
  id: string;
  status: GrantImportUploadJobStatus;
  pct: number; // 0-100
  message: string;
  createdAt: string;
  updatedAt: string;
  result?: GrantImportBatchPreview;
  error?: string;
};

type Job = GrantImportUploadJobSnapshot & {
  tempFilePath: string;
  filename: string | null;
  actorUserId: string | null;
  /** Bulk Grant run lock taken by the upload request (see grantImportRunLock). */
  lockToken?: string | null;
  cleanupTimer?: NodeJS.Timeout;
  lastPersistedAtMs?: number;
  /** Set by "Clear stuck run": the job stops at its next progress step before it saves anything. */
  cancelled?: boolean;
};

/**
 * Progress past this point means the batch row is being written (Stage 1 inserts the batch
 * just before reporting 82% "Saving rows"). A cleared job is only stopped before it, so a
 * clear can never leave a half-saved batch; after it, the job finishes on its own.
 */
const CANCEL_BEFORE_PCT = 80;

class GrantImportUploadCancelled extends Error {}

declare global {
  // eslint-disable-next-line no-var
  var __grantImportUploadJobs: Map<string, Job> | undefined;
  // eslint-disable-next-line no-var
  var __grantImportUploadJobsInit: boolean | undefined;
}

// Keep jobs stable across Next.js dev hot-reloads by storing in globalThis.
const JOBS: Map<string, Job> = globalThis.__grantImportUploadJobs ?? new Map<string, Job>();
globalThis.__grantImportUploadJobs = JOBS;
const JOB_TTL_MS = 30 * 60 * 1000;
const JOB_PERSIST_DIR = path.join(os.tmpdir(), 'ai-lms-tms-grant-import-jobs');
const PERSIST_THROTTLE_MS = 250;

function jobFilePath(jobId: string) {
  return path.join(JOB_PERSIST_DIR, `${jobId}.json`);
}

async function ensurePersistDir(): Promise<void> {
  await fs.promises.mkdir(JOB_PERSIST_DIR, { recursive: true });
}

function safeParseJson<T>(s: string): T | null {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function clampPct(p: number) {
  return Math.max(0, Math.min(100, Math.round(p)));
}

async function persistJob(job: Job, force = false): Promise<void> {
  const now = Date.now();
  if (!force && job.lastPersistedAtMs && now - job.lastPersistedAtMs < PERSIST_THROTTLE_MS) return;
  job.lastPersistedAtMs = now;

  try {
    await ensurePersistDir();
    const { cleanupTimer, ...serializable } = job;
    await fs.promises.writeFile(jobFilePath(job.id), JSON.stringify(serializable), 'utf8');
  } catch {
    // ignore persistence failures (should not break job processing)
  }
}

async function deletePersistedJob(jobId: string): Promise<void> {
  try {
    await fs.promises.unlink(jobFilePath(jobId));
  } catch {
    // ignore
  }
}

async function loadPersistedJobsOnce(): Promise<void> {
  if (globalThis.__grantImportUploadJobsInit) return;
  globalThis.__grantImportUploadJobsInit = true;

  try {
    await ensurePersistDir();
    const files = await fs.promises.readdir(JOB_PERSIST_DIR);
    const jobFiles = files.filter((f) => f.endsWith('.json'));

    for (const f of jobFiles) {
      const full = path.join(JOB_PERSIST_DIR, f);
      const raw = await fs.promises.readFile(full, 'utf8').catch(() => null);
      if (!raw) continue;
      const parsed = safeParseJson<Job>(raw);
      if (!parsed?.id) continue;

      // hydrate into memory
      const job: Job = { ...parsed };
      JOBS.set(job.id, job);
      scheduleCleanup(job);

      // If dev server restarted mid-run, resume automatically (never a cleared job).
      if ((job.status === 'queued' || job.status === 'running') && !job.cancelled) {
        job.status = 'queued';
        job.message = 'Resuming after restart';
        job.updatedAt = nowIso();
        void persistJob(job, true);
        void runJob(job).catch(() => {});
      }
    }
  } catch {
    // ignore
  }
}

function scheduleCleanup(job: Job) {
  if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
  job.cleanupTimer = setTimeout(() => {
    const j = JOBS.get(job.id);
    if (!j) return;
    // Never expire a job that is still running: a large file can take longer than the TTL, and
    // deleting it mid-run made the page show "Job not found or expired" and re-run the upload.
    // runJob() re-schedules this cleanup when it finishes, so the TTL counts from then.
    if (j.status === 'queued' || j.status === 'running') {
      scheduleCleanup(j);
      return;
    }
    try {
      if (j.tempFilePath) fs.unlink(j.tempFilePath, () => {});
    } catch {
      // ignore
    }
    JOBS.delete(job.id);
    void deletePersistedJob(job.id);
  }, JOB_TTL_MS);
}

export function createGrantImportUploadJob(input: {
  tempFilePath: string;
  filename: string | null;
  actorUserId: string | null;
  lockToken?: string | null;
}): { jobId: string } {
  void loadPersistedJobsOnce();
  const id = crypto.randomUUID();
  const job: Job = {
    id,
    status: 'queued',
    pct: 0,
    message: 'Queued',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    tempFilePath: input.tempFilePath,
    filename: input.filename,
    actorUserId: input.actorUserId,
    lockToken: input.lockToken ?? null,
  };
  JOBS.set(id, job);
  scheduleCleanup(job);
  void persistJob(job, true);

  // Fire-and-forget processing, started on the next turn of the event loop. Stage 1 reads and
  // parses the whole Excel file synchronously before its first await, so starting it in this
  // tick held back the upload request's reply until the parse was done — the page sat on
  // "Uploading… 0%" with no job id to poll.
  setImmediate(() => {
    void runJob(job).catch(() => {});
  });
  return { jobId: id };
}

export function getGrantImportUploadJob(jobId: string): GrantImportUploadJobSnapshot | null {
  void loadPersistedJobsOnce();
  const job = JOBS.get(jobId);
  if (!job) {
    // Try disk (in case request hits during/after dev reload).
    try {
      const raw = fs.existsSync(jobFilePath(jobId)) ? fs.readFileSync(jobFilePath(jobId), 'utf8') : null;
      if (raw) {
        const parsed = safeParseJson<Job>(raw);
        if (parsed?.id) {
          const hydrated: Job = { ...parsed };
          JOBS.set(jobId, hydrated);
          scheduleCleanup(hydrated);
          // Resume if it was mid-run (never a cleared job).
          if ((hydrated.status === 'queued' || hydrated.status === 'running') && !hydrated.cancelled) {
            hydrated.status = 'queued';
            hydrated.message = 'Resuming after restart';
            hydrated.updatedAt = nowIso();
            void persistJob(hydrated, true);
            void runJob(hydrated).catch(() => {});
          }
          const { tempFilePath, filename, actorUserId, cleanupTimer, lastPersistedAtMs, lockToken, cancelled, ...snap } = hydrated;
          return snap;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }
  const { tempFilePath, filename, actorUserId, cleanupTimer, lockToken, lastPersistedAtMs, cancelled, ...snap } = job;
  return snap;
}

/** Upload jobs still queued or running in this app process. */
export function listActiveGrantImportUploadJobs(): Array<GrantImportUploadJobSnapshot & { filename: string | null; actorUserId: string | null }> {
  return [...JOBS.values()]
    .filter((j) => (j.status === 'queued' || j.status === 'running') && !j.cancelled)
    .map((j) => ({
      id: j.id,
      status: j.status,
      pct: j.pct,
      message: j.message,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      filename: j.filename,
      actorUserId: j.actorUserId,
    }));
}

/**
 * "Clear stuck run": marks every queued/running upload job as failed (so its page stops waiting
 * and it is never resumed after a restart) and frees its run lock. A job still before the save
 * step stops at its next progress report; one already saving its batch finishes in the background.
 * Returns how many jobs were cleared.
 */
export function cancelActiveGrantImportUploadJobs(clearedBy: string): number {
  let n = 0;
  for (const job of JOBS.values()) {
    if (job.status !== 'queued' && job.status !== 'running') continue;
    job.cancelled = true;
    job.status = 'failed';
    job.message = 'Cleared';
    job.error = `This upload was cleared by ${clearedBy}. Please upload the file again.`;
    job.updatedAt = nowIso();
    releaseGrantImportRunLock(job.lockToken);
    void persistJob(job, true);
    n++;
  }
  return n;
}

async function runJob(job: Job): Promise<void> {
  if (job.cancelled) return;
  // A job resumed after a restart carries a token from the old process — take the lock afresh.
  if (!job.lockToken || globalThis.__grantImportRunLock?.token !== job.lockToken) {
    const lock = job.actorUserId ? await acquireGrantImportRunLock('upload', job.actorUserId) : null;
    job.lockToken = lock?.ok ? lock.token : null;
  }
  if (!job.lockToken) return runJobUnlocked(job);
  return withGrantImportRunLock(job.lockToken, () => runJobUnlocked(job));
}

async function runJobUnlocked(job: Job): Promise<void> {
  job.status = 'running';
  job.pct = 1;
  job.message = 'Reading file';
  job.updatedAt = nowIso();
  void persistJob(job, true);

  try {
    const result = await stage1UploadParseValidateMatchAndPersist({
      filepath: job.tempFilePath,
      filename: job.filename,
      actorUserId: job.actorUserId,
      onProgress: (p) => {
        if (job.cancelled && p.pct < CANCEL_BEFORE_PCT) throw new GrantImportUploadCancelled('Cleared');
        if (job.cancelled) return; // already saving — let it finish, keep the "cleared" status
        job.pct = clampPct(p.pct);
        job.message = p.message || job.message;
        job.updatedAt = nowIso();
        void persistJob(job, false);
      },
    });
    if (job.cancelled) return; // cleared while saving; the batch exists but this page gave up on it
    job.status = 'done';
    job.pct = 100;
    job.message = 'Completed';
    // Keep the batch, summary and enrolment impact, not the rows. Every row (with its whole
    // original Excel row) made the final progress reply ~7 MB for a ~4,900-row TPG file and it
    // failed with "Bad Gateway" after a successful upload — the same failure the preview route
    // had (ce17d62f). The page loads the rows from /batches/<id>/preview, which is slimmed.
    job.result = { ...result, rows: [] };
    job.updatedAt = nowIso();
    void persistJob(job, true);
  } catch (e: unknown) {
    if (job.cancelled) return; // status/error already set by the clear
    job.status = 'failed';
    job.pct = Math.max(1, job.pct);
    job.message = 'Failed';
    job.error = e instanceof Error ? e.message : 'Upload processing failed';
    job.updatedAt = nowIso();
    void persistJob(job, true);
  } finally {
    scheduleCleanup(job);
    void persistJob(job, true);
  }
}

// Best-effort init on module load
void loadPersistedJobsOnce();

