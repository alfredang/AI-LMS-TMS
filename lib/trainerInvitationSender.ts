/**
 * Shared trainer-invitation sender.
 *
 * Used by three call sites:
 *   1. Admin manual "Send Invitation" (pages/api/admin/send-trainer-invitation.ts)
 *   2. The event trigger (lib/trainers/trainerInvitationTrigger.ts), which also carries a
 *      decline or a "Class at the Same Time" refusal (pages/api/public/trainer-invitation/respond.ts)
 *      and expired invitations on to the next stage, while Auto Send Trainer Invitations is on
 *   3. Weekly auto-sweep for classes missing a trainer
 *      (pages/api/external/auto-send-trainer-invitations.ts)
 *
 * Centralising the logic here guarantees all three paths:
 *   - use the same placeholder map (including {COURSE_TYPE}, {DURATION},
 *     {COURSE_HOURS}, {CONFIRM_BY})
 *   - honour the same "skip if already invited / declined / locally assigned"
 *     rules
 *   - write an audit row in `trainer_invitation`
 */

import { google } from 'googleapis';
import pool from './db';
import { runHasLearnersSql } from './class/confirmedClassRule';
import { findTrainerClashes, trainerClashMessage } from './trainers/trainerClashRule';
import { invitationAccess } from './mmsSync/accessContext';
import { normalOperationsEnabled } from './mmsSync/operationPolicy';
import { accessInstruction } from './mmsSync/accessPolicy';
import { queueTrainerWhatsAppNotification } from './trainerWhatsapp';
import { loadStaffTeams, type StaffTeams } from './staffTeams/staffTeams';
import { trainerExhaustedRecipients } from './staffTeams/staffTeamRule';
import { rankedTrainersToInvite } from './trainers/approvedTrainerStats';
import { INVITATION_STAGE_LABEL, remainingStages, type InvitationStage } from './trainers/invitationStageRule';
import { ensureCourseLastTrainerSchema, isCourseLastTrainer } from './trainers/courseLastTrainer';
import { lastTrainerInvitationSql, pendingInvitationSql, resolveClassHasTrainerSql } from './trainers/trainerInvitationTriggerRule';
import {
  buildInvitationReplacements,
  createInvitationToken,
  DEFAULT_TRAINER_INVITATION_BODY,
  DEFAULT_TRAINER_INVITATION_SUBJECT,
  ensureTpgTrainerColumns,
  ensureExhaustedAlertColumn,
  ensureTrainerInvitationTable,
  ensureTrainerInvitationTemplateColumns,
  formatDateLabel,
  normalizeTrainerName,
  parseCcList,
  renderInvitationHtmlEmail,
  renderInvitationTemplate,
  splitTrainerList,
} from './trainerInvitations';

export interface TrainingProviderEmailConfig {
  email_user: string;
  company_email?: string | null;
  company_name?: string | null;
  company_shortname?: string | null;
  support_email?: string | null;
  contact_tel?: string | null;
  company_tel?: string | null;
  google_client_id: string;
  google_client_secret: string;
  google_refresh_token: string;
  trainer_invitation_email_subject?: string | null;
  trainer_invitation_email_body?: string | null;
  trainer_invitation_email_cc?: string | null;
  trainer_invitation_reply_to?: string | null;
  trainer_exhausted_alert_recipients?: string | null;
}

export type TrainerInvitationSendStatus =
  | 'sent'
  | 'skipped_no_approved_trainers'
  | 'skipped_all_invited'
  | 'skipped_already_assigned'
  | 'skipped_no_email'
  | 'skipped_trainer_clash'
  | 'needs_backup_confirmation'
  | 'skipped_already_pending'
  | 'skipped_class_not_found'
  | 'skipped_paused'
  | 'skipped_no_learners'
  | 'exhausted_alert_sent'
  | 'error';

/**
 * The sender's answers that mean nobody is left to invite for the class: every approved trainer was
 * invited, declined, let the invitation expire, has no Trainer account or teaches a class at the same
 * time (`skipped_all_invited`), or the course has no approved trainer at all
 * (`skipped_no_approved_trainers`). Each one calls sendExhaustedListAlert (escalation E1), which
 * checks the class and sends at most once per round.
 */
export const NOBODY_LEFT_TO_INVITE: ReadonlySet<TrainerInvitationSendStatus> = new Set<TrainerInvitationSendStatus>([
  'skipped_all_invited',
  'skipped_no_approved_trainers',
]);

