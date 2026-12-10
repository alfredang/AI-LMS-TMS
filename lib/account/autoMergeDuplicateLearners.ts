import pool from '../db';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { ensureAccountMergeTable, mergeLearnerAccounts, type MergeResult } from './mergeAccounts';
import { findDuplicateGroups, type LearnerAccount, type MatchKind } from './samePersonRule';

/**
 * Merge each learner's duplicate accounts in a class (user rule, 2026-12-10).
 *
 * Job `auto_merge_duplicate_learners` (hourly, tenant opt-in) looks at every class running now, or
 * that started in the next day or ended in the last 14 days, finds the accounts that are the same
 * person (lib/account/samePersonRule.ts) and merges each into the one to keep
 * (lib/account/mergeAccounts.ts). A pair the merge refuses (a conflict a person must settle) is
 * reported and tried again next hour; nothing is changed for it.
 */

export interface ClassAccount extends LearnerAccount {
  email: string | null;
  isStaff: boolean;
}

/**
 * The learner accounts of one class: every account with an enrolment row in it that counts as a
 * class member (classMemberSql), or that already holds a grade or certificate.
 */
export async function loadClassAccounts(courseRunUuid: string): Promise<ClassAccount[]> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT u.id, u.full_name, u.email, u.secondary_email, u.additional_emails, u.created_at,
            bool_or(e.enrolment_id IS NOT NULL
                    AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'withdrawn', 'cancelled')) AS ssg,
            array_remove(array_agg(DISTINCT e.nric), NULL) || array_remove(ARRAY[MAX(lp.nric)], NULL) AS nrics,
            EXISTS (SELECT 1 FROM user_role_map r WHERE r.user_id = u.id
                     AND LOWER(r.role::text) IN ('admin', 'trainingprovider', 'finance', 'payroll', 'developer', 'trainer')) AS staff,
            (SELECT COUNT(*) FROM link_assessment_submission s WHERE s.user_id = u.id AND s.course_run_id = $1)
              + (SELECT COUNT(*) FROM assessment_summary_record a WHERE a.learner_user_id = u.id AND a.course_run_id = $1)
              + (SELECT COUNT(*) FROM course_attendance ca JOIN course_session cs ON cs.id = ca.session_id
                  WHERE ca.user_id = u.id AND cs.course_run_id = $1) AS records
       FROM enrollment e
       JOIN app_user u ON u.id = e.user_id
       LEFT JOIN learner_profile lp ON lp.user_id = u.id
      WHERE e.course_run_id = $1
        AND (${classMemberSql('e')} OR e.certificate IS NOT NULL OR e.assessment_status IN ('Competent', 'Passed'))
      GROUP BY u.id`,
    [courseRunUuid],
  );
  return r.rows.map((x: any) => ({
    userId: x.id,
    name: x.full_name,
    email: x.email,
    emails: [x.email, x.secondary_email, ...(x.additional_emails || [])],
    nrics: x.nrics || [],
    ssgEnrolled: x.ssg === true,
    recordCount: Number(x.records) || 0,
    createdAt: x.created_at,
    isStaff: x.staff === true,
  }));
}

/** Same-person groups among a class's learner accounts (staff accounts are left out). */
export async function classDuplicateGroups(courseRunUuid: string) {
  const accounts = (await loadClassAccounts(courseRunUuid)).filter(a => !a.isStaff);
  return findDuplicateGroups(accounts);
}

export interface AutoMergeEntry {
  courseRunId: string;
  courseRunUuid: string;
  keep: { name: string | null; email: string | null };
  merged: { name: string | null; email: string | null };
  match: MatchKind;
  counts?: Record<string, number>;
  reason?: string;
}

export interface AutoMergeSummary {
  dryRun: boolean;
  classesChecked: number;
  merged: AutoMergeEntry[];
  refused: AutoMergeEntry[];
  errors: { courseRunId: string; error: string }[];
}

export async function autoMergeDuplicateLearners(opts: { dryRun?: boolean; courseRunUuid?: string | null } = {}): Promise<AutoMergeSummary> {
  const dryRun = !!opts.dryRun;
  await ensureAccountMergeTable();
  const runs = (await pool.query(
    opts.courseRunUuid
      ? `SELECT id, course_run_id FROM course_run WHERE id = $1`
      : `SELECT cr.id, cr.course_run_id
           FROM course_run cr
          WHERE COALESCE(cr.is_deleted, false) = false
            AND LOWER(COALESCE(cr.class_status::text, '')) NOT IN ('cancelled', 'deleted')
            AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + 1
            AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date - 14
          ORDER BY cr.start_date`,
    opts.courseRunUuid ? [opts.courseRunUuid] : [],
  )).rows;

  const summary: AutoMergeSummary = { dryRun, classesChecked: runs.length, merged: [], refused: [], errors: [] };
  for (const run of runs) {
    try {
      for (const group of await classDuplicateGroups(run.id)) {
        for (const m of group.merge) {
          const entry: AutoMergeEntry = {
            courseRunId: run.course_run_id,
            courseRunUuid: run.id,
            keep: { name: group.keep.name, email: (group.keep as ClassAccount).email },
            merged: { name: m.account.name, email: (m.account as ClassAccount).email },
            match: m.match,
          };
          const res: MergeResult = await mergeLearnerAccounts({
            keepUserId: group.keep.userId, mergeUserId: m.account.userId, mode: 'auto',
            matchKind: m.match, courseRunId: run.id, dryRun,
          });
          if (res.ok) summary.merged.push({ ...entry, counts: res.counts });
          else summary.refused.push({ ...entry, reason: res.refused });
        }
      }
    } catch (err) {
      summary.errors.push({ courseRunId: run.course_run_id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return summary;
}
