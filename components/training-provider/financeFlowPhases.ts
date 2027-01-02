import { DUE_DATE_RULE_TEXT } from '../../lib/quickbooks/invoiceDueDateRule';
import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * Agentic Workflows → Finance: the animated flow charts of the Finance workflows (user request, 2026-12-17:
 * "Create a similar visual animated workflows for all the Finance workflows"). Each one is drawn by
 * TrainingDeliveryFlowChart, like Pre Class Info and the Certificate Subflow, and draws what the code does
 * today, not a plan: a step that is not built says so. Change a chart with the code it draws.
 */

/**
 * Proforma Invoice Subflow (user rules, 2026-12-18: "make it simpler and integrate to the SWDA and IBF Personal form";
 * "generated from the Quickbooks - Estimate and Download as PDF"): lib/proforma (proformaRule: fees, the Estimate body and
 * the claim check; proformaEstimate: the QuickBooks Estimate function, which works out the fee, makes the Estimate and
 * downloads its PDF; proformaStore: table proforma_invoice and the signed link /api/public/proforma/<id>),
 * pages/api/public/enrolment-request.ts (action proforma). Only the Personal Form starts it (user rule, 2026-12-18); the
 * SkillsFuture Credit claim (action claim, lib/ssg/sfcClaimLookup.ts) is the form's step, drawn on the Personal Subflow.
 */
export const PROFORMA_INVOICE_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'A proforma is needed', hint: 'SkillsFuture Credit: Yes, on the form or at checkout', nodes: [
    { id: 'p-from', kind: 'decision', who: 'TMS', title: 'Where did the learner say Yes?', lines: [], routes: [
      { label: 'On the Personal Form', node: { id: 'p-start', kind: 'start', who: 'Learner', title: 'SkillsFuture Credit: Yes on the form', opens: { id: 'storefront-order-personal', label: 'Open Website Registration - Personal Subflow' }, lines: [
        'The SWDA Personal Form or the IBF Personal Form: a self-sponsored learner (sponsorship Individual) turns on Use SkillsFuture Credit and presses Next',
        'A company-sponsored learner gets no proforma here',
      ] } },
      { label: 'At checkout (form skipped)', node: { id: 'p-start-order', kind: 'start', who: 'Website', title: 'SkillsFuture Credit: Yes on the website order', opens: { id: 'storefront-order-personal', label: 'Open Website Registration - Personal Subflow' }, lines: [
        'A self-sponsored order that came with every learner detail, Yes to "Will you use SkillsFuture Credit?" and the amount to claim: the Personal Form is skipped',
        'The order flow asks for the proforma itself, before it enrols the learner; the enrolment and the class never wait for it',
      ] } },
    ] },
    { id: 'p-only', kind: 'check', who: 'TMS', title: 'Only for the SkillsFuture Credit claim', lines: [
      'These two are the only triggers: the proforma is for the SkillsFuture Credit claim, so no job, enrolment or Finance button makes one',
    ] },
  ] },
  { id: 'build', title: 'The QuickBooks Estimate', hint: 'Made and priced in QuickBooks', nodes: [
    { id: 'p-qbo', kind: 'decision', who: 'QuickBooks', title: 'Estimate made in QuickBooks?', lines: [
      'Course fee: the course product (SKU = course code), its Description filled in with the participant, masked NRIC, class dates and run',
      'Less the WSQ subsidy (an IBF course: the IBF-STS subsidy), on the funding product, Out of Scope: the course\'s net fee after baseline funding (Singapore Citizen or PR) or after MCES (Citizen aged 40 or over); none for a foreigner',
      'Add GST (QuickBooks works it out); the total is the net fee to pay',
      'The tax invoice\'s format without the SkillsFuture Credit line; customer WSQ Individual, the learner on the bill-to; number PF-<date>-<code>, valid 25 days; the same learner and class keep one Estimate, brought up to date',
    ], no: {
      title: 'Tried again: Next on the form, or the order\'s next pass', lines: [
        'QuickBooks not reachable or the Estimate refused: no proforma is made any other way; the error is logged',
        'On the form the learner presses Next again; a website order tries again on its next pass (the next order, or Retry) and its learner is enrolled meanwhile',
        'A missing product does not stop it: no course product (SKU = course code) uses the default product (QBO_DEFAULT_ITEM_REF); no funding product puts the subsidy line on the course product, with a warning in the log',
      ] } },
    { id: 'p-pdf', kind: 'store', who: 'QuickBooks', title: 'Download the Estimate as PDF', lines: [
      'QuickBooks\' PDF of the Estimate is kept in the database (proforma_invoice), with a signed link',
    ] },
  ] },
  { id: 'back', title: 'To the learner', hint: 'On the form, or by email', nodes: [
    { id: 'p-to', kind: 'decision', who: 'TMS', title: 'Who asked for it?', lines: [], routes: [
      { label: 'The Personal Form', node: { id: 'p-end', kind: 'end', who: 'Learner', title: 'Proforma on the form and in Billing History', opens: { id: 'storefront-order-personal', label: 'Back to Website Registration - Personal Subflow' }, lines: [
        'The form shows Download Proforma Invoice (PDF); the learner uses it to submit the SkillsFuture Credit claim on MySkillsFuture, then types the Claim ID on the form',
        'A copy is listed on the learner\'s Billing History; the staff form email carries the PDF',
      ] } },
      { label: 'The website order', node: { id: 'p-end-order', kind: 'end', who: 'Learner', title: 'Proforma emailed to the learner', opens: { id: 'storefront-order-personal', label: 'Back to Website Registration - Personal Subflow' }, lines: [
        'Template Proforma for SFC Claim (Order Enrolment Emails): the PDF attached, the amount to claim, the course on MySkillsFuture and the steps; To the learner, Cc the Finance team. Once per learner',
        'The learner is enrolled on TPGateway and joins the class at once, whatever happens to the claim; the claim ID reaches the invoice through Finance\'s SkillsFuture Credit claim import',
      ] } },
    ] },
  ] },
];

