import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { postFeedbackReview } from '../../../lib/feedback/postReview';
import { getAuthedUser } from '../../../lib/auth/requireRole';
import { findRosterPerson, loadRoster } from '../../../lib/attendance/checkin';
import { classLearnerIdentity } from '../../../lib/feedback/classLearnerIdentity';

/**
 * Who sent the feedback, without asking them to sign in. In order: the class ticket the phone's
 * attendance check-in saved (`k`, lib/feedback/classLearnerIdentity.ts: their TMS account, with
 * its sign-in email); the TMS account this browser is signed in to; the class member this phone checked in as for digital attendance
 * (the page sends the email or phone the check-in form remembers on the phone). Only a member
 * of this class is ever linked, and nothing about them is returned to the caller.
 */
async function identifyLearner(
  req: NextApiRequest,
  run: { uuid: string; code: string },
  who: { email: string | null; phone: string | null; ticket?: unknown },
): Promise<{ userId: string | null; email: string | null }> {
  const me = await classLearnerIdentity(req, run.uuid, who.ticket).catch(() => null);
  if (me) return { userId: me.userId, email: me.email || null };
  const authed = await getAuthedUser(req).catch(() => null);
  if (authed && !authed.isService) return { userId: authed.id, email: null };
  if (!who.email && !who.phone) return { userId: null, email: null };
  const person = findRosterPerson(await loadRoster(run.uuid, run.code), who);
  return person ? { userId: person.userId, email: person.email } : { userId: null, email: null };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  await cors(req, res);
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  const { template_id, course_run_id, user_id, learner_email, learner_name, learner_phone, answers, k } = req.body || {};

  if (!answers || typeof answers !== 'object') {
    return res.status(400).json({ success: false, error: 'answers (object) is required' });
  }

  try {
    const routeKey = typeof course_run_id === 'string' ? course_run_id.trim() : '';
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let resolvedRunId: string | null = null;
    let resolvedRunCode = '';
    let sourceRunKey: string | null = null;
    let courseCode: string | null = null;
    if (routeKey) {
      if (uuidRe.test(routeKey)) {
        const run = await pool.query(
          `SELECT cr.id, cr.course_run_id, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code
             FROM course_run cr
             JOIN course c ON c.id = cr.course_id
            WHERE cr.id = $1
            LIMIT 1`,
          [routeKey]
        );
        if (!run.rows[0]) return res.status(404).json({ success: false, error: 'Class not found' });
        resolvedRunId = run.rows[0].id;
        resolvedRunCode = run.rows[0].course_run_id || '';
        courseCode = run.rows[0].course_code || null;
      } else if (routeKey.startsWith('calendar:')) {
        const source = await pool.query(
          `SELECT source_run_key, course_code
             FROM mms_sync_source
            WHERE source_run_key = $1
            LIMIT 1`,
          [routeKey]
        );
        if (!source.rows[0]) return res.status(404).json({ success: false, error: 'Class not found' });
        sourceRunKey = source.rows[0].source_run_key;
        courseCode = source.rows[0].course_code || null;
      } else {
        const run = await pool.query(
          `SELECT cr.id, cr.course_run_id, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code
             FROM course_run cr
             JOIN course c ON c.id = cr.course_id
            WHERE cr.course_run_id = $1 OR c.course_code = $1 OR c.new_course_code = $1
            ORDER BY (cr.course_run_id = $1) DESC,
                     (cr.start_date <= (now() AT TIME ZONE 'Asia/Singapore')::date
                      AND cr.end_date >= (now() AT TIME ZONE 'Asia/Singapore')::date) DESC,
                     ABS(cr.start_date - (now() AT TIME ZONE 'Asia/Singapore')::date) ASC NULLS LAST
            LIMIT 1`,
          [routeKey]
        );
        if (!run.rows[0]) return res.status(404).json({ success: false, error: 'Class not found' });
        resolvedRunId = run.rows[0].id;
        resolvedRunCode = run.rows[0].course_run_id || '';
        courseCode = run.rows[0].course_code || null;
      }
    }
    const typedEmail = typeof learner_email === 'string' && learner_email.trim() ? learner_email.trim().slice(0, 200) : null;
    const phone = typeof learner_phone === 'string' && learner_phone.trim() ? learner_phone.trim().slice(0, 40) : null;
    const who = resolvedRunId
      ? await identifyLearner(req, { uuid: resolvedRunId, code: resolvedRunCode }, { email: typedEmail, phone, ticket: k })
          .catch(() => ({ userId: null, email: null }))
      : { userId: null, email: null };

    const result = await pool.query(
      `INSERT INTO feedback_form_response
         (template_id, course_run_id, source_run_key, user_id, learner_email, learner_name, answers)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, submitted_at`,
      [
        template_id || null,
        resolvedRunId,
        sourceRunKey,
        who.userId || (typeof user_id === 'string' && user_id ? user_id : null),
        who.email || typedEmail,
        learner_name || null,
        JSON.stringify(answers),
      ]
    );

    // Storefront review. A class in the LMS gets its reviews from the daily
    // 6:30 PM class-evaluation job (pages/api/external/auto-send-class-evaluation.ts),
    // posted with its evaluation email. A calendar-only class has no course run
    // for that job to find, so its review is posted here. Never allowed to fail
    // the submission; idempotent on the response id.
    const review = resolvedRunId
      ? { posted: false as const, skipped: 'posted_by_evaluation_job' }
      : await postFeedbackReview({
          responseId: result.rows[0].id,
          courseRunId: null,
          courseCode,
          learnerName: learner_name || null,
          answers,
        }).catch(err => ({ posted: false, error: String(err) }));

    if (!review.posted && 'error' in review && review.error) {
      console.error('[feedback] storefront review post failed', {
        response_id: result.rows[0].id,
        error: review.error,
      });
    }

    // The review outcome is deliberately not returned: this form is public and
    // unauthenticated, and storefront errors are internal detail. The learner
    // only needs to know their feedback was recorded.
    return res.status(200).json({
      success: true,
      data: { id: result.rows[0].id, submitted_at: result.rows[0].submitted_at },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

