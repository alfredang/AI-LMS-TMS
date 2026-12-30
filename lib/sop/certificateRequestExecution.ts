import { randomUUID } from 'node:crypto';
import pool from '../db';
import type { CertificateRequest } from '../services/certificateRequestRules';
import { ensureWorkflowExecutionTable } from './workflowExecutionLog';
import { buildExecution, executionCutOff, executionStatus, EXECUTION_KEEP_DAYS, type ExecutionStep } from './workflowExecutionRule';

const JOB = 'cert-request';

// Use the shared execution table, without registering a Scheduler job. Only controlled
// messages, counts and recognised course codes belong here. Never store the form or errors.
export class CertificateRequestExecution {
  private readonly id = randomUUID();
  private readonly started = new Date();
  private readonly steps: ExecutionStep[] = [];
  private readonly title: string;
  private pending = Promise.resolve();
  private stage = 'Check the request';

  constructor(request: CertificateRequest) {
    const code = /^TGS-\d{1,12}$/i.test(request.courseCode) ? request.courseCode.toUpperCase() : '';
    this.title = [request.nonFunded ? 'WSQ + non-funded' : 'WSQ funded', code].filter(Boolean).join(' · ');
    this.step('Receive the storefront request', 'completed', 'Service and form checks passed.');
    this.progress('Match the learner and check enrolments');
  }

  step(name: string, status: 'completed' | 'failed' | 'skipped', detail: string) {
    this.steps.push({ name, status, detail, at: new Date().toISOString() });
  }

  progress(name: string) {
    this.stage = name;
    this.save([...this.steps, { name, status: 'processing' }], false);
  }

  finish(failed: boolean) {
    if (failed) this.step(this.stage, 'failed', 'Processing failed. Check the service and mail logs before retrying.');
    this.save(this.steps, true);
    return this.pending;
  }

  // Serialize snapshots without holding up the MMS response or sending a second email.
  private save(steps: ExecutionStep[], final: boolean) {
    const finished = final ? new Date() : null;
    this.pending = this.pending.then(async () => {
      await ensureWorkflowExecutionTable();
      if (final) {
        await pool.query(`DELETE FROM workflow_execution WHERE job_id=$1 AND started_at < NOW() - ($2::int * INTERVAL '1 day')`,
          [JOB, EXECUTION_KEEP_DAYS]);
      }
      await pool.query(`INSERT INTO workflow_execution (id, job_id, job_name, trigger, status, started_at, finished_at, steps)
        VALUES ($1,$2,$3,'storefront',$4,$5,$6,$7::jsonb)
        ON CONFLICT (id) DO UPDATE SET status=EXCLUDED.status, finished_at=EXCLUDED.finished_at, steps=EXCLUDED.steps`,
        [this.id, JOB, this.title, final ? executionStatus(steps) : 'processing', this.started, finished, JSON.stringify(steps)]);
    }).catch(() => { console.warn('[certificate-request] Workflow history could not be saved'); });
  }
}

export async function certificateRequestExecutions() {
  await ensureWorkflowExecutionTable();
  const { rows } = await pool.query(`SELECT id, job_name, started_at, finished_at, status, steps
    FROM workflow_execution WHERE job_id=$1 AND started_at >= NOW() - ($2::int * INTERVAL '1 day')
    ORDER BY started_at DESC LIMIT 200`, [JOB, EXECUTION_KEEP_DAYS]);
  return rows.map(row => {
    const interrupted = row.status === 'processing' && executionCutOff(row.started_at, row.finished_at);
    const steps: ExecutionStep[] = row.steps.map((step: ExecutionStep) => interrupted && step.status === 'processing'
      ? { ...step, status: 'failed', detail: 'No final result recorded. Check mail history before retrying.' } : step);
    return buildExecution({ id: row.id, kind: 'item', title: row.job_name, trigger: 'Storefront certificate request',
      status: !interrupted && row.status === 'processing' ? 'processing' : undefined,
      subtitle: steps.at(-1)?.detail ?? steps.at(-1)?.name, steps, startedAt: row.started_at, finishedAt: row.finished_at });
  });
}