/** What happened to one approved trainer of the class, for the E1 alert (pure). */
export function approvedTrainerOutcome(t: { invitationStatus?: string | null; hasAccount: boolean; clashes: boolean; isReserved?: boolean }): string {
  switch (t.invitationStatus) {
    case 'declined': return 'invited, declined';
    case 'expired': return 'invited, no answer in time';
    case 'blocked': return 'invited, answered after the class was taken';
    case 'closed': return 'invited, another trainer took the class first';
    case 'resent': return 'invited, invitation replaced';
    default: break;
  }
  if (t.invitationStatus) return `invited (${t.invitationStatus})`;
  if (t.isReserved) return 'reserved trainer: not invited, staff can invite them by hand';
  if (!t.hasAccount) return 'not invited: no Trainer account with an email on the TMS';
  if (t.clashes) return 'not invited: teaches another class at the same time';
  return 'not invited';
}

export interface TrainerInvitationSendResult {
  status: TrainerInvitationSendStatus;
  courseRunUuid: string;
  courseRunId?: string;
  courseTitle?: string;
  /** The trainer invited; several names joined with ', ' when a stage goes to all of them at once. */
  trainerName?: string;
  trainerEmail?: string;
  /** The stage invited (lib/trainers/invitationStageRule.ts); 'manual' for a trainer picked by staff. */
  stage?: InvitationStage | 'manual';
  /** Everyone invited by this call. */
  invited?: string[];
  message?: string;
}

/**
 * Load the training provider row used for sending invitation emails. Returns
 * null if OAuth is not yet configured.
 */
export async function loadTrainingProviderEmailConfig(): Promise<TrainingProviderEmailConfig | null> {
  // Idempotent — guarantees the reply-to / exhausted-alert columns exist before
  // they're SELECTed (the sweep calls this before any other ensure).
  await ensureTrainerInvitationTemplateColumns((sql) => pool.query(sql));
  const res = await pool.query(
    `SELECT email_user, company_email, company_name, company_shortname,
            support_email, contact_tel, company_tel,
            google_client_id, google_client_secret, google_refresh_token,
            trainer_invitation_email_subject, trainer_invitation_email_body,
            trainer_invitation_email_cc, trainer_invitation_reply_to,
            trainer_exhausted_alert_recipients
     FROM training_provider
     LIMIT 1`
  );
  const row = res.rows[0];
  if (!row?.email_user || !row?.google_client_id || !row?.google_client_secret || !row?.google_refresh_token) {
    return null;
  }
  return row as TrainingProviderEmailConfig;
}

export async function sendGmail(
  tp: TrainingProviderEmailConfig,
  to: string,
  subject: string,
  htmlBody: string,
  ccList?: string[]
): Promise<void> {
  const oauth2Client = new google.auth.OAuth2(
    tp.google_client_id,
    tp.google_client_secret,
    'https://developers.google.com/oauthplayground'
  );
  oauth2Client.setCredentials({ refresh_token: tp.google_refresh_token });
  const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

  const replyTo = (tp.trainer_invitation_reply_to || '').trim() || tp.company_email || tp.email_user;
  const headers = [
    `From: ${tp.company_shortname || tp.company_name || 'Training Provider'} <${tp.email_user}>`,
    `Reply-To: ${replyTo}`,
    `To: ${to}`,
  ];
  if (ccList && ccList.length > 0) {
    headers.push(`Cc: ${ccList.join(', ')}`);
  }
  headers.push(
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    htmlBody
  );
  const rawEmail = headers.join('\r\n');

  const encodedMessage = Buffer.from(rawEmail)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: encodedMessage },
  });
}

/**
 * Core logic: for a given course_run, invite the next STAGE of the course's approved trainers
 * (user rule, 2026-12-25; lib/trainers/invitationStageRule.ts): the default trainer alone, then every
 * starred trainer (at most 3) at the same time, then every unstarred (backup) trainer (at most 5) at the same time,
 * then the default last trainer. A reserved trainer is invited only by hand (`overrideTrainerName`). While
 * any invitation for the class is pending, nobody else is invited.
 *
 * Nobody is invited when the class already has a trainer on the TMS (course_run_trainer,
 * assigned_trainer_*) or TPGateway (tpg_assigned_trainer_*): the database's Confirmed definition
 * (resolveClassHasTrainerSql in ./trainers/trainerInvitationTriggerRule.ts).
 *
 * Trainers are skipped if they were already invited for this class, have no Trainer account with an
 * email, or teach another class at the same time; a stage with nobody left to invite is passed over.
 *
 * The rows of a stage are saved together, under a lock on the class, before any email goes out: two
 * callers never invite the same stage twice, and the first trainer to accept finds the others' rows
 * to close. A trainer whose email could not be sent loses the row and is invited on the next pass.
 *
 * Pass `overrideTrainerName` to invite one specific trainer (the admin UI's Send Invitation). A reserved
 * trainer also needs `confirmBackup: true`: the class lists pre-select a trainer, and a reserved trainer is
 * invited only when staff mean it (user rule, 2026-12-29).
 *
 * Pass `allowResend: true` for admin-initiated manual sends. When set, any pre-existing pending
 * invitation of that trainer is marked 'resent' (stale) and a fresh one is issued, so the old
 * accept/decline links stop working. The automatic paths do NOT set it, so they stay idempotent.
 */
