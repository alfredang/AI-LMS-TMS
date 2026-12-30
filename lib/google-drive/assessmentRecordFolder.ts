import { driveQueryText } from './driveQuery';
/**
 * Learner "Assessment Records" folder resolution on Google Drive:
 *
 *   <root> / <TGS-ref Course title> / Assessment Records / <session> / <learner>
 *
 * Shared by the manual Assessment Summary Record upload and the e-signed ASR
 * generator so both land in the same learner folder. Class-level files (e.g.
 * documents a trainer posts in Announcements) go in the session folder itself.
 *
 * Every class (session) folder is created with its "Assessment Summary
 * Records" folder, and callers pass the course's CURRENT code (rule:
 * classFolderRule.ts).
 */

import type { drive_v3 } from 'googleapis';
import {
    findSubfolder,
    findSessionFolderByStartDate,
    createSubfolder,
    buildSessionFolderName,
    buildStartDatePrefix,
} from './drive-helpers';
import { SUMMARY_RECORDS_FOLDER } from './classFolderRule';
import { CLASS_RECORDINGS_FOLDER } from './classRecordingRule';

export interface AssessmentRecordRun {
    courseCode: string | null;
    courseTitle: string | null;
    startDate: Date | string | null;
    endDate: Date | string | null;
    /** Display name used in the session folder name */
    trainerName: string | null;
    /** trainer_profile.common_name, used to match an existing session folder */
    trainerCommonName?: string | null;
}

/** Anyone with the link can open it (best effort: a failure is logged, not thrown). */
export async function ensureAnyoneWithLinkCanView(drive: drive_v3.Drive, fileId: string): Promise<string | null> {
    try {
        await drive.permissions.create({
            fileId,
            supportsAllDrives: true,
            requestBody: { role: 'reader', type: 'anyone' },
        });
        return null;
    } catch (e) {
        const message = (e as Error).message || 'sharing failed';
        console.warn(`Drive sharing: could not make ${fileId} viewable by link:`, message);
        return message;
    }
}

/**
 * Find or create the class's "Assessment Summary Records" folder, viewable by
 * anyone with the link (classFolderRule.ts).
 */
export async function ensureSummaryRecordsFolder(drive: drive_v3.Drive, classFolderId: string): Promise<string> {
    const existing = await findSubfolder(drive, classFolderId, SUMMARY_RECORDS_FOLDER);
    if (existing) return existing;
    const id = await createSubfolder(drive, classFolderId, SUMMARY_RECORDS_FOLDER);
    await ensureAnyoneWithLinkCanView(drive, id);
    return id;
}

/**
 * Create a class (session) folder under Assessment Records together with its
 * Assessment Summary Records folder. Every place that creates a class folder
 * goes through here.
 */
export async function createClassFolder(drive: drive_v3.Drive, assessmentRecordsId: string, name: string): Promise<string> {
    const classFolderId = await createSubfolder(drive, assessmentRecordsId, name);
    try {
        await ensureSummaryRecordsFolder(drive, classFolderId);
    } catch (e) {
        // The class folder is what the caller needs; the summary folder is made again when an ASR is saved.
        console.warn(`Drive: class folder ${classFolderId} created without its ${SUMMARY_RECORDS_FOLDER} folder:`, (e as Error).message);
    }
    return classFolderId;
}

/**
 * Put an existing file in `folderId` (and only there) when it sits elsewhere,
 * so a regenerated record keeps its link and still ends up in its home.
 */
export async function moveFileIntoFolder(drive: drive_v3.Drive, fileId: string, folderId: string): Promise<void> {
    const meta = await drive.files.get({ fileId, fields: 'parents', supportsAllDrives: true });
    const parents = meta.data.parents || [];
    if (parents.length === 1 && parents[0] === folderId) return;
    const remove = parents.filter(p => p !== folderId);
    await drive.files.update({
        fileId,
        addParents: parents.includes(folderId) ? undefined : folderId,
        removeParents: remove.length ? remove.join(',') : undefined,
        supportsAllDrives: true,
        fields: 'id',
    });
}

