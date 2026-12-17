import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * Agentic Workflows → Finance: the animated flow charts of the Finance workflows (user request, 2026-12-17:
 * "Create a similar visual animated workflows for all the Finance workflows"). Each one is drawn by
 * TrainingDeliveryFlowChart, like Pre Class Info and the Certificate Subflow, and draws what the code does
 * today, not a plan: a step that is not built says so. Change a chart with the code it draws.
 */

/**
 * Proforma Invoice Subflow (user rule, 2026-12-18: "make it simpler and integrate to the SWDA and IBF Personal form"):
 * lib/proforma (proformaRule: fees and the claim check; proformaPdf: the PDF; proformaStore: table proforma_invoice and the
 * signed link /api/public/proforma/<id>), pages/api/public/enrolment-request.ts (actions proforma and claim),
 * lib/ssg/sfcClaimLookup.ts (SSG View Claim Details), lib/services/proformaInvoiceService.ts (an enrolment's proforma:
 * Assign Learners, Auto Create Learners, the 4 AM sweep, Finance Generate), Finance → ProForma Invoice (Send Email).
 */
export const PROFORMA_INVOICE_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'A proforma is needed', hint: 'The Personal form, or an enrolment', nodes: [
    { id: 'p-start', kind: 'start', who: 'Learner', title: 'SkillsFuture Credit: Yes on the form', opens: { id: 'storefront-order-personal', label: 'Open Website Registration - Personal Subflow' }, lines: [
      'The SWDA Personal Form or the IBF Personal Form: the learner turns on Use SkillsFuture Credit and presses Next',
      'Also an enrolment: Assign Learners, Auto Create Learners, the 4 AM sweep (Scheduler, off until switched on) or Finance\'s Generate',
    ] },
  ] },
  { id: 'build', title: 'Make the proforma', hint: 'In the TMS, no template', nodes: [
    { id: 'p-fee', kind: 'step', who: 'TMS', title: 'Work out the fee', lines: [
      'The course fee, less the SSG grant: the course\'s net fee after baseline funding (Singapore Citizen or PR), after MCES (Citizen aged 40 or over), none for a foreigner',
      'An enrolment with an SSG grant on record uses that grant; GST at the course\'s rate',
      'Numbered PF-<date>-<code>; the same learner and class keep one proforma, brought up to date',
    ] },
    { id: 'p-pdf', kind: 'store', who: 'TMS', title: 'Save the proforma PDF', lines: [
      'The PDF is made in the TMS and kept in the database (proforma_invoice), with a signed link',
      'The form shows Download Proforma Invoice (PDF); an enrolment\'s proforma link and number are saved on it',
      'Every proforma is listed on the learner\'s Billing History (matched by account or email)',
    ] },
  ] },
  { id: 'claim', title: 'The SkillsFuture Credit claim', hint: 'Form only', nodes: [
    { id: 'p-msf', kind: 'step', who: 'Learner', title: 'Submit the claim on MySkillsFuture', lines: [
      'The form links to the course on MySkillsFuture; the learner submits the claim there with the proforma',
      'And types the Claim ID on the form',
    ] },
    { id: 'p-check', kind: 'decision', who: 'SSG TPGateway', title: 'Claim ID valid on SSG?', lines: [], no: {
      title: 'Learner asked to check it', lines: [
        'SSG View Claim Details (GET skillsFutureCredits/claims/<id>): not found, cancelled, rejected, lapsed or for another course is refused on the form',
        'When SSG cannot be reached the Claim ID is kept as not checked and the staff email says Finance must check it',
      ] } },
    { id: 'p-end', kind: 'end', who: 'Learner', title: 'Claim ID saved, back to the form', lines: [
      'The Claim ID, its SSG status and amount are saved with the proforma and the form',
      'The learner submits on the Submit page and sees Submit Successful; Finance gets the Claim ID in the form email',
      'Finance can still email an enrolment\'s proforma with Send Email (Finance → ProForma Invoice)',
    ] },
  ] },
];

