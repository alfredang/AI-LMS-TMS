/**
 * Direct Application escalation: when the automation stops and an admin must act (user rule, 2026-12-15).
 *
 * The Fetch & Enrol Direct Applications job (lib/directApplicationAutomation.ts, 9 AM, noon,
 * 3 PM and 6 PM SGT) pulls the applications TPGateway confirmed (Instant Confirm), enrols each
 * learner on SSG, puts them in the TMS class (so the class shows on the Admin Calendar), adds
 * them to the class's Google Calendar event and, when the tenant switches it on, invoices them.
 * Each decision point below is where the job cannot go on by itself. After every scheduled run
 * one email lists the points that need an admin, with what to do.
 *
 * Recipients are the job's Recipients on the Scheduler page (scheduler_config.alert_recipients
 * of auto_retrieve_enrol_direct_applications): the first address is To, the others are Cc; else
 * env DA_ESCALATION_RECIPIENTS. Never hardcode a tenant's staff here. An issue is emailed at most
 * once a day (da_escalation_log): the first run of the day lists everything still open, later
 * runs only what is new. No email when nothing needs an admin.
 *
 * Pure module (no DB import): the queries and the send are in ./directApplicationEscalation.ts.
 */

export const DA_ESCALATION_RECIPIENTS_ENV = 'DA_ESCALATION_RECIPIENTS';

export type DaEscalationKind =
  | 'fetch_failed'
  | 'import_failed'
  | 'missing_id'
  | 'enrolment_refused'
  | 'class_missing'
  | 'not_on_calendar'
  | 'later_step_failed'
  | 'cancellation_cleanup';

/** The decision points, in the order the flow reaches them. Shown in the email and the Workflow Guide. */
export const DA_ESCALATION_POINTS: Record<DaEscalationKind, { decision: string; title: string; action: string }> = {
  fetch_failed: {
    decision: 'Could the TMS read TPGateway?',
    title: 'TPGateway could not be read',
    action: 'Check the SSG API credentials and certificate in Company Settings, then press Sync now on Retrieve Direct Application.',
  },
  import_failed: {
    decision: 'Could the application be saved?',
    title: 'Application could not be saved in the TMS',
    action: 'Open Direct Applications, look for a duplicate of this learner on the same class, fix it and sync again.',
  },
  missing_id: {
    decision: 'Does the application have the learner\'s NRIC / ID?',
    title: 'No NRIC / ID, so SSG enrolment cannot start',
    action: 'Get the learner\'s NRIC / FIN from the learner, enter it on the application in Direct Applications and press Retry.',
  },
  enrolment_refused: {
    decision: 'Did SSG accept the enrolment (after retries)?',
    title: 'SSG refused the enrolment',
    action: 'Read the SSG error, correct the learner or class details (or enrol the learner on TPGateway), then press Retry on the application.',
  },
  class_missing: {
    decision: 'Is the class in the TMS?',
    title: 'Learner enrolled on SSG, but the class is not in the TMS',
    action: 'Create or import the class (course run) in the TMS, so it shows on the Admin Calendar, then press Retry on the application.',
  },
  not_on_calendar: {
    decision: 'Is the learner on the class\'s Google Calendar event?',
    title: 'Learner not on the class\'s Google Calendar event',
    action: 'Open the class on the Admin Calendar and run Sync Google Calendar (or Sync all to Google Calendar). Check the Google sign-in in Company Settings if it fails again.',
  },
  later_step_failed: {
    decision: 'Did the invoice and billing steps finish?',
    title: 'Enrolled, but an invoice or billing step failed',
    action: 'Read the error (for example a QuickBooks item that does not exist), fix it in QuickBooks or Finance, then generate the invoice from Consolidated Finance.',
  },
  cancellation_cleanup: {
    decision: 'Did the TMS clean up a TPGateway cancellation?',
    title: 'Cancelled on TPGateway, but the clean-up did not finish',
    action: 'A paid invoice needs a finance review (refund or credit note); a calendar error means removing the learner from the class\'s Google Calendar event by hand.',
  },
};

export const DA_ESCALATION_ORDER = Object.keys(DA_ESCALATION_POINTS) as DaEscalationKind[];

export interface DaEscalationItem {
  kind: DaEscalationKind;
  applicationId?: string | null;
  learner?: string | null;
  course?: string | null;
  runId?: string | null;
  startDate?: string | null; // YYYY-MM-DD
  detail?: string | null;
}

/** One key per issue: an issue is emailed at most once per day. */
export function escalationKey(item: DaEscalationItem): string {
  return `${item.kind}:${item.applicationId || (item.detail || '').slice(0, 120)}`;
}