/**
 * Invoice Generation Subflow (Finance; user request, 2026-12-18: "for the Direct Application and Web Registration, link
 * to the Invoice Generation Subflow", three invoices, with how they are made, the API used and the invoice number
 * convention, as practised today). Formerly the Personal Invoice Agentic Flow; the id stays personal-invoice.
 * Called by Direct Applications (lib/autoEnrolDirectApplications.ts processDirectApplication) and self-sponsored
 * website orders (lib/orderIntake/orderInvoice.ts). The invoices: lib/quickbooks/createDirectApplicationInvoice.ts
 * (net fee), createDirectApplicationGrantInvoice.ts (grant), createDirectApplicationSfcInvoice.ts (SkillsFuture
 * Credit), grant lines lib/services/daInvoiceGrantLines.ts, QuickBooks calls lib/services/qboInvoiceService.ts;
 * emails lib/directApplicationInvoiceEmail.ts, claim ID lib/directApplicationInvoiceIds.ts, cancel
 * lib/services/daInvoiceCleanup.ts.
 */
export const INVOICE_CREATION_PHASES: FlowPhase[] = [
  { id: 'trigger', title: 'Learner enrolled', hint: 'Called by two flows', nodes: [
    { id: 'i-from', kind: 'decision', who: 'TMS', title: 'Which flow called it?', lines: [], routes: [
      { label: 'Direct Application', node: { id: 'i-from-da', kind: 'start', who: 'SSG TPGateway', title: 'Direct Application enrolled', opens: { id: 'direct-application', label: 'Open Direct Application Agentic Flow' }, lines: [
        'Job Retrieve and Enrol Direct Applications, 9 AM, noon, 3 PM and 6 PM, right after the enrolment',
        'Or staff: Generate Invoice on View Direct Application or Finance → All Course Runs',
      ] } },
      { label: 'Web Registration', node: { id: 'i-from-web', kind: 'start', who: 'SSG TPGateway', title: 'Self-sponsored website order enrolled', opens: { id: 'storefront-order-personal', label: 'Open Website Registration - Personal Subflow' }, lines: [
        'After the SWDA or IBF Personal Form enrolment, when the order invoice switch is on (Order Enrolment Emails)',
        'A company-sponsored order uses the Company Invoice Subflow instead',
      ] } },
    ] },
    { id: 'i-auto', kind: 'decision', who: 'TMS', title: 'Invoice switch on?', lines: [], no: {
      title: 'Enrolled, not invoiced yet', lines: [
        'Direct Application: Auto generate QuickBooks invoice (Company Settings) off: the learner is enrolled and staff press Generate Invoice later',
        'Website order: the order invoice switch (order_invoice_enabled, Order Enrolment Emails) off, or an order saved before the day it was turned on (order_invoice_from): nothing billed, nothing emailed',
      ] } },
    { id: 'i-ready', kind: 'decision', who: 'TMS', title: 'Enrolment ID, SSG grant, fee and QuickBooks item?', lines: [], no: {
      escalate: true, title: 'Invoice not made: escalated', lines: [
        'No ENR- enrolment ID, no SSG grant for an eligible learner, no course fee, or no QuickBooks product whose SKU is the course code',
        'Direct Application: the scheduled run does not try an enrolled application again; it is retried only by Generate Invoice or the manual DA invoice sweep (Run Now on Auto Generate DA Invoices)',
        'A failed invoice step is emailed to the admin (Direct Application escalation, once a day); a website order goes to Needs attention (E5)',
      ] } },
  ] },
  { id: 'api', title: 'How each invoice is made', hint: 'QuickBooks Online API, from the TMS', nodes: [
    { id: 'i-api', kind: 'step', who: 'QuickBooks', title: 'QuickBooks Online Accounting API v3', lines: [
      'Called by the TMS server with its own QuickBooks connection (lib/services/qboInvoiceService.ts, the same tokens as /api/quickbooks/proxy)',
      'GET /v3/company/{realmId}/query: the customer, the product, the term, and any invoice already holding the number',
      'POST /v3/company/{realmId}/invoice: create the invoice; the same call with sparse: true adds the PO# or the claim ID later',
      'GET /v3/company/{realmId}/invoice/{id}/pdf: the PDF for the emails (and Google Drive, Direct Application only)',
    ] },
    { id: 'i-dup', kind: 'check', who: 'QuickBooks', title: 'Never a second invoice for one enrolment', lines: [
      'Each number is looked up first: an invoice already in QuickBooks (not voided) is used, never made again',
      'A number QuickBooks already holds (for example a voided invoice) is reissued as <number>-R2, then -R3',
      'The net fee invoice is also found by TC%-<last 6 of the enrolment ID>, so a retry on another day finds it',
    ] },
  ] },
  { id: 'invoices', title: 'Up to three QuickBooks invoices', hint: 'Made in this order; the first number is the PO# of the others', nodes: [
    { id: 'i-learner', kind: 'step', who: 'QuickBooks', title: '1. Net fee invoice: the fee after the WSQ subsidy and the SFC claim', lines: [
      'Number TC<yy>-<mmdd>-<last 6 digits of the enrolment ID>, dated the day it is made, e.g. TC26-1218-166607',
      'Customer WSQ Individual (Not for Company), billed to the learner\'s name; due the day before the class starts (no Terms), with or without SkillsFuture Credit',
      'Lines: the course (product SKU = course code, GST) with the learner\'s Enrolment ID, less the SSG grant (Out of Scope, Grant Ref # = the grant ID), less the SkillsFuture Credit (Out of Scope, Application ID and, when there is one, the SkillsFuture Claim ID), plus GST',
      'Its total is the net fee the learner pays',
      'Made as soon as the learner is enrolled: it never waits for a trainer or a Confirmed class',
      'SSG has not issued the grant yet: the TMS tries again by itself (a website order 5, 15 and 45 minutes after the enrolment; every order and application with each scheduled run), so the learner always ends with the net-fee invoice',
    ] },
    { id: 'i-grant', kind: 'step', who: 'QuickBooks', title: '2. Grant invoice: the SWDA or IBF grant amount', lines: [
      'Number = the SSG Baseline grant ID, e.g. GRN-2601-166607 (no Baseline grant: the first other grant ID)',
      'Customer Singapore Workforce Development Agency (WSG); PO# = the net fee invoice number; due 60 days after the course end (no Terms)',
      'One positive line per SSG grant (Baseline, then MCES or SME), Out of Scope, on the WSQ or CASL funding products',
      'IBF course: QuickBooks has no IBF funding product or IBF customer yet, so the IBF grant is billed with the WSQ funding products to WSG',
    ] },
    { id: 'i-sfc', kind: 'decision', who: 'QuickBooks', title: '3. SkillsFuture Credit used?', lines: [
      'Number SFC-<MySkillsFuture application ID>, e.g. SFC-CA-2604-000492 (no real application ID: the SSG claim ID)',
      'Customer WSG; PO# = the net fee invoice number; due 30 days after the course end',
      'One line, the SFC claim amount: product SkillsFuture Claim by Direct Application, Out of Scope',
      'The claim ID is added to the issued invoices when TPGateway gives it (switch: invoice ID sync)',
    ], no: {
      title: 'No SkillsFuture Credit invoice', lines: [
        'Two invoices only: the net fee invoice and the grant invoice',
      ] } },
    { id: 'i-store', kind: 'store', who: 'Google Drive', title: 'PDFs saved, invoices recorded', lines: [
      'Each Direct Application invoice PDF is saved to Google Drive; the QuickBooks ID and number of all three invoices are kept on the application (da_application), beside its enrolment ID, grant ID and SkillsFuture claim ID',
      'Finance → All Course Runs shows the grant invoice number (GRN Ref) and the SkillsFuture Credit invoice number (SFC Ref) beside the learner\'s invoice',
      'Company invoices and Enhanced SFEC invoices are saved to Google Drive; a self-sponsored website order\'s invoice PDFs are not: the TMS fetches them from QuickBooks when needed (/api/billing/invoice-pdf)',
      'The invoice is recorded for the learner\'s Billing History (invoice_jobs)',
      'A website order: the grant invoice number is recorded beside the net fee invoice (invoice_jobs.grn_doc_number), so Finance → All Course Runs shows the enrolment ID, the grant IDs and both invoice numbers',
    ] },
  ] },
  { id: 'email', title: 'Email the invoices', hint: 'After every scheduled run', nodes: [
    { id: 'i-claim', kind: 'decision', who: 'TMS', title: 'Claim ID in, if SkillsFuture Credit is used?', lines: [], no: {
      escalate: true, title: 'Email waits for the claim ID', lines: [
        'No claim ID 3 days after the application was saved: escalation to the admin (claim ID waiting)',
      ] } },
    { id: 'i-mail-learner', kind: 'step', who: 'Learner', title: 'Email the learner the net fee invoice', lines: [
      'Invoice PDF, enrolment ID, grant ID, SkillsFuture Credit claim ID and net fee; Cc the template\'s Cc and the Finance team; sent once',
      'Only applications saved after the invoice email switch was turned on; while it is off, QuickBooks sends the learner invoice when Auto-send invoice email is on',
    ] },
    { id: 'i-mail-finance', kind: 'step', who: 'Finance', title: 'One email to Finance with the grant and SFC invoices', lines: [
      'Template Direct Application invoices to Finance (or the website order one); an empty To goes to the Finance team; Cc the template\'s Cc list',
      'The grant and SFC invoices are billed to WSG and never emailed to the learner',
    ] },
    { id: 'i-end', kind: 'end', who: 'Learner', title: 'Back to the calling flow', lines: [
      'The learner pays the net fee; the order or application shows the invoice done',
      'Application cancelled: its invoices are deleted (never one with a payment) and Finance is emailed',
    ] },
  ] },
];