async function getOrCreateFolder(drive: drive_v3.Drive, parentId: string, name: string): Promise<string> {
    const existing = await findSubfolder(drive, parentId, name);
    return existing || (await createSubfolder(drive, parentId, name));
}

/**
 * Find or create the class's session folder under the course's Assessment
 * Records (or Assessment Records itself when the run has no dates).
 */
export async function ensureSessionAssessmentFolder(
    drive: drive_v3.Drive,
    rootFolderId: string,
    run: AssessmentRecordRun,
): Promise<string> {
    const courseCode = run.courseCode || '';
    const courseName = run.courseTitle || '';

    // 1. Course folder — matched by TGS ref when there is one
    let courseFolderId: string | null = null;
    let tgsRef = courseCode;
    if (!tgsRef) {
        const m = courseName.match(/(TGS-\d+)/);
        if (m) tgsRef = m[1];
    }
    const expectedCourseFolderName = tgsRef && courseName && !courseName.includes(tgsRef)
        ? `${tgsRef} ${courseName}`.trim()
        : `${courseCode} ${courseName}`.trim() || 'Unknown Course';

    if (tgsRef) {
        const safeTgsRef = driveQueryText(tgsRef);
        const r = await drive.files.list({
            q: `'${rootFolderId}' in parents and name contains '${safeTgsRef}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: 'files(id, name)',
            spaces: 'drive',
        });
        if (r.data.files && r.data.files.length > 0) courseFolderId = r.data.files[0].id!;
    } else {
        courseFolderId = await findSubfolder(drive, rootFolderId, expectedCourseFolderName);
    }
    if (!courseFolderId) courseFolderId = await createSubfolder(drive, rootFolderId, expectedCourseFolderName);

    // 2. Assessment Records
    const assessmentRecordsId = await getOrCreateFolder(drive, courseFolderId, 'Assessment Records');

    // 3. Session folder (when the run has dates)
    let targetParentId = assessmentRecordsId;
    if (run.startDate && run.endDate) {
        const start = new Date(run.startDate);
        const end = new Date(run.endDate);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
            const sessionFolderName = buildSessionFolderName(start, end, run.trainerName || 'Unknown Trainer');
            const startDatePrefix = buildStartDatePrefix(start);
            let sessionFolderId = await findSessionFolderByStartDate(
                drive, assessmentRecordsId, startDatePrefix, run.trainerCommonName || undefined,
            );
            if (!sessionFolderId) sessionFolderId = await createClassFolder(drive, assessmentRecordsId, sessionFolderName);
            targetParentId = sessionFolderId;
        }
    }

    return targetParentId;
}

/**
 * Find or create the learner's folder under the course's Assessment Records.
 */
export async function ensureLearnerAssessmentFolder(
    drive: drive_v3.Drive,
    rootFolderId: string,
    run: AssessmentRecordRun,
    studentName: string,
): Promise<string> {
    const sessionFolderId = await ensureSessionAssessmentFolder(drive, rootFolderId, run);
    return getOrCreateFolder(drive, sessionFolderId, studentName);
}

/**
 * Find or create the class's Assessment Summary Records folder:
 * <course> / Assessment Records / <class> / Assessment Summary Records.
 */
export async function ensureClassSummaryRecordsFolder(
    drive: drive_v3.Drive,
    rootFolderId: string,
    run: AssessmentRecordRun,
): Promise<{ classFolderId: string; summaryFolderId: string }> {
    const classFolderId = await ensureSessionAssessmentFolder(drive, rootFolderId, run);
    const summaryFolderId = await ensureSummaryRecordsFolder(drive, classFolderId);
    return { classFolderId, summaryFolderId };
}

/**
 * Find or create the class's Class Recordings folder (its Google Meet recordings):
 * <course> / Assessment Records / <class> / Class Recordings. Never shared by link.
 */
export async function ensureClassRecordingsFolder(
    drive: drive_v3.Drive,
    rootFolderId: string,
    run: AssessmentRecordRun,
): Promise<string> {
    const classFolderId = await ensureSessionAssessmentFolder(drive, rootFolderId, run);
    return getOrCreateFolder(drive, classFolderId, CLASS_RECORDINGS_FOLDER);
}
