import pool from '../db';
import { storefrontSchedules } from '../reschedule/rescheduleTarget';
import type { StorefrontSchedule } from '../reschedule/rescheduleTargetRule';
import { sgtToday } from '../wsqScheduleSync';
import { suggestDates } from './learnerCancellationRule';

/**
 * Other dates and the course link for a learner whose class or enrolment is cancelled. The website's own
 * dates come first, because that is where the learner signs up; the TMS's classes are used only when the
 * website cannot be read or lists none. Reads only. Both are empty when neither has any: the email then waits.
 */
export interface NewDates { dates: StorefrontSchedule[]; link: string | null; from: 'website' | 'TMS' | null; problem: string | null }

const text = (v: unknown): string => String(v ?? '').trim();
type WebsiteCourse = { link: string | null; classes: Array<StorefrontSchedule & { full?: boolean }> };

/** The course page and its open classes, from the website (ai-mms MMD_Courses, api_schedule?sku=). */
async function websiteCourse(codes: string[]): Promise<WebsiteCourse | null> {
  const tp = (await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(tertiary_courses_sg_url), ''), magento_backend_url) AS url, tertiary_courses_sg_api_key AS key FROM training_provider LIMIT 1`)).rows[0];
  const base = text(tp?.url).replace(/\/+$/, '');
  if (!base || !text(tp?.key)) return null;
  for (const code of codes) {
    const res = await fetch(`${base}/courses/api_schedule?sku=${encodeURIComponent(code)}`,
      { headers: { 'X-API-Key': tp.key, Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    if (!res.ok) continue;
    const body: any = await res.json().catch(() => null);
    const url = text(body?.data?.course_page_url) || text(body?.source_url);
    const link = /^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
    if (!link) continue;
    return { link, classes: (Array.isArray(body?.data?.classes) ? body.data.classes : []).map((c: any) => ({
      raw: text(c?.raw) || null, start: text(c?.start_date).slice(0, 10), end: text(c?.end_date || c?.start_date).slice(0, 10), full: /^F$/i.test(text(c?.vacancy_code)),
    })) };
  }
  return null;
}

export async function findNewDates(input: { courseId: string; start: string; end: string | null }): Promise<NewDates> {
  const today = sgtToday();
  const course = (await pool.query(`SELECT course_code, new_course_code FROM course WHERE id::text = $1`, [input.courseId])).rows[0] || {};
  const codes: string[] = [];
  const addCode = (c: unknown) => { const code = text(c).toUpperCase(); if (code && !codes.includes(code)) codes.push(code); };
  let problem: string | null = null;

  const runs = (await pool.query<{ start: string; end: string; off: boolean }>(
    `SELECT DISTINCT TO_CHAR(start_date, 'YYYY-MM-DD') AS start, TO_CHAR(COALESCE(end_date, start_date), 'YYYY-MM-DD') AS "end",
            COALESCE(class_status::text, '') = 'Cancelled' AS off
       FROM course_run WHERE course_id::text = $1 AND start_date::date > $2::date AND NOT COALESCE(is_deleted, FALSE)`, [input.courseId, today])).rows;
  // A date the TMS cancelled and has no other class on is not offered, even while the website still lists it.
  const cancelledStarts = runs.filter((r) => r.off && !runs.some((o) => !o.off && o.start === r.start)).map((r) => r.start);
  const pick = (schedules: Array<StorefrontSchedule & { full?: boolean }>) =>
    suggestDates({ schedules, today, cancelledStart: input.start, cancelledEnd: input.end, cancelledStarts });

  addCode(course.new_course_code);
  addCode(course.course_code); // A renewed course can still be sold under its old code.
  const page = await websiteCourse(codes).catch((e) => {
    problem = `The website's course page could not be read (${e instanceof Error ? e.message : String(e)})`;
    return null;
  });
  const link = page?.link || null;

  let website = pick(page?.classes || []);
  if (!website.length) {
    // The page lists none: the website's schedule feed, which covers the whole catalogue.
    website = pick((await storefrontSchedules(input.courseId, text(course.course_code)).catch(() => null))?.schedules || []);
  }
  if (website.length) return { dates: website, link, from: 'website', problem: link ? null : problem };
  const own = pick(runs.filter((r) => !r.off).map((r) => ({ start: r.start, end: r.end })));
  return { dates: own, link, from: own.length ? 'TMS' : null, problem };
}