/**
 * Company Invoice Subflow: lib/autoEnrolCompanyApplications.ts (bulkProcessCompanyApplications),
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
        'A group still waiting for grants after the 15-minute poll is only logged; recovery is the Sync Grants button (View Company Application) or fetch-company-applications',
        'Only an invoice failure is escalated: a website order goes to Needs attention (E5) with an alert to staff',
      ] } },
  ] },
  { id: 'invoices', title: 'QuickBooks invoices', hint: 'One group = one company on one class', nodes: [
    { id: 'c-customer', kind: 'step', who: 'QuickBooks', title: 'Find or create the company', lines: [
      'By UEN alias, UEN, then name; a new company is created with its contact and ACRA address',
      'Terms: 30 Days Term (QuickBooks works out the due date)',
    ] },
    { id: 'c-invoice', kind: 'step', who: 'QuickBooks', title: 'Company invoice: the net fee', lines: [
      'One invoice for the company\'s learners on the class; the PDF is saved to Google Drive',
    ] },
    { id: 'c-grant', kind: 'step', who: 'QuickBooks', title: 'SWDA grant invoice for each learner', lines: [
      'Billed to WSG, due 60 days after the course end (no Terms); not emailed',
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
      title: 'Nothing is sent', lines: [
        'Switch (Send Tax Invoice Email to Employer) off, or the supporting documents not verified: no invoice email goes out, the manual Send Invoice Email included',
        'Turn the switch on, or verify the documents, then send',
      ] } },
    { id: 'c-mail', kind: 'step', who: 'Company', title: 'Email the invoice to the company contact', lines: [
      'Subject "Invoice <number>", with the PDF; Cc and Bcc from the invoice email settings (da_invoice_email_cc, da_invoice_email_bcc)',
      'With an SFEC claim: the net-fee invoice, Cc Finance; Finance gets the SFEC invoice',
    ] },
    { id: 'c-end', kind: 'end', who: 'Company', title: 'Company pays the net fee', lines: [
      'SWDA pays the grant invoices through the grant',
    ] },
  ] },
];

/**
 * Invoice Due Date Check Agentic Flow (user request, 2027-01-02; rule lib/quickbooks/invoiceDueDateCheckRule.ts, runner
 * lib/quickbooks/invoiceDueDateCheck.ts, day counts lib/quickbooks/invoiceDueDateRule.ts). Job check_invoice_due_dates
 * reads every open QuickBooks invoice and emails Finance the due dates that do not follow the rules. It only reports.
 * Change this chart with the code.
 */
