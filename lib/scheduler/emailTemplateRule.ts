/**
 * The email templates a Scheduler job may use (2026-12-26).
 *
 * scheduler_config.email_template is the prefix of training_provider column names
 * (<prefix>_email_subject, _body, _cc), so it ends up in SQL as an identifier, where a
 * query parameter cannot be used. Only a name on this list may be saved or used; anything
 * else is refused, when it is saved and again when the job reads it.
 */
export const SCHEDULER_EMAIL_TEMPLATES = [
  'final_course_confirmation',
  'course_confirmation',
  'course_completion',
  'courseware_attendance',
  'trainer_confirmation',
  'trainer_welcome',
  'certificate',
  'feedback',
  'trainer_invitation',
  'otp',
  'password_reset',
] as const;

export type SchedulerEmailTemplate = (typeof SCHEDULER_EMAIL_TEMPLATES)[number];

export function isSchedulerEmailTemplate(value: unknown): value is SchedulerEmailTemplate {
  return typeof value === 'string' && (SCHEDULER_EMAIL_TEMPLATES as readonly string[]).includes(value);
}

/** The template name, or an error that never repeats the refused value. */
export function requireSchedulerEmailTemplate(value: unknown): SchedulerEmailTemplate {
  if (!isSchedulerEmailTemplate(value)) throw new Error('Unknown email template');
  return value;
}
