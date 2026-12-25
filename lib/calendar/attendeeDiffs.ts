import { getApiUrl } from '@/lib/urlHelpers';

/**
 * Serializable description of attendee/roster changes from the "Adjust attendees" reconcile,
 * plus the function that commits them. Shared so the panel can apply them immediately
 * (standalone use) OR stage them and have the reschedule confirm apply them after the move.
 *
 * Apply order (TMS → TPG → Google Calendar) is deliberate: a freshly-added local trainer must exist
 * before it can be pushed to TPG, and Google Calendar follows LAST, once, from the class as it now
 * is. Nobody is put on or taken off the Google event by itself (user rule, 2026-12-25: every edit
 * starts on the TMS Admin Calendar).
 */
export interface AttendeeDiffs {
  learnerAdd: Array<{ email: string; userId: string | null; name?: string | null }>;
  learnerRemove: Array<{ email: string; cancelTpg?: boolean }>;
  trainerAdd: Array<{ email: string; name: string | null; userId: string | null }>;
  trainerRemove: Array<{ email: string; junctionId: string | null }>;
  tpgPush: { email: string } | null;       // the single OFFICIAL trainer on TPG
  tpgClear: boolean;
  learnerTpgEnrol: Array<{ email: string; userId: string | null }>;   // enrol these learners on TPG
  learnerTpgCancel: Array<{ email: string; userId: string | null }>;  // cancel these learners' TPG enrolment (stay on roster)
  /** Emails that come onto, or leave, the class in every role: what Google Calendar will show after. */
  joins: string[];
  leaves: string[];
}

export const attendeeDiffCount = (d: AttendeeDiffs): number =>
  d.learnerAdd.length + d.learnerRemove.length + d.trainerAdd.length + d.trainerRemove.length +
  (d.tpgPush ? 1 : 0) + (d.tpgClear ? 1 : 0) + d.learnerTpgEnrol.length + d.learnerTpgCancel.length;

export async function applyAttendeeDiffs(
  courseRunId: string,
  runUuid: string | null,
  d: AttendeeDiffs,
): Promise<{ ok: number; fail: number; fails: string[]; googleNote: string }> {
  const lmsRunId = runUuid || courseRunId;   // LMS endpoints need the UUID; reconcile-run-calendar accepts either
  let ok = 0, fail = 0; const fails: string[] = [];
  const errMsg = (j: any) => j?.message || j?.error || j?.reason || 'failed';
  // On failure, append the server's reason (e.g. SSG "TGS-403 - Please verify particulars") so the
  // panel shows WHY, not just which row.
  const tally = (good: boolean, label: string, j?: any) => { if (good) ok++; else { fail++; fails.push(j !== undefined ? `${label}: ${errMsg(j)}` : label); } };
  const post = (url: string, body: any) => fetch(getApiUrl(url), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());

  // 1) LMS removals → 2) LMS adds → 3) TPG clear/push → 4) Google Calendar follows.
  // Removing a learner who is on TPGateway also cancels their TPG enrolment (cancelOnTpg) —
  // an explicit, confirm-shown UI action, never automatic elsewhere.
  for (const p of d.learnerRemove) { const j = await post('/api/admin/remove-enrollment', { email: p.email, courseRunId: lmsRunId, cancelOnTpg: p.cancelTpg === true }); tally(!!j?.success, `learner- ${p.email}`, j); }
  for (const p of d.trainerRemove) { const j = await post('/api/admin/remove-trainer', { courseRunUuid: lmsRunId, junctionId: p.junctionId, syncCalendar: false }); tally(!!j?.success, `trainer- ${p.email}`, j); }
  for (const p of d.learnerAdd) {
    // Existing TMS user → assign by userId; brand-new (no userId) → manual mode (name + optional email).
    const body = p.userId
      ? { courseRunUuid: lmsRunId, userId: p.userId, syncCalendar: false }
      : { courseRunUuid: lmsRunId, manualName: p.name || p.email, manualEmail: p.email || undefined, syncCalendar: false };
    const j = await post('/api/admin/assign-student', body); tally(!!j?.success, `learner+ ${p.email || p.name}`, j);
  }
  for (const p of d.trainerAdd) { const j = await post('/api/admin/update-trainer-info', { courseRunUuid: lmsRunId, courseRunId, trainerName: p.name || p.email, trainerEmail: p.email, trainerId: p.userId || undefined }); tally(!!(j?.success ?? !j?.error), `trainer+ ${p.email}`, j); }
  if (d.tpgClear) { const j = await post('/api/admin/run-trainer-tpg', { courseRunId: lmsRunId, action: 'clear' }); tally(!!j?.success, 'tpg-clear', j); }
  if (d.tpgPush) { const j = await post('/api/admin/run-trainer-tpg', { courseRunId: lmsRunId, action: 'push', email: d.tpgPush.email }); tally(!!j?.success, `tpg+ ${d.tpgPush.email}`, j); }
  // Learner TPG enrolments — enrol AFTER learnerAdd (the local enrolment must exist first); cancel keeps them on the roster.
  for (const p of d.learnerTpgCancel) { const j = await post('/api/admin/enrol-learner-tpg', { courseRunUuid: lmsRunId, userId: p.userId || undefined, email: p.email || undefined, action: 'cancel' }); tally(j?.status !== 'error', `tpg-learner- ${p.email}`, j); }
  for (const p of d.learnerTpgEnrol) { const j = await post('/api/admin/enrol-learner-tpg', { courseRunUuid: lmsRunId, userId: p.userId || undefined, email: p.email || undefined, action: 'enrol' }); tally(j?.status !== 'error', `tpg-learner+ ${p.email}`, j); }

  let googleNote = '';
  if (attendeeDiffCount(d) > 0) {
    const j = await post('/api/admin/reconcile-run-calendar', { courseRunId: lmsRunId }).catch(() => null);
    googleNote = j?.success && j?.status === 'ok' ? 'Google Calendar updated from the Admin Calendar.'
      : `Google Calendar not updated (${j?.reason || j?.error || 'no answer'}).`;
  }
  return { ok, fail, fails, googleNote };
}
