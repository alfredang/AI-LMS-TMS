/**
 * Staff teams (Company Setting → Teams): named groups of staff, each member a name and an email.
 * User rule, 2026-12-16: the Finance team and the Operations team are kept in the Training Provider
 * settings, and emails that copy a team read its members from there. Who is in a team is data,
 * never code; which emails copy which team is this file. Pure (no database). Store: ./staffTeams.ts.
 */
export type StaffTeamId = 'finance' | 'operations' | 'training';

export const STAFF_TEAMS: { id: StaffTeamId; label: string; hint: string }[] = [
  { id: 'finance', label: 'Finance team', hint: 'Invoices, payments, grants and claims' },
  { id: 'operations', label: 'Operations team', hint: 'Classes, enrolment and escalations' },
  // User rule, 2026-12-17: the Training team hears when no trainer could be found for a class.
  { id: 'training', label: 'Training team', hint: 'Trainers for classes: no trainer after every approved trainer was invited' },
];

export const STAFF_TEAM_LABEL: Record<StaffTeamId, string> = { finance: 'Finance team', operations: 'Operations team', training: 'Training team' };

export const isStaffTeamId = (v: unknown): v is StaffTeamId => v === 'finance' || v === 'operations' || v === 'training';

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
  // The company's net-fee invoice after an Enhanced SFEC claim is copied to Finance (user rule, 2026-12-17)
  // and the Operations team (user rule, 2026-12-19: "send the invoice to the company contact person, cc to
  // the Finance and operation team").
  ca_sfec_invoice_company: ['finance', 'operations'],
  // The company's invoice email (no Enhanced SFEC, or before it): the same Cc (user rule, 2026-12-19).
  ca_invoice_company: ['finance', 'operations'],
  // The Enhanced SFEC how-to-claim email to a company is copied to Finance (user request, 2026-12-17).
  ca_sfec_apply_guide: ['finance'],
  // Every enrolment result goes to Finance to check, Cc the Operations team (user rule, 2026-12-17).
  da_enrolment_result: ['operations'],
  // A self-sponsored website order learner's invoice is copied to Finance, as a Direct Application's (user request, 2026-12-17).
  order_invoice_learner: ['finance'],
  // The proforma emailed to a website order's learner for the SkillsFuture Credit claim (skipped Personal Form)
  // is copied to Finance, who deduct the claim on the invoice (user rule, 2026-12-20).
  order_sfc_proforma: ['finance'],
  // The learner's email that their SkillsFuture Credit claim was cancelled after a class withdrawal is copied
  // to Finance, who hold the claim on the invoice and decide the refund (user rule, 2026-12-21).
  withdrawal_sfc_cancelled: ['finance'],
  // The scheduled class emails of a funded class are copied to the Operations team (user rule, 2026-12-17):
  // the learners' Class Confirmation and Welcome to TIA TMS, the trainer's Class Confirmation and Welcome.
  final_course_confirmation: ['operations'],
  courseware_attendance: ['operations'],
  trainer_confirmation: ['operations'],
  trainer_welcome: ['operations'],
  // The Congratulations and Certificate email goes To the learner alone and is copied to the Operations team (user rule, 2026-12-17).
  certificate: ['operations'],
  // The 11 AM follow-up to the trainer when the attendance does not tally is copied to the Operations team (user rule, 2026-12-17).
  attendance_tally_followup: ['operations'],
  // The last-day reminder to the trainer that Assessment Summary Records are not signed (user request, 2027-01-01).
  asr_signature_reminder: ['operations'],
  // The 7 PM email of the combined signed ASR and the signed attendance sheet to the trainer is copied to
  // the Finance and the Operations teams (user rule, 2026-12-17).
  asr_assessor: ['finance', 'operations'],
  // The alert that a course's ASR template cannot make a record, or a class's records are waiting (user request, 2026-12-30).
  asr_template_alert: ['operations'],
  // An enrolment cancelled by staff goes To Finance, Cc the Operations team, one email per learner (user rule, 2026-12-25).
  enrolment_cancelled_finance: ['operations'],
  // The apology to a learner whose class or enrolment is cancelled (user request, 2027-01-02); the other names are the template's Cc.
  learner_cancellation: ['finance', 'operations'],
  // The withdrawn learner's one email, which also names the claim Finance holds on the invoice (user request, 2027-01-02).
  learner_withdrawal: ['finance', 'operations'],
  // The payment receipt emailed to a learner is copied to Finance, who recorded or check the payment (user request, 2026-12-29).
  payment_receipt_learner: ['finance'],
  // A certificate request the TMS could not answer by itself (user request, 2026-12-29).
  certificate_request_review: ['operations'],
};

