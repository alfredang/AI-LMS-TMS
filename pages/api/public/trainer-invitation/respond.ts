import type { NextApiRequest, NextApiResponse } from 'next';
import { findTrainerClashes, trainerClashLine } from '../../../../lib/trainers/trainerClashRule';
import { google } from 'googleapis';
import pool from '@lib/db';
import {
  ensureTrainerInvitationTable,
  ensureTrainerInvitationTemplateColumns,
  renderInvitationTemplate,
  convertPlainTextToHtml,
  formatDateLabel,
  parseCcList,
  DEFAULT_TRAINER_ACCEPT_SUBJECT,
  DEFAULT_TRAINER_ACCEPT_BODY,
  DEFAULT_TRAINER_DECLINE_SUBJECT,
  DEFAULT_TRAINER_DECLINE_BODY,
} from '@/lib/trainerInvitations';
import { inviteTrainerForClassSoon } from '@/lib/trainers/trainerInvitationTrigger';
import { resolveClassHasTrainerSql } from '@/lib/trainers/trainerInvitationTriggerRule';
import { pushTrainerToTpgForRun } from '@/lib/ssg/pushTrainerToTpgForRun';
import { autoShareCourseResourcesWithTrainerByRun } from '@/lib/google-drive/drive-helpers';
import { confirmTrainerOnCalendar } from '@/lib/calendar/confirmTrainerOnCalendar';
import { setUpClassTrainersSoon } from '@/lib/trainers/classTrainerSetup';
import { patchRunAttendee } from '@/lib/calendar/runAttendees';
import { prepareClassAccess } from '@/lib/mmsSync/accessContext';
import { accessInstruction } from '@/lib/mmsSync/accessPolicy';
import { getMmsRuntimeConfig } from '@/lib/mmsSync/runtimeConfig';

const escapeHtml = (v: unknown) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** `extraHtml` is trusted markup built here; `title` and `description` are plain text. */
function renderPage(title: string, description: string, tone: 'green' | 'red' | 'gray', extraHtml = '') {
  const colors = {
    green: { bg: '#dcfce7', text: '#166534' },
    red: { bg: '#fee2e2', text: '#991b1b' },
    gray: { bg: '#e2e8f0', text: '#334155' },
  }[tone];

  return `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${escapeHtml(title)}</title>
    </head>
    <body style="margin:0;font-family:Arial,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
      <div style="max-width:560px;width:100%;background:#1e293b;border-radius:16px;padding:32px;box-shadow:0 20px 50px rgba(15,23,42,0.45);">
        <div style="display:inline-block;padding:8px 12px;border-radius:999px;background:${colors.bg};color:${colors.text};font-weight:700;margin-bottom:16px;">${escapeHtml(title)}</div>
        <p style="margin:0;font-size:16px;line-height:1.6;color:#cbd5e1;">${escapeHtml(description)}</p>
        ${extraHtml}
      </div>
    </body>
  </html>`;
}

/**
 * The page an email link opens (user rule, 2026-12-25: a class goes to several trainers at once and
 * the first accept closes the others). The link only shows the class and one button; the answer is
 * recorded by the button's POST. A mail scanner or link preview opens links by itself, and must not
 * accept or decline for the trainer: in December 2026 four declines came 4 to 5 seconds after the
 * invitation was sent.
 */
function renderConfirmPage(invitation: any, token: string, action: 'accept' | 'decline') {
  const accept = action === 'accept';
  const other = accept ? 'decline' : 'accept';
  const url = (a: string) => `/api/public/trainer-invitation/respond?token=${encodeURIComponent(token)}&action=${a}`;
  const row = (label: string, value: unknown) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#94a3b8;">${label}</td><td style="padding:4px 0;color:#e2e8f0;">${escapeHtml(value)}</td></tr>`;
  const extra = `
        <table style="border-collapse:collapse;margin:16px 0;font-size:15px;">
          ${row('Course', invitation.course_title || '')}
          ${row('Course run ID', invitation.external_course_run_id || '')}
          ${row('Dates', `${formatDateLabel(invitation.start_date)} to ${formatDateLabel(invitation.end_date)}`)}
        </table>
        <form method="post" action="${escapeHtml(url(action))}" onsubmit="var b=this.querySelector('button');b.disabled=true;b.textContent='Please wait...';">
          <button type="submit" style="width:100%;border:0;cursor:pointer;background:${accept ? '#16a34a' : '#dc2626'};color:#ffffff;padding:14px 28px;border-radius:8px;font-weight:700;font-size:16px;">${accept ? 'Yes, I accept this class' : 'Yes, I decline this class'}</button>
        </form>
        <p style="margin:16px 0 0;font-size:14px;"><a href="${escapeHtml(url(other))}" style="color:#93c5fd;">${accept ? 'I want to decline instead' : 'I want to accept instead'}</a></p>`;
  return renderPage(
    accept ? 'Confirm: Accept' : 'Confirm: Decline',
    `Hi ${invitation.trainer_name}, please press the button to ${accept ? 'accept' : 'decline'} this class.`,
    accept ? 'green' : 'red',
    extra
  );
}

