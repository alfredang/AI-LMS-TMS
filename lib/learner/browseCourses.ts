import pool from '../db';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { ensureMsfListingTable } from '../ssg/myskillsfutureListing';
import { msfApplyUrl, msfCourseUrl } from '../ssg/myskillsfutureListingParse';
import { fundingBadges, fundingValidityState, type FundingBadge, type FundingValidityState } from './fundingBadges';

/**
 * Learner → Browse Courses: every active WSQ, CASL and IBF course with its
 * upcoming SSG course runs, the learner's favourites and the courses they have
 * started or attended.
 *
 * Active course: a WSQ/CASL/IBF course that has an upcoming course run, or that
 * the SSG availability sync has classified and whose approval has not been
 * rejected or expired. The availability status hides nothing else (CLAUDE.md
 * "Never close registration"): IBF courses report `no_support`, a renewal in
 * progress `renewal_processing`, a course without a public run `no_public_run`,
 * and all stay listed. A course SSG never classified and with no upcoming run
 * (e.g. another provider's code, TGS-2022013000) is left out.
 */

export const BROWSE_COURSE_TYPES = ['WSQ', 'CASL', 'IBF'] as const;
export type BrowseCourseType = (typeof BROWSE_COURSE_TYPES)[number];

// Twin of database/migrations/create_learner_course_favourite.sql
let ensured: Promise<void> | null = null;
export function ensureCourseFavouriteTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS learner_course_favourite (
        user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
        course_id UUID NOT NULL REFERENCES course(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, course_id)
      );
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

export interface BrowseCourseRun {
  runId: string;
  courseRunId: string;
  startDate: string | null;
  endDate: string | null;
  classType: string;
  modeOfLearning: string | null;
  classStatus: string | null;
  registrationClosingDate: string | null;
  enrolled: boolean;
  /** Direct application on MySkillsFuture, when the SSG run is inside its registration window. */
  ssgApplyUrl: string | null;
}

export interface BrowseCourse {
  id: string;
  title: string;
  courseCode: string;
  /** WSQ, CASL, IBF; a learner's own Non-WSQ class can also appear. */
  courseType: string;
  trainingHours: number;
  assessmentHours: number;
  totalHours: number;
  numOfDays: number | null;
  tscTitle: string | null;
  domain: string | null;
  skillsFramework: string | null;
  courseLink: string | null;
  /** Register on our website: the course page (`course.course_link`). */
  websiteUrl: string | null;
  /** The course on MySkillsFuture (SSG), where learners can apply directly. */
  ssgUrl: string | null;
  fundingBadges: FundingBadge[];
  fundingValidity: { from: string | null; to: string | null; state: FundingValidityState };
  imageUrl: string | null;
  active: boolean;
  isFavourite: boolean;
  started: boolean;
  attended: boolean;
  /** The learner is in a class of this course that has not ended yet (today's and in-progress classes count). */
  upcoming: boolean;
  upcomingRuns: BrowseCourseRun[];
}

export interface BrowseCoursesResult {
  courses: BrowseCourse[];
  kpis: { upcoming: number; attended: number; started: number; favourites: number; activeCourses: number };
}

const SGT_TODAY = `(now() AT TIME ZONE 'Asia/Singapore')::date`;

const ymd = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Loads the catalogue for one learner. `userId` null (a machine caller) returns
 * the catalogue without favourites or class history.
 */
