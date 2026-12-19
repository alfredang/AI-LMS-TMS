/**
 * A learner's registered name and email for a class (user rule, 2026-12-13).
 *
 * The Congratulations and Certificate email greets the learner by name and goes to their own
 * email, and the certificate carries the same name, so all three must match what the learner
 * registered with SSG/TPGateway and on the TMS:
 *
 *  - Name: the name as per NRIC, from the SSG enrolment for this run (the name SSG prints on the
 *    SOA), else the enrolment form (see the join below), else the TMS account name. TMS names can be nicknames, usernames or placeholders
 *    typed at check-in (2026-12-13: 32 of 303 recent TGS learners differed, e.g. "magnanimous_y2k").
 *  - Email: the TMS account email (the one the learner signs in with), plus the SSG-registered
 *    email when it is a different address, so the learner gets it at both registered addresses.
 *
 * SSG records match the enrolment by full NRIC; an enrolment holding a masked NRIC (S****123A)
 * matches on its first letter and last four characters.
 */

/**
 * LATERAL joins exposing `reg.ssg_name` (the learner's name as per NRIC) and `reg.ssg_email` for an
 * enrolment. Needs `e` (enrollment) and `cr` (course_run) in scope, and the
 * `enrolment_detail_request` table (call `ensureEnrolmentDetailRequestTable()` first).
 *
 * The certificate of a WSQ, CASL or IBF course carries the name as per NRIC (user rule,
 * 2026-12-19), and every funded learner gave it at enrolment, so the name is looked up in each
 * enrolment source, in this order:
 *
 *  1. the SSG / TPGateway enrolment for the run, matched by NRIC;
 *  2. the SWDA or IBF Personal Form for the class ("Trainee Name (as in NRIC/FIN)"), matched by
 *     the enrolment it made, else by NRIC;
 *  3. when the learner's NRIC is not on the TMS at all, the SSG enrolment that carries one of the
 *     learner's emails, only when that email belongs to one learner of the class (a company's HR
 *     address is often on several enrolments).
 *
 * The learner's NRIC is the enrolment's, else the one on their learner profile. These tables hold
 * rows for funded (TGS) classes only, so a non-WSQ certificate keeps the TMS account name.
 */
export const REGISTERED_LEARNER_JOIN_SQL = `
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(
        NULLIF(BTRIM(ser.learner_name), ''), NULLIF(BTRIM(se.trainee_name), ''),
        NULLIF(BTRIM(form.trainee_name), ''), NULLIF(BTRIM(mail.learner_name), '')
      ) AS ssg_name,
      COALESCE(NULLIF(BTRIM(ser.learner_email), ''), NULLIF(BTRIM(mail.learner_email), '')) AS ssg_email
    FROM (
      SELECT COALESCE(
        NULLIF(BTRIM(e.nric), ''),
        (SELECT NULLIF(BTRIM(lp.nric), '') FROM learner_profile lp WHERE lp.user_id = e.user_id LIMIT 1)
      ) AS nric
    ) me
    LEFT JOIN LATERAL (
      SELECT s.learner_name, s.learner_email
        FROM ssg_enrolment_record s
       WHERE s.course_run_id = cr.course_run_id::text
         AND me.nric IS NOT NULL
         AND (
           UPPER(BTRIM(s.learner_nric)) = UPPER(me.nric)
           OR (me.nric LIKE '%*%' OR me.nric ~* '^[A-Z]X')
              AND UPPER(LEFT(BTRIM(s.learner_nric), 1)) = UPPER(LEFT(me.nric, 1))
              AND UPPER(RIGHT(BTRIM(s.learner_nric), 4)) = UPPER(RIGHT(me.nric, 4))
         )
       ORDER BY (UPPER(BTRIM(s.learner_nric)) = UPPER(me.nric)) DESC, s.updated_at DESC NULLS LAST
       LIMIT 1
    ) ser ON true
    LEFT JOIN LATERAL (
      SELECT s.trainee_name
        FROM ssg_enrolments s
       WHERE s.course_run_id = cr.course_run_id::text
         AND COALESCE(s.personal_data_masked, false) = false
         AND me.nric IS NOT NULL
         AND UPPER(BTRIM(s.trainee_nric)) = UPPER(me.nric)
       ORDER BY s.imported_at DESC
       LIMIT 1
    ) se ON true
    LEFT JOIN LATERAL (
      SELECT f.trainee_name
        FROM enrolment_detail_request f
       WHERE f.course_run_uuid = cr.id
         AND f.status <> 'dismissed'
         AND (
           f.enrollment_uuid = e.id
           OR (me.nric IS NOT NULL AND UPPER(BTRIM(f.nric)) = UPPER(me.nric))
         )
       ORDER BY (f.enrollment_uuid = e.id) DESC NULLS LAST, f.submitted_at DESC
       LIMIT 1
    ) form ON true
    LEFT JOIN LATERAL (
      SELECT s.learner_name, s.learner_email
        FROM ssg_enrolment_record s
       WHERE s.course_run_id = cr.course_run_id::text
         AND me.nric IS NULL
         AND NULLIF(BTRIM(s.learner_email), '') IS NOT NULL
         AND LOWER(BTRIM(s.learner_email)) IN (
           SELECT LOWER(BTRIM(e.email))
           UNION ALL
           SELECT LOWER(BTRIM(x)) FROM app_user ru,
                  unnest(ARRAY[ru.email, ru.secondary_email] || COALESCE(ru.additional_emails, '{}')) x
            WHERE ru.id = e.user_id
         )
         AND (
           SELECT COUNT(DISTINCT UPPER(BTRIM(o.learner_nric)))
             FROM ssg_enrolment_record o
            WHERE o.course_run_id = s.course_run_id
              AND LOWER(BTRIM(o.learner_email)) = LOWER(BTRIM(s.learner_email))
         ) = 1
       ORDER BY s.updated_at DESC NULLS LAST
       LIMIT 1
    ) mail ON true
  ) reg ON true`;

const LOWER_PARTICLES = new Set(['bin', 'binti', 'binte', 'bte', 'bt', 'd/o', 's/o', 'a/l', 'a/p']);

/**
 * Name as written to the learner in an email greeting (the certificate itself prints the NRIC
 * name in capitals: `nricCertificateName`). SSG keeps names in capitals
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

/**
 * The name printed on a WSQ, CASL or IBF certificate: in capitals, exactly as on the NRIC (user
 * rule, 2026-12-19). Takes the name as per NRIC from the enrolment (`reg.ssg_name`); only the
 * spacing is tidied, and a name typed in mixed case on a form is put in capitals, as the NRIC
 * prints it. Empty when the enrolment has no such name: the caller then uses the TMS name as is.
 */
export function nricCertificateName(raw: string | null | undefined): string {
  return String(raw || '').replace(/\s+/g, ' ').trim().toUpperCase();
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
