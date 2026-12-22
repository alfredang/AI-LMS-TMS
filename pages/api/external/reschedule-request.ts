import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@lib/db';
import { withServiceAuth } from '@lib/auth/withAuth';
import { checkLmsReadiness, executeRescheduleFlow } from '@lib/rescheduleHelpers';
import { afterLearnerMoved, learnerInRun, listLearnerReschedules, loadRunFacts, moveSsgEnrolmentRecord, settleNewClassCalendar } from '@lib/reschedule/rescheduleRequest';
import { findWaitingPlace } from '@lib/reschedule/reEnrolOnNewRun';
import { ensureRunSessions, resolveCurrentRun, resolveTargetRun } from '@lib/reschedule/rescheduleTarget';
import { rescheduleSummary } from '@lib/reschedule/rescheduleRequestRule';
import { classChangeStopped, saveClassChangeSafely } from '@lib/reschedule/storefrontClassChange';
import { rescheduleRecord } from '@lib/reschedule/storefrontClassChangeRule';
import { STOPPED_REASON } from '@lib/sop/workflowStop';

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
 *         request  { sourceSite, sourceId, learnerEmail, currentRunId, targetRunId } (SSG course run IDs),
 *                  or, for a request the learner typed by hand (user rule 2026-12-21: every WSQ
 *                  request starts the flow here), { ..., courseCode, originalStartDate, newStartDate }
 *                  with no run IDs: newStartDate is what the learner typed ("april", "12 Apr 2027")
 *   Does: 0. no run IDs: the class left is the learner's class of the course that has not started;
 *            the class joined is the one the WEBSITE's schedule sells for the date asked
 *            (lib/reschedule/rescheduleTargetRule.ts), found in the TMS, else imported from TPGateway,
 *            else created there with its sessions (answer 200 { moved: false, pending: true }: the
 *            website asks again every hour). A class with no sessions in the TMS gets them from TPGateway;
 *         1. moves the learner (TPGateway enrolment, LMS class, Google Calendar guests:
 *            lib/rescheduleHelpers.executeRescheduleFlow); when TPGateway refuses to move the
 *            enrolment, a new enrolment is made on the new course run and the old one cancelled
 *            (lib/reschedule/reEnrolOnNewRun.ts); a new enrolment TPGateway refuses too changes nothing;
 *            a learner whose class AND enrolment were cancelled gets a new enrolment on the new run;
 *            a course run published today may take no enrolment yet: answer { pending: true }. A learner
 *            with no enrolment left is put on the new class at once (Admin Calendar, Google Calendar,
 *            trainer invited) and only the enrolment waits (held: true); a learner with an active
 *            enrolment stays on the old class until it can be moved;
 *            SSG refusing a second enrolment for the course: the old one is cancelled, then the new one made;
 *         2. the new class has no trainer → Trainer Assignment invites the next approved trainer;
 *         3. the old class has no learner left → Cancelled, its calendar events removed (so it is off
 *            the Admin Calendar and Google Calendar); Google emails nobody.
 *   Answer: 200 { success, moved: true, summary, target: { courseRunId, startDate, endDate }, … }
 *           422 { success: false, error, blockers } when the learner cannot be moved (nothing changed,
 *               or the TPGateway step failed)
 *   Safe to repeat: a learner already in the target class answers 200 with alreadyMoved.
 *   Recorded: every real request (not a dry run) is kept in storefront_class_change with what
 *   happened, and listed on Admin → Reschedule & Cancel → Learner requests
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
    const r = { ...(body.request || {}) };
    const email = String(r.learnerEmail || '').trim();
    const courseCode = String(r.courseCode || '').trim();
    let currentRunId = String(r.currentRunId || '').trim();
    let targetRunId = String(r.targetRunId || '').trim();
    if (!email || (!(currentRunId && targetRunId) && !courseCode)) {
      return res.status(400).json({ success: false, error: 'request.learnerEmail is required, with request.currentRunId and request.targetRunId, or request.courseCode and request.newStartDate' });
    }
    const dryRun = body.dryRun !== false;
    // The request as the storefront sent it, with the classes found for it; saved only for a real run.
    const record = () => (dryRun ? null : rescheduleRecord({ ...r, currentRunId, targetRunId }));
    await saveClassChangeSafely(record(), 'received', null);
    // Stopped on the Execution tab: the website asks again every hour, so Resume lets it carry on.
    if (await classChangeStopped(record())) {
      return res.status(200).json({ success: true, dryRun, moved: false, pending: true, summary: STOPPED_REASON });
    }
    const query = pool.query.bind(pool);
    const notes: string[] = [];
    const refuse = async (error: string, extra: Record<string, unknown> = {}) => {
      await saveClassChangeSafely(record(), 'failed', `The learner cannot be moved: ${error}`);
      return res.status(422).json({ success: false, error: 'The learner cannot be moved', blockers: [error], ...extra });
    };

    // A request typed by hand names a date, not a class: the class left is the learner's own class
    // of the course, the class joined is the one the website sells for the date asked.
    if (!currentRunId) {
      const mine = await resolveCurrentRun(email, courseCode, String(r.originalStartDate || '').trim() || null);
      if (mine.status === 'staff') return refuse(mine.reason);
      currentRunId = mine.courseRunId;
    }
    if (!targetRunId) {
      const cur = await loadRunFacts(currentRunId);
      if (!cur || !cur.startDate) return refuse(`Class ${currentRunId} is not in the TMS.`);
      const courseId = (await pool.query(`SELECT course_id::text AS id FROM course_run WHERE id = $1`, [cur.uuid])).rows[0]?.id as string;
      const next = await resolveTargetRun({
        courseCode, current: { courseId, startDate: cur.startDate, endDate: cur.endDate },
        newStartDate: String(r.newStartDate || '').trim() || null, dryRun,
      });
      if (next.status === 'staff') return refuse(next.reason, { currentRunId });
      if (next.status === 'planned') return res.status(200).json({ success: true, dryRun: true, moved: false, currentRunId, summary: next.note });
      if (next.status === 'pending') {
        // The website asks again every hour; the move follows once the course run is on TPGateway.
        await saveClassChangeSafely(record(), 'received', next.note);
        return res.status(200).json({ success: true, dryRun, moved: false, pending: true, currentRunId, summary: next.note });
      }
      targetRunId = next.courseRunId;
      notes.push(next.note);
    }
    const rr = { current_run_id: currentRunId, target_run_id: targetRunId, learner_email: email };

    const [current, target] = await Promise.all([loadRunFacts(rr.current_run_id), loadRunFacts(rr.target_run_id)]);
    // A repeated request (the storefront had no answer the first time): already in the target class.
    const alreadyMoved = !!current && !!target && current.uuid !== target.uuid
      && await learnerInRun(target.uuid, rr.learner_email) && !(await learnerInRun(current.uuid, rr.learner_email))
      && !(await findWaitingPlace(target.uuid, current.uuid, rr.learner_email));

    let calendarSynced = true;
    let reEnrolNote: string | null = null;
    if (!alreadyMoved) {
      // A class the TMS holds without its sessions gets them from TPGateway before it is checked.
      let sessionsToRead = false;
      if (target) {
        if (dryRun) {
          sessionsToRead = Number((await pool.query(
            `SELECT COUNT(*)::int AS n FROM course_session s WHERE s.course_run_id = $1 AND s.deleted = false AND s.start_date ~ '^[0-9]{8}$'`,
            [target.uuid])).rows[0]?.n ?? 0) === 0;
        } else {
          const got = await ensureRunSessions(target.uuid);
          if (got.sessions === 0 && got.error) notes.push(`Sessions of class ${rr.target_run_id} could not be read from TPGateway (${got.error}).`);
        }
      }
      const ready = await checkLmsReadiness(rr, query, { reEnrolIfRefused: true });
      const blockers = (ready.blockers || []).filter((b) => !(sessionsToRead && /no active sessions/i.test(b)));
      if (blockers.length) {
        await saveClassChangeSafely(record(), 'failed', `The learner cannot be moved: ${blockers.join('; ') || 'not ready'}`);
        return res.status(422).json({ success: false, error: 'The learner cannot be moved', blockers, warnings: ready.warnings, currentRunId, targetRunId });
      }
      if (dryRun) {
        const warnings = [...(ready.warnings || []), ...(sessionsToRead ? [`Class ${rr.target_run_id} has no sessions in the TMS: they would be read from TPGateway first.`] : [])];
        return res.status(200).json({ success: true, dryRun: true, moved: false, currentRunId, targetRunId, summary: notes.join(' ') || undefined, warnings,
          target: { courseRunId: targetRunId, startDate: target?.startDate ?? null, endDate: target?.endDate ?? null } });
      }
      console.log(`[external/reschedule-request] ${r.sourceSite || '?'}#${r.sourceId || '?'}: ${rr.current_run_id} → ${rr.target_run_id} for ${rr.learner_email}`);
      const result = await executeRescheduleFlow(rr, query, undefined, { reEnrolIfRefused: true });
      if (result.tpg_status === 're_enrolled') reEnrolNote = result.re_enrol_note ?? null;
      if (result.pending) {
        // The course run was published too recently: the website asks again every hour.
        let note = `Course run ${rr.target_run_id} does not take enrolments on TPGateway yet: the learner is moved once it does.`;
        if (result.held && result.error) {
          note = result.error;
          if (result.held === 'new' && target) {
            // The class goes ahead in the TMS now: its Google event and guest, its trainer, the old class.
            const cal = await settleNewClassCalendar(target.uuid);
            const after = await afterLearnerMoved(rr.current_run_id, rr.target_run_id);
            note += `${cal.ok ? ' On Google Calendar.' : ` Google Calendar: ${cal.note}.`}${after.trainerInvite ? ` Trainer Assignment: ${after.trainerInvite}.` : ''}`;
          }
        }
        await saveClassChangeSafely(record(), 'received', note);
        return res.status(200).json({ success: true, dryRun: false, moved: false, pending: true, held: !!result.held, currentRunId, targetRunId, summary: note });
      }
      if (result.error && (!result.tpg_synced || !result.enrollment_moved)) {
        await saveClassChangeSafely(record(), 'failed', `The move did not finish: ${result.error}`);
        return res.status(422).json({ success: false, error: result.error, blockers: [result.error], result, currentRunId, targetRunId });
      }
      // The TMS copy of the SSG enrolment follows it, so the old class can be seen as empty and the
      // new class is on the Admin Calendar.
      if (result.tpg_status === 'synced') await moveSsgEnrolmentRecord(result.tpg_enrolment_ref, rr.current_run_id, rr.target_run_id);
      calendarSynced = result.calendar_synced;
      // The new class had no Google event yet: Class Creation Subflow, then the learner is its guest.
      if (!calendarSynced && target) calendarSynced = (await settleNewClassCalendar(target.uuid)).ok;
    } else if (dryRun) {
      return res.status(200).json({ success: true, dryRun: true, moved: true, alreadyMoved: true, currentRunId, targetRunId });
    }

    const after = await afterLearnerMoved(rr.current_run_id, rr.target_run_id);
    const outcome = { currentRunId: rr.current_run_id, targetRunId: rr.target_run_id, alreadyMoved, calendarSynced, reEnrolNote, ...after };
    const summary = [rescheduleSummary(outcome), ...notes].join(' ');
    await saveClassChangeSafely(record(), 'completed', summary);
    const moved = await loadRunFacts(rr.target_run_id);
    return res.status(200).json({
      success: true, dryRun: false, moved: true, ...outcome,
      summary,
      target: { courseRunId: rr.target_run_id, startDate: moved?.startDate ?? target?.startDate ?? null, endDate: moved?.endDate ?? target?.endDate ?? null },
    });
  } catch (err: any) {
    console.error('external/reschedule-request failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'reschedule failed' });
  }
}

export default withServiceAuth(handler);
