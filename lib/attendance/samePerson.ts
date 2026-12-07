// Pure (no DB import): matched in lib/attendance/attendanceSheet.ts, unit-tested in tests/.

/**
 * Keys that tie two accounts of the same person on one class (user request 2026-12-07): a learner
 * often has an SSG-enrolled account (NRIC, one email) and a self-registered one (another email or a
 * typo) that signed the ASR. Name: letters only, bracketed nicknames dropped, words sorted, at least
 * two words ("GOVINDARAJULU RAJAMOHAN" = "Govindarajulu Rajamohan", "Tan Cheng Hui (Jane)" = "TAN
 * CHENG HUI"). Email: the part before @, at least 5 characters ("kelvinwee11@gmail.com" =
 * "kelvinwee11@gmsil.com"). Use only within one class's roster.
 */
export function samePersonKeys(name: unknown, email: unknown): string[] {
  const keys: string[] = [];
  const words = String(name ?? '').replace(/\([^)]*\)/g, ' ').toLowerCase().match(/[a-z]+/g) || [];
  if (words.length >= 2) keys.push(`n:${[...words].sort().join(' ')}`);
  const local = String(email ?? '').trim().toLowerCase().split('@')[0] || '';
  if (local.length >= 5 && String(email).includes('@')) keys.push(`e:${local}`);
  return keys;
}

export interface PersonRow {
  name: string;
  email: string;
  phone: string;
  userId: string | null;
  /** Every account whose marks or signatures landed on this row (roster, attendance, check-in). */
  accountIds: string[];
  nric: string | null;
  keys: string[];
  att: Record<string, { present: boolean; reason: string; updatedAt: string | null; via: string | null }>;
  sig: Record<string, Buffer>;
  sigFrom: Record<string, string>;
}

const MANUAL = new Set(['checkin', 'trainer']);

/**
 * One row per person on the signed attendance sheet (user request 2026-12-07): rows whose
 * samePersonKeys meet are merged. The row with an NRIC (the SSG enrolment) gives the name, email
 * and phone; a session is present when either account is; a check-in signature wins over a
 * fallback one; a manual mark's source wins over an SSG tick; `accountIds` are combined (for the
 * ASR / saved-signature lookup). Rows are changed in place.
 */
export function mergeSamePerson<T extends PersonRow>(rows: T[]): T[] {
  const out: T[] = [];
  const owner = new Map<string, T>();
  for (const r of rows) {
    const ks = samePersonKeys(r.name, r.email);
    const t = ks.map(k => owner.get(k)).find(Boolean);
    if (!t) {
      out.push(r);
      for (const k of ks) owner.set(k, r);
      continue;
    }
    // r is another account of t's person: fold r into t, the NRIC row giving the identity.
    if (!t.nric && r.nric) {
      t.name = r.name; t.nric = r.nric;
      t.email = r.email || t.email; t.phone = r.phone || t.phone;
    } else {
      t.email = t.email || r.email; t.phone = t.phone || r.phone;
    }
    for (const k of r.keys) if (!t.keys.includes(k)) t.keys.push(k);
    if (!t.userId) t.userId = r.userId;
    for (const id of r.accountIds) if (!t.accountIds.includes(id)) t.accountIds.push(id);
    for (const [sid, m] of Object.entries(r.att)) {
      const p = t.att[sid];
      if (!p) { t.att[sid] = { ...m }; continue; }
      const won = [p, m].filter(x => x.present);
      t.att[sid] = {
        present: won.length > 0,
        reason: won.length ? '' : (p.reason || m.reason),
        updatedAt: [p.updatedAt, m.updatedAt].filter(Boolean).sort().pop() || null,
        via: won.length ? (won.find(x => MANUAL.has(x.via || '')) || won[0]).via : (p.via || m.via),
      };
    }
    for (const [sid, png] of Object.entries(r.sig)) {
      if (!t.sig[sid] || (t.sigFrom[sid] !== 'checkin' && r.sigFrom[sid] === 'checkin')) {
        t.sig[sid] = png; t.sigFrom[sid] = r.sigFrom[sid];
      }
    }
    for (const k of samePersonKeys(r.name, r.email)) if (!owner.has(k)) owner.set(k, t);
    for (const k of samePersonKeys(t.name, t.email)) if (!owner.has(k)) owner.set(k, t);
  }
  return out;
}