/**
 * Personal Invoice Agentic Flow: Direct Applications (lib/autoEnrolDirectApplications.ts processDirectApplication,
 * lib/quickbooks/createDirectApplicationInvoice.ts, lib/directApplicationInvoiceEmail.ts, lib/directApplicationInvoiceIds.ts,
 * lib/services/daInvoiceCleanup.ts) and self-sponsored website orders (lib/orderIntake/orderInvoice.ts), which make
 * the same three invoices.
 */
export const PERSONAL_INVOICE_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Learner enrolled', hint: 'Direct Application or website order', nodes: [
    { id: 'i-start', kind: 'start', who: 'SSG TPGateway', title: 'Learner enrolled on TPGateway', opens: { id: 'direct-application', label: 'Open Direct Application Agentic Flow' }, lines: [
      'Direct Application: job Retrieve and Enrol Direct Applications, 9 AM, noon, 3 PM and 6 PM, right after the enrolment',
      'Self-sponsored website order: Website Registration - Personal Subflow, when the order invoice switch is on',
      'Staff: Generate Invoice on View Direct Application or Finance → All Course Runs',
    ] },
    { id: 'i-auto', kind: 'decision', who: 'TMS', title: 'Auto generate QuickBooks invoice on?', lines: [], no: {
      title: 'Enrolled, not invoiced yet', lines: [
        'Company Settings switch off: the learner is enrolled and staff press Generate Invoice later',
      ] } },
    { id: 'i-ready', kind: 'decision', who: 'TMS', title: 'Enrolment ID, SSG grant, fee and QuickBooks item?', lines: [], no: {
      escalate: true, title: 'Invoice waits, tried again next run', lines: [
        'No ENR- enrolment ID, no SSG grant for an eligible learner, no course fee, or no QuickBooks item for the course code',
        'A failed invoice step is emailed to the admin (Direct Application escalation, once a day); a website order goes to Needs attention (E5)',
      ] } },
  ] },
  { id: 'invoices', title: 'Three QuickBooks invoices', hint: 'Each PDF saved to Google Drive', nodes: [
    { id: 'i-learner', kind: 'step', who: 'QuickBooks', title: 'Learner invoice: the net fee', lines: [
      'Number TC<yy>-<mmdd>-<last 6 of the enrolment ID>, customer WSQ Individual, due on receipt',
      'The fee the learner pays after the SSG grant and any SkillsFuture Credit',
    ] },
    { id: 'i-grant', kind: 'step', who: 'QuickBooks', title: 'SWDA grant invoice', lines: [
      'Billed to the Singapore Workforce Development Agency (WSG); PO# = the learner invoice number',
    ] },
    { id: 'i-sfc', kind: 'step', who: 'QuickBooks', title: 'SkillsFuture Credit invoice', lines: [
      'Only when the learner uses SkillsFuture Credit; terms 25 Days SFC',
      'The claim ID is added to the issued invoice when TPGateway gives it (switch: invoice ID sync)',
    ] },
    { id: 'i-store', kind: 'store', who: 'Google Drive', title: 'PDFs saved, invoice recorded', lines: [
      'Each Direct Application invoice PDF is saved to Google Drive',
      'The invoice is recorded for the learner\'s Billing History',
    ] },
  ] },
  { id: 'email', title: 'Email the invoices', hint: 'After every scheduled run', nodes: [
    { id: 'i-claim', kind: 'decision', who: 'TMS', title: 'Claim ID in, if SkillsFuture Credit is used?', lines: [], no: {
      escalate: true, title: 'Email waits for the claim ID', lines: [
        'No claim ID 3 days after the application was saved: escalation to the admin (claim ID waiting)',
      ] } },
    { id: 'i-mail-learner', kind: 'step', who: 'Learner', title: 'Email the learner their invoice', lines: [
      'Invoice PDF, enrolment ID, grant ID, SkillsFuture Credit claim ID and net fee; Cc the template\'s Cc and the Finance team; sent once',
      'Only applications saved after the invoice email switch was turned on; while it is off, QuickBooks sends the learner invoice when Auto-send invoice email is on',
    ] },
    { id: 'i-mail-finance', kind: 'step', who: 'Finance', title: 'One email to Finance with the grant and SFC invoices', lines: [
      'Template Direct Application invoices to Finance; an empty To goes to the Finance team',
    ] },
    { id: 'i-end', kind: 'end', who: 'Learner', title: 'Learner pays the net fee', lines: [
      'Application cancelled: its three invoices are deleted (never one with a payment) and Finance is emailed',
    ] },
  ] },
];

