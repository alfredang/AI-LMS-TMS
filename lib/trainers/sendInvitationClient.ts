/**
 * The screens' one way to send a trainer invitation by hand (Upcoming Classes, Classes by Date).
 *
 * With no trainer named, the class's next stage is invited (lib/trainers/invitationStageRule.ts).
 * A reserved trainer (until 2027-01-01 called a backup trainer, hence confirmBackup and BACKUP_TRAINER)
 * is invited by hand only (user rule, 2026-12-29: "don't send to backup trainers,
 * those will be send manually if needed"), so the server refuses a named one until staff confirm it.
 */
export interface SendInvitationAnswer { success: boolean; cancelled?: boolean; message?: string; error?: string }

export async function sendTrainerInvitation(
  url: string,
  body: { courseRunUuid: string; overrideTrainerName?: string },
  ask: (question: string) => boolean = (q) => window.confirm(q),
): Promise<SendInvitationAnswer> {
  const post = async (confirmBackup: boolean) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...(confirmBackup ? { confirmBackup } : {}) }),
    });
    return res.json();
  };
  const answer = await post(false);
  if (answer?.code !== 'BACKUP_TRAINER') return answer;
  if (!ask(`${answer.error}\n\nSend ${body.overrideTrainerName} an invitation by hand?`)) return { success: false, cancelled: true };
  return post(true);
}
