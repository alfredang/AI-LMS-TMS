// Pure (no DB import): used by lib/account/autoMergeDuplicateLearners.ts, the trainer merge API and
// the grading roster's duplicate hints; unit-tested in tests/account-same-person-rule.test.ts.

/**
 * When are two learner accounts in one class the same person (user rule, 2026-12-10)?
 *
 * A learner often ends up with two accounts: the SSG-enrolled one (NRIC, work email) and one made
 * when they checked in, filled the Course Feedback form or self-registered with a personal or
 * mistyped email. The grading roster then shows them twice ("LEE JUN HAO DANIEL" /
 * "LEE JUN HAO, DANIEL"; "Nadia Sofea Binte Rahman" / "Nadia Rahman", run 1494051).
 *
 * Always compared within ONE class: a common name across the whole system is not evidence.
 *
 *   - Two full NRICs that differ: never the same person, whatever else matches.
 *   - `nric`   both accounts carry the same NRIC (a masked one, Sxxxx001I, matches on its last 4).
 *   - `name`   the same name words in any order, punctuation and bracketed nicknames ignored.
 *   - `email`  the same email before the @ (5+ characters), e.g. a typo in the domain
 *              (marcusgoh11@gmail.com / marcusgoh11@gmsil.com), and the names share a word.
 *   - `subset` every word of the shorter name (2+ words) is in the longer one, and the shorter name
 *              fits only that one learner in the class ("Nadia Rahman" in "Nadia Sofea Binte
 *              Rahman").
 *
 * The automatic merge acts on any of these. A trainer may also merge accounts the rule does not
 * pair, as long as the NRICs agree and the names share two words (or a one-word name is in the
 * other) or the emails match before the @ (`manualMergeRefusal`); staff may override that check.
 */

export type MatchKind = 'nric' | 'name' | 'email' | 'subset';

export interface LearnerAccount {
  userId: string;
  name: string | null;
  emails: (string | null | undefined)[];
  /** Every NRIC on file for the account (profile, enrolment rows); masked ones allowed. */
  nrics: (string | null | undefined)[];
  /** Holds an SSG (TPGateway) enrolment in the class. */
  ssgEnrolled?: boolean;
  /** Assessment uploads, ASR, grading, attendance and feedback rows: the account's footprint. */
  recordCount?: number;
  createdAt?: string | Date | null;
}

/** Joining words in Singapore names; they say nothing about who the person is. */
const FILLER = new Set(['bin', 'binte', 'binti', 'bte', 'bt', 'b', 'd', 'o', 's', 'a', 'l', 'p', 'do', 'so', 'al', 'ap',
  'mr', 'mrs', 'ms', 'mdm', 'madam', 'dr', 'miss']);

export function nameWords(name: unknown): string[] {
  const words = String(name ?? '').replace(/\([^)]*\)/g, ' ').toLowerCase().match(/[a-z]+/g) || [];
  return words.filter(w => !FILLER.has(w));
}

function nameKey(name: unknown): string | null {
  const w = nameWords(name);
  return w.length >= 2 ? [...w].sort().join(' ') : null;
}

export function emailLocal(email: unknown): string | null {
  const e = String(email ?? '').trim().toLowerCase();
  if (!e.includes('@')) return null;
  const local = e.split('@')[0];
  return local.length >= 5 ? local : null;
}

/** NRIC/FIN cleaned to upper case; null when blank or an internal placeholder (`_uid_…`). */
export function cleanNric(nric: unknown): string | null {
  const n = String(nric ?? '').trim().toUpperCase();
  if (!n || n.startsWith('_UID_')) return null;
  return n;
}

const isMasked = (n: string) => /[X*]/.test(n.slice(1, -1));

/** Same NRIC: equal when both are full, the last 4 characters when either is masked. */
export function sameNric(a: string, b: string): boolean {
  if (isMasked(a) || isMasked(b)) return a.length >= 4 && b.length >= 4 && a.slice(-4) === b.slice(-4);
  return a === b;
}

