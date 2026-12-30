import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import { resolveSubmissionFolders, driveFolderUrl } from '@lib/google-drive/submissionFolder';
import { classMemberSql } from '@lib/enrolment/classMembership';
import { assessmentDocumentSql } from '@lib/assessment/assessmentDocumentRule';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';
import { feedbackSubmittedKeys } from '@lib/feedback/feedbackMatch';
import { classDuplicateGroups } from '@lib/account/autoMergeDuplicateLearners';
import { summaryTemplateUrl } from '@lib/assessment/summaryRecordTemplateRule';
import { oralGradedKeys } from '@lib/assessment/oralQuestioning';
import type { NextApiRequest, NextApiResponse } from 'next';
import { Pool } from 'pg';

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
});

// Canonical assessment method keys (matches course.assessment_methods jsonb and
// link_assessment_submission.assessment_type). Legacy submission types map onto them.
const METHOD_ORDER = ['writtenAssessment', 'practicalExam', 'caseStudy', 'rolePlay', 'oralQuestioning', 'project', 'assignment'];
const LEGACY_TYPE_MAP: Record<string, string> = {
    written: 'writtenAssessment',
    practical: 'practicalExam',
};

interface RosterRow {
    enrolment_id: string;
    user_id: string | null;
    student_name: string;
    email: string | null;
    nric: string | null;
    competent_status: string | null;
    certificate: string | null;
    traqom_completed: boolean;
    /** The learner has submitted this class's Course Feedback form (web QR or phone app). */
    feedback_submitted: boolean;
    source: 'manual' | 'ssg';
    is_competent: boolean;
    submitted_assessments: string[];
    /** Files the learner uploaded for this run (all methods). */
    submission_count: number;
    /** Assessment papers (PDF/DOCX/ODT/Pages) among those files; the rest is evidence. */
    document_count: number;
    /** True when every assessment paper carries the assessor sign-off stamp (evidence files are ignored). */
    assessor_signed: boolean;
    /** Learner's "Assessment Records" folder in Google Drive, when known. */
    assessment_folder_url: string | null;
    /** Assessment Summary Record: the learner signed their Candidate block. */
    asr_learner_signed: boolean;
    /** Assessment Summary Record: the assessor signed the Assessor block. */
    asr_trainer_signed: boolean;
    /** The account the learner's Assessment Summary Record is kept under, when there is one. */
    asr_user_id: string | null;
}

export interface RosterLearner extends RosterRow {
    /** Every enrolment row this learner has in the run (primary first). */
    enrolment_ids: string[];
    /** Distinct emails across those rows (primary first). */
    emails: string[];
    /** Distinct learner accounts across those rows — submissions may sit under any of them. */
    user_ids: string[];
}

const normName = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');
const normNric = (s: string | null) => (s ? s.trim().toUpperCase() : '');

/**
 * The same learner often has two enrolment rows in one run — a manual LMS
 * signup (personal email, no NRIC) and the SSG-synced one (work email, NRIC).
 * Collapse rows that share a name, as long as their NRICs don't disagree, into
 * one learner so the roster shows them once with both emails. The SSG row is
 * primary (it carries the NRIC and the certificate); grading/TRAQOM actions
 * use `enrolment_ids` to update every row.
 */
