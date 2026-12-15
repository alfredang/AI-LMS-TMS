import pool from '@/lib/db';
import { loadOrderEmailTemplates } from '@/lib/orderIntake/orderIntakeSettings';
import { SOP_EMAILS, sopEmailRows, type SopAddressFacts, type SopEmailRow } from './sopEmailRule';

/** The live To and Cc lists behind lib/sop/sopEmailRule.ts. A source that cannot be read counts as empty. */
async function loadSopAddressFacts(): Promise<SopAddressFacts> {
  const [provider, scheduler, templates] = await Promise.all([
    pool.query(`SELECT to_jsonb(tp) AS row FROM training_provider tp LIMIT 1`).then((r) => r.rows[0]?.row ?? {}).catch(() => ({})),
    pool.query(`SELECT id, alert_recipients FROM scheduler_config WHERE alert_recipients IS NOT NULL`)
      .then((r) => Object.fromEntries(r.rows.map((x) => [x.id, x.alert_recipients]))).catch(() => ({})),
    loadOrderEmailTemplates().catch(() => ({})),
  ]);
  return { provider, scheduler, templates: templates as SopAddressFacts['templates'], env: process.env };
}

export async function loadSopEmails(workflowId?: string): Promise<Record<string, SopEmailRow[]>> {
  const facts = await loadSopAddressFacts();
  const ids = workflowId ? [workflowId] : Object.keys(SOP_EMAILS);
  return Object.fromEntries(ids.map((id) => [id, sopEmailRows(id, facts)]));
}
