import { createHmac, timingSafeEqual } from 'crypto';

// TRAQOM link from the learner app: the phone app opens the class's TRAQOM link in a browser that
// has no LMS session, so the link the app is given (lib/mobile/app.ts classDetail) carries a ticket
// naming the signed-in learner. /traqom/<class>?k=<ticket> then ticks TQ for them without asking
// for an email. The ticket only ever ticks TQ on that one class (lib/traqom/scan.ts).
//
// Ticket: `<user id>.<expiry, epoch seconds>.<HMAC-SHA256 of "traqom-scan.user.run.expiry", base64url>`,
// valid for 30 days (the app refreshes it every time the class is opened). Without a server secret
// no ticket is issued and the page asks for the learner's email instead. Same secret chain as the
// trainer check-in ticket (lib/attendance/trainerTicket.ts).

const TTL_SECONDS = 30 * 24 * 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string | null {
  return process.env.JWT_SECRET || process.env.AI_OAUTH_ENCRYPTION_KEY || process.env.SCHEDULER_SECRET
    || process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT || null;
}

const mac = (key: string, userId: string, runUuid: string, exp: number) =>
  createHmac('sha256', key).update(`traqom-scan.${userId}.${runUuid.toLowerCase()}.${exp}`).digest('base64url');

/** A ticket for `userId` on this class, or null without a server secret. */
export function makeTraqomTicket(userId: string, runUuid: string): string | null {
  const key = secret();
  if (!key || !UUID_RE.test(userId) || !UUID_RE.test(runUuid)) return null;
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  return `${userId.toLowerCase()}.${exp}.${mac(key, userId.toLowerCase(), runUuid, exp)}`;
}

/** The user id a valid, unexpired ticket for this class names, else null. */
export function readTraqomTicket(ticket: unknown, runUuid: string): string | null {
  const key = secret();
  const m = String(ticket ?? '').match(/^([0-9a-f-]{36})\.(\d{9,11})\.([A-Za-z0-9_-]{20,64})$/i);
  if (!key || !m || !UUID_RE.test(m[1])) return null;
  const exp = Number(m[2]);
  if (!(exp > Date.now() / 1000)) return null;
  const want = Buffer.from(mac(key, m[1].toLowerCase(), runUuid, exp));
  const got = Buffer.from(m[3]);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1].toLowerCase() : null;
}