export const INVOICE_DUE_DATE_PHASES: FlowPhase[] = [
  { id: 'read', title: 'Read the open invoices', hint: 'Every day at 7:30 AM', nodes: [
    { id: 'd-start', kind: 'start', who: 'TMS', title: 'Daily check starts', lines: [
      'Job Check Invoice Due Dates (Scheduler; off until a tenant switches it on, Run Now starts it by hand)',
      'Each run is on the Execution tab, with the number of invoices checked and found wrong for each type',
    ] },
    { id: 'd-read', kind: 'store', who: 'QuickBooks', title: 'Read every invoice with an open balance', lines: [
      'Paid and voided invoices are left out',
      'Nothing is ever changed in QuickBooks',
    ] },
    { id: 'd-class', kind: 'step', who: 'TMS', title: 'Find the class of each invoice', lines: [
      'From its grant ID, enrolment ID, application ID or claim ID to the learner\'s course run and its dates',
      'An older invoice with none of them: the Course Run printed on it',
    ] },
  ] },
  { id: 'check', title: 'Check the due date', hint: 'One rule for each type of invoice', nodes: [
    { id: 'd-rule', kind: 'check', who: 'TMS', title: 'Work out the due date by the rule', lines: [
      `Company: ${DUE_DATE_RULE_TEXT.company}`,
      `Grant: ${DUE_DATE_RULE_TEXT.grant}`,
      `SkillsFuture Credit and Enhanced SFEC: ${DUE_DATE_RULE_TEXT.sfc}`,
      `Individual: ${DUE_DATE_RULE_TEXT.individual}`,
    ] },
    { id: 'd-known', kind: 'decision', who: 'TMS', title: 'Class date known?', lines: [
      'A learner who changed class can have two classes on record: a due date that fits either one is right',
    ], no: {
      title: 'Listed as could not be checked', lines: [
        'Class date not found, or two classes on record that give different due dates: never guessed, Finance decides',
      ] } },
    { id: 'd-right', kind: 'decision', who: 'TMS', title: 'Due date follows the rule?', lines: [
      'Yes: nothing to do for this invoice',
    ], no: {
      title: 'Listed for Finance', lines: [
        'Too early, too late or no due date, with the date it should be',
        'A Cancelled class is pointed out: the invoice itself may have to go',
      ] } },
  ] },
  { id: 'tell', title: 'Tell Finance', hint: 'Once per invoice', nodes: [
    { id: 'd-new', kind: 'decision', who: 'TMS', title: 'Anything new since the last email?', lines: [
      'An invoice is new the first time it is found, and again only if its dates change',
    ], no: {
      title: 'No email', lines: ['The run still shows the totals on the Execution tab'] } },
    { id: 'd-email', kind: 'step', who: 'Finance', title: 'Email the list to the Finance team', lines: [
      'To the job\'s Recipients in Scheduler, else the Finance team (Company Setting → Teams)',
      'Invoice, type, due date in QuickBooks, the date it should be and the open balance; the full list attached as Excel',
    ] },
    { id: 'd-end', kind: 'end', who: 'Finance', title: 'Finance corrects the due date in QuickBooks', lines: [
      'The next day\'s check drops it from the list',
      'QuickBooks refuses a change to an invoice in a closed accounting period',
    ] },
  ] },
];

