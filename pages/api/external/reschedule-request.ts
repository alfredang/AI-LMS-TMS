import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@lib/db';
import { withServiceAuth } from '@lib/auth/withAuth';
import { checkLmsReadiness, executeRescheduleFlow } from '@lib/rescheduleHelpers';
import { afterLearnerMoved, learnerInRun, listLearnerReschedules, loadRunFacts } from '@lib/reschedule/rescheduleRequest';
import { rescheduleSummary } from '@lib/reschedule/rescheduleRequestRule';
import { saveClassChangeSafely } from '@lib/reschedule/storefrontClassChange';
import { rescheduleRecord } from '@lib/reschedule/storefrontClassChangeRule';

/**
 * Class Reschedule workflow, the WSQ half (user request 2026-12-20).
 *
 * TRIGGER: the storefront (ai-mms MMD_Reschedule_Model_Service) calls this the moment a learner
 * submits the Class Reschedule Request form for a WSQ (TGS-) class, and again every hour while it
 * has had no answer. ai-mms records the request, emails the learner's confirmation (Cc the Finance
 * and Operations teams) and draws the flow (Agentic Workflows → Training → Reschedule); nothing is
 * emailed to the learner from here.
 *
 * GET /api/external/reschedule-request?learnerEmail=…   (x-api-key: the TMS service key)
 *   → { success, enrolments: [{ courseRunId, courseCode, courseTitle, startDate, endDate,
 *        targets: [{ courseRunId, startDate, endDate }] }] }
 *   The learner's WSQ classes that have not started and the classes each can move to.
 *
 * POST /api/external/reschedule-request
 *   Body: dryRun   default true: check the request and change nothing
 *         request  { sourceSite, sourceId, learnerEmail, currentRunId, targetRunId } (SSG course run IDs)
 *   Does: 1. moves the learner (TPGateway enrolment, LMS class, Google Calendar guests:
 *            lib/rescheduleHelpers.executeRescheduleFlow);
 *         2. the new class has no trainer → Trainer Assignment invites the next approved trainer;
 *         3. the old class has no learner left → Cancelled, its calendar events removed (so it is off
 *            the Admin Calendar and Google Calendar); Google emails nobody.
 *   Answer: 200 { success, moved: true, summary, target: { courseRunId, startDate, endDate }, … }
 *           422 { success: false, error, blockers } when the learner cannot be moved (nothing changed,
 *               or the TPGateway step failed)
 *   Safe to repeat: a learner already in the target class answers 200 with alreadyMoved.
 *   Recorded: every real request (not a dry run) is kept in storefront_class_change with what
 *   happened, and listed on Admin → Reschedule & Cancel → Website requests
 *   (lib/reschedule/storefrontClassChangeRule.ts). A record that cannot be kept never stops the move.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      const email = String(req.query.learnerEmail || '').trim();
      if (!email) return res.status(400).json({ success: false, error: 'learnerEmail is required' });
      return res.status(200).json({ success: true, enrolments: await listLearnerReschedules(email) });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }
    const body = req.body || {};
    const r = body.request || {};
    const rr = {
      current_run_id: String(r.currentRunId || '').trim(),
      target_run_id: String(r.targetRunId || '').trim(),
      learner_email: String(r.learnerEmail || '').trim(),
    };
    if (!rr.current_run_id || !rr.target_run_id || !rr.learner_email) {
      return res.status(400).json({ success: false, error: 'request.learnerEmail, request.currentRunId and request.targetRunId are required' });
    }
    const dryRun = body.dryRun !== false;
    // The request as the storefront sent it; saved only for a real run.
    const record = dryRun ? null : rescheduleRecord(r);
    await saveClassChangeSafely(record, 'received', null);
    const query = pool.query.bind(pool);

    const [current, target] = await Promise.all([loadRunFacts(rr.current_run_id), loadRunFacts(rr.target_run_id)]);
    // A repeated request (the storefront had no answer the first time): already in the target class.
    const alreadyMoved = !!current && !!target && current.uuid !== target.uuid
      && await learnerInRun(target.uuid, rr.learner_email) && !(await learnerInRun(current.uuid, rr.learner_email));

    let calendarSynced = true;
    if (!alreadyMoved) {
      const ready = await checkLmsReadiness(rr, query);
      if (!ready.canApprove) {
        await saveClassChangeSafely(record, 'failed', `The learner cannot be moved: ${(ready.blockers || []).join('; ') || 'not ready'}`);
        return res.status(422).json({ success: false, error: 'The learner cannot be moved', blockers: ready.blockers, warnings: ready.warnings });
      }
      if (dryRun) return res.status(200).json({ success: true, dryRun: true, moved: false, warnings: ready.warnings });
      console.log(`[external/reschedule-request] ${r.sourceSite || '?'}#${r.sourceId || '?'}: ${rr.current_run_id} → ${rr.target_run_id} for ${rr.learner_email}`);
      const result = await executeRescheduleFlow(rr, query);
      if (result.error && (!result.tpg_synced || !result.enrollment_moved)) {
        await saveClassChangeSafely(record, 'failed', `The move did not finish: ${result.error}`);
        return res.status(422).json({ success: false, error: result.error, blockers: [result.error], result });
      }
      calendarSynced = result.calendar_synced;
    } else if (dryRun) {
      return res.status(200).json({ success: true, dryRun: true, moved: true, alreadyMoved: true });
    }

    const after = await afterLearnerMoved(rr.current_run_id, rr.target_run_id);
    const outcome = { currentRunId: rr.current_run_id, targetRunId: rr.target_run_id, alreadyMoved, calendarSynced, ...after };
    const summary = rescheduleSummary(outcome);
    await saveClassChangeSafely(record, 'completed', summary);
    return res.status(200).json({
      success: true, dryRun: false, moved: true, ...outcome,
      summary,
      target: { courseRunId: rr.target_run_id, startDate: target?.startDate ?? null, endDate: target?.endDate ?? null },
    });
  } catch (err: any) {
    console.error('external/reschedule-request failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'reschedule failed' });
  }
}

export default withServiceAuth(handler);