export async function sendNextTrainerInvitationForCourseRun(opts: {
  courseRunUuid: string;
  overrideTrainerName?: string;
  tp?: TrainingProviderEmailConfig;
  allowResend?: boolean;
  confirmBackup?: boolean;
}): Promise<TrainerInvitationSendResult> {
  const { courseRunUuid, overrideTrainerName, allowResend = false, confirmBackup = false } = opts;

  // Ensure schema
  await ensureTrainerInvitationTable((sql, params) => pool.query(sql, params));
  await ensureTrainerInvitationTemplateColumns((sql) => pool.query(sql));
  await ensureTpgTrainerColumns((sql, params) => pool.query(sql, params));

  // 1. Load course_run + course details (all fields needed by placeholders).
  // session_days = distinct class days actually scheduled, used as the most
  // accurate duration source; num_of_days is the course-level fallback.
  const classResult = await pool.query(
    `SELECT
        cr.id,
        cr.course_run_id,
        cr.start_date,
        cr.end_date,
        cr.class_type,
        cr.mode_of_learning AS course_mode,
        cr.tpg_assigned_trainer_name,
        c.title AS course_title,
        c.course_code,
        c.course_type,
        c.training_hours,
        c.assessment_hours,
        c.num_of_days,
        c.trainers_list,
        c.id::text AS course_id,
        cr.invitation_paused,
        (
          SELECT COUNT(DISTINCT cs.start_date)::int
          FROM course_session cs
          WHERE cs.course_run_id = cr.id
            AND COALESCE(cs.deleted, false) = false
            AND cs.start_date IS NOT NULL
        ) AS session_days
      FROM course_run cr
      JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1
      LIMIT 1`,
    [courseRunUuid]
  );
  const classRow = classResult.rows[0];
  if (!classRow) {
    return {
      status: 'skipped_class_not_found',
      courseRunUuid,
      message: 'Course run not found',
    };
  }

  // Block both scheduled and cascade invitations when paused
  if (classRow.invitation_paused) {
    return {
      status: 'skipped_paused',
      courseRunUuid,
      courseRunId: classRow.course_run_id,
      courseTitle: classRow.course_title,
      message: 'Invitations paused for this course run',
    };
  }

  // No learners, no trainer invitation (user rule, 2026-12-09): the same learner
  // test that decides Confirmed (lib/class/confirmedClassRule.ts). Withdrawn,
  // removed and cancelled enrolments do not count. The trainer half of Confirmed is read
  // here too: a trainer on the TMS or TPGateway, as the database counts it.
  const learnerRes = await pool.query(
    `SELECT ${runHasLearnersSql('cr')} AS has_learners,
            ${await resolveClassHasTrainerSql(pool, 'cr')} AS has_trainer
       FROM course_run cr WHERE cr.id = $1`,
    [courseRunUuid]
  );
  if (learnerRes.rows[0]?.has_learners !== true) {
    return {
      status: 'skipped_no_learners',
      courseRunUuid,
      courseRunId: classRow.course_run_id,
      courseTitle: classRow.course_title,
      message: 'No learners enrolled — trainer invitation not sent',
    };
  }

  const baseResult: Partial<TrainerInvitationSendResult> = {
    courseRunUuid,
    courseRunId: classRow.course_run_id,
    courseTitle: classRow.course_title,
  };

  // 2. Who is on the class, and whose invitation is out
  const [localResult, pendingResult] = await Promise.all([
    pool.query(`SELECT trainer_name FROM course_run_trainer WHERE course_run_id = $1`, [courseRunUuid]),
    pool.query(`SELECT trainer_name FROM trainer_invitation WHERE course_run_id = $1 AND status = 'pending'`, [courseRunUuid]),
  ]);
  const localSet = new Set<string>(localResult.rows.map((r: any) => normalizeTrainerName(r.trainer_name)));
  const pendingSet = new Set<string>(pendingResult.rows.map((r: any) => normalizeTrainerName(r.trainer_name)));

  // If the class already has ANY trainer (TMS or TPGateway, the database's Confirmed
  // definition), stop immediately: the class is covered, so nobody else is invited.
  if (localSet.size > 0 || learnerRes.rows[0]?.has_trainer === true) {
    return {
      ...baseResult,
      status: 'skipped_already_assigned',
      courseRunUuid,
      message: localSet.size > 0
        ? 'A trainer is already locally assigned to this course run'
        : 'The class already has a trainer (TMS or TPGateway)',
    };
  }

  // 3. The approved trainers in ranked order (lib/trainers/approvedTrainerRankRule.ts), with the
  // course's or the tenant's default last trainer at the end.
  await ensureCourseLastTrainerSchema();
  const override = overrideTrainerName?.trim() || '';
  if (!override && pendingSet.size > 0) {
    return {
      ...baseResult,
      status: 'skipped_already_pending',
      courseRunUuid,
      message: `An invitation is still out for this class (${pendingResult.rows.map((r: any) => r.trainer_name).join(', ')})`,
    };
  }
  const ranked = await rankedTrainersToInvite(classRow.course_id, classRow.trainers_list);
  const approvedTrainers = ranked.map((t) => t.name);
  if (approvedTrainers.length === 0) {
    return {
      ...baseResult,
      status: 'skipped_no_approved_trainers',
      courseRunUuid,
      message: 'No approved trainers configured on the course',
    };
  }

  // 3a. Resolve emails for ALL approved trainers in one query so the
  // eligibility loop can skip entries with no app_user / email on file
  // instead of terminating on the first dead name. This is what makes
  // auto-escalation walk past stale approved-list entries (names that
  // were removed from the user table, trainers without a profile, etc.)
  // and actually reach the next real trainer.
  interface ResolvedTrainer {
    id: string;
    full_name: string;
    email: string;
  }
  const emailByNormalizedName = new Map<string, ResolvedTrainer>();
  if (approvedTrainers.length > 0) {
    const approvedRes = await pool.query(
      `SELECT DISTINCT ON (LOWER(au.full_name))
              au.id, au.full_name,
              COALESCE(NULLIF(au.email, ''), NULLIF(au.secondary_email, '')) AS email
       FROM app_user au
       JOIN user_role_map urm ON urm.user_id = au.id
       WHERE urm.role = 'Trainer'
         AND LOWER(au.full_name) = ANY ($1::text[])
       ORDER BY LOWER(au.full_name), au.created_at ASC`,
      [approvedTrainers.map(n => n.toLowerCase())]
    );
    for (const row of approvedRes.rows) {
      if (row.email) {
        emailByNormalizedName.set(normalizeTrainerName(row.full_name), {
          id: row.id,
          full_name: row.full_name,
          email: row.email,
        });
      }
    }
  }

  interface InvitationTarget { name: string; trainer: ResolvedTrainer }
  let stage: InvitationStage | 'manual' = 'manual';
  let targets: InvitationTarget[] = [];
  if (override) {
    const overrideNormalized = normalizeTrainerName(override);
    // Respect the "already pending" guard only when the caller did NOT opt
    // into resend semantics. Admin UI sets allowResend so the manual
    // "SEND INVITE" / "RESEND" button always goes through.
    if (!allowResend && pendingSet.has(overrideNormalized)) {
      return {
        ...baseResult,
        status: 'skipped_already_pending',
        courseRunUuid,
        trainerName: override,
        message: `Invitation already pending for ${override}`,
      };
    }
    // A reserved trainer is invited by hand only, and only when staff mean it (user rule, 2026-12-29).
    if (!confirmBackup && ranked.some((t) => t.isReserved && normalizeTrainerName(t.name) === overrideNormalized)) {
      return {
        ...baseResult, status: 'needs_backup_confirmation', courseRunUuid, trainerName: override,
        message: `${override} is a reserved trainer of this course. Reserved trainers are not invited automatically.`,
      };
    }
    const trainer = emailByNormalizedName.get(overrideNormalized);
    if (!trainer) {
      return { ...baseResult, status: 'skipped_no_email', courseRunUuid, trainerName: override, message: `No email on file for ${override}` };
    }
    // A manually chosen trainer who already teaches at the same time is not invited either.
    const clashes = await findTrainerClashes(courseRunUuid, { id: trainer.id, email: trainer.email });
    if (clashes.length > 0) {
      return { ...baseResult, status: 'skipped_trainer_clash', courseRunUuid, trainerName: override, message: trainerClashMessage(override, clashes) };
    }
    targets = [{ name: override, trainer }];
  } else {
    // Any earlier invitation counts, expired and accepted included; only an admin reset, or an
    // invitation closed because another trainer accepted first, lets the trainer be invited again.
    // The list is ranked live, so a new star or approved trainer joins the stage still to come.
    const invitedResult = await pool.query(
      `SELECT trainer_name, ti.status, ${lastTrainerInvitationSql('ti')} AS last_trainer
         FROM trainer_invitation ti WHERE ti.course_run_id = $1 AND ti.status NOT IN ('reset', 'closed')`,
      [courseRunUuid]
    );
    const groups = remainingStages(
      ranked,
      invitedResult.rows.map((r: any) => r.trainer_name),
      invitedResult.rows.some((r: any) => r.last_trainer === true),
      invitedResult.rows.filter((r: any) => r.status === 'declined').map((r: any) => r.trainer_name)
    );
    for (const group of groups) {
      const free: InvitationTarget[] = [];
      for (const name of group.names) {
        // Approved-list entries with no Trainer account are passed over, never waited for.
        const trainer = emailByNormalizedName.get(normalizeTrainerName(name));
        if (!trainer) {
          console.log(`ℹ️ [trainerInvitationSender] skipping "${name}" — no app_user/email on file`);
          continue;
        }
        // A trainer teaches one class at a time (user rule, 2026-12-14).
        if ((await findTrainerClashes(courseRunUuid, { id: trainer.id, email: trainer.email })).length > 0) {
          console.log(`ℹ️ [trainerInvitationSender] skipping "${name}" — already teaches a class at the same time`);
          continue;
        }
        if (!free.some((t) => t.trainer.id === trainer.id)) free.push({ name, trainer });
      }
      if (free.length > 0) {
        stage = group.stage;
        targets = free;
        break;
      }
    }
  }

  if (targets.length === 0) {
    return {
      ...baseResult,
      status: 'skipped_all_invited',
      courseRunUuid,
      message: 'All approved trainers already invited, declined, assigned, or missing from user table',
    };
  }
  const names = targets.map((t) => t.name).join(', ');
  const targetFacts = { trainerName: names, trainerEmail: targets.map((t) => t.trainer.email).join(', '), stage };

  // 5. Load training provider config if not provided
  const tp = opts.tp || (await loadTrainingProviderEmailConfig());
  if (!tp) {
    return { ...baseResult, ...targetFacts, status: 'error', courseRunUuid, message: 'Training provider Gmail OAuth is not configured' };
  }

  // 6. Build each trainer's message
  const access = await invitationAccess({ runUuid: courseRunUuid, courseCode: classRow.course_code });
  if (access.platform === 'review' && !normalOperationsEnabled()) throw new Error(access.reason);
  // An invitation is not teaching access: wait for confirmed assignment even if another trainer has access.
  const invitationTemplate = access.platform !== 'tms'
    ? `${DEFAULT_TRAINER_INVITATION_BODY}\n\n${access.platform === 'mms' ? accessInstruction({ ...access, state: 'pending' }) : 'Class-access instructions will follow after your assignment and platform access are confirmed.'}`
    : tp.trainer_invitation_email_body || DEFAULT_TRAINER_INVITATION_BODY;
  const siteUrl = process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  // The course's default last trainer: by stage, or a manual invitation to them.
  const lastTrainer = stage === 'last' || (stage === 'manual' && await isCourseLastTrainer(classRow.course_id, targets[0].trainer.full_name || targets[0].name));
  // Several trainers hold an invitation for this class: the first to accept takes it.
  const shared = targets.length > 1 || (stage === 'manual' && [...pendingSet].some((n) => n !== normalizeTrainerName(targets[0].name)));
  const messages = targets.map(({ name, trainer }) => {
    const token = createInvitationToken();
    const acceptUrl = `${siteUrl}/api/public/trainer-invitation/respond?token=${token}&action=accept`;
    const declineUrl = `${siteUrl}/api/public/trainer-invitation/respond?token=${token}&action=decline`;
    const replacements = buildInvitationReplacements({
      classRow,
      shared,
      lastTrainer,
      trainerName: trainer.full_name || name,
      companyShortName: tp.company_shortname || tp.company_name || 'Training Provider',
      companyPhone: tp.contact_tel || tp.company_tel || '',
      companyEmail: tp.support_email || tp.company_email || '',
      acceptUrl,
      declineUrl,
    });
    return {
      name, trainer, token, replacements,
      subject: renderInvitationTemplate(tp.trainer_invitation_email_subject || DEFAULT_TRAINER_INVITATION_SUBJECT, replacements),
      textBody: renderInvitationTemplate(invitationTemplate, replacements),
      htmlBody: renderInvitationHtmlEmail(invitationTemplate, replacements, acceptUrl, declineUrl),
    };
  });

  // 7. Save the invitations under a lock on the class, then send
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
  const idOf = new Map<string, string>();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM course_run WHERE id = $1 FOR UPDATE`, [courseRunUuid]);
    const now = (await client.query(
      `SELECT ${hasTrainerSql} AS has_trainer, ${pendingInvitationSql('cr')} AS pending FROM course_run cr WHERE cr.id = $1`,
      [courseRunUuid]
    )).rows[0];
    if (now?.has_trainer === true || (!override && now?.pending === true)) {
      await client.query('ROLLBACK');
      return {
        ...baseResult,
        status: now.has_trainer === true ? 'skipped_already_assigned' : 'skipped_already_pending',
        courseRunUuid,
        message: now.has_trainer === true ? 'The class got a trainer meanwhile' : 'An invitation went out for this class meanwhile',
      };
    }
    for (const m of messages) {
      const ins = await client.query(
        `INSERT INTO trainer_invitation (course_run_id, trainer_name, trainer_email, token, status, email_subject, email_body, last_trainer, invite_stage)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8) RETURNING id`,
        [courseRunUuid, m.name, m.trainer.email, m.token, m.subject, m.textBody, lastTrainer, stage]
      );
      idOf.set(m.token, ins.rows[0].id);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Send (with optional CC list from training_provider config)
  const ccList = parseCcList(tp.trainer_invitation_email_cc);
  const sentNames: string[] = [];
  const sentEmails: string[] = [];
  const failures: string[] = [];
  for (const m of messages) {
    try {
      await sendGmail(tp, m.trainer.email, m.subject, m.htmlBody, ccList);
    } catch (err) {
      failures.push(`${m.name}: ${err instanceof Error ? err.message : 'Gmail send failed'}`);
      // Never sent, so never invited: the trainer is picked again on the next pass.
      await pool.query(`DELETE FROM trainer_invitation WHERE id = $1 AND status = 'pending'`, [idOf.get(m.token)])
        .catch((e) => console.error('⚠️ [trainerInvitationSender] could not remove an unsent invitation:', e));
      continue;
    }
    // On resend, invalidate any earlier pending invitation of the same trainer for this class, so a
    // stale email can't resurrect an outdated flow.
    if (allowResend && pendingSet.has(normalizeTrainerName(m.name))) {
      await pool.query(
        `UPDATE trainer_invitation
         SET status = 'resent', updated_at = NOW()
         WHERE course_run_id = $1
           AND LOWER(trainer_name) = LOWER($2)
           AND status = 'pending' AND id <> $3`,
        [courseRunUuid, m.name, idOf.get(m.token)]
      );
    }
    sentNames.push(m.name);
    sentEmails.push(m.trainer.email);
    console.log(`📨 Trainer invitation ${allowResend ? '(resend) ' : ''}[${stage}] sent to ${m.name} (${m.trainer.email}) for course run ${classRow.course_run_id}`);

    // Queue the WhatsApp nudge ("check your email to Accept/Decline") for the
    // OpenClaw agent to deliver from the WhatsApp Business number. Fire-and-forget.
    queueTrainerWhatsAppNotification({
      courseRunUuid,
      trainerName: m.trainer.full_name || m.name,
      trainerEmail: m.trainer.email,
      kind: 'invitation',
      expiresOn: m.replacements.INVITATION_EXPIRES,
      shared,
    }).catch(() => { /* logged inside; never blocks the invitation */ });
  }

  if (sentNames.length === 0) {
    return { ...baseResult, ...targetFacts, status: 'error', courseRunUuid, message: failures.join('; ') || 'Gmail send failed' };
  }
  if (failures.length > 0) console.error(`⚠️ [trainerInvitationSender] run ${classRow.course_run_id}: not sent to ${failures.join('; ')}`);

  // Re-arm the exhausted-list alert: a fresh invitation means the run is no
  // longer exhausted, so a future exhaustion is allowed to alert again.
  try {
    await ensureExhaustedAlertColumn((sql) => pool.query(sql));
    await pool.query(`UPDATE course_run SET exhausted_alert_sent_at = NULL WHERE id = $1`, [courseRunUuid]);
  } catch (e) {
    console.error('⚠️ [trainerInvitationSender] failed to re-arm exhausted alert:', e);
  }

  // A reset (Unconfirmed) class re-enters the invite pipeline: flip it back to
  // Pending once an invitation actually goes out. Central here so every caller
  // (admin manual send, auto-sweep, on-decline escalation) gets it.
  await pool.query(
    `UPDATE course_run SET class_status = 'Pending', updated_at = NOW()
      WHERE id = $1 AND class_status = 'Unconfirmed'`,
    [courseRunUuid]
  );

  return {
    ...baseResult,
    status: 'sent',
    courseRunUuid,
    trainerName: sentNames.join(', '),
    trainerEmail: sentEmails.join(', '),
    stage,
    invited: sentNames,
    message: `Invitation sent to ${sentNames.join(', ')}${stage === 'manual' ? '' : ` (${INVITATION_STAGE_LABEL[stage]})`}${failures.length ? `; not sent to ${failures.join('; ')}` : ''}`,
  };
}

export type ExhaustedAlertResult =
  | 'sent'
  | 'skipped_not_exhausted'
  | 'skipped_already_alerted'
  | 'skipped_no_recipients'
  | 'skipped_no_oauth'
  | 'skipped_run_not_found'
  | 'error';

/**
 * Escalation E1: alert the Training team (Cc Operations) when nobody is left to
 * invite for a class with no trainer: every approved trainer was invited and none
 * took it (declined, blocked, or no answer in time), none of them could be
 * invited (no Trainer account, or a class at the same time), or the course has no
 * approved trainer at all. The class needs a person.
 *
 * Safe / idempotent by design:
 *   - Sends only when no trainer is assigned and no invitation is pending for the
 *     class (an accepted one whose trainer has left the class does not hold it back).
 *   - Sends **once per round** (course_run.exhausted_alert_sent_at), and re-arms
 *     when a fresh invitation later goes out (see sender above) or an admin resets
 *     the class's invitations.
 *   - No-ops when no recipients are configured (Training team / trainer_exhausted_alert_recipients).
 *
 * Call it whenever the sender returns a NOBODY_LEFT_TO_INVITE status (the event
 * trigger, the decline and clash cascade through it, the Monday sweep); this
 * function decides whether to act.
 */
export async function sendExhaustedListAlert(
  courseRunUuid: string,
  tpIn?: TrainingProviderEmailConfig | null
): Promise<{ status: ExhaustedAlertResult; message?: string; recipients?: string[] }> {
  try {
    await ensureExhaustedAlertColumn((sql) => pool.query(sql));

    const tp = tpIn || (await loadTrainingProviderEmailConfig());
    if (!tp) return { status: 'skipped_no_oauth', message: 'Gmail OAuth not configured' };

    // To the Training team (plus any saved exhausted-alert recipients), Cc the Operations team
    // (user rule, 2026-12-17; lib/staffTeams/staffTeamRule.ts).
    const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));
    const lists = trainerExhaustedRecipients(parseCcList(tp.trainer_exhausted_alert_recipients), teams);
    const recipients = lists.to;
    if (recipients.length === 0) {
      return { status: 'skipped_no_recipients', message: 'No Training team member (Company Setting → Teams) and no exhausted-alert recipients configured' };
    }

    // Load run + course + assignment + invitation tallies in one go. has_trainer = a trainer on
    // the TMS or TPGateway (the database's Confirmed definition): such a class needs no alert.
    const r = await pool.query(
      `SELECT cr.id, cr.course_run_id, cr.start_date, cr.end_date,
              cr.exhausted_alert_sent_at,
              c.title AS course_title, c.course_code, c.trainers_list, c.id::text AS course_id,
              ${await resolveClassHasTrainerSql(pool, 'cr')} AS has_trainer,
              (SELECT COUNT(*) FROM trainer_invitation ti WHERE ti.course_run_id = cr.id) AS inv_total,
              (SELECT COUNT(*) FROM trainer_invitation ti WHERE ti.course_run_id = cr.id AND ti.status = 'pending') AS inv_open,
              (SELECT COUNT(*) FROM trainer_invitation ti WHERE ti.course_run_id = cr.id AND ti.status IN ('declined','blocked','expired')) AS inv_declined
         FROM course_run cr JOIN course c ON c.id = cr.course_id
        WHERE cr.id = $1 LIMIT 1`,
      [courseRunUuid]
    );
    const run = r.rows[0];
    if (!run) return { status: 'skipped_run_not_found' };

    // Dedupe: already alerted for this exhaustion episode.
    if (run.exhausted_alert_sent_at) {
      return { status: 'skipped_already_alerted' };
    }

    // Nobody left: no trainer assigned and no invitation still pending (user rule,
    // 2026-12-17: "no trainer is assigned after all the trainers invited"). The caller only asks when
    // the sender found nobody to invite, so this also covers a class none of whose approved trainers
    // could be invited (no Trainer account, a class at the same time) and a course with no approved
    // trainer: those classes used to wait without anyone being told.
    const exhausted =
      run.has_trainer !== true &&
      Number(run.inv_open) === 0;
    if (!exhausted) return { status: 'skipped_not_exhausted' };

    // What happened to each approved trainer, in the order they are invited.
    const ranked = await rankedTrainersToInvite(run.course_id, run.trainers_list);
    const approved = ranked.map((t) => t.name);
    const reservedKeys = new Set(ranked.filter((t) => t.isReserved).map((t) => normalizeTrainerName(t.name)));
    const invRes = await pool.query(
      `SELECT DISTINCT ON (LOWER(BTRIM(trainer_name))) trainer_name, status
         FROM trainer_invitation WHERE course_run_id = $1 AND status <> 'reset'
        ORDER BY LOWER(BTRIM(trainer_name)), COALESCE(responded_at, updated_at, created_at) DESC NULLS LAST`,
      [courseRunUuid]
    ).catch(() => ({ rows: [] as any[] }));
    const invitationOf = new Map<string, string>(invRes.rows.map((r: any) => [normalizeTrainerName(r.trainer_name), String(r.status)]));
    const accRes = approved.length
      ? await pool.query(
          `SELECT DISTINCT ON (LOWER(au.full_name)) au.id, au.full_name,
                  COALESCE(NULLIF(au.email, ''), NULLIF(au.secondary_email, '')) AS email
             FROM app_user au JOIN user_role_map urm ON urm.user_id = au.id
            WHERE urm.role = 'Trainer' AND LOWER(au.full_name) = ANY ($1::text[])
            ORDER BY LOWER(au.full_name), au.created_at ASC`,
          [approved.map((n) => n.toLowerCase())]
        ).catch(() => ({ rows: [] as any[] }))
      : { rows: [] as any[] };
    const accountOf = new Map<string, { id: string; email: string }>(
      accRes.rows.filter((r: any) => r.email).map((r: any) => [normalizeTrainerName(r.full_name), { id: r.id, email: r.email }])
    );
    const outcomes: Array<{ name: string; invited: boolean; isReserved: boolean; text: string }> = [];
    for (const name of approved) {
      const key = normalizeTrainerName(name);
      if (!key) continue;
      const invitationStatus = invitationOf.get(key) || null;
      const account = accountOf.get(key);
      const isReserved = reservedKeys.has(key);
      const clashes = !invitationStatus && !isReserved && account
        ? (await findTrainerClashes(courseRunUuid, { id: account.id, email: account.email }).catch(() => [])).length > 0
        : false;
      outcomes.push({ name, invited: !!invitationStatus, isReserved: isReserved && !invitationStatus, text: approvedTrainerOutcome({ invitationStatus, hasAccount: !!account, clashes, isReserved }) });
    }
    const invitedCount = outcomes.filter((o) => o.invited).length;
    const reservedCount = outcomes.filter((o) => o.isReserved).length;
    const toInvite = outcomes.length - reservedCount;

    const fmt = (v: any) => formatDateLabel(v);
    const subject = approved.length === 0
      ? `⚠ Trainer needed — no approved trainer to invite: ${run.course_title} (${run.course_run_id})`
      : invitedCount === 0
      ? `⚠ Trainer needed — no approved trainer could be invited: ${run.course_title} (${run.course_run_id})`
      : `⚠ Trainer needed — invite list exhausted: ${run.course_title} (${run.course_run_id})`;
    const why = approved.length === 0
      ? 'this course has no approved trainers, so the automatic invitations had no one to invite'
      : invitedCount === 0
      ? 'none of the course\'s approved trainers could be invited (no Trainer account with an email on the TMS, or a class at the same time)'
      : invitedCount === toInvite
      ? 'every trainer to invite for this course run was invited and none took the class (declined, or no answer in time)'
      : `${invitedCount} of the ${toInvite} trainers to invite were invited and none took the class; the others could not be invited`;
    const declinedList = outcomes.map((o) => `&bull; ${o.name}: ${o.text}`).join('<br/>');
    const htmlBody = `