/** Staff alerts that go To a team while the template's own To list is empty. */
export const EMAIL_TEAM_TO_FALLBACK: Record<string, StaffTeamId> = {
  da_cancellation_finance: 'finance',
  da_invoice_finance: 'finance',
  // The Enhanced SFEC invoice goes to the Finance team (user rule, 2026-12-17).
  ca_sfec_invoice_finance: 'finance',
  // A website order learner's grant and SkillsFuture Credit invoices go to the Finance team (user request, 2026-12-17).
  order_invoice_finance: 'finance',
  // A Direct Application's enrolment result goes to the Finance team to check (user rule, 2026-12-17).
  da_enrolment_result: 'finance',
  // An enrolment cancelled by staff, with what was cancelled beside it (user rule, 2026-12-25).
  enrolment_cancelled_finance: 'finance',
  // A certificate request left for staff (user request, 2026-12-29).
  certificate_request_review: 'operations',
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
 * Every submitted form (user rule, 2026-12-17: "all the SWDA form information must be sent to the
 * finance team and cc to the operation team"; the same for the IBF form and the Request for
 * Postponement / Withdrawal / Refund form): To the Finance team, Cc the Operations team.
 * The template's own To and Cc lists are added to them, so nobody set there is dropped.
 */
export const FORM_DATA_TEAM_TO: StaffTeamId[] = ['finance'];
export const FORM_DATA_TEAM_CC: StaffTeamId[] = ['operations'];

/** Kept for callers that name the sponsorship: both kinds of form now reach the same teams. */
export const FORM_DATA_TEAMS: Record<'Self-sponsored' | 'Company-sponsored', { to: StaffTeamId[]; cc: StaffTeamId[] }> = {
  'Self-sponsored': { to: FORM_DATA_TEAM_TO, cc: FORM_DATA_TEAM_CC },
  'Company-sponsored': { to: FORM_DATA_TEAM_TO, cc: FORM_DATA_TEAM_CC },
};

/**
 * To and Cc of a submitted-form email, and of the order's enrolment result (user rule, 2026-12-17:
 * "Send the enrollment result to the Finance team and cc to Operation team"): To = the Finance team,
 * then the template's To; Cc = the template's Cc, then the Operations team. Each address once;
 * nobody in To is copied again.
 */
export function formDataRecipients(
  sponsorship: 'Self-sponsored' | 'Company-sponsored', templateTo: string[], templateCc: string[],
  teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): { to: string[]; cc: string[] } {
  const clean = (list: string[]) => list.map((a) => a.trim().toLowerCase()).filter((a, i, all) => a && all.indexOf(a) === i);
  const members = (ids: StaffTeamId[]) => ids.flatMap((t) => (teams[t] || []).map((m) => m.email));
  const rule = FORM_DATA_TEAMS[sponsorship] || FORM_DATA_TEAMS['Self-sponsored'];
  const to = clean([...members(rule.to), ...templateTo]);
  return { to, cc: clean([...templateCc, ...members(rule.cc)]).filter((a) => !to.includes(a)) };
}

/**
 * Every checkpoint alert of the Direct Application flow copies the Operations team (user rule, 2026-12-21:
 * "make sure don't remove the checkpoint alerts to Operation team, which is very very important").
 */
export const ESCALATION_ALWAYS_CC: StaffTeamId[] = ['operations'];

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
  for (const kind of kinds) for (const team of [...(ESCALATION_TEAM_CC[kind] || []), ...ESCALATION_ALWAYS_CC]) {
    for (const m of teams[team] || []) { const e = m.email.trim().toLowerCase(); if (e && !out.includes(e)) out.push(e); }
  }
  return out;
}

