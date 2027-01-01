/**
 * The learners who attended a class, each with whether they and the assessor signed the Assessment Summary
 * Record (rule: ./asrSignatureRule.ts). Learners are the class's members (classMemberSql) marked present in
 * at least one session; the class's trainers are left out. Two accounts of one person (samePersonRule) count
 * once, signed when either account's record is. Read only.
 */
import pool from '../db';
import { queryWithoutJit } from '../dbSchemaGuard';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { findDuplicateGroups, type LearnerAccount } from '../account/samePersonRule';
import type { AsrLearner } from './asrSignatureRule';

interface Row {
  run_id: string; user_id: string; name: string | null; email: string | null; secondary_email: string | null; additional_emails: string[] | null;
  nrics: (string | null)[]; learner_signed: boolean; assessor_signed: boolean;
}

export async function loadAsrLearners(runUuids: string[]): Promise<Map<string, AsrLearner[]>> {
  const out = new Map<string, AsrLearner[]>();
  if (!runUuids.length) return out;
  await ensureClassMembershipTables();
  const { rows } = await queryWithoutJit<Row>(pool, `
    WITH present AS MATERIALIZED (
      SELECT DISTINCT cs.course_run_id, ca.user_id, upper(btrim(ca.nric)) AS nric
        FROM course_session cs JOIN course_attendance ca ON ca.session_id = cs.id
       WHERE cs.course_run_id = ANY($1::uuid[]) AND cs.deleted IS NOT TRUE AND ca.is_present
    )
    SELECT e.course_run_id::text AS run_id, u.id::text AS user_id, u.full_name AS name, u.email, u.secondary_email, u.additional_emails,
           array_agg(DISTINCT e.nric) AS nrics,
           COALESCE(bool_or(a.learner_signed_at IS NOT NULL), false) AS learner_signed,
           COALESCE(bool_or(a.trainer_signed_at IS NOT NULL), false) AS assessor_signed
      FROM enrollment e
      JOIN app_user u ON u.id = e.user_id
      JOIN course_run cr ON cr.id = e.course_run_id
      LEFT JOIN assessment_summary_record a ON a.course_run_id = e.course_run_id AND a.learner_user_id = u.id
     WHERE e.course_run_id = ANY($1::uuid[])
       AND ${classMemberSql('e')}
       AND u.id IS DISTINCT FROM cr.assigned_trainer_id
       AND NOT EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = e.course_run_id AND t.trainer_id = u.id)
       AND EXISTS (SELECT 1 FROM present p WHERE p.course_run_id = e.course_run_id
                     AND (p.user_id = u.id OR (NULLIF(btrim(e.nric), '') IS NOT NULL AND p.nric = upper(btrim(e.nric)))))
     GROUP BY e.course_run_id, u.id
     ORDER BY u.full_name`, [runUuids]);

  const byRun = new Map<string, Row[]>();
  for (const r of rows) byRun.set(r.run_id, [...(byRun.get(r.run_id) ?? []), r]);
  for (const [runId, list] of byRun) {
    const accounts: LearnerAccount[] = list.map((r) => ({
      userId: r.user_id, name: r.name, emails: [r.email, r.secondary_email, ...(r.additional_emails ?? [])], nrics: r.nrics,
      recordCount: Number(r.learner_signed) + Number(r.assessor_signed),
    }));
    const keptAs = new Map<string, string>();
    for (const g of findDuplicateGroups(accounts)) for (const m of g.merge) keptAs.set(m.account.userId, g.keep.userId);
    const people = new Map<string, AsrLearner>();
    for (const r of list.sort((a, b) => Number(keptAs.has(a.user_id)) - Number(keptAs.has(b.user_id)))) {
      const id = keptAs.get(r.user_id) ?? r.user_id;
      const known = people.get(id);
      people.set(id, {
        name: known?.name ?? (String(r.name ?? '').trim() || 'Learner'),
        learnerSigned: r.learner_signed || !!known?.learnerSigned,
        assessorSigned: r.assessor_signed || !!known?.assessorSigned,
      });
    }
    out.set(runId, [...people.values()].sort((a, b) => a.name.localeCompare(b.name)));
  }
  return out;
}
