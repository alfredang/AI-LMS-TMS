import { basicHash, validateBasicClass, type BasicCalendarClass, type BasicSession } from './basicClassCalendar';
import { mmsTeachingDates } from './courseInfoRefresh';
import type { MmsCalendarReceipt } from './mmsRegistrationFeed';

/** A booking provides class identity evidence, never permission to reschedule a shared class. */
export function mmsBookingClass(receipt: MmsCalendarReceipt, scope: string, physicalVenue: string): BasicCalendarClass {
  if (!/^(TGS-\d+|C\d+)$/.test(receipt.courseCode)) throw new Error('unsupported_course_code');
  if (receipt.facts.currentAssignment) throw new Error('transferred_booking_requires_review');
  if (receipt.issues.some(issue => /^(?:conflicting_|native_class_ambiguous|unreadable_product_options|unsupported_option_label_value)/.test(issue))) throw new Error('source_conflict_requires_review');
  if (Number(receipt.facts.quantity) !== 1 || !receipt.person.email) throw new Error('individual_learner_identity_required');
  const dates = mmsTeachingDates(receipt.startDate === receipt.endDate ? null : receipt.facts.courseDateLabel, receipt.startDate || '', receipt.endDate || '');
  if (!dates) throw new Error('exact_teaching_dates_required');
  let sessions: BasicSession[];
  if (receipt.sessions.length) {
    sessions = receipt.sessions.map(row => {
      if (typeof row.startAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(row.startAt)
        || typeof row.endAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(row.endAt)
        || row.startAt.slice(0,10) !== row.endAt.slice(0,10)) throw new Error('session_schedule_requires_review');
      return { key: row.startAt.slice(0,10), date: row.startAt.slice(0,10), startTime: row.startAt.slice(11,16), endTime: row.endAt.slice(11,16),
        mode: row.deliveryMode as BasicSession['mode'], venue: row.venue || physicalVenue };
    });
  } else {
    const labels = receipt.facts.deliveryLabels as Record<string,string> | undefined;
    const modes = new Set(Object.values(labels || {}).flatMap(value => /hybrid/i.test(value) ? ['Hybrid'] : /virtual|online|zoom/i.test(value) ? ['Virtual'] : /physical|classroom|face.to.face/i.test(value) ? ['Physical'] : []));
    if (modes.size !== 1) throw new Error('training_mode_requires_review');
    const mode = [...modes][0] as BasicSession['mode'];
    sessions = dates.map(date => ({ key: date, date, startTime: (receipt.facts.courseStartTime || '').slice(0,5), endTime: (receipt.facts.courseEndTime || '').slice(0,5),
      mode, venue: labels?.Venue || labels?.['Training Venue'] || labels?.Location || physicalVenue }));
  }
  if (sessions.map(s=>s.date).sort().join(',') !== dates.join(',') || sessions.some(s=>s.mode !== 'Virtual' && !s.venue)) throw new Error('session_schedule_requires_review');
  const classId = receipt.nativeClass?.classId;
  const input: BasicCalendarClass = { key: `mms:${basicHash([scope, receipt.productId, sessions.map(s=>[s.date,s.startTime,s.endTime])])}`,
    courseCode: receipt.courseCode, title: receipt.courseTitle, sessions, attendees: [receipt.person.email.trim().toLowerCase()],
    mmsClassId: classId || undefined, existingEventId: receipt.nativeClass?.eventId || undefined };
  validateBasicClass(input);
  return input;
}
