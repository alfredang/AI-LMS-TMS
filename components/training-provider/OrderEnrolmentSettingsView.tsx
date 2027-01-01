import React, { useCallback, useEffect, useState } from 'react';
import { receiptDetailsHtml } from '@lib/finance/paymentReceiptRule';
import { getApiUrl } from '@/lib/urlHelpers';
import { renderOrderEmail, type OrderEmailKey } from '@lib/orderIntake/orderIntakeRule';

/**
 * Training Provider → Order Enrolment Emails. The storefront order → SWDA enrolment flow
 * (lib/orderIntake): its on/off switches, the Google Drive folder for supporting documents,
 * the three email templates with their To and Cc lists, and the recent orders.
 * The flow itself is drawn in SOP → Admin → Website Course Registration.
 */
interface Template { subject: string; body: string; to: string; cc: string; saved: boolean }
interface Settings { enabled: boolean; autoEnrol: boolean; autoCreateRun: boolean; driveParentFolderId: string; daIdFormEnabled: boolean; orderInvoiceEnabled?: boolean; orderInvoiceFrom?: string | null; daInvoiceEmailEnabled?: boolean; daInvoiceEmailFrom?: string | null; daInvoiceIdSyncEnabled?: boolean }
interface Order {
  id: string; order_number: string | null; course_code: string; course_title: string | null; start_date: string | null;
  sponsorship: 'self' | 'company' | 'unknown'; buyer_name: string | null; buyer_email: string | null; quantity: number;
  state: string; last_error: string | null; course_run_id: string | null; created_at: string;
}
interface Overview {
  settings: Settings;
  templates: Record<OrderEmailKey, Template>;
  labels: Record<OrderEmailKey, { title: string; sentTo: string; when: string }>;
  variables: Record<OrderEmailKey, string[]>;
  defaults: Record<OrderEmailKey, { subject: string; body: string }>;
  groups: Record<OrderEmailKey, 'order' | 'da' | 'all'>;
  staffKeys: OrderEmailKey[];
  daInvoiceEmail: { cc: string; autoSend: boolean; autoInvoice: boolean };
  supportingFolderName: string;
  warnings: string[];
  orders: Order[];
}