/**
 * An account's NRIC that cannot be this learner's. A profile NRIC is masked six months after a class
 * (****567D), so a returning learner is compared on the last 4 characters, never on the whole value.
 */
export function nricClashes(accountNric: unknown, learnerNric: unknown): boolean {
  const a = cleanNric(accountNric);
  const b = cleanNric(learnerNric);
  return !!a && !!b && !sameNric(a, b);
}

function fullNrics(acc: LearnerAccount): string[] {
  return Array.from(new Set(acc.nrics.map(cleanNric).filter((n): n is string => !!n)));
}

/** False when the two accounts hold NRICs that cannot be the same person. */
export function nricsCompatible(a: LearnerAccount, b: LearnerAccount): boolean {
  const na = fullNrics(a);
  const nb = fullNrics(b);
  return na.every(x => nb.every(y => sameNric(x, y)));
}

function sharesNameWord(a: LearnerAccount, b: LearnerAccount): boolean {
  const wb = new Set(nameWords(b.name));
  return nameWords(a.name).some(w => wb.has(w));
}

/**
 * Names close enough for a trainer's merge: two words in common, or a one-word name found in the
 * other ("Nadia" / "Nadia Sofea"). One shared surname ("Tan Wei Ming" / "Tan Mei Ling") is not.
 */
function closeNames(a: LearnerAccount, b: LearnerAccount): boolean {
  const wa = Array.from(new Set(nameWords(a.name))), wb = new Set(nameWords(b.name));
  const shared = wa.filter(w => wb.has(w)).length;
  return shared >= 2 || (shared === 1 && (wa.length === 1 || wb.size === 1));
}

function emailMatch(a: LearnerAccount, b: LearnerAccount): boolean {
  const la = new Set(a.emails.map(emailLocal).filter(Boolean));
  return b.emails.map(emailLocal).some(l => l && la.has(l));
}

function subsetOf(small: LearnerAccount, big: LearnerAccount): boolean {
  const ws = nameWords(small.name);
  const wb = new Set(nameWords(big.name));
  return ws.length >= 2 && ws.length < wb.size && ws.every(w => wb.has(w));
}

/** The strongest reason two accounts are the same person, ignoring class context; null if none. */
export function pairMatch(a: LearnerAccount, b: LearnerAccount): MatchKind | null {
  if (a.userId === b.userId || !nricsCompatible(a, b)) return null;
  const na = fullNrics(a), nb = fullNrics(b);
  if (na.some(x => nb.some(y => sameNric(x, y)))) return 'nric';
  const ka = nameKey(a.name);
  if (ka && ka === nameKey(b.name)) return 'name';
  if (emailMatch(a, b) && sharesNameWord(a, b)) return 'email';
  if (subsetOf(a, b) || subsetOf(b, a)) return 'subset';
  return null;
}

export interface DuplicateGroup {
  keep: LearnerAccount;
  merge: { account: LearnerAccount; match: MatchKind }[];
}

/**
 * Groups of accounts in one class that are the same person, each with the account to keep.
 * A `subset` match counts only when the shorter name fits one learner in the class. A group
 * never holds two accounts with SSG enrolments whose NRICs are unknown (that is for a person to
 * check), nor two accounts whose NRICs disagree.
 */