/**
 * Company Invoice Agentic Flow: lib/autoEnrolCompanyApplications.ts (bulkProcessCompanyApplications),
 * lib/quickbooks/createCompanyApplicationInvoice.ts (generateInvoicesForApplications, grant invoices),
 * lib/quickbooks/createCompanyApplicationSfecInvoice.ts, lib/finance/sfecInvoiceEmail.ts,
 * escalateCompanyInvoiceFailures in lib/orderIntake/orderIntake.ts.
 */
export const COMPANY_INVOICE_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Company learners enrolled', hint: 'Company SWDA form', nodes: [
    { id: 'c-start', kind: 'start', who: 'Company', title: 'Company form complete', opens: { id: 'storefront-order-company', label: 'Open Website Registration - Company Subflow' }, lines: [
      'All supporting documents in: the learners are released at once',
      'Or staff: Enrol all learners on the supporting documents page, or Check Supporting Document for one learner',
    ] },
    { id: 'c-enrol', kind: 'step', who: 'SSG TPGateway', title: 'Enrol each learner on TPGateway', lines: [
      'The enrolment result goes to the Finance team, Cc the Operations team',
      'Each learner\'s SSG grant is read (every 30 seconds, up to 15 minutes)',
    ] },
    { id: 'c-ready', kind: 'decision', who: 'TMS', title: 'Every learner: enrolment ID and grant? Course fee?', lines: [], no: {
      escalate: true, title: 'Invoice held for the group', lines: [
        'Held until every learner of the group has an ENR- enrolment ID and a grant (or is marked grant-ineligible), and the course has a fee',
        'Website order: Needs attention (E5) and an alert to staff; other applications are only logged',
      ] } },
  ] },
  { id: 'invoices', title: 'QuickBooks invoices', hint: 'One group = one company on one class', nodes: [
    { id: 'c-customer', kind: 'step', who: 'QuickBooks', title: 'Find or create the company', lines: [
      'By UEN alias, UEN, then name; a new company is created with its contact and ACRA address',
      'Terms: 30 days for a returning company, 14 for a new one',
    ] },
    { id: 'c-invoice', kind: 'step', who: 'QuickBooks', title: 'Company invoice: the net fee', lines: [
      'One invoice for the company\'s learners on the class; the PDF is saved to Google Drive',
    ] },
    { id: 'c-grant', kind: 'step', who: 'QuickBooks', title: 'SWDA grant invoice for each learner', lines: [
      'Billed to WSG; not emailed',
    ] },
    { id: 'c-sfec', kind: 'decision', who: 'Company', title: 'Company uses the Enhanced SFEC?', lines: [], routes: [
      { label: 'No', node: { id: 'c-plain', kind: 'step', who: 'TMS', title: 'Invoice ready to send', lines: [
        'The company invoice goes out as it is',
      ] } },
      { label: 'Yes', node: { id: 'c-sfec-flow', kind: 'step', who: 'Finance', title: 'Enhanced SFEC Subflow', opens: { id: 'enhanced-sfec', label: 'Open Enhanced SFEC Subflow' }, lines: [
        'The email is held until Finance records the claim on Enhanced SFEC Claim',
        'SFEC invoice to WSG; the same amount comes off the company invoice, never the GST',
      ] } },
    ] },
  ] },
  { id: 'email', title: 'Email the company', hint: 'Company invoice email switch', nodes: [
    { id: 'c-switch', kind: 'decision', who: 'TMS', title: 'Invoice email switch on, documents verified?', lines: [], no: {
      title: 'Not sent automatically', lines: [
        'Staff send the invoice by hand from the Company Applications page',
      ] } },
    { id: 'c-mail', kind: 'step', who: 'Company', title: 'Email the invoice to the company contact', lines: [
      'Subject "Invoice <number>", with the PDF',
      'With an SFEC claim: the net-fee invoice, Cc Finance; Finance gets the SFEC invoice',
    ] },
    { id: 'c-end', kind: 'end', who: 'Company', title: 'Company pays the net fee', lines: [
      'SWDA pays the grant invoices through the grant',
    ] },
  ] },
];

