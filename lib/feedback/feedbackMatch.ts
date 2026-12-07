/**
 * Course Feedback (CF) tick on the grading roster: which learners in a class have
 * submitted its feedback form.
 *
 * The public QR form (pages/feedback/[runId].tsx) carries no account and often no
 * email, only the name the learner typed, which rarely matches the SSG record
 * exactly ("Beng Nah Seah" for SEAH BENG NAH, "Goh Hui Min Felicia" for
 * GOH HUI MIN, FELICIA). A response counts for a learner when it gives their
 * account (phone app), one of their emails, the same words as their name, or a
 * name that fits exactly one learner in the class. DB-free so it can be unit tested.
 */

export interface FeedbackResponseIdentity {
    user_id: string | null;
    learner_email: string | null;
    learner_name: string | null;
}

export interface RosterIdentity {
    /** Any stable key for the roster row (enrolment id). */
    key: string;
    user_id: string | null;
    emails: (string | null)[];
    name: string | null;
}

const normEmail = (s: string | null | undefined) => (s || '').trim().toLowerCase();

/** Name tokens, lower case, punctuation dropped: "GOH HUI MIN, FELICIA" → [goh, hui, min, felicia]. */
export function nameTokens(name: string | null | undefined): string[] {
    return (name || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean);
}

/**
 * The ways a name is written with its words in any order, also with any two neighbouring
 * words run together: "Raja Mohan Govindarajulu" and "GOVINDARAJULU RAJAMOHAN" share
 * "govindarajulu rajamohan".
 */
export function nameKeys(name: string | null | undefined): Set<string> {
    const t = nameTokens(name);
    const keys = new Set<string>();
    if (t.length === 0) return keys;
    keys.add([...t].sort().join(' '));
    for (let i = 0; i + 1 < t.length; i++) {
        keys.add([...t.slice(0, i), t[i] + t[i + 1], ...t.slice(i + 2)].sort().join(' '));
    }
    return keys;
}

/** The same name: the same words in any order, allowing one split or joined word. */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
    const kb = nameKeys(b);
    if (kb.size === 0) return false;
    for (const k of nameKeys(a)) if (kb.has(k)) return true;
    return false;
}

const tokenFits = (a: string, b: string) =>
    a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));

/**
 * Whether two written names are the same person: same letters ignoring spaces and
 * punctuation, the same words in any order, or every word of the shorter name (at
 * least two) found in the longer one, where a single letter matches an initial.
 */
export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
    const ta = nameTokens(a);
    const tb = nameTokens(b);
    if (ta.length === 0 || tb.length === 0) return false;
    if (ta.join('') === tb.join('')) return true;
    if (sameName(a, b)) return true;
    const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
    if (short.length < 2) {
        // One word against several: only the same letters run together ("Liangshixi").
        return short[0].length >= 6 && long.join('') === short[0];
    }
    const pool = [...long];
    for (const t of short) {
        const i = pool.findIndex(p => tokenFits(t, p));
        if (i < 0) return false;
        pool.splice(i, 1);
    }
    // A name of initials only ("T K") is too weak to identify anyone.
    return short.filter(t => t.length > 1).length >= 2;
}

/** Keys of the roster rows that have submitted Course Feedback. */
export function feedbackSubmittedKeys(
    roster: RosterIdentity[],
    responses: FeedbackResponseIdentity[],
): Set<string> {
    const done = new Set<string>();
    for (const r of responses) {
        const email = normEmail(r.learner_email);
        const direct = roster.filter(s =>
            (r.user_id && s.user_id === r.user_id)
            || (email && s.emails.some(e => normEmail(e) === email)),
        );
        if (direct.length > 0) {
            direct.forEach(s => done.add(s.key));
            continue;
        }
        // The same words as a learner's name (any order) win first: a learner with a second
        // account under a shorter name ("Kelvin Wee" beside "Wee Chu En Kelvin") would otherwise
        // make the name fit "two people" and tick neither.
        const exact = roster.filter(s => sameName(r.learner_name, s.name));
        if (exact.length > 0) {
            exact.forEach(s => done.add(s.key));
            continue;
        }
        const byName = roster.filter(s => namesMatch(r.learner_name, s.name));
        // Only when the name fits one learner (a learner may have several rows).
        const people = new Set(byName.map(s => nameTokens(s.name).sort().join(' ')));
        if (people.size === 1) byName.forEach(s => done.add(s.key));
    }
    return done;
}