/**
 * No trainer for a class after every approved trainer was invited (user rule, 2026-12-17):
 * To the Training team, Cc the Operations team. The addresses saved as "exhausted-alert
 * recipients" on the training provider stay in the To list beside the team.
 */
export const TRAINER_EXHAUSTED_TEAMS: { to: StaffTeamId[]; cc: StaffTeamId[] } = { to: ['training'], cc: ['operations'] };

export function trainerExhaustedRecipients(
  configured: string[], teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): { to: string[]; cc: string[] } {
  const clean = (list: string[]) => list.map((a) => a.trim().toLowerCase()).filter((a, i, all) => a && all.indexOf(a) === i);
  const members = (ids: StaffTeamId[]) => ids.flatMap((t) => (teams[t] || []).map((m) => m.email));
  const to = clean([...members(TRAINER_EXHAUSTED_TEAMS.to), ...configured]);
  return { to, cc: clean(members(TRAINER_EXHAUSTED_TEAMS.cc)).filter((a) => !to.includes(a)) };
}

/**
 * A website order that stops at Needs attention, a failed TPGateway enrolment among them, is an
 * escalation for the Operations team (user rule, 2026-12-17): the Operations team is always on the
 * Needs Attention Alert. The template's To and Cc (or, while its To is empty, the Scheduler
 * Escalation Recipients) stay first, so their first address remains the To; a team member not
 * already there is added. With no other recipient, the first Operations member is the To.
 */
export const ORDER_REVIEW_TEAMS: StaffTeamId[] = ['operations'];

export function orderReviewRecipients(
  base: string[], teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): string[] {
  const out: string[] = [];
  const add = (a: string) => { const e = a.trim().toLowerCase(); if (e && !out.includes(e)) out.push(e); };
  base.forEach(add);
  for (const team of ORDER_REVIEW_TEAMS) (teams[team] || []).forEach((m) => add(m.email));
  return out;
}

/**
 * A workflow whose Workflow Stopped Alert is also copied to a team (user rule, 2026-12-17: "add any
 * escalation points and cc to the operation team if fails", for Delivery and Assessment Agentic Flow and
 * the Certificate Subflow it calls). The alert's own recipients stay first, so the To is unchanged;
 * with no other recipient the first team member is the To.
 */
export const SOP_STOPPED_TEAM_CC: Record<string, StaffTeamId[]> = {
  'lesson-delivery': ['operations'],
  // The Course Feedback Agentic Flow: website reviews and the trainer's Class Evaluation (2026-12-30).
  'course-feedback': ['operations'],
  // The Class Evaluation Subflow, called by Delivery and Assessment like the Certificate Subflow (2026-12-18).
  'class-evaluation': ['operations'],
  // The ASR Signing Subflow, called by Delivery and Assessment (2027-01-01).
  'asr-signing': ['operations'],
  certificate: ['operations'],
};

export function sopStoppedRecipients(
  base: string[], workflowId: string | undefined, teams: Partial<Record<StaffTeamId, StaffTeamMember[]>>,
): string[] {
  const out: string[] = [];
  const add = (a: string) => { const e = a.trim().toLowerCase(); if (e && !out.includes(e)) out.push(e); };
  base.forEach(add);
  for (const team of SOP_STOPPED_TEAM_CC[workflowId || ''] || []) (teams[team] || []).forEach((m) => add(m.email));
  return out;
}
