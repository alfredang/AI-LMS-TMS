/**
 * The ticks before the Cancel column of Upcoming Enrolment and New Enrolment (user requests, 2026-12-25):
 * Enrol, Grant, AC (Admin Calendar), GC (Google Calendar) and the three QuickBooks invoices, INV1 net fee,
 * INV2 grant, INV3 SkillsFuture Credit. A tick says what the records hold. Hovering it shows the key facts,
 * one per line: the ID, the amount and the payment status ("SFC Claim ID, SFC Amount, SFC Payment Status").
 * A fact the TMS does not hold is said to be not recorded, never guessed.
 * Pure: no database, no Google, no QuickBooks. Read by ./enrolmentTicks.ts, drawn by
 * components/admin/EnrolmentTicks.tsx.
 */
export type InvoiceKind = 'net' | 'grant' | 'sfc';
/** Where the TMS keeps an invoice: the billing row, the Direct Application, the Personal Form, the Company Application or the SFEC claim. */
export type InvoiceSource = 'billing' | 'direct' | 'form' | 'company' | 'sfec';
export interface FoundInvoice { kind: InvoiceKind; id: string | null; docNumber: string | null; source: InvoiceSource }
export interface FoundGrant { id: string; status: string | null; amount: string | null; received?: boolean }
/** The SkillsFuture Credit claim, with SSG's status of it and Finance's record of the payment. */
export interface FoundClaim { id: string | null; amount: string | null; status: string | null; paid: boolean; paidOn: string | null }

export const TICK_LEGEND: Array<{ code: string; meaning: string }> = [
  { code: 'Enrol', meaning: 'Enrolled on TPGateway' },
  { code: 'Grant', meaning: 'SSG grant' },
  { code: 'AC', meaning: 'Admin Calendar' },
  { code: 'GC', meaning: 'Google Calendar' },
  { code: 'INV1', meaning: 'Invoice for Net Fee' },
  { code: 'INV2', meaning: 'Invoice for Grant' },
  { code: 'INV3', meaning: 'Invoice for SFC (SkillsFuture Credit)' },
];

export interface TickFact { label: string; value: string }
/** `note`: why the tick is off, or what to do about it. */
export interface Tick { on: boolean; facts: TickFact[]; note?: string }
/** The tip as one sentence, for a screen reader. */
export const tickText = (t: Tick): string => [...t.facts.map((f) => `${f.label}: ${f.value}`), t.note].filter(Boolean).join('. ');

const text = (v: unknown): string => String(v ?? '').trim();
/** Facts with a value only. */
const facts = (...pairs: Array<[string, string | null | undefined | false]>): TickFact[] =>
  pairs.filter(([, value]) => value).map(([label, value]) => ({ label, value: value as string }));
/** "$350.00", or nothing when there is no amount above zero. */
export const money = (v: unknown): string => {
  const n = Number(v);
  return text(v) && Number.isFinite(n) && n > 0 ? `$${n.toFixed(2)}` : '';
};
const NOT_RECORDED = 'Not recorded';

export const isInvoiceRef = (v: unknown): boolean => !!text(v) && !/^(manual|n\/a|-)$/i.test(text(v));

/** Each invoice once: the billing row, the application and the form can all name the same one. */
export function distinctInvoices(found: FoundInvoice[]): FoundInvoice[] {
  const out: FoundInvoice[] = [];
  for (const f of found) {
    const id = isInvoiceRef(f.id) ? text(f.id) : null;
    const docNumber = isInvoiceRef(f.docNumber) ? text(f.docNumber) : null;
    if (!id && !docNumber) continue;
    // The grant invoice's number can sit in the learner invoice's column of an older billing row.
    const kind: InvoiceKind = f.kind === 'net' && /^GRN-/i.test(docNumber || '') ? 'grant' : f.kind;
    const same = out.find((o) => o.kind === kind
      && ((id && o.id === id) || (docNumber && o.docNumber?.toUpperCase() === docNumber.toUpperCase())));
    if (same) {
      same.id = same.id || id;
      same.docNumber = same.docNumber || docNumber;
    } else {
      out.push({ kind, id, docNumber, source: f.source });
    }
  }
  return out;
}

/**
 * To show, not to cancel by: the application holds a QuickBooks ID and the billing row a number, so with one
 * of each and nothing else of the kind they are read as one invoice. A cancellation still settles both
 * references, and shows them as one only when both are done.
 */
