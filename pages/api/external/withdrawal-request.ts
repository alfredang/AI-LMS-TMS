import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { classChangeStopped, saveClassChange, saveClassChangeSafely } from '@lib/reschedule/storefrontClassChange';
import { recordedHere, withdrawalRecord } from '@lib/reschedule/storefrontClassChangeRule';
import { withdrawLearner } from '@lib/reschedule/withdrawalRequest';
import { withdrawalSummary } from '@lib/reschedule/withdrawalRequestRule';
import { STOPPED_REASON } from '@lib/sop/workflowStop';

/**
 * Class Withdrawal workflow, the WSQ half (user requests 2026-12-21).
 *
 * TRIGGER: the storefront (ai-mms MMD_Refund_Model_Service) calls this the moment a learner submits
 * the Withdrawal Form for a WSQ (TGS-) class, and again every hour while it has had no answer.
 * ai-mms emails the Finance and Operations teams (refund needed, refund amount, class details) and
 * the learner's confirmation, and draws the flow (Agentic Workflows → Training → Withdrawal).
 * The one email from here goes to the learner, when their SkillsFuture Credit claim was cancelled.
 *
 * POST /api/external/withdrawal-request   (x-api-key: the TMS service key)
 *   Body: dryRun   default true: check the request and save or change nothing
 *         request  { sourceSite, sourceId, learnerName, learnerEmail, learnerPhone, nric,
 *                    courseTitle, courseCode, currentRunId? (SSG course run ID), orderRef,
 *                    netAmountPaid, skillsfutureClaimed, refundAmount, reason, submittedAt }
 *   Does: 1. keeps the request in storefront_class_change (the NRIC masked to its last 4
 *            characters) for Admin → Reschedule & Cancel → Learner requests: the record of every
 *            WSQ withdrawal;
 *         2. with a currentRunId: cancels the learner's TPGateway enrolment (user rule 2026-12-21; a
 *            refusal is reported in the summary and staff cancel it on Reschedule & Cancel), then
 *            takes the learner off that class (enrolment Admin Removed, so off
 *            the class list and the Admin Calendar) and off its Google Calendar events
 *            (lib/reschedule/withdrawalRequest.ts);
 *         3. the class has no learner left → Cancelled, its calendar events removed (so it is off
 *            the Admin Calendar and Google Calendar); Google emails nobody;
 *         4. the learner's SkillsFuture Credit claim (user rule 2026-12-21): when the TMS holds a
 *            claim ID for the learner on this class (Personal Form, Direct Application or Company
 *            Application), the claim is read from SSG and, when it is theirs, for this course and
 *            still open, cancelled there; the learner is then emailed that it was cancelled
 *            (template withdrawal_sfc_cancelled, once per claim, Cc the Finance team). A claim SSG
 *            did not cancel is said in the summary for Finance (lib/reschedule/withdrawalSfcClaim.ts).
 *         No refund is paid here (ai-mms alerts Finance). A learner marked present, or a class
 *         that has started, is never changed (422).
 *   Answer: 200 { success, recorded: true, removed: true, summary, class: { courseRunId, startDate, endDate }, … }
 *           200 { success, recorded: true, removed: false, summary } without a currentRunId
 *               (the learner typed the course: staff withdraw them)
 *           200 { success, recorded: false, skipped } for a non-WSQ (C-code) course, which is
 *               the storefront's own (lib/reschedule/storefrontClassChangeRule.ts)
 *           400 { success: false, error, errors } when the request is incomplete
 *           422 { success: false, recorded: true, error, blockers } when the learner cannot be
 *               taken off the class (nothing changed)
 *   Safe to repeat: the same sourceSite + sourceId updates its row, and a learner already off the
 *   class answers 200 with alreadyRemoved.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  try {
    const body = req.body || {};
    const dryRun = body.dryRun !== false;
    const { record, errors } = withdrawalRecord(body.request || {});
    if (errors.length) return res.status(400).json({ success: false, error: errors[0], errors });
    if (!recordedHere(record.courseCode)) {
      return res.status(200).json({ success: true, dryRun, recorded: false, skipped: 'A non-WSQ course: the request stays on the storefront.' });
    }
    if (dryRun) return res.status(200).json({ success: true, dryRun: true, recorded: false, removed: false });

    const saved = await saveClassChange(record, 'received', null);
    console.log(`[external/withdrawal-request] ${record.sourceSite || '?'}#${record.sourceId}: ${record.courseCode || record.courseTitle} ${record.currentRunId || 'no class'} for ${record.learnerEmail}`);
    if (await classChangeStopped(record)) return res.status(200).json({ success: true, dryRun: false, recorded: true, removed: false, summary: STOPPED_REASON, ...saved });
    if (!record.currentRunId) {
      const summary = 'No class chosen on the form: staff to withdraw the learner on Reschedule & Cancel.';
      await saveClassChangeSafely(record, 'received', summary);
      return res.status(200).json({ success: true, dryRun: false, recorded: true, removed: false, summary, ...saved });
    }

    const result = await withdrawLearner(record.currentRunId, record.learnerEmail as string,
      { learnerName: record.learnerName, sfcClaimed: record.sfcClaimed });
    if (!result.ok) {
      const why = result.blockers.join('; ');
      await saveClassChangeSafely(record, 'failed', `Not withdrawn: ${why}`);
      return res.status(422).json({ success: false, recorded: true, error: 'The learner cannot be withdrawn', blockers: result.blockers, ...saved });
    }
    const summary = withdrawalSummary(result.outcome);
    await saveClassChangeSafely(record, 'completed', summary);
    return res.status(200).json({
      success: true, dryRun: false, recorded: true, removed: true, ...saved, ...result.outcome, summary,
      class: { courseRunId: record.currentRunId, startDate: result.startDate, endDate: result.endDate },
    });
  } catch (err: any) {
    console.error('external/withdrawal-request failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'withdrawal failed' });
  }
}

export default withServiceAuth(handler);
