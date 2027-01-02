/**
 * Daily check of the due date of every open QuickBooks invoice (user request, 2027-01-02: "make sure the
 * TMS does a regular daily check on this on QB invoices"). Runner: ./invoiceDueDateCheck.ts.
 *
 * The rule itself lives in ./invoiceDueDateRule.ts (company: 30 days after the invoice date; grant: 60 days
 * after the class end; SkillsFuture Credit and Enhanced SFEC: 30 days after the class end; individual: the day
 * before the class start). This file decides which rule an invoice falls under, what its due date should be,
 * and what is told to Finance. The check only reports: it never changes an invoice.
 *
 * Pure: no QuickBooks, no database. Tested in tests/invoice-due-date-check.test.ts.
 */
import { DUE_DATE_RULE_TEXT, dueDateFor, type InvoiceKind } from './invoiceDueDateRule';

export const INVOICE_DUE_DATE_CHECK_TASK_ID = 'check_invoice_due_dates';
export const INVOICE_KINDS: InvoiceKind[] = ['grant', 'sfc', 'individual', 'company'];
export const KIND_LABELS: Record<InvoiceKind, string> = {
  grant: 'Grant (GRN)', sfc: 'SkillsFuture Credit / Enhanced SFEC', individual: 'Individual', company: 'Company',
};

/** An open invoice, as read from QuickBooks. */
export interface OpenInvoice {
  id: string;
  docNumber: string;
  customer: string;
  invoiceDate: string;
  dueDate: string | null;
  balance: number;
  /** Every line description, joined: older invoices name their grant, enrolment or course run only here. */
  text: string;
}

/** A class an invoice may be for. */
export interface ClassDates { runId: string; start: string | null; end: string | null; cancelled: boolean }

export type DueDateIssue = 'too_early' | 'too_late' | 'no_due_date' | 'two_classes' | 'class_not_found';
export const ISSUE_LABELS: Record<DueDateIssue, string> = {
  too_early: 'Due date too early', too_late: 'Due date too late', no_due_date: 'No due date',
  two_classes: 'Two classes on record', class_not_found: 'Class date not found',
};

export interface DueDateFinding {
  invoice: OpenInvoice;
  kind: InvoiceKind;
  issue: DueDateIssue;
  /** What the rule gives; null when it cannot be worked out. */
  expected: string | null;
  classes: ClassDates[];
  note: string;
}

const clean = (v: unknown) => String(v ?? '').trim();

/** GRN- = grant, SFC- and SFEC- = SkillsFuture Credit, the tenant's "individual" customer = individual, anything else a company. */
export function invoiceKind(inv: Pick<OpenInvoice, 'docNumber' | 'customer'>, individualCustomer: string): InvoiceKind {
  const no = clean(inv.docNumber).toUpperCase();
  if (no.startsWith('GRN')) return 'grant';
  if (no.startsWith('SFC') || no.startsWith('SFEC')) return 'sfc';
  return clean(inv.customer).toLowerCase() === clean(individualCustomer).toLowerCase() ? 'individual' : 'company';
}