/**
 * Receipt Agentic Flow: not built in the TMS yet (Finance → Invoices → Receipt is a "coming soon" page;
 * the auto_send_receipt switch and receipt_template_url are saved but unused). Payments are recorded in
 * QuickBooks: SFC Payment Sync (lib/finance/sfcImportApply.ts) and Finance → Quickbooks → Payments.
 */
export const RECEIPT_PHASES: FlowPhase[] = [
  { id: 'payment', title: 'Payment received', hint: 'Recorded in QuickBooks', nodes: [
    { id: 'r-start', kind: 'start', who: 'Finance', title: 'A payment comes in', lines: [
      'The learner or the company pays its invoice; SSG pays the SkillsFuture Credit and the grant',
    ] },
    { id: 'r-record', kind: 'step', who: 'QuickBooks', title: 'Record the payment against the invoice', lines: [
      'SFC Payment Sync records the SkillsFuture Credit payments against their invoices',
      'Other payments: Finance → Quickbooks → Payments (find, create, PDF, send)',
    ] },
  ] },
  { id: 'receipt', title: 'Receipt', hint: 'From QuickBooks; not built in the TMS yet', nodes: [
    { id: 'r-send', kind: 'step', who: 'Finance', title: 'Send the payment receipt from QuickBooks', lines: [
      'Finance → Quickbooks → Payments: open the payment, download its PDF or send it from QuickBooks',
    ] },
    { id: 'r-tms', kind: 'check', who: 'TMS', title: 'TMS receipts: not built yet', lines: [
      'Finance → Invoices → Receipt says "coming soon"',
      'The Auto Send Receipt switch and the Receipt Template ID in Company Settings are saved, but nothing uses them yet',
    ] },
    { id: 'r-end', kind: 'end', who: 'Learner', title: 'Payer has the receipt', lines: [
      'By email from QuickBooks; not on the Billing History page yet',
    ] },
  ] },
];

/**
 * Billing History Agentic Flow: pages/api/billing/billing-history.ts (enrolment proforma links + finished
 * invoice_jobs), pages/api/billing/verify-drive.ts, components BillingHistoryView. The old billing_history
 * table is not written by any code.
 */
export const BILLING_HISTORY_PHASES: FlowPhase[] = [
  { id: 'record', title: 'Documents recorded', hint: 'As each flow makes them', nodes: [
    { id: 'b-start', kind: 'start', who: 'TMS', title: 'Proforma and invoices are made', lines: [
      'The proforma link is saved on the enrolment (Proforma Invoice Agentic Flow)',
      'Each QuickBooks invoice is saved as a finished invoice job: Consolidated Finance, Direct Applications, website orders, the SFC import',
    ] },
    { id: 'b-recorded', kind: 'decision', who: 'TMS', title: 'Invoice recorded?', lines: [], no: {
      title: 'Not on the page', lines: [
        'A Direct Application stops at its billing step and its run shows an error; a website order notes it on the order',
        'Nobody is emailed',
      ] } },
  ] },
  { id: 'view', title: 'Learner opens Billing History', hint: 'Profile menu → Billing History', nodes: [
    { id: 'b-open', kind: 'step', who: 'Learner', title: 'Open Billing History', lines: [
      'One row per class: Proforma Invoice and Personal Invoice, or Pending while neither is made',
      'Direct Application invoices are listed too',
    ] },
    { id: 'b-check', kind: 'step', who: 'TMS', title: 'Check every document link', lines: [
      'Each Google Drive link is checked when the page opens',
      'A deleted file is taken off the list, so the class shows Pending until the document is made again',
    ] },
    { id: 'b-end', kind: 'end', who: 'Learner', title: 'Learner downloads the documents', lines: [
      'No company Billing History and no receipts yet',
    ] },
  ] },
];

