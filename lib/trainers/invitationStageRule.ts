import { trainerKey } from './approvedTrainerRankRule';

/**
 * Who is invited to a class next, and who is invited at the same time (user rule, 2026-12-25):
 *
 *   "Send to Default Trainer (who is the first trainer in the approved trainer list) ... then send
 *    to ALL the star trainers for the course SAME time ... if no star trainers accept in 7 days,
 *    then blast to all the unstar trainers AT the SAME time ... finally if no unstar trainers
 *    accept in 7 days, then send to Default Last Trainer ... if the Default Last Trainer did not
 *    accept in 7 days, then alert ... to source for trainers for the course."
 *
 * and (user rule, 2026-12-29): "the order to send to trainer is Default, Starred Trainers (sent at
 * once), Unstarred Trainer (sent at once), Default last trainer; don't send to backup trainers, those
 * will be send manually if needed". At most 3 starred and 4 unstarred (user rules, 2026-12-26 and 2026-12-29:
 * "limit for star is 3 and unstar trainers is 4").
 *
 * Four stages, in this order:
 *   default  one trainer: the course's default trainer, else the first of the ranked approved list
 *   star     the star trainers (at most 3, ranks 1 to 3), at the same time
 *   ranked   the unstarred trainers (at most 4, ranks 4 to 7), at the same time
 *   last     the default last trainer (the course's own, else the tenant's)
 * A backup trainer (rank 8 and after) is in no stage: only staff invite them, by hand.
 *
 * A stage is over when none of its invitations is pending: every trainer declined, or the
 * invitations expired after 7 days (./trainerInvitationTriggerRule.ts). A stage whose trainers have
 * all declined does not wait for the 7 days. The first trainer to accept takes the class and the
 * other invitations are closed (pages/api/public/trainer-invitation/respond.ts). After `last`,
 * nobody is left and staff are alerted (sendExhaustedListAlert).
 *
 * Nothing is stored about "the current stage": it follows from who was already invited, so a course
 * whose stars or approved list change mid-way, and a class invited under the older one-at-a-time
 * rule, carry on from where they are. A trainer who is both the default and the default last trainer
 * is asked first and, when others were asked in between, once more at the end. Pure: no database.
 */
export type InvitationStage = 'default' | 'star' | 'ranked' | 'last';

export const INVITATION_STAGE_LABEL: Record<InvitationStage, string> = {
  default: 'default trainer',
  star: 'starred trainers',
  ranked: 'unstarred trainers',
  last: 'default last trainer',
};

export interface StageTrainer { name: string; isDefault?: boolean; isLast?: boolean; starred?: boolean; isBackup?: boolean }
export interface StageGroup { stage: InvitationStage; names: string[] }

/** An invitation in one of these statuses does not count as "already invited". */
export const NOT_COUNTED_AS_INVITED = ['reset', 'closed'] as const;

/**
 * The stages still to run for a class, each with the trainers not invited yet. The first group is
 * the next one to invite; the caller moves to the following group when nobody in it can be invited
 * (no Trainer account, a class at the same time).
 *
 * @param ranked      the course's approved trainers in ranked order (loadApprovedTrainerRanking)
 * @param invited     names already invited for the class (statuses other than NOT_COUNTED_AS_INVITED)
 * @param lastInvited the default last trainer was already invited AS the last trainer
 */
export function remainingStages(ranked: StageTrainer[], invited: Iterable<string>, lastInvited: boolean): StageGroup[] {
  const asked = new Set([...invited].map(trainerKey).filter(Boolean));
  const isAsked = (t: StageTrainer) => asked.has(trainerKey(t.name));
  const final = ranked.find((t) => t.isLast);
  const others = ranked.filter((t) => trainerKey(t.name) && !(t.isLast && !t.isDefault));
  const open = others.filter((t) => !isAsked(t) && !t.isBackup);

  const explicit = others.find((t) => t.isDefault);
  const first = explicit
    ? (isAsked(explicit) ? undefined : explicit)
    : (asked.size > 0 ? undefined : open[0]);
  const rest = open.filter((t) => t !== first);

  const groups: StageGroup[] = [
    { stage: 'default', names: first ? [first.name] : [] },
    { stage: 'star', names: rest.filter((t) => t.starred).map((t) => t.name) },
    { stage: 'ranked', names: rest.filter((t) => !t.starred).map((t) => t.name) },
  ];
  if (final && !lastInvited) {
    // The last trainer was already asked and nobody else since: asking again at once adds nothing.
    const onlyFinalAsked = isAsked(final) && asked.size === 1;
    if (!onlyFinalAsked) groups.push({ stage: 'last', names: [final.name] });
  }
  return groups.filter((g) => g.names.length > 0);
}