export async function loadBrowseCourses(userId: string | null): Promise<BrowseCoursesResult> {
  await Promise.all([ensureCourseFavouriteTable(), ensureClassMembershipTables(), ensureMsfListingTable()]);

  // The learner's own classes in these course types: started = the class has
  // begun, attended = its last day has come, upcoming = it has not ended yet.
  // Membership follows classMemberSql.
  const historyCte = `
    my_class AS (
      SELECT e.course_id, cr.id AS run_id, cr.start_date, cr.end_date
        FROM enrollment e
        JOIN course_run cr ON cr.id = e.course_run_id
       WHERE e.user_id = $1
         AND COALESCE(cr.is_deleted, false) = false
         AND ${classMemberSql('e')}
    ),
    my_course AS (
      SELECT course_id,
             bool_or(start_date IS NOT NULL AND start_date <= ${SGT_TODAY}) AS started,
             bool_or(end_date IS NOT NULL AND end_date <= ${SGT_TODAY}) AS attended,
             bool_or(COALESCE(end_date, start_date) >= ${SGT_TODAY}) AS upcoming
        FROM my_class
       GROUP BY course_id
    ),
    my_fav AS (
      SELECT course_id FROM learner_course_favourite WHERE user_id = $1
    )`;

  const coursesSql = `
    WITH ${historyCte},
    upcoming AS (
      SELECT cr.course_id, count(*) AS n
        FROM course_run cr
       WHERE COALESCE(cr.is_deleted, false) = false
         AND cr.start_date >= ${SGT_TODAY}
         AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
       GROUP BY cr.course_id
    )
    SELECT c.id, c.title,
           COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
           c.course_type::text AS course_type,
           c.training_hours, c.assessment_hours, c.num_of_days,
           c.tsc_title, c.domain, c.skills_framework, c.course_link, c.image_url,
           c.is_utap_eligible, c.is_skills_future_eligible, c.is_psea_eligible, c.is_mces_eligible,
           c.is_ibf_funded,
           c.ssg_wsq_support_from, c.ssg_wsq_support_to, c.funding_validity,
           l.support_tags, l.ssg_checked_at, l.keyword_tags, l.initiative_checked_at,
           ${SGT_TODAY}::text AS today,
           (c.course_type::text = ANY($2::text[]) AND (u.n IS NOT NULL
             OR (COALESCE(c.renewed_status, '') NOT ILIKE 'rejected%'
                 AND COALESCE(c.course_availability_status, '') NOT IN ('', 'expired', 'rejected')))) AS active,
           (f.course_id IS NOT NULL) AS is_favourite,
           COALESCE(mc.started, false) AS started,
           COALESCE(mc.attended, false) AS attended,
           COALESCE(mc.upcoming, false) AS upcoming
      FROM course c
      LEFT JOIN upcoming u ON u.course_id = c.id
      LEFT JOIN my_fav f ON f.course_id = c.id
      LEFT JOIN my_course mc ON mc.course_id = c.id
      LEFT JOIN course_msf_listing l ON l.course_id = c.id
     WHERE (
             -- active WSQ / CASL / IBF courses
             c.course_type::text = ANY($2::text[])
             AND (u.n IS NOT NULL
                  OR (COALESCE(c.renewed_status, '') NOT ILIKE 'rejected%'
                      AND COALESCE(c.course_availability_status, '') NOT IN ('', 'expired', 'rejected')))
           )
           -- plus the learner's own favourites and classes (any type), even if no longer offered
           OR f.course_id IS NOT NULL
           OR mc.course_id IS NOT NULL
     -- newest course code first (TGS-YYYY...), then title
     ORDER BY COALESCE(NULLIF(c.new_course_code, ''), c.course_code) DESC NULLS LAST, lower(c.title)`;

  const runsSql = `
    WITH ${historyCte}
    SELECT cr.id, cr.course_id, cr.course_run_id, cr.start_date, cr.end_date,
           COALESCE(cr.class_type, 'Physical') AS class_type,
           cr.mode_of_learning::text AS mode_of_learning,
           cr.class_status::text AS class_status,
           cr.registration_closing_date,
           -- Open for application on MySkillsFuture: an SSG course run (numeric ID)
           -- inside its SSG registration window (dates synced from TPGateway).
           (cr.course_run_id ~ '^[0-9]+$'
             AND (cr.registration_opening_date IS NULL OR cr.registration_opening_date <= ${SGT_TODAY})
             AND (cr.registration_closing_date IS NULL OR cr.registration_closing_date >= ${SGT_TODAY})) AS ssg_open,
           EXISTS (SELECT 1 FROM my_class m WHERE m.run_id = cr.id) AS enrolled
      FROM course_run cr
     WHERE cr.course_id = ANY($2::uuid[])
       AND COALESCE(cr.is_deleted, false) = false
       AND cr.start_date >= ${SGT_TODAY}
       AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
     ORDER BY cr.start_date, cr.course_run_id`;

  // A machine caller has no learner: a nil UUID matches no rows.
  const uid = userId || '00000000-0000-0000-0000-000000000000';
  const types = [...BROWSE_COURSE_TYPES];
  const coursesRes = await pool.query(coursesSql, [uid, types]);
  const courseIds = coursesRes.rows.map((c) => c.id);
  const runsRes = await pool.query(runsSql, [uid, courseIds]);

  // Current TGS code per course, for the MySkillsFuture apply links.
  const tgsCode = new Map<string, string>();
  for (const c of coursesRes.rows) {
    if (/^TGS-\d+$/.test(c.course_code || '') && c.course_type !== 'Non-WSQ') tgsCode.set(c.id, c.course_code);
  }

  const runsByCourse = new Map<string, BrowseCourseRun[]>();
  for (const r of runsRes.rows) {
    const code = tgsCode.get(r.course_id);
    const list = runsByCourse.get(r.course_id) || [];
    list.push({
      runId: r.id,
      courseRunId: r.course_run_id,
      startDate: ymd(r.start_date),
      endDate: ymd(r.end_date),
      classType: r.class_type,
      modeOfLearning: r.mode_of_learning,
      classStatus: r.class_status,
      registrationClosingDate: ymd(r.registration_closing_date),
      enrolled: !!r.enrolled,
      ssgApplyUrl: code && r.ssg_open ? msfApplyUrl(code, String(r.course_run_id)) : null,
    });
    runsByCourse.set(r.course_id, list);
  }

  const courses: BrowseCourse[] = coursesRes.rows.map((c) => {
    const trainingHours = num(c.training_hours);
    const assessmentHours = num(c.assessment_hours);
    const code: string = c.course_code || '';
    const isTgs = /^TGS-\d+$/.test(code);
    // SSG support period (WSQ / CASL); IBF courses carry only a funding_validity date.
    const supportTo = ymd(c.ssg_wsq_support_to);
    const validityText = typeof c.funding_validity === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c.funding_validity)
      ? c.funding_validity.slice(0, 10) : null;
    const validTo = supportTo || validityText;
    return {
      id: c.id,
      title: c.title || '',
      courseCode: c.course_code || '',
      courseType: c.course_type,
      trainingHours,
      assessmentHours,
      totalHours: trainingHours + assessmentHours,
      numOfDays: c.num_of_days == null ? null : num(c.num_of_days),
      tscTitle: c.tsc_title || null,
      domain: c.domain || null,
      skillsFramework: c.skills_framework || null,
      courseLink: c.course_link || null,
      websiteUrl: c.course_link && /^https?:\/\//i.test(c.course_link) ? c.course_link : null,
      ssgUrl: isTgs && c.course_type !== 'Non-WSQ' ? msfCourseUrl(code) : null,
      fundingBadges: fundingBadges({
        supportTags: c.ssg_checked_at ? (c.support_tags || []) : null,
        keywordTags: c.initiative_checked_at ? (c.keyword_tags || []) : null,
        isUtapEligible: c.is_utap_eligible,
        isSkillsFutureEligible: c.is_skills_future_eligible,
        isPseaEligible: c.is_psea_eligible,
        isMcesEligible: c.is_mces_eligible,
        isIbfFunded: c.is_ibf_funded,
      }),
      fundingValidity: {
        from: supportTo ? ymd(c.ssg_wsq_support_from) : null,
        to: validTo,
        state: fundingValidityState(validTo, String(c.today).slice(0, 10)),
      },
      imageUrl: c.image_url || null,
      active: !!c.active,
      isFavourite: !!c.is_favourite,
      started: !!c.started,
      attended: !!c.attended,
      upcoming: !!c.upcoming,
      upcomingRuns: runsByCourse.get(c.id) || [],
    };
  });

  return {
    courses,
    kpis: {
      upcoming: courses.filter((c) => c.upcoming).length,
      attended: courses.filter((c) => c.attended).length,
      started: courses.filter((c) => c.started).length,
      favourites: courses.filter((c) => c.isFavourite).length,
      activeCourses: courses.filter((c) => c.active).length,
    },
  };
}

/** Stars or un-stars a course for a learner. Returns false if the course is unknown. */
export async function setCourseFavourite(userId: string, courseId: string, favourite: boolean): Promise<boolean> {
  await ensureCourseFavouriteTable();
  const exists = await pool.query('SELECT 1 FROM course WHERE id = $1', [courseId]);
  if (!exists.rowCount) return false;
  if (favourite) {
    await pool.query(
      `INSERT INTO learner_course_favourite (user_id, course_id) VALUES ($1, $2)
       ON CONFLICT (user_id, course_id) DO NOTHING`,
      [userId, courseId]
    );
  } else {
    await pool.query('DELETE FROM learner_course_favourite WHERE user_id = $1 AND course_id = $2', [userId, courseId]);
  }
  return true;
}