/** What an answered, expired or closed invitation says when its link is opened again. */
function answeredMessage(invitation: { status: string; trainer_name: string }): string {
  switch (invitation.status) {
    case 'accepted': return `This invitation has already been accepted. ${invitation.trainer_name} is assigned to this class.`;
    case 'declined': return `This invitation was declined. The class may have been assigned to another trainer.`;
    case 'closed': return `Thank you, ${invitation.trainer_name}. Another trainer has accepted this class, so this link has expired. We appreciate your willingness and will reach out for future opportunities.`;
    case 'blocked': return `Thank you for your response, ${invitation.trainer_name}. Unfortunately, this class has already been assigned. We appreciate your willingness and will reach out for future opportunities.`;
    case 'expired': return `This invitation has expired, ${invitation.trainer_name} — we did not receive a response in time, so the class is no longer held for you. We hope to work with you on a future session.`;
    default: return `This invitation for ${invitation.trainer_name} was already marked as ${invitation.status}.`;
  }
}

type AnswerResult =
  | { outcome: 'recorded'; closed: string[] }
  /** Another trainer holds the class; this invitation is now 'blocked'. */
  | { outcome: 'taken' }
  /** Answered, expired or closed since the page was opened. */
  | { outcome: 'answered'; status: string };

/**
 * Save the answer in one transaction, with the class locked. An accept is refused when ANY other
 * trainer already holds the class:
 *   1. an LMS assignment (junction table: manual admin assign, earlier accept)
 *   2. the legacy scalar (course_run.assigned_trainer_*), UNLESS that trainer declined or let an
 *      invitation for this run expire: a decliner or non-responder must not keep blocking
 *   3. another accepted invitation, while the class still has a trainer (TMS or TPGateway). Once that
 *      trainer was taken off (2027-01-01, run 1386108: moved to another class) it is history and must
 *      not refuse a new trainer.
 * Otherwise the class's scalar trainer becomes the accepting trainer here (so the class is never seen
 * without a trainer once accepted), and the other pending invitations are closed.
 */