<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.6;">
  <p><strong>Action needed:</strong> ${why}, so no trainer is assigned. The automatic invitations have no one left to invite: please source a trainer for this course.</p>
  <table style="border-collapse:collapse;margin:12px 0;">
    <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Course</td><td style="padding:2px 0;"><strong>${run.course_title}</strong></td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Course code</td><td style="padding:2px 0;">${run.course_code || 'N/A'}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Course run ID</td><td style="padding:2px 0;">${run.course_run_id || 'N/A'}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Dates</td><td style="padding:2px 0;">${fmt(run.start_date)} &rarr; ${fmt(run.end_date)}</td></tr>
  </table>
  <p style="color:#6b7280;margin:8px 0 2px;">Approved trainers, in invitation order:</p>
  <p style="margin:0 0 12px;">${declinedList || '<em>none configured</em>'}</p>
  <p><strong>Next step:</strong> ${reservedCount ? 'invite one of the reserved trainers above from Upcoming Classes, or ' : ''}source a trainer, add them to the course's approved trainers and send them an invitation from Upcoming Classes, or assign a trainer manually, or reschedule/cancel the run.</p>
  <div style="border-top:1px solid #e5e7eb;padding-top:12px;margin-top:20px;">
    <p style="margin:0;font-size:12px;color:#94a3b8;font-style:italic;">Automated alert from the TMS trainer-assignment workflow.</p>
  </div>
</div>`;

    try {
      // To: the Training team; Cc: the Operations team.
      await sendGmail(tp, recipients.join(', '), subject, htmlBody, lists.cc);
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : 'Gmail send failed', recipients };
    }

    await pool.query(`UPDATE course_run SET exhausted_alert_sent_at = NOW() WHERE id = $1`, [courseRunUuid]);
    console.log(`🚨 [exhausted-alert] sent for course_run=${courseRunUuid} (${run.course_run_id}) to ${recipients.join(', ')}`);
    return { status: 'sent', recipients: [...recipients, ...lists.cc] };
  } catch (err) {
    console.error('❌ [exhausted-alert] failed:', err);
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}
