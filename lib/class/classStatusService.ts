import { calendarStatusMessage } from '../calendar/manualStatusCalendar';
import pool from '../db';
import { cancelEnrolmentForLearnerOnRun } from '../ssg/mutateEnrolmentForLearner';
import { sendScheduleChangeNotification } from '../notifications/scheduleChangeEmail';
import { updateAdminClassRun } from './updateAdminClassRun';
import { unconfirmClass } from './unconfirmClass';
import { forgetAutoCancel } from './autoCancelEmptyClasses';
import { validBookingChange, validManualChange } from './classStatusRules';

// A registration or another admin can reopen the run while Calendar or SSG is responding.
// Stop pending destructive work if the original cancellation is no longer current.
async function stillCancelled(id: string) {
  const check = await pool.query(
    `SELECT 1 FROM course_run WHERE id = $1 AND is_deleted IS NOT TRUE AND class_status = 'Cancelled'`, [id]);
  return check.rows.length > 0;
}

async function cancelLinkedEnrolments(id: string) {
  const learners = await pool.query<{ user_id: string }>(
    `SELECT DISTINCT e.user_id FROM enrollment e
       WHERE e.course_run_id = $1 AND e.enrolment_id IS NOT NULL AND e.enrolment_id <> ''
         AND LOWER(COALESCE(e.enrolment_status,'')) NOT IN ('admin removed','cancelled','withdrawn')`, [id]);
  let synced = 0;
  for (const learner of learners.rows) {
    if (!await stillCancelled(id)) break;
    try {
      const result = await cancelEnrolmentForLearnerOnRun(id, { userId: learner.user_id });
      if (result.status !== 'synced' || !result.enrolmentRef) continue;
      await pool.query(
        `UPDATE enrollment SET enrolment_id = NULL, updated_at = NOW()
          WHERE user_id = $1 AND course_run_id = $2 AND enrolment_id = $3`,
        [learner.user_id, id, result.enrolmentRef]);
      synced++;
    } catch { /* Keep the reference for staff review and continue with the next learner. */ }
  }
  return { synced, eligible: learners.rows.length };
}

const stale = { code: 409, error: 'Class unavailable or changed. Refresh the class before trying again.' } as const;

// Only manual transitions enter here. Database rules decide the actual saved status.
export async function changeManualClassStatus(input: unknown, actor: string) {
  if (input && typeof input === 'object' && 'bookingKey' in input) {
    if (!validBookingChange(input)) return { code: 400, error: 'A booking without a course run can only be Pending, Cancelled or Unconfirmed.' } as const;
    const { saveBookingStatus } = await import('./bookingClassStatus');
    if (!await saveBookingStatus(input, actor)) return stale;
    const calendar = await import('../calendar/bookingStatusCalendar')
      .then(({ syncBookingStatusCalendar }) => syncBookingStatusCalendar(input))
      .catch(() => ({ status: 'review' }));
    console.info('[manual-booking-status]', { actor, key: input.bookingKey, from: input.expected, stored: input.status, calendar: calendar.status });
    return { code: 200, status: input.status, calendar, messages: [
      'Saved in TMS. The storefront order and SSG enrolments are unchanged.',
      calendarStatusMessage(calendar) || 'Check Google Calendar.',
    ] };
  }
  if (!validManualChange(input)) return { code: 400, error: 'Invalid class status change or missing confirmation.' } as const;
  const { id, expected, status, cancelEnrolmentsOnTpg, notify, releaseTrainer } = input;
  const audit = { actor, id, from: expected, requested: status, releaseTrainer: !!releaseTrainer,
    cancelEnrolmentsOnTpg: !!cancelEnrolmentsOnTpg, notify: !!notify };
  const messages: string[] = [];
  if (releaseTrainer) {
    // Explicit trainer reset from View Class by Date. Ordinary Unconfirmed never touches SSG.
    const reset = await unconfirmClass(id, { expectedStatus: expected });
    if (reset.status !== 'ok') return stale;
    await forgetAutoCancel(id);
    messages.push('Trainer reset saved. Google Calendar update requested.');
    if (reset.ssg === 'failed') messages.push('Review the trainer on TPGateway. Removal failed.');
    console.info('[manual-class-status]', { ...audit, stored: status, trainer: reset.ssg });
    return { code: 200, status, messages } as const;
  }
  const result = await updateAdminClassRun(id, ['class_status = $1', 'updated_at = NOW()'], [status],
    { statusChanged: true, syncOtherStatuses: true, expectedStatus: expected, requireCourseRun: status === 'Confirmed' });
  if (!result) return stale;

  const { data, calendar } = result;
  const stored = data.class_status;
  if (stored !== status) messages.push('Confirmation requires at least one learner and one assigned trainer.');
  const message = calendarStatusMessage(calendar);
  if (message) messages.push(message);

  // No downstream failure should imply the committed status needs to be submitted again.
  if (stored === 'Cancelled' && cancelEnrolmentsOnTpg) {
    try {
      const { synced, eligible } = await cancelLinkedEnrolments(id);
      messages.push(`TPGateway enrolments cancelled or already inactive: ${synced}/${eligible} linked.`);
      if (!eligible || synced < eligible) messages.push('Check enrolments on TPGateway before proceeding.');
    } catch { messages.push('Unable to verify enrolment cancellations. Check TPGateway.'); }
  }
  if (stored === 'Cancelled' && notify) {
    try {
      if (!data.course_run_id || !await stillCancelled(id)) throw new Error('Cancellation no longer current');
      const sent = await sendScheduleChangeNotification({
        courseRunId: data.course_run_id, changeType: 'class_cancel', summary: notify.message,
        subjectOverride: notify.subject, reason: notify.reason, recipientsOverride: notify.recipients,
      });
      messages.push(`Emails sent: ${sent.sent}. Failed: ${sent.failed}.`);
      if (!sent.success || !sent.sent) messages.push('Check attendee notifications.');
    } catch { messages.push('Attendee notification failed. Check the current class status before resending.'); }
  }
  console.info('[manual-class-status]', { ...audit, stored, calendar: calendar?.status, messages });
  return { code: 200, status: stored, messages } as const;
}