/**
 * Receipt Agentic Flow (user request, 2026-12-29; rule lib/finance/paymentReceiptRule.ts, service
 * lib/finance/paymentReceipts.ts). A learner's invoice is paid when QuickBooks holds a Payment applied to it:
 * job check_invoice_payments finds it, or Finance / Admin press Paid on the invoice (pages/api/finance/payment-receipts.ts).
 * The receipt is QuickBooks' own PDF of the Payment: emailed to the learner once (template payment_receipt_learner)
 * and listed on Billing History. Change this chart with the code.
 */
export const RECEIPT_PHASES: FlowPhase[] = [
  { id: 'payment', title: 'Payment received', hint: 'Two ways the TMS learns of it', nodes: [
    { id: 'r-start', kind: 'start', who: 'Learner', title: 'The learner pays the net fee invoice', lines: [
      'Learner invoices only (the net fee invoice of a Direct Application, a website order or Consolidated Finance)',
      'The grant and SkillsFuture Credit invoices are billed to SWDA: SFC Payment Sync and Bulk Grant Payment Sync record those payments, and no receipt is emailed',
    ] },
    { id: 'r-check', kind: 'step', who: 'TMS', title: 'Trigger 1: check the payments in QuickBooks', lines: [
      'Job Check Invoice Payments and Send Receipts, every night, hourly from 1 AM to 6 AM (Scheduler; off until a tenant switches it on)',
      'Reads the payments QuickBooks changed in the last 7 days and keeps those applied to a learner\'s invoice',
      'It never records a payment and never changes QuickBooks',
      'Only payments dated on or after the day the job first ran: switching it on emails nobody about an old payment',
    ] },
    { id: 'r-paid', kind: 'step', who: 'Finance', title: 'Trigger 2: Finance or Admin press Paid on the invoice', lines: [
      'Finance → Invoices → Receipt, or Admin → Enrolment → Receipt: every learner invoice with a Paid button',
      'Works for any invoice, also one paid before the job was switched on',
    ] },
    { id: 'r-inqb', kind: 'decision', who: 'QuickBooks', title: 'Payment already in QuickBooks?', lines: [
      'The invoice is read from QuickBooks at that moment',
      'A voided invoice, a nil invoice and one settled by a credit note are refused with the reason',
    ], no: {
      title: 'Staff confirm, then the TMS records the payment', lines: [
        'The page shows the open balance and asks for the payment date and an optional reference',
        'On confirm, a payment for the open balance is recorded in QuickBooks against the invoice',
        'One Paid at a time per invoice, so two clicks never record two payments',
      ] } },
  ] },
  { id: 'receipt', title: 'Receipt', hint: 'QuickBooks\' own receipt of the payment', nodes: [
    { id: 'r-pdf', kind: 'store', who: 'QuickBooks', title: 'Get the receipt PDF from QuickBooks', lines: [
      'QuickBooks\' PDF of the payment; no PDF is drawn in the TMS',
      'Kept with the payment (payment_receipt), one receipt per payment and invoice',
      'QuickBooks cannot give the PDF: nothing is emailed, the next nightly check tries again, and the Execution tab shows the reason',
    ] },
    { id: 'r-send', kind: 'step', who: 'Learner', title: 'Email the receipt to the learner', lines: [
      'To the learner\'s email on the invoice, the receipt PDF attached; Cc the template\'s Cc and the Finance team',
      'Template Payment Receipt to Learner (Training Provider → Templates → Order Enrolment Emails)',
      'Once per payment; staff can press Resend',
    ] },
    { id: 'r-history', kind: 'store', who: 'TMS', title: 'Add the receipt to Billing History', lines: [
      'A Receipt row, status Paid, beside the learner\'s invoice; View opens the PDF',
      'A payment voided in QuickBooks later takes its receipt off Billing History',
    ] },
    { id: 'r-end', kind: 'end', who: 'Learner', title: 'Learner has the receipt', lines: [
      'By email and on Billing History',
      'Not built: receipts for company invoices',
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
      'New proformas are kept in proforma_invoice (Proforma Invoice Subflow); older ones are a link on the enrolment',
      'Each QuickBooks invoice is saved as a finished invoice job: Consolidated Finance, Direct Applications, website orders, the SFC import; a class row shows only the latest one for its enrolment',
    ] },
    { id: 'b-recorded', kind: 'decision', who: 'TMS', title: 'Invoice recorded?', lines: [], no: {
      title: 'Not on the page', lines: [
        'The same escalation as Invoice Generation: a Direct Application\'s failed invoice step is emailed to the admin (escalation point, once a day); a website order goes to Needs attention with its alert to staff',
      ] } },
  ] },
  { id: 'view', title: 'Learner opens Billing History', hint: 'Profile menu → Billing History', nodes: [
    { id: 'b-open', kind: 'step', who: 'Learner', title: 'Open Billing History', lines: [
      'One row per class: Proforma Invoice and Personal Invoice, or Pending while neither is made; a Receipt row for each payment',
      'Direct Application invoices are listed too',
    ] },
    { id: 'b-check', kind: 'step', who: 'TMS', title: 'Check every document link', lines: [
      'Google Drive links are checked only when staff (Admin, Training Provider, Finance) open the page, not the learner',
      'A deleted file clears the enrolment\'s proforma link (pro_forma_url) or marks its invoice job failed, so the class shows Pending until the document is made again',
    ] },
    { id: 'b-end', kind: 'end', who: 'Learner', title: 'Learner downloads the documents', lines: [
      'Receipts are listed too: one row per payment, status Paid (Receipt Agentic Flow)',
      'No company Billing History yet',
    ] },
  ] },
];

