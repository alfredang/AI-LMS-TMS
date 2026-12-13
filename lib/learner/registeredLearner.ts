/**
 * A learner's registered name and email for a class (user rule, 2026-12-13).
 *
 * The Congratulations and Certificate email greets the learner by name and goes to their own
 * email, and the certificate carries the same name, so all three must match what the learner
 * registered with SSG/TPGateway and on the TMS:
 *
 *  - Name: the SSG enrolment's trainee name for this run (the NRIC-registered name SSG prints on
 *    the SOA), else the TMS account name. TMS names can be nicknames, usernames or placeholders
 *    typed at check-in (2026-12-13: 32 of 303 recent TGS learners differed, e.g. "magnanimous_y2k").
 *  - Email: the TMS account email (the one the learner signs in with), plus the SSG-registered
 *    email when it is a different address, so the learner gets it at both registered addresses.
 *
 * SSG records match the enrolment by full NRIC; an enrolment holding a masked NRIC (S****123A)
 * matches on its first letter and last four characters.
 */

/**
 * LATERAL joins exposing `reg.ssg_name` and `reg.ssg_email` for an enrolment. Needs `e`
 * (enrollment) and `cr` (course_run) in scope.
 */
export const REGISTERED_LEARNER_JOIN_SQL = `
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(NULLIF(BTRIM(ser.learner_name), ''), NULLIF(BTRIM(se.trainee_name), '')) AS ssg_name,
      NULLIF(BTRIM(ser.learner_email), '') AS ssg_email
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT s.learner_name, s.learner_email
        FROM ssg_enrolment_record s
       WHERE s.course_run_id = cr.course_run_id::text
         AND NULLIF(BTRIM(e.nric), '') IS NOT NULL
         AND (
           UPPER(BTRIM(s.learner_nric)) = UPPER(BTRIM(e.nric))
           OR (e.nric LIKE '%*%' OR e.nric ~* '^[A-Z]X')
              AND UPPER(LEFT(BTRIM(s.learner_nric), 1)) = UPPER(LEFT(BTRIM(e.nric), 1))
              AND UPPER(RIGHT(BTRIM(s.learner_nric), 4)) = UPPER(RIGHT(BTRIM(e.nric), 4))
         )
       ORDER BY (UPPER(BTRIM(s.learner_nric)) = UPPER(BTRIM(e.nric))) DESC, s.updated_at DESC NULLS LAST
       LIMIT 1
    ) ser ON true
    LEFT JOIN LATERAL (
      SELECT s.trainee_name
        FROM ssg_enrolments s
       WHERE s.course_run_id = cr.course_run_id::text
         AND COALESCE(s.personal_data_masked, false) = false
         AND NULLIF(BTRIM(e.nric), '') IS NOT NULL
         AND UPPER(BTRIM(s.trainee_nric)) = UPPER(BTRIM(e.nric))
       ORDER BY s.imported_at DESC
       LIMIT 1
    ) se ON true
  ) reg ON true`;

const LOWER_PARTICLES = new Set(['bin', 'binti', 'binte', 'bte', 'bt', 'd/o', 's/o', 'a/l', 'a/p']);

/**
 * Name as written to the learner and on the certificate. SSG keeps names in capitals
 * ("TAN CHENG HUI"); an all-capitals name is put in title case ("Tan Cheng Hui", "Afiq Mudrikah
 * bin Abdul Malik"). A name already in mixed case is kept as written.
 */
export function displayPersonName(raw: string | null | undefined): string {
  const name = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!name) return '';
  if (name !== name.toUpperCase() || !/[A-Z]/.test(name)) return name;
  return name
    .toLowerCase()
    .split(' ')
    .map((word) => (LOWER_PARTICLES.has(word)
      ? word
      : word.replace(/(^|[-'(])([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase())))
    .join(' ');
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The learner's registered addresses: TMS account email first, then the SSG email if different. */
export function registeredLearnerEmails(...emails: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const raw of emails) {
    const email = String(raw || '').trim();
    if (!EMAIL_RE.test(email)) continue;
    if (!out.some((e) => e.toLowerCase() === email.toLowerCase())) out.push(email);
  }
  return out;
}