export function findDuplicateGroups(accounts: LearnerAccount[]): DuplicateGroup[] {
  const list = accounts.filter((a, i) => accounts.findIndex(b => b.userId === a.userId) === i);
  const edges: { a: number; b: number; kind: MatchKind }[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const kind = pairMatch(list[i], list[j]);
      if (!kind) continue;
      if (kind === 'subset') {
        const small = nameWords(list[i].name).length <= nameWords(list[j].name).length ? i : j;
        const fits = list.filter((x, k) => k !== small && subsetOf(list[small], x)).length;
        if (fits !== 1) continue;
      }
      edges.push({ a: i, b: j, kind });
    }
  }
  // Union the pairs, refusing a join that would put incompatible accounts together.
  const groupOf = list.map((_, i) => i);
  const find = (i: number): number => (groupOf[i] === i ? i : (groupOf[i] = find(groupOf[i])));
  const members = (root: number) => list.filter((_, k) => find(k) === root);
  const rank: Record<MatchKind, number> = { nric: 0, name: 1, email: 2, subset: 3 };
  edges.sort((x, y) => rank[x.kind] - rank[y.kind]);
  const kindOf = new Map<string, MatchKind>();
  for (const e of edges) {
    const ra = find(e.a), rb = find(e.b);
    if (ra === rb) continue;
    const joined = [...members(ra), ...members(rb)];
    const ok = joined.every((x, k) => joined.every((y, m) => m <= k || nricsCompatible(x, y)))
      && !twoUnconfirmedSsg(joined);
    if (!ok) continue;
    groupOf[rb] = ra;
    kindOf.set(list[e.a].userId + '|' + list[e.b].userId, e.kind);
    kindOf.set(list[e.b].userId + '|' + list[e.a].userId, e.kind);
  }
  const roots = Array.from(new Set(list.map((_, i) => find(i))));
  const groups: DuplicateGroup[] = [];
  for (const r of roots) {
    const g = members(r);
    if (g.length < 2) continue;
    const keep = pickKeep(g);
    groups.push({
      keep,
      merge: g.filter(x => x.userId !== keep.userId).map(account => ({
        account,
        match: kindOf.get(keep.userId + '|' + account.userId)
          || (g.map(o => kindOf.get(o.userId + '|' + account.userId)).find(Boolean) as MatchKind),
      })),
    });
  }
  return groups;
}

/** Two SSG-enrolled accounts may be merged only when both NRICs are known and agree. */
function twoUnconfirmedSsg(group: LearnerAccount[]): boolean {
  const ssg = group.filter(a => a.ssgEnrolled);
  if (ssg.length < 2) return false;
  return !ssg.every(a => fullNrics(a).length > 0)
    || !ssg.every(a => ssg.every(b => fullNrics(a).some(x => fullNrics(b).some(y => sameNric(x, y)))));
}

/**
 * The account that stays: the SSG-enrolled one (it carries the NRIC and the certificate), then the
 * one with a full NRIC, then the one with more records, then the older account.
 */
export function pickKeep<T extends LearnerAccount>(accounts: T[]): T {
  const fullNric = (a: LearnerAccount) => fullNrics(a).some(n => !isMasked(n));
  const time = (a: LearnerAccount) => (a.createdAt ? new Date(a.createdAt).getTime() : Number.MAX_SAFE_INTEGER);
  return [...accounts].sort((a, b) =>
    Number(!!b.ssgEnrolled) - Number(!!a.ssgEnrolled)
    || Number(fullNric(b)) - Number(fullNric(a))
    || (b.recordCount || 0) - (a.recordCount || 0)
    || time(a) - time(b)
    || a.userId.localeCompare(b.userId))[0];
}

/**
 * A trainer's manual merge: allowed when the NRICs agree and the names share a word or the emails
 * match before the @. Returns the reason it is refused, or null.
 */
export function manualMergeRefusal(accounts: LearnerAccount[]): string | null {
  for (let i = 0; i < accounts.length; i++) {
    for (let j = i + 1; j < accounts.length; j++) {
      const a = accounts[i], b = accounts[j];
      if (!nricsCompatible(a, b)) {
        return `${a.name || a.userId} and ${b.name || b.userId} have different NRICs, so they are different people.`;
      }
    }
  }
  if (twoUnconfirmedSsg(accounts)) {
    return 'More than one of these accounts has its own SSG enrolment. Ask staff to check the enrolments on TPGateway first.';
  }
  const keep = pickKeep(accounts);
  for (const a of accounts) {
    if (a === keep) continue;
    if (!pairMatch(a, keep) && !closeNames(a, keep) && !emailMatch(a, keep)) {
      return `"${a.name || a.emails[0]}" and "${keep.name || keep.emails[0]}" do not share enough of a name or an email, so they do not look like the same learner.`;
    }
  }
  return null;
}