export function shownInvoices(invoices: FoundInvoice[]): Array<{ invoice: FoundInvoice; parts: FoundInvoice[] }> {
  const pairOf = (kind: InvoiceKind) => {
    const all = invoices.filter((i) => i.kind === kind);
    const byId = all.find((i) => i.id && !i.docNumber);
    const byNumber = all.find((i) => i.docNumber && !i.id);
    return all.length === 2 && byId && byNumber ? { all, invoice: { ...byId, docNumber: byNumber.docNumber } } : null;
  };
  return invoices.flatMap((i) => {
    const pair = pairOf(i.kind);
    if (!pair) return [{ invoice: i, parts: [i] }];
    return pair.all[0] === i ? [{ invoice: pair.invoice, parts: pair.all }] : [];
  });
}

/** The invoice's number as Finance sees it, else its QuickBooks ID. */
export const invoiceName = (i: { id: string | null; docNumber: string | null }): string => i.docNumber || `QuickBooks ID ${i.id}`;

const closed = (status: unknown): boolean => /cancel|reject|withdrawn|lapsed|refund/i.test(text(status));
/** A grant SSG cancelled or refused is no grant. */
const inForce = (grants: FoundGrant[]): FoundGrant[] => grants.filter((g) => !closed(g.status));

/** SSG pays a claim after the class, so an upcoming learner's is normally still pending. */
export function sfcPaymentStatus(claim: FoundClaim | null): string {
  const status = text(claim?.status);
  if (closed(status)) return status;
  if (claim?.paid || /^(paid|disbursed)$/i.test(status)) return claim?.paidOn ? `Paid on ${dateText(claim.paidOn)}` : 'Paid';
  return status ? `Pending (${status})` : 'No payment on record yet';
}
const dateText = (ymd: string): string => ymd.slice(0, 10).split('-').reverse().join('/');

export function grantPaymentStatus(grants: FoundGrant[]): string {
  if (!grants.length) return '';
  if (grants.every((g) => g.received)) return 'Received';
  return Array.from(new Set(grants.map((g) => (g.received ? 'Received' : text(g.status) || 'No payment on record yet')))).join(', ');
}

export interface InvoiceFacts {
  enrolled: boolean;
  /** Which flow bills the learner; null when none does (enrolled directly on TPGateway). */
  billedBy: 'direct' | 'order' | 'form' | 'company' | null;
  usesSfc: boolean;
  /** Why the billing flow stopped, in its own words. */
  problem?: string | null;
  /** Staff ticked it by hand (no invoice number on record). */
  markedByHand?: boolean;
  netFee?: string | number | null;
  grants?: FoundGrant[];
  /** The course fee subsidy on the Direct Application, shown while SSG has given no grant amount. */
  subsidy?: string | number | null;
  claim?: FoundClaim | null;
}

const FLOW: Record<NonNullable<InvoiceFacts['billedBy']>, string> = {
  direct: 'The Direct Application flow makes it.',
  order: 'The Website Registration flow makes it.',
  form: 'Finance makes it in All Course Runs.',
  company: 'The Company Application flow makes it.',
};

export function invoiceTicks(found: FoundInvoice[], f: InvoiceFacts): Record<InvoiceKind, Tick> {
  const all = shownInvoices(distinctInvoices(found)).map((s) => s.invoice);
  const why = !f.enrolled ? 'No invoice: not enrolled on TPGateway yet.'
    : f.problem ? `No invoice yet. ${f.problem}`
      : f.billedBy ? `No invoice yet. ${FLOW[f.billedBy]}`
        : 'No invoice. The learner was enrolled directly on TPGateway, so no flow bills them: Finance makes it in All Course Runs.';
  const tick = (kind: InvoiceKind, rest: Array<[string, string | null | undefined | false]>): Tick => {
    const names = Array.from(new Set(all.filter((i) => i.kind === kind).map(invoiceName))).join(', ');
    return names ? { on: true, facts: facts(['Invoice ID', names], ...rest) } : { on: false, facts: facts(...rest), note: why };
  };

  // Its payment status is added on the page, from the invoice's balance in QuickBooks (netFeePaymentRule.ts).
  const net = tick('net', [['Net Fee', money(f.netFee)]]);
  if (!net.on && f.markedByHand) Object.assign(net, { on: true, note: 'Ticked by hand: no invoice number on record.' });

  const grants = inForce(f.grants || []);
  const granted = money(grants.reduce((sum, g) => sum + (Number(g.amount) || 0), 0));
  const grant = tick('grant', [
    ['Grant Amount', granted], ['Subsidy on Application', !granted && money(f.subsidy)],
    ['Grant Payment Status', grantPaymentStatus(grants)]]);

  const claim = f.claim || null;
  const uses = f.usesSfc || all.some((i) => i.kind === 'sfc');
  const sfc: Tick = uses ? tick('sfc', [
    ['SFC Claim ID', text(claim?.id) || NOT_RECORDED],
    ['SFC Amount', money(claim?.amount) || NOT_RECORDED],
    ['SFC Payment Status', sfcPaymentStatus(claim)]])
    : { on: false, facts: [], note: 'Not needed: no SkillsFuture Credit on record.' };
  return { net, grant, sfc };
}