const KEYS: OrderEmailKey[] = ['swda_form_request', 'company_form_request', 'ibf_form_request', 'ibf_company_form_request', 'staff_form_data', 'company_docs_folder', 'order_enrolment_result', 'order_review_alert', 'order_sfc_proforma', 'order_invoice_learner', 'order_invoice_finance', 'da_swda_form_request', 'da_escalation_alert', 'da_flow_stopped', 'da_cancellation_finance', 'da_invoice_learner', 'da_invoice_finance', 'da_enrolment_result', 'workflow_stopped', 'ca_sfec_apply_guide', 'ca_sfec_claim_staff', 'ca_sfec_invoice_company', 'ca_sfec_invoice_finance', 'withdrawal_sfc_cancelled', 'enrolment_cancelled_finance', 'payment_receipt_learner', 'certificate_request_review', 'learner_cancellation', 'learner_withdrawal', 'calendar_update_failed'];
const GROUPS: { id: 'order' | 'da' | 'all'; title: string }[] = [
  { id: 'order', title: 'Website order flow' },
  { id: 'da', title: 'Direct Application flow' },
  { id: 'all', title: 'Every workflow' },
];
const TAB_LABEL: Record<OrderEmailKey, string> = {
  swda_form_request: 'SWDA Personal Form', company_form_request: 'Company SWDA Form', ibf_form_request: 'IBF Personal Form', ibf_company_form_request: 'IBF Company Form', staff_form_data: 'Form Data to Staff', company_docs_folder: 'Documents Folder to Company', order_enrolment_result: 'Enrolment Result to Finance', order_review_alert: 'Needs Attention Alert',
  order_sfc_proforma: 'Proforma for SFC Claim (order)', order_invoice_learner: 'Invoice to Learner (order)', order_invoice_finance: 'Grant and SFC Invoices to Finance (order)',
  da_swda_form_request: 'SWDA Personal Form (no NRIC)', da_escalation_alert: 'Escalation Alert', da_flow_stopped: 'Flow Stopped Alert', da_cancellation_finance: 'Cancelled: Invoices to Finance',
  da_invoice_learner: 'Invoice to Learner', da_invoice_finance: 'Grant and SFC Invoices to Finance', workflow_stopped: 'Workflow Stopped Alert',
  ca_sfec_invoice_company: 'SFEC: Net Fee Invoice to Company', ca_sfec_invoice_finance: 'SFEC Invoice to Finance',
  da_enrolment_result: 'Enrolment Result to Finance', ca_sfec_apply_guide: 'SFEC: How to Claim (Company)', ca_sfec_claim_staff: 'SFEC: Claim to Finance',
  withdrawal_sfc_cancelled: 'Withdrawal: SFC Claim Cancelled',
  enrolment_cancelled_finance: 'Enrolment Cancelled to Finance',
  learner_cancellation: 'Cancellation to the Learner',
  learner_withdrawal: 'Withdrawal to the Learner',
  payment_receipt_learner: 'Payment Receipt to Learner',
  attendance_tally_followup: 'Attendance Does Not Tally: Trainer Follow-up',
  asr_signature_reminder: 'ASR Not Signed: Reminder to Trainer',
  certificate_request_review: 'Certificate Request to Follow Up',
  calendar_update_failed: 'Google Calendar Not Updated',
};
const STATE: Record<string, { label: string; chip: string }> = {
  received: { label: 'Received', chip: 'bg-info-bg text-info' },
  class_pending: { label: 'Course run being created', chip: 'bg-warning-bg text-warning' },
  form_sent: { label: 'Form emailed', chip: 'bg-info-bg text-info' },
  form_submitted: { label: 'Form received', chip: 'bg-info-bg text-info' },
  enrolled: { label: 'Enrolled', chip: 'bg-success-bg text-success' },
  review: { label: 'Needs attention', chip: 'bg-danger-bg text-danger' },
  cancelled: { label: 'Order cancelled', chip: 'bg-surface-elevated text-on-surface-secondary' },
  skipped: { label: 'Not a funded course', chip: 'bg-surface-elevated text-on-surface-secondary' },
};
const SPONSOR: Record<Order['sponsorship'], string> = { self: 'Self', company: 'Company', unknown: 'Not stated' };
/** Sample values for the Needs Attention alert, whose {SUMMARY} and {ITEMS} differ from the Direct Application alert's. */
const FINANCE_SAMPLE: Record<string, string> = {
  SUMMARY: '2 invoices cancelled in QuickBooks',
  ITEMS: '<p><em>[A table of the invoices: which invoice, its number, and Cancelled or Not cancelled with the reason]</em></p>',
};
const CANCELLED_SAMPLE: Record<string, string> = {
  SUMMARY: 'everything cancelled', ENROLMENT_ID: 'ENR-2612-000001', SPONSORSHIP: 'Self-sponsored', LEARNER_EMAIL: 'learner@example.com',
  CLASS_MODE: 'Physical', CLASS_VENUE: 'Your training centre', TRAINER_NAME: 'John Lee', CANCELLED_BY: 'Jane Lim',
  ITEMS: '<p><em>[A table: TPGateway enrolment, class, Google Calendar, SkillsFuture Credit claim, each invoice and the SSG grant, with its number and result]</em></p>',
};
const LEARNER_CANCELLATION_SAMPLE: Record<string, string> = {
  WHAT_CANCELLED: 'your class, and with it your enrolment,', ENROLMENT_ID: 'ENR-2701-000001',
  CANCELLED_ITEMS: '<p><em>[A table: the course run ID, enrolment ID, SkillsFuture Credit claim ID, grant ID and each invoice number that was cancelled]</em></p>',
  NEW_DATES: '<ul><li>Mon, 8 Mar 2027</li><li>Sat, 20 Mar 2027</li></ul>',
  COURSE_LINK: '<p><em>[A "Choose a new date" button to the course page on the website]</em></p>',
};
const LEARNER_WITHDRAWAL_SAMPLE: Record<string, string> = {
  ENROLMENT_ID: 'ENR-2701-000001', CANCELLED_ITEMS: LEARNER_CANCELLATION_SAMPLE.CANCELLED_ITEMS,
  CLAIM_NOTE: '<p><em>[Only when a SkillsFuture Credit claim was cancelled: a new claim is needed for another class]</em></p>',
  REFUND_DETAILS: '<p><em>[A table: order number, nett amount paid, SkillsFuture Credit claimed and the refund requested, as given on the form]</em></p>',
  OTHER_DATES: '<p><em>[The next dates of the course and a button to its page on the website; left out when there are none]</em></p>',
};
const CERTIFICATE_REQUEST_SAMPLE: Record<string, string> = {
  LEARNER_EMAIL: 'learner@example.com', REASON: 'Minimum attendance not met (50% recorded, 60% required).',
  ITEMS: '<p><em>[A table: the learner, email, course title, code and dates as typed on the form, and why the certificate was not sent]</em></p>',
};
const INVOICE_SAMPLE: Record<string, string> = {
  INVOICE_NUMBER: 'TC26-1216-050178', ENROLMENT_ID: 'ENR-2612-050178', GRANT_ID: 'GRN-2612-086128', SFC_CLAIM_ID: '2005163226',
  NET_FEE: '$0.00', LEARNER_INVOICE_NUMBER: 'TC26-1216-050178', APPLICATION_ID: 'CA-2612-001400',
  PAYMENT_NOTE: 'Net fee of $312.00 paid on TPGateway. No further payment is needed.',
  INVOICE_DETAILS: '<p><em>[A table: invoice number, SSG enrolment ID, grant ID, SkillsFuture Credit claim ID, course fee, GST, funding, SkillsFuture Credit and the net fee payable]</em></p>',
  ITEMS: '<p><em>[A table of the attached invoices: grant invoice and SkillsFuture Credit invoice, with number, SSG reference and amount]</em></p>',
};
const RECEIPT_SAMPLE: Record<string, string> = {
  RECEIPT_NUMBER: 'TC26-1229-166607-R4821', INVOICE_NUMBER: 'TC26-1229-166607', ENROLMENT_ID: 'ENR-2612-166607', AMOUNT_PAID: 'S$327.00', PAYMENT_DATE: '29 Dec 2026',
  RECEIPT_LINK: '#',
  RECEIPT_DETAILS: receiptDetailsHtml({ receiptNo: 'TC26-1229-166607-R4821', invoiceNo: 'TC26-1229-166607', amount: 327, date: '2026-12-29', method: 'PayNow', enrolmentId: 'ENR-2612-166607' }),
};
const REVIEW_SAMPLE: Record<string, string> = {
  SUMMARY: '2 orders stopped', OPEN_COUNT: '2', ORDERS_LINK: '#',
  ITEMS: '<p><em>[A table of the stopped orders: order, buyer, course, class date, who pays and why it stopped]</em></p>',
};
const SAMPLE: Record<string, string> = {
  LEARNER_NAME: 'Tan Mei Ling', CONTACT_NAME: 'Jane Lim', COURSE_TITLE: 'Cyber Security Awareness Course', COURSE_CODE: 'TGS-2020503626',
  COURSE_DATES: '26 May 2027 – 27 May 2027', COURSE_RUN_ID: '1234567', ORDER_NUMBER: '100012345', FORM_LINK: '#',
  APPLICATION_ID: 'APP-0000000001', FORM_QR: '<div style="width:200px;height:200px;border:1px dashed #9ca3af;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#6b7280;font-size:12px;">QR code of the form</div>',
  COMPANY_NAME: 'Your company name', COMPANY_SHORT_NAME: 'Your company', COMPANY_EMAIL: 'enquiry@example.com', COMPANY_PHONE: '6000 0000',
  SPONSORSHIP: 'Company-sponsored', ENROLMENT_RESULT: 'Not enrolled yet: 2 learner(s) wait for document verification.',
  RESULT: '<p><em>[A coloured box: enrolled, with the enrolment ID, SSG grant and SkillsFuture Credit; or refused, with the reason]</em></p>',
  SFC_STEPS: '<p><em>[How to submit the SkillsFuture Credit claim, step by step]</em></p>',
  SFEC_STEPS: '<p><em>[The four Enhanced SFEC steps as cards]</em></p>', SCREENSHOT: '<em>[link to the screenshot]</em>',
  FORM_DATA: '<p><em>[The submitted company and learner details appear here as a table]</em></p>',
  DRIVE_FOLDER_LINK: '<em>[link to the Google Drive folder]</em>',
  SUMMARY: '1 no nric / id; 2 ssg refused the enrolment', OPEN_COUNT: '3', SITE_LINK: '#', FLOW_LINK: '#',
  ITEMS: '<p><em>[One section per decision point: what happened, what to do, and a table of the applications]</em></p>',
  WORKFLOW: 'Pre Class Info Agentic Flow', REASON: 'TPGateway could not be read on the last run: certificate expired', LAST_RUN: '16 Dec 2026, 12:00 (Singapore time)',
};
const fmtDate = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

