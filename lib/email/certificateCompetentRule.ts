/**
 * "Assessed as Competent" on the Congratulations and Certificate email (user rule, 2026-12-19).
 *
 * Since 2026-12-17 the certificate goes to every learner who met the attendance minimum, assessment
 * not checked. The email's "and have been assessed as Competent" stays for WSQ courses, CASL and IBF
 * included (course type WSQ/CASL/IBF, or a current TGS- code), and never shows for any other course.
 *
 * The template is data (training_provider.certificate_email_body): {ASSESSED_COMPETENT} is filled with
 * the phrase for a funded course and left empty otherwise; a template that writes the phrase out instead
 * keeps it for a funded course and loses it for any other. Every certificate sender (the 6:30 PM job,
 * Send Certificate, the editor preview) goes through withCompetentWording.
 * Pure and DB-free (client-safe).
 */
export const ASSESSED_COMPETENT_VARIABLE = 'ASSESSED_COMPETENT';
export const ASSESSED_COMPETENT_PHRASE = ' and have been assessed as Competent';

export interface CertificateCourse {
  courseType?: string | null;
  /** The course's current code (new_course_code, else course_code). */
  courseCode?: string | null;
}

/** WSQ, CASL or IBF: by course type, or by a TGS- code; a C-code (non-WSQ storefront) course never is. */
export function isCompetentWordingCourse(course: CertificateCourse): boolean {
  const code = String(course.courseCode ?? '').trim();
  if (/^C[0-9]/i.test(code)) return false;
  const type = String(course.courseType ?? '').trim().toUpperCase();
  return ['WSQ', 'CASL', 'IBF'].includes(type) || /^TGS-\S+$/i.test(code);
}

// The written-out phrase, with or without "have been" and any bold/italic tags around "Competent".
const WRITTEN_PHRASE = /\s*(?:,\s*)?and\s+(?:have\s+been\s+|has\s+been\s+|were\s+|was\s+)?assessed\s+as\s+(?:<(?:strong|b|em|i)>\s*)?Competent(?:\s*<\/(?:strong|b|em|i)>)?/gi;

export function withCompetentWording(template: string, course: CertificateCourse): string {
  const funded = isCompetentWordingCourse(course);
  const filled = template.split(`{${ASSESSED_COMPETENT_VARIABLE}}`).join(funded ? ASSESSED_COMPETENT_PHRASE : '');
  return funded ? filled : filled.replace(WRITTEN_PHRASE, '');
}