function mergeDuplicateLearners(rows: RosterRow[]): RosterLearner[] {
    const groups = new Map<string, RosterRow[]>();
    for (const row of rows) {
        const key = row.user_id ? normName(row.student_name) : `enrolment:${row.enrolment_id}`;
        const nric = normNric(row.nric);
        const group = groups.get(key);
        const conflict = group?.some(g => nric && normNric(g.nric) && normNric(g.nric) !== nric);
        if (group && !conflict) group.push(row);
        else groups.set(conflict ? `${key}|${nric}` : key, [row]);
    }

    return Array.from(groups.values()).map(group => {
        const ordered = [...group].sort((a, b) => {
            if (a.source !== b.source) return a.source === 'ssg' ? -1 : 1;
            if (!!a.certificate !== !!b.certificate) return a.certificate ? -1 : 1;
            return 0;
        });
        const primary = ordered[0];
        const uniq = (vals: (string | null)[]) => Array.from(new Set(vals.filter((v): v is string => !!v)));
        const isCompetent = ordered.some(r => r.is_competent);
        return {
            ...primary,
            nric: primary.nric ?? ordered.find(r => r.nric)?.nric ?? null,
            email: primary.email || ordered.find(r => r.email)?.email || null,
            emails: uniq(ordered.map(r => r.email)),
            user_ids: uniq(ordered.map(r => r.user_id)),
            enrolment_ids: ordered.map(r => r.enrolment_id),
            source: ordered.some(r => r.source === 'ssg') ? 'ssg' : 'manual',
            certificate: primary.certificate ?? ordered.find(r => r.certificate)?.certificate ?? null,
            is_competent: isCompetent,
            competent_status: isCompetent
                ? (ordered.find(r => r.is_competent)?.competent_status ?? primary.competent_status)
                : primary.competent_status,
            traqom_completed: ordered.some(r => r.traqom_completed),
            feedback_submitted: ordered.some(r => r.feedback_submitted),
            submitted_assessments: METHOD_ORDER.filter(m => ordered.some(r => r.submitted_assessments.includes(m))),
            submission_count: Math.max(...ordered.map(r => r.submission_count)),
            document_count: Math.max(...ordered.map(r => r.document_count)),
            // Signed only when every account that uploaded an assessment paper has them all stamped.
            assessor_signed: ordered.some(r => r.document_count > 0)
                && ordered.every(r => r.document_count === 0 || r.assessor_signed),
            assessment_folder_url: ordered.find(r => r.assessment_folder_url)?.assessment_folder_url ?? null,
            asr_learner_signed: ordered.some(r => r.asr_learner_signed),
            asr_trainer_signed: ordered.some(r => r.asr_trainer_signed),
            asr_user_id: ordered.find(r => r.asr_user_id)?.asr_user_id ?? null,
        };
    });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'GET') {
        return res.status(405).json({ message: 'Method Not Allowed' });
    }

    const { courseRunId, withMeta } = req.query;

    if (!courseRunId || typeof courseRunId !== 'string') {
        return res.status(400).json({ message: 'Course run UUID is required' });
    }

    // Trainers only see the roster of classes they are assigned to.
    if (!(await requireCourseRunTrainer((req as AuthedApiRequest).authUser!, res, courseRunId))) return;

    try {
        // Fetch the run's class members from the unified `enrollment` table: everyone who
        // self-registered, took digital attendance or holds an SWDA enrolment. Only learners
        // taken off the class (Admin Removed / Withdrawn, or cancelled and never came) are
        // left off, so they are not graded or sent a certificate. Rule: lib/enrolment/classMembership.
        await ensureClassMembershipTables();
        const query = `
            SELECT
                e.id as enrolment_id,
                e.user_id,
                COALESCE(u.full_name, e.nric, 'Unknown') as student_name,
                COALESCE(u.email, e.email) as email,
                e.nric,
                e.assessment_status as competent_status,
                e.certificate,
                COALESCE(e.traqom_completed, false) as traqom_completed,
                e.email as enrolment_email,
                u.full_name as account_name,
                CASE WHEN e.enrolment_id IS NOT NULL THEN 'ssg' ELSE 'manual' END as source
            FROM enrollment e
            LEFT JOIN app_user u ON e.user_id = u.id
            WHERE e.course_run_id = $1
              AND (
                    ${classMemberSql('e')}
                    -- Keep a removed row that already holds a grade or certificate, so
                    -- past records (and merged duplicate rows) do not lose them.
                    OR e.certificate IS NOT NULL
                    OR e.assessment_status IN ('Competent', 'Passed')
              )
        `;
        const [resData, subsData, methodsData, asrData, feedbackData, oralGraded] = await Promise.all([
            pool.query(query, [courseRunId]),
            pool.query(
                `SELECT user_id,
                        array_agg(DISTINCT assessment_type) as types,
                        COUNT(*)::int AS submission_count,
                        -- AS counts the assessment papers only (lib/assessment/assessmentDocumentRule.ts)
                        COUNT(*) FILTER (WHERE ${assessmentDocumentSql()})::int AS document_count,
                        COALESCE(bool_and(assessor_signed_at IS NOT NULL) FILTER (WHERE ${assessmentDocumentSql()}), false) AS assessor_signed,
                        MAX(drive_folder_id) AS drive_folder_id,
                        MIN(file_url) AS any_file_url
                 FROM link_assessment_submission
                 WHERE course_run_id = $1
                 GROUP BY user_id`,
                [courseRunId]
            ),
            pool.query(
                `SELECT c.assessment_methods, c.written_assessment_link, c.practical_performance_assessment_link,
                        c.assessment_summary_record_url
                 FROM course_run cr
                 JOIN course c ON c.id = cr.course_id
                 WHERE cr.id = $1`,
                [courseRunId]
            ),
            // Assessment Summary Record signing state (lib/assessment/summaryRecord.ts)
            pool.query(
                `SELECT learner_user_id,
                        learner_signed_at IS NOT NULL AS learner_signed,
                        trainer_signed_at IS NOT NULL AS trainer_signed
                 FROM assessment_summary_record
                 WHERE course_run_id = $1`,
                [courseRunId]
            ).catch(() => ({ rows: [] as { learner_user_id: string; learner_signed: boolean; trainer_signed: boolean }[] })),
            // Course Feedback form responses for the class (web QR form and phone app)
            pool.query(
                `SELECT user_id, learner_email, learner_name
                 FROM feedback_form_response
                 WHERE course_run_id = $1`,
                [courseRunId]
            ).catch(() => ({ rows: [] as { user_id: string | null; learner_email: string | null; learner_name: string | null }[] })),
            // Oral Questioning graded online by the assessor (lib/assessment/oralQuestioning.ts):
            // a submitted form ticks OQ like an uploaded submission ticks WA / PP.
            oralGradedKeys(courseRunId).catch(err => {
                console.warn('oral questioning lookup failed:', err?.message);
                return { userIds: new Set<string>(), enrolmentIds: new Set<string>() };
            }),
        ]);
        const asrByUser: Record<string, { learner: boolean; trainer: boolean }> = {};
        asrData.rows.forEach(row => {
            asrByUser[row.learner_user_id] = { learner: row.learner_signed === true, trainer: row.trainer_signed === true };
        });
        const students = resData.rows;
        // CF: ticked once the learner submits the class's Course Feedback form.
        const feedbackDone = feedbackSubmittedKeys(
            students.map(s => ({
                key: s.enrolment_id,
                user_id: s.user_id,
                emails: [s.email, s.enrolment_email],
                name: s.account_name,
            })),
            feedbackData.rows,
        );

        // Per-user set of submitted assessment methods (normalized to canonical keys),
        // plus the file count and whether the assessor stamp is on every file.
        const submittedByUser: Record<string, string[]> = {};
        const submissionMetaByUser: Record<string, { count: number; documents: number; signed: boolean }> = {};
        subsData.rows.forEach(row => {
            const normalized = new Set<string>(
                (row.types || []).map((t: string) => LEGACY_TYPE_MAP[t] || t)
            );
            submittedByUser[row.user_id] = METHOD_ORDER.filter(m => normalized.has(m));
            submissionMetaByUser[row.user_id] = {
                count: row.submission_count || 0,
                documents: row.document_count || 0,
                signed: row.assessor_signed === true,
            };
        });

        // Learner's Drive folder (Course > Assessment Records > Session > Learner);
        // back-filled from the file's parent for rows uploaded before it was stored.
        const folderByUser = await resolveSubmissionFolders(
            courseRunId,
            subsData.rows.map(row => ({ user_id: row.user_id, drive_folder_id: row.drive_folder_id, file_url: row.any_file_url })),
        );

        // Which assessment methods this course uses (drives the columns shown in the UI)
        const courseRow = methodsData.rows[0];
        let assessmentMethods: string[] = [];
        if (courseRow?.assessment_methods) {
            assessmentMethods = METHOD_ORDER.filter(m => courseRow.assessment_methods[m]?.enabled);
        }
        if (assessmentMethods.length === 0 && courseRow) {
            if (courseRow.written_assessment_link) assessmentMethods.push('writtenAssessment');
            if (courseRow.practical_performance_assessment_link) assessmentMethods.push('practicalExam');
        }
        if (assessmentMethods.length === 0) {
            assessmentMethods = ['writtenAssessment', 'practicalExam'];
        }

        // Standardize competent_status flags
        const normalized = students.map(({ enrolment_email: _ee, account_name: _an, ...s }) => ({
            ...s,
            is_competent: s.competent_status === 'Competent' || s.competent_status === 'Passed',
            traqom_completed: s.traqom_completed === true,
            feedback_submitted: feedbackDone.has(s.enrolment_id),
            submitted_assessments: METHOD_ORDER.filter(m =>
                ((s.user_id && submittedByUser[s.user_id]) || []).includes(m)
                || (m === 'oralQuestioning'
                    && ((!!s.user_id && oralGraded.userIds.has(s.user_id)) || oralGraded.enrolmentIds.has(s.enrolment_id)))),
            submission_count: (s.user_id && submissionMetaByUser[s.user_id]?.count) || 0,
            document_count: (s.user_id && submissionMetaByUser[s.user_id]?.documents) || 0,
            assessor_signed: !!(s.user_id && submissionMetaByUser[s.user_id]?.signed),
            assessment_folder_url: s.user_id && folderByUser[s.user_id] ? driveFolderUrl(folderByUser[s.user_id]) : null,
            asr_learner_signed: !!(s.user_id && asrByUser[s.user_id]?.learner),
            asr_trainer_signed: !!(s.user_id && asrByUser[s.user_id]?.trainer),
            asr_user_id: s.user_id && asrByUser[s.user_id] ? s.user_id : null,
        }));

        const finalStudents = mergeDuplicateLearners(normalized)
            .sort((a, b) => a.student_name.localeCompare(b.student_name));

        if (withMeta === '1') {
            // Accounts on this roster that look like the same learner (lib/account/samePersonRule.ts):
            // the page offers to merge them; the hourly job merges them where the tenant enabled it.
            const duplicateGroups = await classDuplicateGroups(courseRunId)
                .then(groups => groups.map(g => ({
                    keep_user_id: g.keep.userId,
                    merge: g.merge.map(m => ({ user_id: m.account.userId, match: m.match })),
                })))
                .catch(err => { console.warn('duplicate learner check failed:', err?.message); return []; });
            return res.status(200).json({
                students: finalStudents,
                duplicate_groups: duplicateGroups,
                assessment_methods: assessmentMethods,
                // E-signing the Assessment Summary Record needs the course's template.
                asr_enabled: !!summaryTemplateUrl(courseRow?.assessment_summary_record_url),
            });
        }
        return res.status(200).json(finalStudents);
    } catch (error: any) {
        console.error('Error fetching class students:', error);
        return res.status(500).json({ message: 'Internal server error', error: error.message });
    }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