const Toggle: React.FC<{ label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }> = ({ label, hint, checked, disabled, onChange }) => (
  <label className="flex items-start gap-3">
    <input type="checkbox" className="mt-1 h-4 w-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span><span className="block text-sm font-semibold text-on-surface">{label}</span><span className="block text-xs text-on-surface-secondary">{hint}</span></span>
  </label>
);

const OrderEnrolmentSettingsView: React.FC = () => {
  const [data, setData] = useState<Overview | null>(null);
  const [tab, setTab] = useState<OrderEmailKey>('swda_form_request');
  const [draft, setDraft] = useState<Record<OrderEmailKey, Template> | null>(null);
  const [folder, setFolder] = useState('');
  const [invoiceCc, setInvoiceCc] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const apply = useCallback((d: Overview) => {
    setData(d);
    setDraft(d.templates);
    setInvoiceCc(d.daInvoiceEmail?.cc ?? '');
    setFolder(d.settings.driveParentFolderId ? `https://drive.google.com/drive/folders/${d.settings.driveParentFolderId}` : '');
  }, []);

  useEffect(() => {
    fetch(getApiUrl('/api/training-provider/order-enrolment-settings')).then((r) => r.json())
      .then((d) => (d.success ? apply(d) : setMessage({ type: 'error', text: d.error || 'Could not load the settings.' })))
      .catch(() => setMessage({ type: 'error', text: 'Could not load the settings.' }));
  }, [apply]);

  const send = async (method: 'PUT' | 'POST', body: unknown, ok: string) => {
    setBusy(true); setMessage(null);
    try {
      const res = await fetch(getApiUrl('/api/training-provider/order-enrolment-settings'), {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const d = await res.json();
      if (!res.ok || !d.success) { setMessage({ type: 'error', text: d.error || 'Could not save.' }); return; }
      if (d.templates) apply(d);
      setMessage({ type: 'success', text: ok });
    } catch {
      setMessage({ type: 'error', text: 'Could not save. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (!data || !draft) {
    return <div className="space-y-4"><h2 className="page-title">Order Enrolment Emails</h2><p className="text-sm text-muted">{message?.text || 'Loading…'}</p></div>;
  }
  const t = draft[tab];
  const setT = (field: keyof Template, value: string) => setDraft({ ...draft, [tab]: { ...t, [field]: value } });
  const preview = renderOrderEmail({ subject: t.subject, body: t.body }, tab === 'order_review_alert' ? { ...SAMPLE, ...REVIEW_SAMPLE } : tab === 'da_cancellation_finance' ? { ...SAMPLE, ...FINANCE_SAMPLE }
    : tab === 'enrolment_cancelled_finance' ? { ...SAMPLE, ...CANCELLED_SAMPLE }
    : tab === 'learner_cancellation' ? { ...SAMPLE, ...LEARNER_CANCELLATION_SAMPLE }
    : tab === 'learner_withdrawal' ? { ...SAMPLE, ...LEARNER_WITHDRAWAL_SAMPLE }
    : tab === 'payment_receipt_learner' ? { ...SAMPLE, ...RECEIPT_SAMPLE }
    : tab === 'certificate_request_review' ? { ...SAMPLE, ...CERTIFICATE_REQUEST_SAMPLE }
    : ['da_invoice_learner', 'da_invoice_finance', 'order_invoice_learner', 'order_invoice_finance'].includes(tab) ? { ...SAMPLE, ...INVOICE_SAMPLE } : SAMPLE);
  const staff = data.staffKeys.includes(tab);
  const daAlert = staff && data.groups[tab] !== 'order';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="page-title">Order Enrolment Emails</h2>
        <p className="mt-1 text-sm text-muted">
          When a website order for a funded (TGS) course arrives, the TMS finds or creates the class, emails the enrolment form, enrols the learners on
          TPGateway and emails the form data to staff. The steps are drawn in Agentic Workflows → Admin → Website Course Registration. Every email the
          Direct Application flow sends is listed here too, with its To and Cc lists (Agentic Workflows → Admin → Direct Application Agentic Flow).
        </p>
      </div>

      {message && (
        <div role="status" className={`rounded-md border px-4 py-2 text-sm ${message.type === 'success' ? 'border-success bg-success-bg text-success' : 'border-danger bg-danger-bg text-danger'}`}>
          {message.text}
        </div>
      )}
      {data.warnings.length > 0 && (
        <ul className="space-y-1 rounded-md border border-warning bg-warning-bg px-4 py-3 text-sm text-on-surface">
          {data.warnings.map((w) => <li key={w}>⚠ {w}</li>)}
        </ul>
      )}

      <div className="card">
        <div className="card-header">
          <h3 className="text-lg font-semibold text-on-surface">Flow settings</h3>
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${data.settings.enabled ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning'}`}>
            {data.settings.enabled ? 'ON' : 'OFF'}
          </span>
        </div>
        <div className="card-body space-y-4">
          <Toggle label="Process new website orders automatically" disabled={busy}
            hint="Off: orders are not saved, nobody is emailed and nobody is enrolled. Also switch on the Scheduler job Storefront Orders → Class and SWDA Enrolment."
            checked={data.settings.enabled} onChange={(v) => send('PUT', { settings: { enabled: v } }, v ? 'The flow is on.' : 'The flow is off.')} />
          <Toggle label="Enrol a self-sponsored learner on TPGateway when their form arrives" disabled={busy}
            hint="Off: the form waits in E-Attendance → Enrolment Requests for staff to enrol."
            checked={data.settings.autoEnrol} onChange={(v) => send('PUT', { settings: { autoEnrol: v } }, 'Saved.')} />
          <Toggle label="Create the course run on TPGateway when the class has none" disabled={busy}
            hint="Off: an order whose class is not on TPGateway is marked Needs attention."
            checked={data.settings.autoCreateRun} onChange={(v) => send('PUT', { settings: { autoCreateRun: v } }, 'Saved.')} />
          <Toggle label="Email the SWDA form when a Direct Application has no NRIC / ID" disabled={busy}
            hint="After each Fetch & Enrol Direct Applications run the learner gets the form as a link and a QR code, and one reminder two days later. When they submit it the enrolment carries on by itself. Works on its own, also while website orders are off. Off: the admin is alerted only."
            checked={data.settings.daIdFormEnabled} onChange={(v) => send('PUT', { settings: { daIdFormEnabled: v } }, 'Saved.')} />
          <Toggle label="Add the SkillsFuture claim ID to an issued Direct Application invoice in QuickBooks" disabled={busy}
            hint="The enrolment ID and grant reference are on the invoice when it is made. When TPGateway gives the SkillsFuture Credit claim ID later, it is added as one line to the invoice's SkillsFuture line after each Fetch & Enrol run. No amount changes, no other wording changes, and the learner is not emailed again. Applications of the last 30 days only. Off: an issued invoice is left as it is."
            checked={!!data.settings.daInvoiceIdSyncEnabled} onChange={(v) => send('PUT', { settings: { daInvoiceIdSyncEnabled: v } }, 'Saved.')} />
          <Toggle label="Make the QuickBooks invoices of a self-sponsored website order after enrolment, and email them" disabled={busy}
            hint={`After each self-sponsored learner of a website order is enrolled on TPGateway, the TMS makes their three QuickBooks invoices with the Direct Application invoice code: the learner's invoice at the net fee, the SWDA grant invoice and, when the learner uses SkillsFuture Credit, the SkillsFuture Credit invoice once its claim ID is in (Finance's SFC claim import). The learner then gets their invoice (PDF), Cc the Finance team, and the Finance team gets one email with the grant and SkillsFuture Credit invoices. An enrolment already invoiced (Consolidated Finance, or a Direct Application) is never invoiced again. A step that cannot go on puts the order on Needs attention with a reason starting "QuickBooks invoice". Company orders are billed by the company application invoices as before. Orders saved before the switch was first turned on are never billed${data.settings.orderInvoiceFrom ? ` (on since ${data.settings.orderInvoiceFrom})` : ''}.`}
            checked={!!data.settings.orderInvoiceEnabled} onChange={(v) => send('PUT', { settings: { orderInvoiceEnabled: v } }, 'Saved.')} />
          <Toggle label="Email Direct Application invoices to the learner and the Finance team" disabled={busy}
            hint={`After each Fetch & Enrol run, once per invoice. The learner gets their QuickBooks invoice (PDF) with the SSG enrolment ID, grant ID, SkillsFuture Credit claim ID and the net fee, Cc the Finance team; an invoice whose net fee was paid on TPGateway says so. The Finance team gets one email with the grant invoice and the SkillsFuture Credit invoice. An application that uses SkillsFuture Credit waits for its claim ID; one that does not is sent without it. Applications saved before the switch was first turned on are never emailed${data.settings.daInvoiceEmailFrom ? ` (on since ${data.settings.daInvoiceEmailFrom})` : ''}. While on, QuickBooks does not email the invoice itself.`}
            checked={!!data.settings.daInvoiceEmailEnabled} onChange={(v) => send('PUT', { settings: { daInvoiceEmailEnabled: v } }, 'Saved.')} />
          <div>
            <label htmlFor="oe-folder" className="mb-1 block text-sm font-semibold text-on-surface">Google Drive folder for supporting documents</label>
            <div className="flex flex-wrap gap-2">
              <input id="oe-folder" className="input min-w-0 flex-1" placeholder="https://drive.google.com/drive/folders/…" value={folder} onChange={(e) => setFolder(e.target.value)} />
              <button type="button" className="btn btn-outline" disabled={busy} onClick={() => send('PUT', { settings: { driveParentFolder: folder } }, 'Folder saved.')}>Save folder</button>
            </div>
            <p className="mt-1 text-xs text-on-surface-secondary">
              Paste the link of the parent folder (for example the WSQ projects folder). The TMS creates <strong>{data.supportingFolderName}</strong> inside it, and one folder
              per company and class named <strong>&lt;Course Run ID&gt;_&lt;Company Name&gt;</strong>, where anyone with its link can edit. Do not share the parent folder itself. The folder must be owned by or shared with the TMS Google account.
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header"><h3 className="text-lg font-semibold text-on-surface">Email templates</h3></div>
        <div className="card-body space-y-4">
          {GROUPS.map((g) => (
            <div key={g.id}>
              <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">{g.title}</p>
              <div className="tabs" role="tablist" aria-label={`${g.title} emails`}>
                {KEYS.filter((k) => data.groups[k] === g.id).map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'tab-active' : ''}`} onClick={() => setTab(k)}>{TAB_LABEL[k]}</button>
                ))}
              </div>
            </div>
          ))}
          <h4 className="text-base font-semibold text-on-surface">{data.labels[tab].title}</h4>
          <div className="grid gap-2 text-sm text-on-surface-secondary sm:grid-cols-2">
            <p><span className="font-semibold text-on-surface">Sent to:</span> {data.labels[tab].sentTo}</p>
            <p><span className="font-semibold text-on-surface">When:</span> {data.labels[tab].when}</p>
          </div>
          {staff && (
            <div>
              <label htmlFor="oe-to" className="mb-1 block text-sm font-semibold text-on-surface">To list</label>
              <input id="oe-to" className="input w-full font-mono text-sm" placeholder="name@company.com, name2@company.com" value={t.to} onChange={(e) => setT('to', e.target.value)} />
              <p className="mt-1 text-xs text-on-surface-secondary">
                {tab === 'enrolment_cancelled_finance'
                  ? 'Comma-separated. While this is empty the email goes to the Finance team (Company Setting → Teams). The Operations team is always copied.'
                  : tab === 'certificate_request_review'
                  ? 'Comma-separated. While this is empty the email goes to the Operations team (Company Setting → Teams), which is always copied.'
                  : daAlert
                  ? 'Comma-separated. While this is empty the alert goes to the Escalation Recipients of the Scheduler job Fetch & Enrol Direct Applications (first address To, the others Cc).'
                  : tab === 'order_invoice_finance'
                    ? 'Comma-separated. While this is empty the email goes to the Finance team (Company Setting → Teams).'
                    : 'Comma-separated. With no To address the staff email is not sent.'}
              </p>
            </div>
          )}
          <div>
            <label htmlFor="oe-cc" className="mb-1 block text-sm font-semibold text-on-surface">Cc list <span className="font-normal text-muted">(optional)</span></label>
            <input id="oe-cc" className="input w-full font-mono text-sm" placeholder="name@company.com, name2@company.com" value={t.cc} onChange={(e) => setT('cc', e.target.value)} />
            {!staff && <p className="mt-1 text-xs text-on-surface-secondary">The To address is {tab === 'learner_cancellation' ? 'the learner; the Operations team is added to the Cc. While this Cc list is empty no cancellation email is sent' : tab === 'learner_withdrawal' ? 'the learner; the Finance and Operations teams are added to the Cc. While this Cc list is empty, the list of Cancellation to the Learner is used' : tab === 'ca_sfec_invoice_company' ? 'the company contact of the application' : data.groups[tab] === 'da' ? 'the learner of the application' : tab === 'order_invoice_learner' ? 'the learner on the SWDA Personal form; the Finance team is added to the Cc' : 'the person who placed the order'}.</p>}
          </div>
          <div>
            <label htmlFor="oe-subject" className="mb-1 block text-sm font-semibold text-on-surface">Subject</label>
            <input id="oe-subject" className="input w-full" value={t.subject} onChange={(e) => setT('subject', e.target.value)} />
          </div>
          <div>
            <label htmlFor="oe-body" className="mb-1 block text-sm font-semibold text-on-surface">Body (HTML)</label>
            <textarea id="oe-body" rows={14} className="input w-full font-mono text-sm" value={t.body} onChange={(e) => setT('body', e.target.value)} />
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold text-on-surface-secondary">Variables</p>
            <div className="flex flex-wrap gap-1.5">
              {data.variables[tab].map((v) => <span key={v} className="rounded bg-surface-elevated px-2 py-0.5 font-mono text-xs text-on-surface-secondary">{`{${v}}`}</span>)}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={busy}
              onClick={() => send('PUT', { template: { key: tab, subject: t.subject, body: t.body, to: t.to, cc: t.cc } }, `${TAB_LABEL[tab]} saved.`)}>
              {busy ? 'Saving…' : 'Save template'}
            </button>
            <button type="button" className="btn btn-outline" disabled={busy}
              onClick={() => setDraft({ ...draft, [tab]: { ...t, subject: data.defaults[tab].subject, body: data.defaults[tab].body } })}>
              Reset wording to default
            </button>
            {!t.saved && <span className="self-center text-xs text-muted">Default wording, not saved yet</span>}
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold text-on-surface-secondary">Preview (sample data)</p>
            <div className="rounded-lg border border-default bg-surface p-4">
              <p className="mb-3 text-sm font-bold text-on-surface">Subject: {preview.subject}</p>
              <div className="prose prose-sm max-w-none text-on-surface" dangerouslySetInnerHTML={{ __html: preview.html }} />
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="text-lg font-semibold text-on-surface">Invoice to the learner (Direct Application)</h3>
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${data.daInvoiceEmail.autoSend && data.daInvoiceEmail.autoInvoice ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning'}`}>
            {data.daInvoiceEmail.autoSend && data.daInvoiceEmail.autoInvoice ? 'ON' : 'OFF'}
          </span>
        </div>
        <div className="card-body space-y-3">
          <div className="grid gap-2 text-sm text-on-surface-secondary sm:grid-cols-2">
            <p><span className="font-semibold text-on-surface">Sent to:</span> The learner of the application, with the QuickBooks invoice (net fee) attached</p>
            <p><span className="font-semibold text-on-surface">When:</span> After the QuickBooks invoice is created, when Auto QuickBooks invoice and Auto-send invoice email are on (Admin → Direct Applications)</p>
          </div>
          <p className="text-xs text-on-surface-secondary">
            QuickBooks sends this email, so its subject and wording are the QuickBooks invoice email (QuickBooks → Sales settings → Messages), not a template here.
            {!data.daInvoiceEmail.autoInvoice && ' Auto QuickBooks invoice is off.'}{!data.daInvoiceEmail.autoSend && ' Auto-send invoice email is off, so no invoice is emailed now.'}
          </p>
          <div>
            <label htmlFor="oe-inv-cc" className="mb-1 block text-sm font-semibold text-on-surface">Cc list</label>
            <div className="flex flex-wrap gap-2">
              <input id="oe-inv-cc" className="input min-w-0 flex-1 font-mono text-sm" placeholder="name@company.com, name2@company.com" value={invoiceCc} onChange={(e) => setInvoiceCc(e.target.value)} />
              <button type="button" className="btn btn-outline" disabled={busy} onClick={() => send('PUT', { daInvoiceEmail: { cc: invoiceCc } }, 'Invoice Cc list saved.')}>Save Cc list</button>
            </div>
            <p className="mt-1 text-xs text-on-surface-secondary">Comma-separated. Copied on every Direct Application invoice email.</p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="text-lg font-semibold text-on-surface">Recent orders</h3>
          <span className="text-xs text-muted">Last {data.orders.length}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Order</th><th>Course</th><th>Class</th><th>Sponsor</th><th>Buyer</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data.orders.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted">No website orders received yet.</td></tr>}
              {data.orders.map((o) => {
                const s = STATE[o.state] ?? { label: o.state, chip: 'bg-surface-elevated text-on-surface-secondary' };
                return (
                  <tr key={o.id} className="border-b border-default align-top">
                    <td className="px-3 py-2"><span className="font-semibold">{o.order_number || '—'}</span><br /><span className="text-xs text-muted">{fmtDate(o.created_at)}</span></td>
                    <td className="px-3 py-2">{o.course_title || o.course_code}<br /><span className="text-xs text-muted">{o.course_code}</span></td>
                    <td className="px-3 py-2">{fmtDate(o.start_date)}<br /><span className="text-xs text-muted">{o.course_run_id ? `Run ${o.course_run_id}` : 'No course run yet'}</span></td>
                    <td className="px-3 py-2">{SPONSOR[o.sponsorship]}{o.quantity > 1 ? ` × ${o.quantity}` : ''}</td>
                    <td className="px-3 py-2">{o.buyer_name || '—'}<br /><span className="text-xs text-muted">{o.buyer_email || ''}</span></td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${s.chip}`}>{s.label}</span>
                      {o.last_error && <p className="mt-1 max-w-xs text-xs text-danger">{o.last_error}</p>}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {['review', 'received', 'class_pending', 'form_submitted'].includes(o.state) && (
                        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => send('POST', { action: 'retry', intakeId: o.id }, 'Order checked again.')}>Retry</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default OrderEnrolmentSettingsView;
