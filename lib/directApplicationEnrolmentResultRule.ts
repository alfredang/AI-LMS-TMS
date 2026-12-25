/**
 * Every enrolment result goes to the Finance team to check (user rule, 2026-12-17: "Enrolment result
 * must always sent to Finance to check, for Direct Application, Website Personal Registration, Website
 * Company Registration"). For a Direct Application: when TPGateway enrols the learner (with the
 * enrolment ID) or refuses (with the reason), template da_enrolment_result, To the Finance team while
 * the template's To is empty, Cc the Operations team. Once per application and result.
 * Pure: no database.
 */

export type DaEnrolmentOutcome =
  | { kind: 'enrolled'; enrolmentId: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'details_needed'; reason: string };

/** What a pipeline result says about the enrolment; null when TPGateway was not asked (or skipped). */
export function daEnrolmentOutcome(result: { skipped?: boolean; enrolmentId?: string | null; failedStep?: string | null; error?: string | null }): DaEnrolmentOutcome | null {
  if (result.skipped) return null;
  const id = String(result.enrolmentId || '').trim();
  if (id) return { kind: 'enrolled', enrolmentId: id };
  if (result.failedStep === 'enrolment') return { kind: 'refused', reason: String(result.error || 'TPGateway did not accept the enrolment') };
  if (result.failedStep === 'identity') return { kind: 'details_needed', reason: String(result.error || 'Learner details are missing') };
  return null;
}

/** One email per application and result: an enrolment ID, or a refusal reason. */
export function daEnrolmentResultKey(applicationId: string, outcome: DaEnrolmentOutcome): string {
  const what = outcome.kind === 'enrolled' ? outcome.enrolmentId.toUpperCase() : outcome.reason.trim().toLowerCase().slice(0, 120);
  return `da_enrolment_result:${applicationId}:${outcome.kind}:${what}`;
}

export function daEnrolmentSummary(outcome: DaEnrolmentOutcome): string {
  if (outcome.kind === 'enrolled') return `enrolled (${outcome.enrolmentId})`;
  if (outcome.kind === 'refused') return 'refused by TPGateway';
  return 'not enrolled: learner details needed';
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The funding facts Finance and Operations check with the enrolment (user rule, 2026-12-21). */
export interface DaEnrolmentFunding {
  grants: { id: string; amount?: number | null; scheme?: string | null; status?: string | null }[];
  skillsFutureCredit?: number | null;
  claimId?: string | null;
}
const dollars = (n?: number | null) => (n && n > 0 ? `S$${n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '');

/** The grant and SkillsFuture Credit lines of the email, as plain text pairs. */
export function daFundingLines(funding: DaEnrolmentFunding): [string, string][] {
  const grants = funding.grants.filter((g) => String(g.id || '').trim());
  const sfc = Number(funding.skillsFutureCredit) || 0;
  const claim = String(funding.claimId || '').trim();
  return [
    ['SSG grant', grants.length
      ? grants.map((g) => [g.id, [g.scheme, dollars(g.amount), g.status].filter(Boolean).join(', ')].filter(Boolean).join(' (') + ([g.scheme, dollars(g.amount), g.status].some(Boolean) ? ')' : '')).join('; ')
      : 'Not issued by SSG yet'],
    ['SkillsFuture Credit', sfc > 0 ? `${dollars(sfc)}, ${claim ? `claim ID ${claim}` : 'no claim ID yet'}` : claim ? `Claim ID ${claim}` : 'Not used'],
  ];
}

/** The {RESULT} block: a coloured box with a heading and, when enrolled, one labelled row per fact. */
export function daEnrolmentResultHtml(outcome: DaEnrolmentOutcome, funding?: DaEnrolmentFunding): string {
  const box = (border: string, background: string, inner: string) =>
    `<div style="margin:14px 0;padding:12px 16px;border-left:4px solid ${border};background:${background};">${inner}</div>`;
  if (outcome.kind === 'enrolled') {
    const rows: [string, string][] = [['Enrolment ID', outcome.enrolmentId], ...(funding ? daFundingLines(funding) : [])];
    const cell = 'padding:3px 0;font-size:14px;vertical-align:top;';
    return box('#047857', '#ecfdf5', [
      '<div style="font-weight:bold;color:#047857;margin-bottom:6px;">Enrolled on TPGateway</div>',
      '<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">',
      ...rows.map(([k, v]) => `<tr><td style="${cell}padding-right:16px;color:#4b5563;white-space:nowrap;">${esc(k)}</td><td style="${cell}color:#1f2937;">${esc(v)}</td></tr>`),
      '</table>',
    ].join(''));
  }
  const head = outcome.kind === 'refused' ? 'TPGateway refused the enrolment' : 'Not enrolled yet: the learner is asked for the missing details (SWDA Personal Form)';
  return box('#b91c1c', '#fef2f2', `<div style="font-weight:bold;color:#b91c1c;margin-bottom:6px;">${head}</div><div>${esc(outcome.reason)}</div>`);
}

/**
 * Report only what this run changed: a learner enrolled now (no real enrolment ID before), or a
 * refusal that is new (not the same status and error as before). An application processed again
 * with the same result is not emailed again, and old results are not emailed after a deploy.
 */
export function daEnrolmentResultIsNew(
  before: { enrolmentId: string | null; status: string | null; error: string | null } | null,
  result: { finalStatus?: string | null; error?: string | null },
  outcome: DaEnrolmentOutcome,
): boolean {
  if (!before) return true;
  if (outcome.kind === 'enrolled') return !String(before.enrolmentId || '').trim();
  return !(String(before.status || '') === String(result.finalStatus || '') && String(before.error || '') === String(result.error || ''));
}
