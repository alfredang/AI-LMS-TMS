import pool from '../db';

// Class WhatsApp group (class page → WhatsApp Group). The trainer pastes the group's invite link
// (https://chat.whatsapp.com/<code>) on the class; the class page shows it with a QR code. A
// learner always has a WhatsApp Group section on their own class page (link and QR for class
// members once set, else a "not added yet" note), and sees the group on the
// check-in form (pages/checkin/[token].tsx) after their FIRST check-in on the class when that is on
// Day 1; later check-ins do not show it. The check-in form never shows it before a check-in.

let ensured: Promise<void> | null = null;
export function ensureWhatsappGroupColumn(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`ALTER TABLE course_run ADD COLUMN IF NOT EXISTS whatsapp_group_link text`)
      .then(() => undefined)
      .catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

const INVITE_HOSTS = new Set(['chat.whatsapp.com']);

/**
 * A WhatsApp group invite link in a stable form, or an error message.
 * '' (clear) is valid. Accepts the link with or without https:// and drops WhatsApp's tracking
 * query (`?mode=…`), so the QR stays short and scannable.
 */
export function normaliseWhatsappGroupLink(raw: string): { ok: true; link: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, link: '' };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, error: 'Paste the group invite link, e.g. https://chat.whatsapp.com/AbCdEf123' };
  }
  const code = url.pathname.replace(/^\/+|\/+$/g, '');
  if (!INVITE_HOSTS.has(url.hostname.toLowerCase()) || !/^[A-Za-z0-9]{10,40}$/.test(code)) {
    return { ok: false, error: 'This is not a WhatsApp group invite link. In WhatsApp open the group → Invite via link → Copy link, then paste it here (https://chat.whatsapp.com/…).' };
  }
  return { ok: true, link: `https://chat.whatsapp.com/${code}` };
}

/** The class's WhatsApp group link, or null. `courseRunId` is course_run.id (uuid). */
export async function getWhatsappGroupLink(courseRunId: string): Promise<string | null> {
  await ensureWhatsappGroupColumn();
  const r = await pool.query(`SELECT whatsapp_group_link FROM course_run WHERE id = $1`, [courseRunId]);
  return (r.rows[0]?.whatsapp_group_link as string | null) || null;
}

export async function setWhatsappGroupLink(courseRunId: string, link: string): Promise<boolean> {
  await ensureWhatsappGroupColumn();
  const r = await pool.query(
    `UPDATE course_run SET whatsapp_group_link = NULLIF($2, ''), updated_at = NOW() WHERE id = $1`,
    [courseRunId, link]
  );
  return (r.rowCount ?? 0) > 0;
}
