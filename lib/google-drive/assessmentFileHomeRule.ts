/**
 * Where an assessment record may live on Google Drive (user rule, 2026-12-01):
 *
 *   <course folder> / Assessment Records / <class folder> / <learner folder> / file
 *
 * Trainers hold Editor access to that tree so they can add their marked
 * copies. When an Editor removes a file they do not own, Drive cannot trash it:
 * it takes the file out of the folder and drops it in the owner's My Drive
 * root. The app account owns every upload, so a trainer tidying a learner
 * folder left that learner's submissions in the root of the app account's
 * Drive (2026-11-30, run 1224760).
 *
 * This file holds the rule only (no Drive or DB access) so it can be tested.
 * `assessmentFileHome.ts` applies it.
 */

export const ASSESSMENT_RECORDS_FOLDER = 'Assessment Records';

/**
 * How far above a file the Assessment Records folder may be: learner folder,
 * class folder, then Assessment Records. A class with no dates has no class
 * folder, and a trainer may move a file up into the class folder; both are
 * still inside the tree.
 */
export const MAX_LEVELS_BELOW_ASSESSMENT_RECORDS = 3;

const normalise = (name: string | null | undefined) => (name || '').trim().toLowerCase();

/**
 * True when one of the nearest folders above the file is Assessment Records.
 * `ancestorNames` is nearest first: [learner folder, class folder, ...].
 */
export function isInsideAssessmentRecords(ancestorNames: Array<string | null | undefined>): boolean {
  const target = normalise(ASSESSMENT_RECORDS_FOLDER);
  return ancestorNames.slice(0, MAX_LEVELS_BELOW_ASSESSMENT_RECORDS).some(n => normalise(n) === target);
}

/**
 * A folder is a valid home for a learner's files when the folder itself sits
 * inside Assessment Records. `folderAndAncestorNames` starts with the folder's
 * own name: [learner folder, class folder, Assessment Records, ...].
 */
export function isValidAssessmentHome(folderAndAncestorNames: Array<string | null | undefined>): boolean {
  return isInsideAssessmentRecords(folderAndAncestorNames.slice(1));
}

/**
 * Every assessment file the app writes carries its home in Drive `properties`
 * (2026-12-02). A file can lose its database row (a learner deletes an upload
 * and sends a new one; only the row goes, the file stays in the learner
 * folder), and when a trainer then removes it from the folder, Drive drops it
 * in My Drive root with nothing to say where it came from. The properties
 * travel with the file, so the hourly restore job can still send it home.
 * 2026-12-01: two of learner CHONG JUNQUAN, SAMUEL's replaced uploads (run
 * 79665d52, TGS-2021010195) reached the root this way.
 *
 * `properties` (not `appProperties`) because the Drive client can be the
 * service account or the OAuth client, and appProperties are private to one
 * of them. Drive caps each key + value at 124 bytes.
 */
export const HOME_PROPERTY = {
  record: 'lmsRecord',
  folder: 'lmsHomeFolderId',
  courseRun: 'lmsCourseRunId',
  learner: 'lmsLearnerName',
} as const;
export const ASSESSMENT_RECORD_VALUE = 'assessment';

const MAX_PROPERTY_BYTES = 124;

function fitProperty(key: string, value: string): string {
  let v = value.trim();
  while (v && Buffer.byteLength(key + v, 'utf8') > MAX_PROPERTY_BYTES) v = v.slice(0, -1);
  return v;
}

export interface AssessmentFileHome {
  /** The learner folder under <course> / Assessment Records / <class>. */
  folderId: string;
  courseRunId?: string | null;
  learnerName?: string | null;
}

/** Drive `properties` that record where an assessment file belongs. */
export function assessmentHomeProperties(home: AssessmentFileHome): Record<string, string> {
  const props: Record<string, string> = {
    [HOME_PROPERTY.record]: ASSESSMENT_RECORD_VALUE,
    [HOME_PROPERTY.folder]: home.folderId,
  };
  if (home.courseRunId) props[HOME_PROPERTY.courseRun] = String(home.courseRunId);
  const learner = home.learnerName ? fitProperty(HOME_PROPERTY.learner, home.learnerName) : '';
  if (learner) props[HOME_PROPERTY.learner] = learner;
  return props;
}

/** The home recorded on a Drive file, or null when the app did not stamp it as an assessment record. */
export function homeFromProperties(props: Record<string, string> | null | undefined): AssessmentFileHome | null {
  if (!props || props[HOME_PROPERTY.record] !== ASSESSMENT_RECORD_VALUE) return null;
  const folderId = props[HOME_PROPERTY.folder];
  if (!folderId || !/^[A-Za-z0-9_-]{10,}$/.test(folderId)) return null;
  return {
    folderId,
    courseRunId: props[HOME_PROPERTY.courseRun] || null,
    learnerName: props[HOME_PROPERTY.learner] || null,
  };
}
