/**
 * Class hours shown in the class emails (user rule, 2026-12-17).
 *
 * The confirmation and Welcome emails state the class day's hours (e.g. 9:30 AM to 6:30 PM), not
 * the SSG session timing: the first SSG session is only the morning half (run 1436686 was emailed
 * "9:15 AM - 1:15 PM" for a full-day class). The hours are tenant data
 * (`training_provider.class_email_start_time` / `class_email_end_time`, else env
 * `CLASS_EMAIL_START_TIME` / `CLASS_EMAIL_END_TIME`), never code. A tenant with no hours set keeps
 * the session timing, and so does a non-WSQ (C-code) class: the hours apply to funded (TGS) classes.
 */
export interface ClassHours { startTime: string; endTime: string }

/** "9:30", "09:30", "09:30:00" -> "09:30"; anything else -> ''. */
export function normaliseClassTime(value: unknown): string {
  const m = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return '';
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** The tenant's class hours, or null unless both are valid and the end is after the start. */
export function tenantClassHours(start: unknown, end: unknown): ClassHours | null {
  const startTime = normaliseClassTime(start), endTime = normaliseClassTime(end);
  return startTime && endTime && endTime > startTime ? { startTime, endTime } : null;
}

/** The hours an email shows: the tenant's class hours when set, else the session's own. */
export function classEmailHours(tenant: ClassHours | null, session: { startTime?: string | null; endTime?: string | null }): ClassHours {
  return tenant ?? { startTime: session.startTime || '', endTime: session.endTime || '' };
}

/** "09:30" / "09:30:00" -> "9:30 AM"; anything else is returned as it is. */
export function formatClassTime(t?: string | null): string {
  const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(t || '').trim();
  const h = Number(m[1]);
  if (h > 23) return String(t).trim();
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The {COURSE_TIME} text: "9:30 AM - 6:30 PM", the start alone, or "To be confirmed". */
export function classTimeRange(startTime?: string | null, endTime?: string | null): string {
  const start = formatClassTime(startTime), end = formatClassTime(endTime);
  return start && end ? `${start} - ${end}` : start || 'To be confirmed';
}

/**
 * Arrival before class (user rule, 2026-12-18): learners are asked to come in the half hour before the
 * class starts (9:00 to 9:30 AM for a 9:30 AM class) to take their SWDA e-attendance and their TIA TMS
 * attendance (manual attendance). The window ends at the class start time, so it follows the tenant's hours.
 */
export const ARRIVAL_LEAD_MINUTES = 30;
export const ARRIVAL_NOTE_VARIABLE = 'ARRIVAL_NOTE';

/** "09:30" -> { from: "09:00", to: "09:30" }; null without a valid start time. */
export function arrivalWindow(startTime?: string | null): { from: string; to: string } | null {
  const to = normaliseClassTime(startTime);
  if (!to) return null;
  const [h, m] = to.split(':').map(Number);
  const mins = Math.max(0, h * 60 + m - ARRIVAL_LEAD_MINUTES);
  const from = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  return { from, to };
}

/** The {ARRIVAL_NOTE} text for a learner email; '' without a start time. A Virtual class joins online. */
export function arrivalNote(startTime?: string | null, classType?: string | null): string {
  const w = arrivalWindow(startTime);
  if (!w) return '';
  const verb = String(classType || '').trim().toLowerCase() === 'virtual' ? 'join' : 'arrive';
  return `Please ${verb} between ${formatClassTime(w.from)} and ${formatClassTime(w.to)} to take your e-attendance (SWDA) `
    + `and manual attendance (TIA TMS check-in) before the class starts.`;
}

/**
 * Puts {ARRIVAL_NOTE} in a learner template that leaves it out, so no live template has to be edited:
 * an "Arrival" row after the class table's Time row (HTML), or a line after the {COURSE_TIME} line
 * (plain text). A template with no {COURSE_TIME} is returned as it is.
 */
export function withArrivalNote(body: string): string {
  const variable = `{${ARRIVAL_NOTE_VARIABLE}}`;
  if (!body || body.includes(variable)) return body;
  const row = /<tr\b[^>]*>(?:(?!<tr\b)[\s\S])*?\{COURSE_TIME\}(?:(?!<tr\b)[\s\S])*?<\/tr>/i;
  if (row.test(body)) {
    return body.replace(row, m => `${m}\n<tr><td style="padding:0 16px 0 0;white-space:nowrap;color:#6B7280;vertical-align:top;">Arrival</td><td>${variable}</td></tr>`);
  }
  if (/<[a-z][\s\S]*>/i.test(body)) return body; // HTML without a Time row: nowhere sensible to add it
  return body.replace(/^(.*\{COURSE_TIME\}.*)$/m, `$1\nArrival: ${variable}`);
}