/** Same issue listed once (several runs can report the same row). */
export function dedupeEscalations(items: DaEscalationItem[]): DaEscalationItem[] {
  const seen = new Map<string, DaEscalationItem>();
  for (const item of items) if (!seen.has(escalationKey(item))) seen.set(escalationKey(item), item);
  return [...seen.values()];
}

export const splitRecipients = (s?: string | null): string[] =>
  Array.from(new Set(String(s ?? '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)));

/** Errors the run report carries that no database row can show. */
export function escalationsFromRunErrors(
  errors: { applicationId?: string; step: string; message: string }[], status?: string,
): DaEscalationItem[] {
  const out: DaEscalationItem[] = [];
  const fetchMessages = errors.filter((e) => e.step === 'fetch' || e.step === 'interrupted').map((e) => e.message);
  if (status === 'failed') fetchMessages.push(...errors.filter((e) => e.step !== 'import').map((e) => `${e.step}: ${e.message}`));
  if (fetchMessages.length) {
    out.push({ kind: 'fetch_failed', detail: [...new Set(fetchMessages)].join(' | ').slice(0, 600) });
  }
  for (const e of errors) {
    if (e.step === 'import' && e.applicationId && !/processing; source update deferred/i.test(e.message)) {
      out.push({ kind: 'import_failed', applicationId: e.applicationId, detail: e.message });
    }
  }
  return out;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function displayDate(ymd?: string | null): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return '';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** The escalation email, or null when nothing needs an admin. */
export function buildDaEscalationEmail(input: { items: DaEscalationItem[]; siteUrl?: string }): { subject: string; html: string } | null {
  const items = dedupeEscalations(input.items);
  if (!items.length) return null;
  const th = 'style="text-align:left;background:#f3f4f6;padding:6px 8px;border:1px solid #d1d5db;"';
  const td = 'style="padding:6px 8px;border:1px solid #d1d5db;vertical-align:top;"';
  const table = 'style="border-collapse:collapse;font-size:13px;width:100%;"';
  const sections = DA_ESCALATION_ORDER.map((kind) => {
    const rows = items.filter((i) => i.kind === kind);
    if (!rows.length) return '';
    const point = DA_ESCALATION_POINTS[kind];
    const perRow = rows.some((r) => r.applicationId);
    return `
  <h3 style="margin:18px 0 4px;font-size:15px;">${esc(point.title)} (${rows.length})</h3>
  <p style="margin:0 0 4px;color:#4b5563;">Decision point: ${esc(point.decision)}</p>
  <p style="margin:0 0 8px;"><strong>What to do:</strong> ${esc(point.action)}</p>
  ${perRow ? `<table ${table}>
    <tr><th ${th}>Application</th><th ${th}>Learner</th><th ${th}>Class</th><th ${th}>Starts</th><th ${th}>Detail</th></tr>
    ${rows.map((r) => `<tr><td ${td}>${esc(r.applicationId)}</td><td ${td}>${esc(r.learner)}</td><td ${td}>${r.runId ? `Run ${esc(r.runId)}<br>` : ''}${esc(r.course)}</td><td ${td}>${esc(displayDate(r.startDate))}</td><td ${td}>${esc(r.detail)}</td></tr>`).join('')}
  </table>` : rows.map((r) => `<p style="margin:0 0 6px;padding:6px 8px;border:1px solid #d1d5db;">${esc(r.detail)}</p>`).join('')}`;
  }).join('');
  const counts = DA_ESCALATION_ORDER.map((k) => [k, items.filter((i) => i.kind === k).length] as const).filter(([, n]) => n);
  const subject = `Direct Applications need action: ${counts.map(([k, n]) => `${n} ${DA_ESCALATION_POINTS[k].title.toLowerCase()}`).join('; ')}`.slice(0, 200);
  const site = (input.siteUrl || '').replace(/\/+$/, '');
  const html = `
<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">
  <p>Hello,</p>
  <p>The Direct Application automation could not finish the items below by itself. Each one needs an admin.</p>
  ${sections}
  <p style="margin-top:18px;">${site ? `Open Direct Applications on the TMS: <a href="${esc(site)}">${esc(site)}</a>. ` : ''}An item leaves this list once it is fixed.</p>
  <p style="color:#6b7280;font-size:12px;">Sent by the TMS after the Fetch &amp; Enrol Direct Applications job (9 AM, noon, 3 PM and 6 PM). Each open item is sent at most once a day.</p>
</div>`;
  return { subject, html };
}
