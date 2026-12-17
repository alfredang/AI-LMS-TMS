/**
 * Staff teams (Company Setting → Teams): named groups of staff, each member a name and an email.
 * User rule, 2026-12-16: the Finance team and the Operations team are kept in the Training Provider
 * settings, and emails that copy a team read its members from there. Who is in a team is data,
 * never code; which emails copy which team is this file. Pure (no database). Store: ./staffTeams.ts.
 */
export type StaffTeamId = 'finance' | 'operations';

export const STAFF_TEAMS: { id: StaffTeamId; label: string; hint: string }[] = [
  { id: 'finance', label: 'Finance team', hint: 'Invoices, payments, grants and claims' },
  { id: 'operations', label: 'Operations team', hint: 'Classes, enrolment and escalations' },
];

export const STAFF_TEAM_LABEL: Record<StaffTeamId, string> = { finance: 'Finance team', operations: 'Operations team' };

export const isStaffTeamId = (v: unknown): v is StaffTeamId => v === 'finance' || v === 'operations';

export interface StaffTeamMember { name: string; email: string }

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const STAFF_TEAM_MAX_MEMBERS = 30;

/** Clean a submitted member list: trimmed, lower-case emails, each email once, in the order given. */
export function normaliseStaffTeamMembers(input: unknown): { members: StaffTeamMember[]; errors: string[] } {
  const members: StaffTeamMember[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(input) ? input : []) {
    const name = String((raw as any)?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const email = String((raw as any)?.email ?? '').trim().toLowerCase();
    if (!name && !email) continue;
    if (!EMAIL.test(email)) { errors.push(`"${email || name}" is not a valid email address`); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    members.push({ name, email });
  }
  if (members.length > STAFF_TEAM_MAX_MEMBERS) errors.push(`A team holds at most ${STAFF_TEAM_MAX_MEMBERS} members`);
  return { members, errors };
}

/** Emails that are always copied (Cc) to a team's members, beside the template's own Cc list. */
export const EMAIL_TEAM_CC: Record<string, StaffTeamId[]> = {
  // The SWDA form emailed to a Direct Application learner with no NRIC (user rule, 2026-12-16).
  da_swda_form_request: ['finance', 'operations'],
  // The learner's invoice email is copied to Finance (user rule, 2026-12-16).
  da_invoice_learner: ['finance'],
  // The company's net-fee invoice after an Enhanced SFEC claim is copied to Finance (user rule, 2026-12-17).
  ca_sfec_invoice_company: ['finance'],
};

/** Staff alerts that go To a team while the template's own To list is empty. */
export const EMAIL_TEAM_TO_FALLBACK: Record<string, StaffTeamId> = {
  da_cancellation_finance: 'finance',
  da_invoice_finance: 'finance',
  // The Enhanced SFEC invoice goes to the Finance team (user rule, 2026-12-17).
  ca_sfec_invoice_finance: 'finance',
};

/**
 * The Cc list of an email: the template's Cc, then each copied team's members; each address once,
 * and never the person the email is addressed to.
 */
export function ccWithTeams(
  templateKey: string, templateCc: string[], teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>, to: string[] = [],
): string[] {
  const skip = new Set(to.map((a) => a.trim().toLowerCase()));
  const out: string[] = [];
  const add = (a: string) => { const e = a.trim().toLowerCase(); if (e && !skip.has(e) && !out.includes(e)) out.push(e); };
  templateCc.forEach(add);
  for (const team of EMAIL_TEAM_CC[templateKey] || []) (teams[team] || []).forEach((m) => add(m.email));
  return out;
}

/**
 * The submitted enrolment form (template staff_form_data), by who pays. A company form goes to
 * the Finance team and the Operations team as well as the template's own lists (user rule,
 * 2026-12-16); a learner's own form keeps the template's lists.
 */
export const FORM_DATA_TEAMS: Record<'Self-sponsored' | 'Company-sponsored', StaffTeamId[]> = {
  'Self-sponsored': [],
  'Company-sponsored': ['finance', 'operations'],
};

/**
 * To and Cc of the submitted-form email: the template's To and Cc, then the teams as Cc.
 * While the template has no To address, the teams are the To list, so the form still arrives.
 */
export function formDataRecipients(
  sponsorship: 'Self-sponsored' | 'Company-sponsored', templateTo: string[], templateCc: string[],
  teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): { to: string[]; cc: string[] } {
  const clean = (list: string[]) => list.map((a) => a.trim().toLowerCase()).filter((a, i, all) => a && all.indexOf(a) === i);
  const team = clean(FORM_DATA_TEAMS[sponsorship].flatMap((t) => (teams[t] || []).map((m) => m.email)));
  const own = clean(templateTo);
  const to = own.length ? own : team;
  return { to, cc: clean([...templateCc, ...team]).filter((a) => !to.includes(a)) };
}

/**
 * Direct Application escalation points whose alert is also copied to a team's members
 * (user rule, 2026-12-16: a failed SSG enrolment is followed up by Finance and Operations).
 */
export const ESCALATION_TEAM_CC: Record<string, StaffTeamId[]> = {
  enrolment_refused: ['finance', 'operations'],
};

/** The alert's recipients (first is To) with the teams of the escalation points it carries added as Cc. */
export function recipientsWithEscalationTeams(
  recipients: string[], kinds: string[], teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): string[] {
  const out = recipients.map((a) => a.trim().toLowerCase()).filter(Boolean);
  for (const kind of kinds) for (const team of ESCALATION_TEAM_CC[kind] || []) {
    for (const m of teams[team] || []) { const e = m.email.trim().toLowerCase(); if (e && !out.includes(e)) out.push(e); }
  }
  return out;
}
