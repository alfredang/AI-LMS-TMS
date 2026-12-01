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
