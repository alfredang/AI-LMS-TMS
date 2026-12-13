import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runFundedClassEmails, type FundedClassEmailSummary } from '../../../lib/email/fundedClassEmails';
import { fundedClassEmailJob, type FundedClassEmailKind } from '../../../lib/email/fundedClassEmailRule';

/**
 * External API: Funded (TGS) Class Emails
 *
 * SCHEDULE: daily 10 AM SGT, two jobs (Task Scheduler):
 *   auto_send_funded_class_confirmation  kind=confirmation  Final Class Confirmation, 7 days ahead
 *   auto_send_funded_class_welcome       kind=welcome       Welcome to TIA TMS, 3 days ahead
 *   auto_send_funded_class_trainer_confirmation kind=trainer_confirmation  trainers' Class Confirmation, 7 days ahead
 *     (pushes the class's TMS-assigned trainers to TPGateway first when TPG lacks them; dryRun only reports)
 *   auto_send_funded_class_trainer_welcome kind=trainer_welcome  trainers' Welcome to TIA TMS, 3 days ahead
 *
 * One email per CONFIRMED class (Confirmed, a learner, a trainer): From the sending
 * account, To the template's To address (else the support email), Cc the template's CC,
 * every learner in Bcc. Calendar guests are imported as learners first.
 * Rule: lib/email/fundedClassEmailRule.ts.
 *
 * POST /api/external/funded-class-emails
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body: kind         'confirmation' | 'welcome' | 'trainer_confirmation' | 'trainer_welcome'
 *       dryRun       default true: report who would be emailed, send nothing, import nobody
 *       courseRunId  optional: one class (course_run_id or uuid), ignoring the date window
 *       previewTo    optional: send one rendered class email to this address only (no Cc/Bcc, no log)
 */

export async function runAutomation(kind: FundedClassEmailKind): Promise<FundedClassEmailSummary> {
  const summary = await runFundedClassEmails(kind);
  if (summary.errors > 0) {
    throw new Error(`Funded class ${kind} emails: ${summary.errors} error(s), ${summary.totalSent} recipient(s) emailed`);
  }
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const job = fundedClassEmailJob(input.kind);
  if (!job) return res.status(400).json({ success: false, error: "kind must be 'confirmation', 'welcome', 'trainer_confirmation' or 'trainer_welcome'" });
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await runFundedClassEmails(job.kind, {
      dryRun: input.previewTo ? false : dryRun,
      courseRunId: typeof input.courseRunId === 'string' && input.courseRunId.trim() ? input.courseRunId.trim() : undefined,
      previewTo: typeof input.previewTo === 'string' ? input.previewTo : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ funded-class-emails error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