/** Every grant in force. A cancelled or refused one leaves the tick off and is still shown. */
export function grantTick(grants: FoundGrant[], enrolled: boolean, subsidy?: string | number | null): Tick {
  const live = inForce(grants);
  const shown = live.length ? live : grants;
  const applied = shown.some((g) => money(g.amount)) ? [] : facts(['Subsidy on Application', money(subsidy)]);
  const lines = shown.flatMap((g) => facts(
    ['Grant ID', g.id], ['Grant Amount', money(g.amount) || NOT_RECORDED], ['Grant Status', g.received ? 'Received' : text(g.status)])).concat(applied);
  if (live.length) return { on: true, facts: lines };
  if (grants.length) return { on: false, facts: lines, note: 'No grant in force.' };
  return { on: false, facts: applied, note: enrolled ? 'No grant on record. Use Sync Grants after SSG issues it.' : 'Not enrolled on TPGateway yet.' };
}

export function enrolTick(row: { enrolmentId: unknown; date?: string | null; status?: string | null }): Tick {
  const id = text(row.enrolmentId);
  return id ? { on: true, facts: facts(['Enrolment ID', id], ['Enrolment Date', text(row.date)], ['Status', text(row.status)]) }
    : { on: false, facts: [], note: 'Not enrolled on TPGateway yet.' };
}

export const adminCalendarTick = (on: boolean, help?: string | null): Tick =>
  on ? { on: true, facts: facts(['Admin Calendar', 'Class and learner shown']) }
    : { on: false, facts: facts(['Admin Calendar', 'Not shown']), note: text(help) || undefined };

export type GoogleState = 'on' | 'partly' | 'off' | 'no_event' | 'unknown';
export interface GoogleAnswer { state: GoogleState; missing: string[] }
export interface LiveGuests { days: string[]; events: Array<{ date: string; emails: string[] }> }

/** Is the learner a guest of the class's Google event on each class day still to come? null: Google could not be read. */
export function googleAnswer(live: LiveGuests | null, emails: string[], today: string): GoogleAnswer {
  if (!live) return { state: 'unknown', missing: [] };
  if (!live.events.length) return { state: 'no_event', missing: [] };
  const mine = new Set(emails.map((e) => text(e).toLowerCase()).filter(Boolean));
  const isGuest = (ev: { emails: string[] }) => ev.emails.some((e) => mine.has(text(e).toLowerCase()));
  const days = Array.from(new Set(live.days)).filter((d) => d >= today).sort();
  if (!days.length) return { state: live.events.some(isGuest) ? 'on' : 'off', missing: [] };
  const missing = days.filter((d) => !live.events.some((ev) => ev.date === d && isGuest(ev)));
  return { state: !missing.length ? 'on' : missing.length === days.length ? 'off' : 'partly', missing };
}

export function googleTick(g: GoogleAnswer): Tick {
  const say = (value: string, note?: string): Tick => ({ on: g.state === 'on', facts: facts(['Google Calendar', value]), note });
  switch (g.state) {
    case 'on': return say("Learner is on the class's event");
    case 'partly': return say(`Learner is missing on ${g.missing.map(dateText).join(', ')}`, 'Use Sync Admin Calendar.');
    case 'off': return say("Learner is not on the class's event", 'Use Sync Admin Calendar.');
    case 'no_event': return say('The class has no event yet', 'Use Sync Admin Calendar.');
    default: return say('Could not be read', 'Press Refresh to try again.');
  }
}