/**
 * Trainer Payroll Agentic Flow: pages/api/payroll/payouts (rows made when the Payout List loads),
 * lib/class/actualPaxRule.ts (pax), lib/payroll/calculate.ts (tiers), lib/payroll/trainerBill.ts (QuickBooks bill).
 * Payroll role, tenant switch training_provider.payroll_enabled. No scheduled job and no email.
 */
export const PAYROLL_PHASES: FlowPhase[] = [
  { id: 'class', title: 'Class ends', hint: 'No scheduled job', nodes: [
    { id: 'y-start', kind: 'start', who: 'Payroll', title: 'Payroll opens the Payout List', lines: [
      'Payroll → Payout List; classes that ended in the window chosen (default the last 2 months)',
      'Non-WSQ classes are typed in by hand (Manual Classes)',
    ] },
    { id: 'y-eligible', kind: 'decision', who: 'TMS', title: 'Confirmed, ended, trainer on it, pax above 0?', lines: [], no: {
      title: 'No payout row', lines: [
        'A class not Confirmed, not ended (Singapore time) or with 0 pax gets no row',
        'A trainer taken off the class: their Pending row is hidden',
      ] } },
    { id: 'y-row', kind: 'step', who: 'TMS', title: 'Create the payout (Pending)', lines: [
      'One row per class and trainer, bill number TX + class start date + a 2-digit number',
      'Pax = learners with a Confirmed SSG enrolment who took e-attendance',
      'Estimated payout = course fee × pax × tier % (Company Settings payroll tiers; default 1 pax 70%, 2 pax 60%, 3–4 pax 50%, 5+ pax 40%)',
    ] },
  ] },
  { id: 'review', title: 'Payroll review', hint: 'Payroll or Admin', nodes: [
    { id: 'y-review', kind: 'check', who: 'Payroll', title: 'Review each payout', lines: [
      'Stored pax beside today\'s pax (flagged when they differ), SSG enrolled, e-attendance and manual attendance',
      'Learner review score; 2 or below shows red',
      'Edit pax, fee, %, actual payout, remark or bill number',
    ] },
    { id: 'y-pay', kind: 'decision', who: 'Payroll', title: 'Pay the trainer?', lines: [], no: {
      title: 'Stays Pending, or Cancelled', lines: [
        'A Cancelled payout raises no bill',
        'A paid payout put back to Pending or Cancelled has its QuickBooks bill deleted (Voided)',
      ] } },
    { id: 'y-paid', kind: 'step', who: 'Payroll', title: 'Mark paid (Completed)', lines: [
      'One class, or Mark all as paid for a trainer',
      'Actual payout (else the estimate) and today as the payment date',
    ] },
  ] },
  { id: 'bill', title: 'QuickBooks bill', hint: 'Raised when a payout is Completed', nodes: [
    { id: 'y-bill', kind: 'step', who: 'QuickBooks', title: 'Post the trainer\'s supplier bill', lines: [
      'Supplier "Trainer <name>" (created when missing), account Course & Training',
      'Amount = actual payout, else the estimate; bill and due date = class end date',
      'A bill number already used gets a new one, up to 3 tries',
    ] },
    { id: 'y-posted', kind: 'decision', who: 'TMS', title: 'Bill posted?', lines: [], no: {
      title: 'Bill Failed', lines: [
        'Shown on Payroll → Billing Invoices with the error: Retry, Delete or Re-raise',
        'Nobody is emailed',
      ] } },
    { id: 'y-end', kind: 'end', who: 'Trainer', title: 'Trainer sees the payout', lines: [
      'Trainer Payout History lists the Completed payouts',
      'No email and no payslip is sent',
    ] },
  ] },
];
