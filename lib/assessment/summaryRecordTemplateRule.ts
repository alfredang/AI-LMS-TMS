/**
 * Which Assessment Summary Record (ASR) template link a course really has.
 *
 * The signed ASR is stamped onto the course's template on Google Drive
 * (course.assessment_summary_record_url). Only a link to a Drive file or a
 * Google Doc is a template: a placeholder such as "N/A" is no template at all.
 * Read the link through `summaryTemplateUrl` everywhere, never by "is it set".
 *
 * 2026-12-30: run 1442357 (TGS-2024049183): the course's link was the text
 * "N/A", so signing looked normal, all five learners and the trainer signed,
 * no PDF could be made, and the 7 PM email skipped the class without a word.
 * 59 signed records of 14 classes had no PDF.
 *
 * Pure (no DB, no Drive), so it can be tested and used in the browser.
 */

/** The template link when it names a Google Drive file, else null. */
export function summaryTemplateUrl(raw: string | null | undefined): string | null {
  const url = String(raw ?? '').trim();
  if (!/^https?:\/\/(docs|drive)\.google\.com\//i.test(url)) return null;
  if (/\/folders\//i.test(url)) return null;
  return /\/d\/[\w-]{10,}/.test(url) || /[?&]id=[\w-]{10,}/.test(url) ? url : null;
}

/** What to save when a course is edited: a placeholder ("N/A", "-", "nil") is saved as no link. */
export function templateUrlToSave(raw: string | null | undefined): string | null {
  const value = String(raw ?? '').trim();
  return /^https?:\/\//i.test(value) ? value : null;
}

/** For this many days after its last day, a class whose records could not be made is tried again. */
export const HELD_ASR_RETRY_DAYS = 14;
/** Start of assessment_summary_record_bundle.email_error for a class whose email waits for its records. */
export const HELD_ASR_PREFIX = 'Records not made: ';

export function heldAsrReason(errors: string[]): string {
  const reason = Array.from(new Set(errors.map(e => e.trim()).filter(Boolean))).join('; ');
  return `${HELD_ASR_PREFIX}${reason || 'no signed PDF could be built'}`;
}

/** A signature given after the class's email is emailed at the next 7 PM run, for this many days after it was given. */
export const LATE_ASR_EMAIL_DAYS = 14;

/**
 * Signed late (user request, 2026-12-30: "email late signed ASRs automatically"): somebody
 * signed a record after the class's email went out, or, when none did, after the 7 PM run
 * of its last day. 2026-12-29: run 1572631 was signed the day after the class, so its
 * trainer never got the records. The next email carries every record of the class, so one
 * email an evening covers all of that day's signatures.
 */
export function lateSignedAsrSql(cr = 'cr'): string {
  const signedAt = 'GREATEST(late.learner_signed_at, late.trainer_signed_at)';
  return `(${cr}.end_date::date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date
     AND EXISTS (SELECT 1 FROM assessment_summary_record late
                   LEFT JOIN assessment_summary_record_bundle sent ON sent.course_run_id = late.course_run_id
                  WHERE late.course_run_id = ${cr}.id
                    AND ${signedAt} > NOW() - INTERVAL '${LATE_ASR_EMAIL_DAYS} days'
                    AND ${signedAt} > COALESCE(sent.emailed_at, (${cr}.end_date::date + TIME '19:00') AT TIME ZONE 'Asia/Singapore')))`;
}

/**
 * The classes the 7 PM job takes: last day today, or held on an earlier evening
 * because no record could be made (so the trainer still gets the email once the
 * template is put right), or signed late. `cr` is course_run; the date is Singapore's.
 */
export function asrEmailClassSql(cr = 'cr'): string {
  const today = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
  return `(${cr}.end_date = ${today}
     OR (${cr}.end_date < ${today} AND ${cr}.end_date >= ${today} - ${HELD_ASR_RETRY_DAYS}
         AND EXISTS (SELECT 1 FROM assessment_summary_record_bundle held
                      WHERE held.course_run_id = ${cr}.id AND held.emailed_at IS NULL
                        AND held.email_error LIKE '${HELD_ASR_PREFIX}%'))
     OR ${lateSignedAsrSql(cr)})`;
}

/** The 7 PM job tests the template of every course with a class running or starting within this many days. */
export const TEMPLATE_CHECK_DAYS = 14;

/** A course whose signed records cannot be made, with the classes waiting for it. */
export interface TemplateProblem {
  courseId: string;
  courseCode: string;
  courseTitle: string;
  reason: string;
  /** Class run ID and first day (YYYY-MM-DD). */
  classes: { runCode: string; startDate: string }[];
}
/** A finished class whose signed records could not be made. */
export interface HeldClass { courseRunId: string; runCode: string; courseTitle: string; endDate: string; reason: string }

export const NO_TEMPLATE_REASON = 'The course has no Assessment Summary Record template link (a Google Drive document)';
export const NO_SIGN_OFF_TABLE_REASON = 'The template has no Candidate / Assessor sign-off table, so the signatures cannot be placed';

/** Keys of the once-a-day log (da_escalation_log). */
export const templateProblemKey = (courseId: string) => `asr_template:${courseId}`;
export const heldClassKey = (courseRunId: string) => `asr_held:${courseRunId}`;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The staff alert: courses to fix before their class, and classes whose records are waiting. */
export function templateAlertEmail(subjectTag: string, problems: TemplateProblem[], held: HeldClass[]): { subject: string; html: string; text: string } {
  const count = problems.length + held.length;
  const subject = `[${subjectTag}] Assessment Summary Record cannot be made: ${count} item${count === 1 ? '' : 's'} to fix`;
  const upcoming = problems.map(p => ({
    head: `${p.courseCode} ${p.courseTitle}`.trim(),
    detail: `Classes: ${p.classes.map(c => `${c.runCode} (from ${c.startDate})`).join(', ')}`,
    reason: p.reason,
  }));
  const waiting = held.map(h => ({
    head: `Course run ${h.runCode} ${h.courseTitle}`.trim(),
    detail: `Class ended ${h.endDate}`,
    reason: h.reason.startsWith(HELD_ASR_PREFIX) ? h.reason.slice(HELD_ASR_PREFIX.length) : h.reason,
  }));
  const fix = 'To fix: open the course in the TMS, then set Assessment Summary Record to the course\'s template on Google Drive. '
    + 'Signatures already given are kept. The records are made at the next 7 PM run, and a class that ended in the last '
    + `${HELD_ASR_RETRY_DAYS} days is then emailed to its trainer.`;
  const sections = [
    { title: 'Upcoming and current classes: fix the template before the assessment', items: upcoming },
    { title: 'Finished classes: signed, but the records could not be made', items: waiting },
  ].filter(s => s.items.length);
  return {
    subject,
    text: [...sections.flatMap(s => [s.title, ...s.items.map(i => `- ${i.head}\n  ${i.detail}\n  ${i.reason}`), '']), fix].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">${sections.map(s =>
      `<h3 style="font-size:15px;margin:16px 0 8px">${escapeHtml(s.title)}</h3><ul>${s.items.map(i =>
        `<li style="margin-bottom:8px"><strong>${escapeHtml(i.head)}</strong><br>${escapeHtml(i.detail)}<br>${escapeHtml(i.reason)}</li>`).join('')}</ul>`).join('')}<p>${escapeHtml(fix)}</p></div>`,
  };
}