/**
 * Trainer Payroll Agentic Flow. The class triggers its own payroll record, no Scheduler job (user rules,
 * 2026-12-21; lib/payroll/wsqPayoutRule.ts):
 *  - WSQ, CASL and IBF (TGS-) classes complete on the TMS: a timer set for the class's last session end plus
 *    30 minutes (lib/payroll/wsqClassCompletedTrigger.ts → wsqPayoutCreate.ts), and the Payout List
 *    (pages/api/payroll/payouts) through the same function;
 *  - non-WSQ (C-code) classes complete on the SG storefront: ai-mms tells the TMS
 *    (POST /api/external/ai-mms-class-completed → lib/payroll/aiMmsAutoCreate.ts);
 *  - job payroll_sanity_check, daily 11:45 PM SGT (lib/payroll/payrollSanityCheck.ts), checks both kinds and
 *    adds a class a trigger missed.
 * lib/class/actualPaxRule.ts (pax), lib/payroll/calculate.ts (tiers), lib/payroll/trainerBill.ts (QuickBooks bill).
 * Payroll role, tenant switch training_provider.payroll_enabled. No email.
 */
export const PAYROLL_PHASES: FlowPhase[] = [
  { id: 'wsq-class', title: 'WSQ class completes (TGS- code, TMS)', hint: 'Trigger 1: the class itself, when its last session ends', nodes: [
    { id: 'y-wsq', kind: 'start', who: 'TMS', title: 'The class\'s last session ends: payroll is triggered', lines: [
      'No Scheduler job: the TMS sets a timer for each class\'s own end, the end time of its last session plus 30 minutes for the last attendance to come in',
      'A class with no session time on its last day completes at 11 PM',
      'The timer is set again after every restart, and classes that completed meanwhile are picked up',
      'Does nothing while Payroll is switched off',
    ] },
    { id: 'y-eligible', kind: 'decision', who: 'TMS', title: 'Confirmed, completed, trainer on it, pax above 0?', lines: [], no: {
      title: 'No payroll record', lines: [
        'A class not Confirmed, not completed (Singapore time), deleted or with 0 pax gets no row; the daily sanity check looks at it again',
        'Only trainers on the class\'s trainer list (course_run_trainer) get a row',
        'A trainer taken off the class: their Pending row is hidden',
      ] } },
    { id: 'y-row', kind: 'step', who: 'TMS', title: 'Add the WSQ class to the payroll records (Pending)', lines: [
      'Record: course title, course code, course run ID, start date, end date, SSG enrolment, SSG e-attendance, manual attendance, trainer (name, email, contact), estimated payout',
      'One row per class and trainer, bill number TX + class start date + a 2-digit number; a pair already in payroll is never made again',
      'Pax = learners with a Confirmed SSG enrolment who took e-attendance',
      'Estimated payout = course fee × pax × tier % (Company Settings payroll tiers; default 1 pax 70%, 2 pax 60%, 3–4 pax 50%, 5+ pax 40%)',
      'Nothing is paid here',
    ] },
  ] },
  { id: 'class', title: 'Non-WSQ class completes (C-code, SG storefront)', hint: 'Trigger 2: the storefront tells the TMS', nodes: [
    { id: 'y-ai-mms', kind: 'step', who: 'Website', title: 'The class is done on ai-mms: it is sent to the TMS', lines: [
      'No TMS Scheduler job: ai-mms posts each completed non-WSQ class once, when its last day is over (its class-completed push, switched on in ai-mms)',
      'Only non-WSQ (C-code) classes with a trainer assigned and a learner marked present',
      'A class the TMS did not accept is sent again',
    ] },
    { id: 'y-row-mms', kind: 'step', who: 'TMS', title: 'Add the non-WSQ class to the payroll records (Pending)', lines: [
      'Record: course title, course code, course run ID (the ai-mms class code), start date, end date, attendees, trainer (name, email, contact), estimated payout',
      'Attendees = learners marked present on ai-mms; estimated payout = website list price × attendees × tier %',
      'One row per ai-mms class code; a class already in payroll is skipped, so nothing is created twice',
      'Trainer matched by name to a trainer account; an unmatched trainer is still created, flagged',
      'A class with no trainer, or 0 attendees, gets no row; a missing price gets fee 0 and a flag',
    ] },
  ] },
  { id: 'sanity', title: 'Sanity check: every completed class is in payroll', hint: 'The one Scheduler job, daily 11:45 PM', nodes: [
    { id: 'y-sanity', kind: 'step', who: 'TMS', title: 'Daily at 11:45 PM: compare completed classes with the payroll records', lines: [
      'Scheduler job payroll_sanity_check; every class that completed in the last 7 days, WSQ from the TMS and non-WSQ from ai-mms\'s completed-classes list',
      'The non-WSQ half needs the two ai-mms keys; without them it is skipped and says so',
    ] },
    { id: 'y-sanity-missing', kind: 'decision', who: 'TMS', title: 'A completed class with no payroll record?', lines: [], no: {
      title: 'Nothing to add', lines: ['Every completed class is in payroll; the job log says so'] } },
    { id: 'y-sanity-add', kind: 'step', who: 'TMS', title: 'Add the missing class (Pending), by the same rules', lines: [
      'The job log lists how many classes each trigger missed and the classes still without a row (0 pax, no trainer)',
      'A row that already exists is never changed',
    ] },
    { id: 'y-backfill', kind: 'step', who: 'Payroll', title: 'Back-fill past non-WSQ classes (once, or when needed)', lines: [
      'Pull all past non-WSQ classes panel on the Payout List: Preview past classes first, then Create; nothing is created until confirmed',
      'Same rules, with no 7-day limit; a class already in payroll is skipped',
    ] },
    { id: 'y-start', kind: 'step', who: 'Payroll', title: 'Payroll opens the Payout List', lines: [
      'Payroll → Payout List: WSQ and non-WSQ classes in one table, the latest class first; classes that ended in one calendar month (Month mode, the default) or a range of months',
      'Opening it also adds any completed WSQ class of those months that has no row',
      'There is no manual add. A non-WSQ row is edited in place on the Payout List',
    ] },
  ] },
  { id: 'review', title: 'Payroll review', hint: 'Payroll or Admin', nodes: [
    { id: 'y-ai-mms-count', kind: 'step', who: 'Payroll', title: 'Apply the ai-mms learner count (chosen rows)', lines: [
      'AiMmsAttendancePanel on the Payout List: preview first, then Apply for the rows Payroll picks; nothing is filled in automatically',
      'Only pending rows that match exactly one ai-mms class are changed; completed, ambiguous, unmatched or already-billed rows are skipped and listed',
      'Each change is logged with the old and new learner count and payout',
    ] },
    { id: 'y-review', kind: 'check', who: 'Payroll', title: 'Review each payout', lines: [
      'Stored pax beside today\'s pax (flagged when they differ), SSG enrolled, e-attendance and manual attendance',
      'Learner review score; 2 or below shows red',
      'Edit pax, fee, %, actual payout, remark or bill number',
      'Edit the end date (end_date_override): it moves the payout to that month and sets the bill date',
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
      'Amount = actual payout, else the estimate; bill and due date = class end date (the edited end date when set)',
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