async function recordAnswer(invitation: any, action: 'accept' | 'decline', trainerId: string | null): Promise<AnswerResult> {
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'held');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM course_run WHERE id = $1 FOR UPDATE`, [invitation.course_run_id]);
    const status = (await client.query(`SELECT status FROM trainer_invitation WHERE id = $1 FOR UPDATE`, [invitation.id])).rows[0]?.status;
    if (status !== 'pending') {
      await client.query('ROLLBACK');
      return { outcome: 'answered', status: String(status || 'removed') };
    }
    const setStatus = (value: string) => client.query(
      `UPDATE trainer_invitation SET status = $1, responded_at = NOW(), updated_at = NOW() WHERE id = $2`, [value, invitation.id]);

    if (action === 'decline') {
      await setStatus('declined');
      await client.query('COMMIT');
      return { outcome: 'recorded', closed: [] };
    }

    const taken = (await client.query(
      `SELECT (EXISTS (SELECT 1 FROM course_run_trainer crt
                        WHERE crt.course_run_id = $1 AND LOWER(crt.trainer_email) != LOWER($2))
            OR EXISTS (SELECT 1 FROM course_run cr
                        WHERE cr.id = $1
                          AND NULLIF(BTRIM(cr.assigned_trainer_email), '') IS NOT NULL
                          AND LOWER(BTRIM(cr.assigned_trainer_email)) != LOWER(BTRIM($2))
                          AND NOT EXISTS (SELECT 1 FROM trainer_invitation ti
                                           WHERE ti.course_run_id = cr.id AND ti.status IN ('declined', 'expired')
                                             AND LOWER(BTRIM(ti.trainer_email)) = LOWER(BTRIM(cr.assigned_trainer_email))))
            OR EXISTS (SELECT 1 FROM trainer_invitation ti
                        WHERE ti.course_run_id = $1 AND ti.status = 'accepted' AND ti.id != $3
                          AND EXISTS (SELECT 1 FROM course_run held WHERE held.id = ti.course_run_id AND ${hasTrainerSql}))) AS taken`,
      [invitation.course_run_id, invitation.trainer_email, invitation.id]
    )).rows[0]?.taken === true;
    if (taken) {
      await setStatus('blocked');
      await client.query('COMMIT');
      return { outcome: 'taken' };
    }

    await setStatus('accepted');
    // assigned_trainer_id may only name an account with a trainer profile (foreign key).
    await client.query(
      `UPDATE course_run
          SET assigned_trainer_id = (SELECT tp.user_id FROM trainer_profile tp WHERE tp.user_id = $2::uuid LIMIT 1),
              assigned_trainer_name = $3, assigned_trainer_email = $4, updated_at = NOW()
        WHERE id = $1`,
      [invitation.course_run_id, trainerId, invitation.trainer_name, invitation.trainer_email]
    );
    const closed = await client.query(
      `UPDATE trainer_invitation SET status = 'closed', updated_at = NOW()
        WHERE course_run_id = $1 AND status = 'pending' AND id != $2 RETURNING trainer_name`,
      [invitation.course_run_id, invitation.id]
    );
    await client.query('COMMIT');
    return { outcome: 'recorded', closed: closed.rows.map((r: any) => r.trainer_name) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

async function sendFollowUpEmail(
  trainerEmail: string,
  subject: string,
  htmlBody: string,
  tp: any,
  ccList?: string[]
) {
  try {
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
      `To: ${trainerEmail}`,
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

    console.log(`📧 Follow-up email sent to ${trainerEmail}: ${subject}`);
  } catch (e) {
    console.error(`❌ Failed to send follow-up email to ${trainerEmail}:`, e);
  }
}

/**
 * A decline, or an accept refused because the trainer teaches a class at the same time: go on to the
 * next stage through the event trigger (lib/trainers/trainerInvitationTrigger.ts), so it passes the
 * same checks as every other invitation: Auto Send Trainer Invitations switched on, an SSG course run
 * ID, a learner, not cancelled or ended, no trainer, not paused, and no other trainer of the stage
 * still to answer. When nobody is left to invite, the trigger sends the E1 alert (once per round).
 * In the background: a stage may be many emails, and the trainer's page does not wait for them.
 */
function inviteNextStage(courseRunUuid: string, why: string) {
  console.log(`🔁 [trainer-invitation/respond] ${why}: course_run=${courseRunUuid}, next stage if nobody else is to answer`);
  inviteTrainerForClassSoon(courseRunUuid, why);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { token, action } = req.query;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (typeof token !== 'string' || !token || (action !== 'accept' && action !== 'decline')) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(400).send(renderPage('Invalid Invitation', 'This invitation link is invalid or incomplete.', 'red'));
  }

  try {
    await ensureTrainerInvitationTable((sql, params) => pool.query(sql, params));
    await ensureTrainerInvitationTemplateColumns((sql) => pool.query(sql));

    // Look up invitation with course details
    const invitationResult = await pool.query(
      `SELECT ti.*, cr.course_run_id AS external_course_run_id,
              c.title AS course_title, c.course_code,
              cr.start_date, cr.end_date,
              cr.class_type, cr.mode_of_learning::text AS mode_of_learning,
              cr.virtual_meeting_link,
              cr.assigned_trainer_email AS prev_legacy_trainer_email,
              COALESCE(cr.invitation_replies_blocked, false) AS replies_blocked
       FROM trainer_invitation ti
       JOIN course_run cr ON cr.id = ti.course_run_id
       JOIN course c ON c.id = cr.course_id
       WHERE ti.token = $1
       LIMIT 1`,
      [token]
    );
    const invitation = invitationResult.rows[0];

    if (!invitation) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(renderPage('Invitation Not Found', 'This trainer invitation could not be found or may have expired.', 'red'));
    }

    if (invitation.status !== 'pending') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(renderPage(
        ['closed', 'expired'].includes(invitation.status) ? 'Link Expired' : 'Already Responded',
        answeredMessage(invitation), 'gray'
      ));
    }

    // Opening the link answers nothing: the trainer confirms with the button (POST).
    if (req.method !== 'POST') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(renderConfirmPage(invitation, token, action));
    }

    // If replies are blocked for this course run:
    // - Decline: always allow (mark declined, show decline message, no cascade)
    // - Accept + is local trainer: show "already accepted" (green)
    // - Accept + not local trainer: block
    if (invitation.replies_blocked) {
      if (action === 'decline') {
        await pool.query(
          `UPDATE trainer_invitation SET status = 'declined', responded_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [invitation.id]
        );
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(renderPage(
          'Invitation Declined',
          `Thank you, ${invitation.trainer_name}, for your response. The invitation for course run ${invitation.external_course_run_id} has been declined. We will reach out to the next available trainer.`,
          'red'
        ));
      }

      // Accept path — check if this trainer is already assigned locally
      const isLocalTrainer = await pool.query(
        `SELECT 1 FROM course_run_trainer
         WHERE course_run_id = $1 AND LOWER(trainer_email) = LOWER($2)
         LIMIT 1`,
        [invitation.course_run_id, invitation.trainer_email]
      );
      const isScalarTrainer = isLocalTrainer.rows.length === 0
        ? await pool.query(
            `SELECT 1 FROM course_run
             WHERE id = $1 AND LOWER(assigned_trainer_email) = LOWER($2)
             LIMIT 1`,
            [invitation.course_run_id, invitation.trainer_email]
          )
        : isLocalTrainer;

      if (isScalarTrainer.rows.length > 0) {
        // This trainer is the local trainer — show "already accepted"
        await pool.query(
          `UPDATE trainer_invitation SET status = 'accepted', responded_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [invitation.id]
        );
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(renderPage(
          'Invitation Accepted',
          `This invitation has already been accepted. ${invitation.trainer_name} is assigned to this class.`,
          'green'
        ));
      }

      // Not the local trainer trying to accept — block
      await pool.query(
        `UPDATE trainer_invitation SET status = 'blocked', responded_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [invitation.id]
      );
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(renderPage(
        'Already Assigned',
        `Thank you for your response, ${invitation.trainer_name}. Unfortunately, this class has already been assigned. We appreciate your willingness and will reach out for future opportunities.`,
        'gray'
      ));
    }

    if (action === 'accept') {
      // A trainer teaches one class at a time (user rule, 2026-12-14): an accept for a
      // class that clashes with one this trainer already teaches is refused, and the
      // invitation is declined so the cycle moves on to the next trainer.
      const clashes = await findTrainerClashes(invitation.course_run_id, { id: invitation.trainer_id || null, email: invitation.trainer_email || null });
      if (clashes.length > 0) {
        await pool.query(
          `UPDATE trainer_invitation SET status = 'declined', responded_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [invitation.id]
        );
        // The next stage follows, as on a decline (no decline email: this page says why).
        inviteNextStage(invitation.course_run_id, `accept refused, class at the same time ("${invitation.trainer_name}")`);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(renderPage(
          'Class at the Same Time',
          `Thank you, ${invitation.trainer_name}. You already teach a class at the same time (${clashes.slice(0, 2).map(trainerClashLine).join('; ')}), so this class cannot be assigned to you. We will offer it to another trainer.`,
          'gray'
        ));
      }
    }

    // Prefer an account with a trainer_profile, but fall back to any user account matching the
    // email — trainer_id must be set whenever possible because the Trainer Calendar scopes classes
    // by trainer_id.
    const trainerId: string | null = action !== 'accept' ? null : (await pool.query(
      `SELECT au.id FROM app_user au
       LEFT JOIN trainer_profile tp ON tp.user_id = au.id
       WHERE LOWER(au.email) = LOWER($1) OR LOWER(au.secondary_email) = LOWER($1)
       ORDER BY (tp.user_id IS NULL), au.created_at ASC
       LIMIT 1`,
      [invitation.trainer_email]
    )).rows[0]?.id || null;

    // Record the answer under a lock on the class, so of several trainers who accept at the same
    // moment exactly one gets it: the class is theirs, and every other invitation still out for it is
    // closed in the same step (user rule, 2026-12-25: "any star trainer accept, then the links become
    // expired for all the rest of trainers").
    const answer = await recordAnswer(invitation, action, trainerId);
    if (answer.outcome !== 'recorded') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(answer.outcome === 'taken'
        ? renderPage('Already Assigned', answeredMessage({ status: 'blocked', trainer_name: invitation.trainer_name }), 'gray')
        : renderPage(['closed', 'expired'].includes(answer.status) ? 'Link Expired' : 'Already Responded',
            answeredMessage({ status: answer.status, trainer_name: invitation.trainer_name }), 'gray'));
    }
    if (answer.closed.length > 0) {
      console.log(`🔒 [trainer-invitation/respond] accepted by "${invitation.trainer_name}": closed the invitation of ${answer.closed.join(', ')}`);
    }

    // If declined, remove any existing trainer assignment for this trainer
    // so they no longer show as "assigned" in the admin UI.
    if (action === 'decline') {
      try {
        // 1. Remove from course_run_trainer junction table
        const delResult = await pool.query(
          `DELETE FROM course_run_trainer
           WHERE course_run_id = $1 AND LOWER(trainer_email) = LOWER($2)
           RETURNING id`,
          [invitation.course_run_id, invitation.trainer_email]
        );
        if (delResult.rowCount && delResult.rowCount > 0) {
          console.log(
            `🗑️ [trainer-invitation/respond] Removed ${delResult.rowCount} course_run_trainer row(s) for declined trainer "${invitation.trainer_name}"`
          );
        }

        // 2. Clear TPG trainer assignment if it matches the declined trainer
        const tpgClear = await pool.query(
          `UPDATE course_run
           SET tpg_assigned_trainer_name = NULL, tpg_assigned_trainer_email = NULL,
               tpg_sync_status = 'declined', updated_at = NOW()
           WHERE id = $1
             AND (LOWER(tpg_assigned_trainer_email) = LOWER($2)
                  OR LOWER(tpg_assigned_trainer_name) = LOWER($3))
           RETURNING id`,
          [invitation.course_run_id, invitation.trainer_email, invitation.trainer_name]
        );
        if (tpgClear.rowCount && tpgClear.rowCount > 0) {
          console.log(
            `🗑️ [trainer-invitation/respond] Cleared tpg_assigned_trainer for declined trainer "${invitation.trainer_name}"`
          );
        }

        // 3. Clear legacy assigned_trainer fields if they match
        const legacyClear = await pool.query(
          `UPDATE course_run
           SET assigned_trainer_name = NULL, assigned_trainer_email = NULL,
               assigned_trainer_id = NULL, updated_at = NOW()
           WHERE id = $1
             AND (LOWER(assigned_trainer_email) = LOWER($2)
                  OR LOWER(assigned_trainer_name) = LOWER($3))
           RETURNING id`,
          [invitation.course_run_id, invitation.trainer_email, invitation.trainer_name]
        );
        if (legacyClear.rowCount && legacyClear.rowCount > 0) {
          console.log(
            `🗑️ [trainer-invitation/respond] Cleared legacy assigned_trainer for declined trainer "${invitation.trainer_name}"`
          );
        }
      } catch (cleanupErr) {
        // Non-fatal — log but don't break the decline flow
        console.error(
          `❌ [trainer-invitation/respond] Failed to clean up trainer assignment on decline:`,
          cleanupErr
        );
      }
      // A trainer who had been on the class stops being co-host of its Google Meet (background).
      setUpClassTrainersSoon(invitation.course_run_id);

      // 4. Take the declined trainer off the class's Google Calendar event(s).
      //    They may have been added earlier (nightly LMS→Calendar sync, manual
      //    add, or a previous accept); leaving them there keeps the class in
      //    their calendar after they said no. Silent patch (sendUpdates:'none').
      try {
        const cal = await patchRunAttendee(invitation.course_run_id, invitation.trainer_email, 'remove');
        console.log(
          `📅 [trainer-invitation/respond] calendar remove for declined "${invitation.trainer_name}": ` +
          `status=${cal.status} changed=${cal.changed}/${cal.events}${cal.reason ? ` (${cal.reason})` : ''}`
        );
      } catch (calErr) {
        console.error(`❌ [trainer-invitation/respond] Calendar remove on decline failed:`, calErr);
      }
    }

    // Meet link surfaced in the accept confirmation email. Seeded from the run
    // (may already exist); the calendar confirm step below can generate a fresh
    // one for Virtual classes.
    let acceptMeetLink: string | null = (invitation.virtual_meeting_link || '').trim() || null;

    // If accepted, assign trainer to course run. Isolated in its own
    // try/catch so a failure here does NOT break the trainer-facing
    // "Invitation Accepted" page — the invitation status has already been
    // updated above, and the admin can resync via the Upcoming Classes
    // Refresh button. Every branch logs loudly so prod failures are visible.
    if (action === 'accept') {
      try {
        console.log(
          `🎯 [trainer-invitation/respond] Accept: course_run=${invitation.course_run_id} ` +
          `trainer_name="${invitation.trainer_name}" trainer_email="${invitation.trainer_email}" ` +
          `trainer_id=${trainerId ?? 'NULL (no trainer_profile)'}`
        );

        await pool.query(`
          CREATE TABLE IF NOT EXISTS course_run_trainer (
            id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
            course_run_id UUID NOT NULL REFERENCES course_run(id) ON DELETE CASCADE,
            trainer_id UUID, trainer_name TEXT NOT NULL, trainer_email TEXT,
            assigned_at TIMESTAMPTZ DEFAULT NOW()
          )
        `);
        await pool.query(`
          CREATE UNIQUE INDEX IF NOT EXISTS uq_crt_run_trainer
          ON course_run_trainer(course_run_id, COALESCE(trainer_id, '00000000-0000-0000-0000-000000000000'::uuid))
        `);

        // Insert with explicit ::uuid cast on the COALESCE literal so the
        // ON CONFLICT expression matches the unique index signature exactly.
        // Without the cast, Postgres may refuse to match the expression
        // index and throw "no unique or exclusion constraint matching the
        // ON CONFLICT specification".
        const ins = await pool.query(
          `INSERT INTO course_run_trainer (course_run_id, trainer_id, trainer_name, trainer_email)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (course_run_id, COALESCE(trainer_id, '00000000-0000-0000-0000-000000000000'::uuid))
           DO UPDATE SET
             trainer_name = EXCLUDED.trainer_name,
             trainer_email = EXCLUDED.trainer_email
           RETURNING id, (xmax = 0) AS was_inserted`,
          [invitation.course_run_id, trainerId, invitation.trainer_name, invitation.trainer_email]
        );

        const row = ins.rows[0];
        console.log(
          `✅ [trainer-invitation/respond] course_run_trainer ${row?.was_inserted ? 'INSERTED' : 'UPDATED'} ` +
          `id=${row?.id} for course_run=${invitation.course_run_id}`
        );

        // The legacy scalar was written with the answer (recordAnswer): both representations agree.

        // Auto-share courseware + assessment folders with the accepting trainer (non-blocking)
        autoShareCourseResourcesWithTrainerByRun(invitation.course_run_id, invitation.trainer_email).catch(err => {
          console.warn(`⚠️ [trainer-invitation/respond] auto-share failed (non-blocking): ${err?.message}`);
        });

        // #4: confirm the class immediately on accept. Matches the lazy derive
        // in upcoming-classes (trainer + learners → Confirmed) but without
        // waiting for an admin page load. Never overrides a Cancelled run.
        const confRes = await pool.query(
          `UPDATE course_run SET class_status = 'Confirmed', updated_at = NOW()
            WHERE id = $1 AND class_status <> 'Cancelled'
              AND EXISTS (SELECT 1 FROM enrollment e WHERE e.course_run_id = $1)
            RETURNING id`,
          [invitation.course_run_id]
        );
        if (confRes.rowCount && confRes.rowCount > 0) {
          console.log(`✅ [trainer-invitation/respond] class_status → Confirmed for course_run=${invitation.course_run_id}`);
        }
        // Auto-push to SSG TPG so admin doesn't need a separate "Bulk TPG
        // Assign" click. Isolated try/catch — TPG failure is recorded on
        // course_run.tpg_sync_status and never breaks the trainer's accept.
        try {
          const tpgResult = await pushTrainerToTpgForRun(invitation.course_run_id);
          console.log(
            `🎯 [trainer-invitation/respond] TPG push: status=${tpgResult.status} ` +
            `course_run=${invitation.course_run_id} trainer="${invitation.trainer_name}" ` +
            `msg="${tpgResult.message}"`
          );
        } catch (tpgErr) {
          console.error(
            `❌ [trainer-invitation/respond] TPG push threw for course_run=${invitation.course_run_id}:`,
            tpgErr
          );
        }
      } catch (crtErr) {
        // Log loudly but do NOT rethrow — the invitation is already marked
        // accepted and the trainer should still see the thank-you page.
        // The admin can backfill via the Refresh button / re-run the
        // accepted invitation from the trainer_invitation table.
        console.error(
          `❌ [trainer-invitation/respond] FAILED to upsert course_run_trainer for ` +
          `course_run=${invitation.course_run_id} trainer="${invitation.trainer_name}":`,
          crtErr
        );
      }

      // Calendar: ensure the class's events exist, stamp the Course Run ID into
      // their descriptions, add the trainer as an attendee (with a real Google
      // guest place on every class day, with no Google notice), and — for Virtual classes —
      // generate the Google Meet link. All in the shared helper so this stays
      // consistent with the rest of the calendar pipeline.
      try {
        const calResult = await confirmTrainerOnCalendar(invitation.course_run_id, invitation.trainer_email);
        console.log(
          `📅 [trainer-invitation/respond] calendar confirm: status=${calResult.status}` +
          `${calResult.reason ? ` (${calResult.reason})` : ''} events=${calResult.eventsFound} ` +
          `trainerOn=${calResult.trainerAddedTo} runIdStamped=${calResult.descriptionsStamped} ` +
          `meet=${calResult.meetLink || 'n/a'}`
        );
        if (calResult.meetLink) acceptMeetLink = calResult.meetLink;
        // TMS account on the class and Meet co-host (the trainer was just added to the calendar events).
        setUpClassTrainersSoon(invitation.course_run_id, calResult.trainerAddedTo > 0 ? { calendarDoneFor: invitation.trainer_email } : {});
      } catch (calErr) {
        console.error(`❌ [trainer-invitation/respond] Calendar add failed:`, calErr);
      }

      // The legacy scalar we just overwrote held a different trainer. The accept
      // check above only lets this through when that trainer declined or let
      // their invitation expire, so they are not teaching — but the nightly
      // LMS→Calendar sync may already have put them on the event. Take them off,
      // unless they are genuinely assigned in the LMS (co-trainer).
      const prevEmail = String(invitation.prev_legacy_trainer_email || '').trim();
      if (prevEmail && prevEmail.toLowerCase() !== String(invitation.trainer_email || '').trim().toLowerCase()) {
        try {
          const stillAssigned = await pool.query(
            `SELECT 1 FROM course_run_trainer
              WHERE course_run_id = $1 AND LOWER(BTRIM(trainer_email)) = LOWER($2) LIMIT 1`,
            [invitation.course_run_id, prevEmail]
          );
          if (stillAssigned.rows.length === 0) {
            const cal = await patchRunAttendee(invitation.course_run_id, prevEmail, 'remove');
            console.log(
              `📅 [trainer-invitation/respond] removed replaced default trainer ${prevEmail} from calendar: ` +
              `status=${cal.status} changed=${cal.changed}/${cal.events}${cal.reason ? ` (${cal.reason})` : ''}`
            );
          }
        } catch (calErr) {
          console.error(`❌ [trainer-invitation/respond] Calendar remove of replaced default trainer failed:`, calErr);
        }
      }
    }

    // Get training provider config for sending follow-up emails
    const tpResult = await pool.query(
      `SELECT email_user, company_email, company_name, company_shortname,
              google_client_id, google_client_secret, google_refresh_token,
              trainer_accept_email_subject, trainer_accept_email_body, trainer_accept_email_cc,
              trainer_decline_email_subject, trainer_decline_email_body, trainer_decline_email_cc,
              trainer_invitation_email_subject, trainer_invitation_email_body, trainer_invitation_email_cc,
              trainer_invitation_reply_to
       FROM training_provider LIMIT 1`
    );
    const tp = tpResult.rows[0];

    // Send the accept/decline acknowledgement email (best-effort; depends on
    // Gmail OAuth being configured on the training provider).
    if (tp?.email_user && tp?.google_client_id && tp?.google_client_secret && tp?.google_refresh_token) {
      // Training Mode: Classroom or Virtual (Hybrid preserved as-is).
      const rawMode = String(invitation.class_type || invitation.mode_of_learning || '');
      const trainingMode = /virtual/i.test(rawMode)
        ? 'Virtual'
        : /hybrid/i.test(rawMode)
        ? 'Hybrid'
        : 'Classroom';

      const replacements: Record<string, string> = {
        COMPANY_SHORT_NAME: tp.company_shortname || tp.company_name || 'Training Provider',
        TRAINER_NAME: invitation.trainer_name,
        COURSE_TITLE: invitation.course_title || '',
        COURSE_CODE: invitation.course_code || '',
        COURSE_RUN_ID: invitation.external_course_run_id || '',
        START_DATE: formatDateLabel(invitation.start_date),
        END_DATE: formatDateLabel(invitation.end_date),
        TRAINING_MODE: trainingMode,
        MEET_LINK: acceptMeetLink || '',
        // Rendered directly after the Training Mode line (leading \n) only for
        // Virtual/Hybrid classes with a link — Classroom confirmations show no
        // empty "Google Meet Link:" row and no stray blank line.
        MEET_LINK_LINE: trainingMode !== 'Classroom' && acceptMeetLink
          ? `\nGoogle Meet Link: ${acceptMeetLink}`
          : '',
      };

      if (action === 'accept') {
        // Send accept confirmation email
        const subject = renderInvitationTemplate(
          tp.trainer_accept_email_subject || DEFAULT_TRAINER_ACCEPT_SUBJECT,
          replacements
        );
        const access = await prepareClassAccess({ runUuid: invitation.course_run_id, courseCode: invitation.course_code });
        const acceptTemplate = access.platform === 'tms' ? tp.trainer_accept_email_body || DEFAULT_TRAINER_ACCEPT_BODY
          : `${DEFAULT_TRAINER_ACCEPT_BODY}\n\n${accessInstruction({ ...access, state: getMmsRuntimeConfig().notificationsEnabled ? access.state : 'pending' })}`;
        const body = renderInvitationTemplate(
          acceptTemplate,
          replacements
        );
        const htmlBody = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#334155;line-height:1.6;">${convertPlainTextToHtml(body)}</div>`;
        const acceptCc = parseCcList(tp.trainer_accept_email_cc);
        await sendFollowUpEmail(invitation.trainer_email, subject, htmlBody, tp, acceptCc);
      } else {
        // Send decline acknowledgement email
        const subject = renderInvitationTemplate(
          tp.trainer_decline_email_subject || DEFAULT_TRAINER_DECLINE_SUBJECT,
          replacements
        );
        const body = renderInvitationTemplate(
          tp.trainer_decline_email_body || DEFAULT_TRAINER_DECLINE_BODY,
          replacements
        );
        const htmlBody = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#334155;line-height:1.6;">${convertPlainTextToHtml(body)}</div>`;
        const declineCc = parseCcList(tp.trainer_decline_email_cc);
        await sendFollowUpEmail(invitation.trainer_email, subject, htmlBody, tp, declineCc);
      }
    }

    // Go on to the next stage after a decline, through the event trigger and its checks. This runs
    // OUTSIDE the OAuth gate above (the sender loads its own TP config), so it fires even if the
    // acknowledgement email failed or Gmail isn't configured; it never throws, so the trainer-facing
    // thank-you page is never broken by it. A class with invitation_replies_blocked returned earlier
    // and is not cascaded.
    if (action === 'decline') {
      inviteNextStage(invitation.course_run_id, `declined by "${invitation.trainer_name}"`);
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(
      renderPage(
        action === 'accept' ? 'Invitation Accepted' : 'Invitation Declined',
        action === 'accept'
          ? `Thank you, ${invitation.trainer_name}! You have been assigned to course run ${invitation.external_course_run_id}. A confirmation email has been sent.`
          : `Thank you, ${invitation.trainer_name}, for your response. The invitation for course run ${invitation.external_course_run_id} has been declined. We will reach out to the next available trainer.`,
        action === 'accept' ? 'green' : 'red'
      )
    );
  } catch (error) {
    console.error('Error responding to trainer invitation:', error);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(500).send(renderPage('Request Failed', 'We could not process your trainer invitation response.', 'red'));
  }
}