/** The references an invoice carries, in its number and its lines. */
export function invoiceRefs(inv: Pick<OpenInvoice, 'docNumber' | 'text'>): { grants: string[]; enrolments: string[]; applicationId: string | null; sfecClaimId: string | null; printedRuns: string[] } {
  const no = clean(inv.docNumber).toUpperCase();
  const all = `${no}\n${inv.text}`.toUpperCase();
  const uniq = (re: RegExp, group = 0) => [...new Set([...all.matchAll(re)].map((m) => m[group]))];
  return {
    grants: uniq(/GRN-\d{4}-\d{6}/g),
    enrolments: uniq(/ENR-\d{4}-\d{6}/g),
    applicationId: /^SFC-(CA-\d{4}-\d{6})$/.exec(no)?.[1] ?? null,
    sfecClaimId: /^SFEC-\d{4}-\d+/.exec(no)?.[0] ?? null,
    printedRuns: uniq(/COURSE RUN\s*(?:ID|NO\.?)?\s*[:#]?\s*(\d{6,7})\b/g, 1),
  };
}

/**
 * One invoice against its rule; null when it is right. A learner who changed class can have two classes on
 * record (the TMS keeps two copies of an SSG enrolment and neither is always the newer): a due date that fits
 * either is right, and when none fits and they give different dates Finance is told both, never one of them as fact.
 */
export function checkInvoice(inv: OpenInvoice, kind: InvoiceKind, classes: ClassDates[]): DueDateFinding | null {
  const finding = (issue: DueDateIssue, expected: string | null, note: string): DueDateFinding => ({ invoice: inv, kind, issue, expected, classes, note });
  const possible = new Map<string, string[]>();
  if (kind === 'company') possible.set(dueDateFor(kind, { invoiceDate: inv.invoiceDate }), []);
  else {
    for (const c of classes) {
      if (!(kind === 'individual' ? c.start : c.end)) continue;
      const due = dueDateFor(kind, { classStart: c.start, classEnd: c.end });
      possible.set(due, [...(possible.get(due) ?? []), c.runId]);
    }
  }
  if (!possible.size) return finding('class_not_found', null, 'The TMS has no class date for this invoice, so its due date cannot be checked');
  if (inv.dueDate && possible.has(inv.dueDate)) return null;
  const cancelled = classes.length > 0 && classes.every((c) => c.cancelled) ? '. The class is Cancelled: check whether the invoice should stand before changing its date' : '';
  if (possible.size > 1) {
    return finding('two_classes', null, `${[...possible].map(([due, runs]) => `course run ${runs.join(', ')} gives ${due}`).join('; ')}${cancelled}`);
  }
  const expected = [...possible.keys()][0];
  const issue: DueDateIssue = !inv.dueDate ? 'no_due_date' : inv.dueDate < expected ? 'too_early' : 'too_late';
  return finding(issue, expected, `${DUE_DATE_RULE_TEXT[kind][0].toUpperCase()}${DUE_DATE_RULE_TEXT[kind].slice(1)}${cancelled}`);
}

/** Changes when the finding itself changes, so Finance hears about an invoice once, and again only when something moved. */
export const findingFingerprint = (f: DueDateFinding): string =>
  [f.issue, f.invoice.dueDate ?? '-', f.expected ?? (f.issue === 'two_classes' ? f.note : '-')].join('|');

export interface KindCount { kind: InvoiceKind; open: number; right: number; byIssue: Partial<Record<DueDateIssue, number>> }

export function countByKind(checked: { kind: InvoiceKind; finding: DueDateFinding | null }[]): KindCount[] {
  return INVOICE_KINDS.map((kind) => {
    const mine = checked.filter((c) => c.kind === kind);
    const byIssue: KindCount['byIssue'] = {};
    for (const c of mine) if (c.finding) byIssue[c.finding.issue] = (byIssue[c.finding.issue] ?? 0) + 1;
    return { kind, open: mine.length, right: mine.filter((c) => !c.finding).length, byIssue };
  });
}

/** "1,103 open: 580 right, 497 due date too early" */
export function kindLine(c: KindCount): string {
  const n = (x: number) => x.toLocaleString('en-SG');
  const issues = (Object.keys(ISSUE_LABELS) as DueDateIssue[]).filter((i) => c.byIssue[i]).map((i) => `${n(c.byIssue[i]!)} ${ISSUE_LABELS[i].toLowerCase()}`);
  return `${n(c.open)} open: ${[`${n(c.right)} right`, ...issues].join(', ')}`;
}

export const findingMoney = (list: DueDateFinding[]): number => Math.round(list.reduce((s, f) => s + f.invoice.balance, 0) * 100) / 100;
const money = (v: number) => `S$${v.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Rows of the Excel sheet that goes with the email. */
export const FINDING_HEADERS = ['Invoice No', 'Type', 'Customer', 'Issue', 'Invoice Date', 'Due Date in QuickBooks', 'Due Date by the Rule', 'Open Balance (S$)', 'Course Run', 'Class Dates', 'Note'];
export const findingRow = (f: DueDateFinding): (string | number)[] => [
  f.invoice.docNumber, KIND_LABELS[f.kind], f.invoice.customer, ISSUE_LABELS[f.issue], f.invoice.invoiceDate, f.invoice.dueDate ?? '',
  f.expected ?? '', f.invoice.balance, f.classes.map((c) => c.runId).join(', '),
  f.classes.map((c) => `${c.start ?? '?'} to ${c.end ?? '?'}`).join('; '), f.note,
];

/** Shown in the email body; the Excel file always has all of them. */
export const EMAIL_TABLE_MAX = 30;

/** The email to Finance about the new findings; null when there are none. */
export function buildDueDateEmail(fresh: DueDateFinding[], counts: KindCount[], openFindings: number): { subject: string; html: string } | null {
  if (!fresh.length) return null;
  const n = (x: number) => x.toLocaleString('en-SG');
  const cell = 'padding:6px 10px;border:1px solid #d1d5db;text-align:left;vertical-align:top';
  const row = (cells: string[], tag = 'td') => `<tr>${cells.map((c) => `<${tag} style="${cell}">${c}</${tag}>`).join('')}</tr>`;
  const shown = fresh.slice(0, EMAIL_TABLE_MAX);
  const plural = fresh.length === 1 ? 'invoice' : 'invoices';
  return {
    subject: `Invoice due dates to check: ${n(fresh.length)} ${plural} in QuickBooks`,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
<p>Dear Finance team,</p>
<p>Today's check found <b>${n(fresh.length)} open ${plural}</b> (${money(findingMoney(fresh))}) whose due date in QuickBooks does not follow our rules, or could not be checked. Please correct the due date in QuickBooks. The TMS has not changed any invoice.</p>
${fresh.length > shown.length ? `<p>The first ${shown.length} are below; the attached Excel file lists all ${n(fresh.length)}.</p>` : ''}
<table style="border-collapse:collapse;font-size:13px">${row(['Invoice', 'Type', 'Issue', 'Due in QuickBooks', 'Should be', 'Open balance', 'Note'], 'th')}
${shown.map((f) => row([f.invoice.docNumber, KIND_LABELS[f.kind], ISSUE_LABELS[f.issue], f.invoice.dueDate ?? '-', f.expected ?? '-', money(f.invoice.balance), f.note].map(esc))).join('\n')}</table>
<p><b>The rules</b></p>
<ul>${INVOICE_KINDS.map((k) => `<li>${esc(KIND_LABELS[k])}: ${esc(DUE_DATE_RULE_TEXT[k])}</li>`).join('')}</ul>
<p><b>All open invoices today</b></p>
<ul>${counts.map((c) => `<li>${esc(KIND_LABELS[c.kind])}: ${esc(kindLine(c))}</li>`).join('')}</ul>
<p>${n(openFindings)} in total are still to be corrected, including the ones emailed before. Each invoice is emailed once, and again only if its dates change.</p>
</div>`,
  };
}
