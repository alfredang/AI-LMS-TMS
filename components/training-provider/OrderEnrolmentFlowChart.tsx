import { useConnectorReach } from './useConnectorReach';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ORDER_ESCALATION_ORDER, ORDER_ESCALATION_POINTS, type OrderEscalationKind } from '@lib/orderIntake/orderEscalationRule';

/**
 * Animated flow chart of the storefront order → class → SWDA enrolment flow, as the code runs
 * it (2026-12-15): lib/orderIntake/orderIntake.ts (order, class, forms, self-sponsored
 * enrolment), lib/orderIntake/companySubmission.ts (company form, Google Drive, verification)
 * and pages/api/external/mms-order.ts (the trigger). Change this chart with that code.
 */

export type Kind = 'start' | 'trigger' | 'process' | 'decision' | 'email' | 'human' | 'end';
export type System = 'Storefront' | 'TMS' | 'TPGateway' | 'QuickBooks' | 'Admin Calendar' | 'Google Calendar' | 'Google Drive' | 'Email' | 'Staff' | 'Buyer' | 'Company' | 'Trainer' | 'Scheduler';
type Path = 'self' | 'company';
/** A subflow drawn on its own: the two order subflows and the Enhanced SFEC Subflow (user request, 2026-12-17). */
type SubView = Path | 'sfec';

export interface FlowNode {
  id: string;
  kind: Kind;
  system: System;
  title: string;
  lines?: string[];
  /** Decision: what happens on the branch that leaves the main line. */
  /** A decision's other answer. rejoin: it carries on in the flow, at rejoinAt (a box id of the same
   *  list) or, when not given, the next box; the card names that box and the box shows where else it is
   *  reached from (user request, 2026-12-20: "for Yes/No option, it will still route to the next step"). */
  side?: { label: string; title: string; lines: string[]; rejoin?: boolean; rejoinAt?: string;
    /** A subflow this answer runs on its way (a link in the card), e.g. the proforma of a skipped Personal Form. */
    opens?: { id: string; title: string } };
  /** Label on the connector that leaves this node downwards. */
  down?: string;
  /** The escalation checkpoint at this step (lib/orderIntake/orderEscalationRule.ts). */
  escalate?: OrderEscalationKind;
  /** Decision: two routes drawn side by side, which join again below (user request, 2026-12-17:
   *  SWDA and IBF forms as "two different routes to be more clear"). */
  routes?: { label: string; nodes: FlowNode[] }[];
  /** A workflow this step hands over to (drawn as a link under the box). */
  opens?: { id: string; title: string };
}

/** The Enhanced SFEC Subflow, opened from the Company Subflow. */
export const SFEC_WORKFLOW = { id: 'enhanced-sfec', title: 'Enhanced SFEC Subflow' };
/** The same id and title as TRAINER_SUBFLOW_WORKFLOW in TrainerAssignmentFlowChart (which imports this file, so it is repeated here). */
const TRAINER_SUBFLOW = { id: 'trainer-assignment-subflow', title: 'Trainer Assignment Subflow' };
/** The Proforma Invoice Subflow, opened from the SWDA / IBF Personal Form's SkillsFuture Credit step (user rule, 2026-12-18)
 *  and from a skipped Personal Form whose learner said Yes to SkillsFuture Credit at checkout (user rule, 2026-12-20). */
const PROFORMA_SUBFLOW = { id: 'proforma-invoice', title: 'Proforma Invoice Subflow' };
/** The Invoice Generation Subflow (Finance), called once a self-sponsored learner is enrolled (user request, 2026-12-18). */
const INVOICE_SUBFLOW = { id: 'personal-invoice', title: 'Invoice Generation Subflow' };
/** The reusable subflows both lanes call (sharedSubflowPhases.ts; user request, 2026-12-19). */
const TPG_SUBFLOW = { id: 'tpg-enrolment', title: 'TPG Enrollment Subflow' };
const CLASS_SUBFLOW = { id: 'class-creation', title: 'Class Creation Subflow' };
const COMPANY_INVOICE_SUBFLOW = { id: 'company-invoice', title: 'Company Invoice Subflow' };
/** The newsletter list on Hostinger Reach (user request, 2026-12-21). */
const REACH_SUBFLOW = { id: 'reach-subscriber', title: 'Upload Reach Subscribers Subflow' };
/** After the class is settled: a class with no confirmed trainer runs the Trainer Assignment Subflow. */
const trainerSteps = (p: string, next: string): FlowNode[] => [
  { id: `${p}-trainer`, kind: 'decision', system: 'TMS', title: 'Confirmed trainer on the class?', down: 'No', side: {
    label: 'Yes', title: 'No invitation is sent', rejoin: true, rejoinAt: next, lines: [
      'The class already has a confirmed trainer, or an invitation is waiting for an answer',
    ] } },
  { id: `${p}-trainer-sub`, kind: 'process', system: 'TMS', title: 'Trainer Assignment Subflow', opens: TRAINER_SUBFLOW, lines: [
    'Starts at once: the course\'s next approved trainer is invited by email and WhatsApp, one at a time, in ranked order',
    'A decline or a week with no answer invites the next trainer; on accept the trainer is put on the class, the Admin Calendar and TPGateway',
    'The order does not wait for the trainer: billing carries on',
  ] },
];

/** Every box of a list, the boxes of its routes included. */
const routeSteps = (n: FlowNode): string[] =>
  Array.from({ length: Math.max(0, ...(n.routes ?? []).map((r) => r.nodes.length)) }, (_, k) => `${n.id}#${k}`);
const flatNodes = (nodes: FlowNode[]): FlowNode[] => nodes.flatMap((n) => [n, ...(n.routes ?? []).flatMap((r) => flatNodes(r.nodes))]);

const TRUNK: FlowNode[] = [
  { id: 'order', kind: 'start', system: 'Storefront', title: 'New order on the website', lines: [
    'A buyer registers for a course and picks Self-Sponsored or Employer-Sponsored',
    'Checkout step 3: Funding Options (WSQ/CASL or IBF-STS Funding), then a payment option for the nett fee after subsidy',
    'Company-sponsored payment options: Enhanced SFEC, e-Invoice, Company Invoicing, Bank Transfer, PayNow, HitPay; self-sponsored: Bank Transfer, PayNow, HitPay',
  ] },
  { id: 'trigger', kind: 'trigger', system: 'TMS', title: 'Order reaches the TMS', escalate: 'not_received', lines: [
    'The moment an order is placed, the storefront sends it with all its details: learner, course, class dates, sponsorship, company, the funding option and the payment option (Enhanced SFEC is one of them)',
    'The TMS confirms which orders it saved; an order it does not confirm is emailed to staff by the storefront as an escalation',
    'No schedule: each new order also brings in any order an earlier call missed, and any cancellation or change',
    'E6 Did the order keep its class? An order the buyer moved to another class after its form was emailed stops at Needs attention; staff move the learner to the new class, then press Retry',
  ] },
  { id: 'funded', kind: 'decision', system: 'TMS', title: 'Funded (TGS) course?', down: 'Yes', side: {
    label: 'No', title: 'Left to the storefront', lines: ['A non-WSQ (C-code) class is scheduled on the storefront calendar', 'Nothing is done in the TMS'],
  } },
  { id: 'class', kind: 'decision', system: 'TPGateway', title: 'Course run on TPGateway?', down: 'Yes', escalate: 'class_not_ready', side: {
    label: 'No', title: 'Get the course run', rejoin: true, lines: [
      'TPGateway enrols on a course run, so the order needs it first',
      'On TPGateway already: the course run is read with its sessions',
      'Not on TPGateway: the course run is created there from the website schedule',
      'The order waits; it moves on with the next order the website sends, or when staff press Retry (nothing is scheduled)',
      'The class itself is settled in the TMS only after the enrolment (in the subflow), so a refused enrolment leaves nothing on it',
    ],
  } },
  { id: 'sponsor', kind: 'decision', system: 'TMS', title: 'Who pays?', lines: [] },
];

const LANES: Record<Path, { label: string; hint: string; nodes: FlowNode[] }> = {
  self: {
    label: 'Self-sponsored', hint: 'The learner pays; an order with no sponsorship choice comes here too',
    nodes: [
      { id: 's-complete', kind: 'decision', system: 'TMS', title: 'All learner details sent by the website?', down: 'No', side: {
        label: 'Yes', title: 'Personal Form skipped: Proforma Invoice Subflow when SkillsFuture Credit is Yes, then enrolled at once', rejoin: true, rejoinAt: 's-enrol', opens: PROFORMA_SUBFLOW, lines: [
          'Checkout step 2 already gave the name as per NRIC, NRIC / FIN, date of birth, nationality, Singapore mobile and email, and the answer to "Will you use SkillsFuture Credit?", with the amount to claim for Yes; each passes the form\'s own check (an IBF course: its IBF-STS answers too)',
          'No form email: the learner\'s enrolment request is saved from the order',
          'SkillsFuture Credit No: no proforma, straight to the TPG Enrollment Subflow',
          'SkillsFuture Credit Yes: the Proforma Invoice Subflow makes the proforma in QuickBooks and emails it to the learner (PDF, the amount to claim, the course on MySkillsFuture), Cc the Finance team, to apply for the claim. Template: Proforma for SFC Claim',
          'Then the TPG Enrollment Subflow and the class at once: the enrolment never waits for the claim and does not depend on its outcome; a proforma that could not be made or emailed is tried again on the next pass and holds nothing back',
          'Still the form when: who pays is not known, the order is for more than one learner, or SkillsFuture Credit is Yes with no amount to claim',
        ] } },
      { id: 's-route', kind: 'decision', system: 'TMS', title: 'WSQ course?', routes: [
        { label: 'Yes: WSQ course (most orders)', nodes: [
          { id: 's-mail', kind: 'email', system: 'Email', escalate: 'form_not_sent', title: 'SWDA Personal Form emailed to the learner', lines: [
            'Template: SWDA Personal Form', 'Option 1: a QR code; Option 2: the link /enrol/<class>', 'The form opens with the name and email filled in',
          ] },
          { id: 's-form', kind: 'human', system: 'Buyer', title: 'Learner fills in the SWDA Personal Form', lines: [
            'NRIC / FIN, date of birth, nationality, contact number, email',
            'Use SkillsFuture Credit? A switch, No by default, with the note: enough SkillsFuture Credit balance, and not the $4,000 Mid-Career top-up',
            'Every entry is checked before Next: NRIC check letter, NRIC fits the nationality, Singapore mobile, real date of birth',
            'An order with no sponsorship choice gets this form too; a learner who picks Company on it is not enrolled or billed by this flow: staff enrol them',
          ] },
        ] },
        { label: 'No: IBF course', nodes: [
          { id: 's-ibf-mail', kind: 'email', system: 'Email', escalate: 'form_not_sent', title: 'IBF Personal Form emailed to the learner', lines: [
            'Template: IBF Personal Form', 'Option 1: a QR code; Option 2: the link /ibf-enrol/<class>', 'The form opens with the name and email filled in',
          ] },
          { id: 's-ibf-form', kind: 'human', system: 'Buyer', title: 'Learner fills in the IBF Personal Form', lines: [
            'The SWDA Personal Form\'s fields, checked the same way',
            'Plus the IBF-STS questions: based in Singapore, employer type, job title, declaration',
            'The IBF-STS answers are facts for Finance; they never block the enrolment',
          ] },
        ] },
      ] },
      { id: 's-sfc', kind: 'decision', system: 'Buyer', title: 'Use SkillsFuture Credit?', down: 'Yes', side: {
        label: 'No', title: 'Straight to the Submit page', rejoin: true, rejoinAt: 's-submit', lines: [
          'The default: Next goes to the Submit page, no proforma and no claim',
        ] } },
      { id: 's-proforma', kind: 'process', system: 'QuickBooks', title: 'Proforma Invoice Subflow', opens: PROFORMA_SUBFLOW, lines: [
        'QuickBooks makes the proforma as an Estimate (course fee, less the WSQ subsidy, add GST, net fee to pay) and the form shows its PDF to download',
        'A copy is on the learner\'s Billing History',
      ] },
      // The SkillsFuture Credit claim is the form's own step, not the subflow's (user rule, 2026-12-18).
      { id: 's-claim', kind: 'human', system: 'Buyer', title: 'Learner submits the SkillsFuture Credit claim', lines: [
        'The form links to the course on MySkillsFuture; the learner submits the claim there with Singpass and the proforma, for up to the net fee to pay',
        'Then types the Claim ID on the form and presses Next',
      ] },
      { id: 's-claim-check', kind: 'decision', system: 'TPGateway', title: 'Claim ID valid on SSG?', down: 'Yes', side: {
        label: 'No', title: 'Learner asked to check the Claim ID', lines: [
          'SSG View Claim Details (GET skillsFutureCredits/claims/<id>): not found, cancelled, rejected, lapsed or for another course is refused on the form',
          'When SSG cannot be reached the Claim ID is kept as not checked and the staff email tells Finance to check it',
        ] } },
      { id: 's-submit', kind: 'human', system: 'Buyer', title: 'Learner checks the Submit page and submits', lines: [
        'Every answer on one page, the Claim ID among them; Back to change one',
        'Submit shows "Submit Successful"',
      ] },
      { id: 's-enrol', kind: 'process', system: 'TPGateway', title: 'TPG Enrollment Subflow', opens: TPG_SUBFLOW, lines: [
        'The form is saved and the learner is enrolled on the course run at once; TPGateway works out the WSQ or IBF-STS funding',
        'The enrolment ID and SSG grant are saved',
        'Result to Finance (To) and Operations (Cc), enrolled or refused: the Form Data to Staff email, with the form as an Excel file',
        'The enrolment result email lists the enrolment ID and every SSG grant ID with its amount; SSG issues the grant a few seconds after the enrolment, so TPGateway is asked up to 5 times, 6 seconds apart, before the email says "Not issued by SSG yet"',
        'Could not be sent: the order stops at Needs attention and the learner stays off the class until staff press Retry',
      ] },
      { id: 's-ok', kind: 'decision', system: 'TPGateway', title: 'Enrolled on TPGateway?', down: 'Yes', escalate: 'enrolment_refused', side: { label: 'No', title: 'Escalated to Operations', lines: [] } },
      { id: 's-class', kind: 'process', system: 'Admin Calendar', title: 'Class Creation Subflow', opens: CLASS_SUBFLOW, lines: [
        'Only now, after the enrolment and its result email: a refused enrolment leaves nothing on the class',
        'Existing class: the learner is added. New class: created in the TMS with the course run ID',
        'Admin Calendar, one Google Calendar event and one Google Meet; the learner is a guest with no Google email',
      ] },
      ...trainerSteps('s', 's-inv'),
      { id: 's-inv', kind: 'process', system: 'QuickBooks', title: 'Invoice Generation Subflow', opens: INVOICE_SUBFLOW, lines: [
        'Up to three QuickBooks invoices, as for a Direct Application:',
        'The SWDA or IBF grant amount: billed to WSG, numbered by the grant ID',
        'The SkillsFuture Credit claim amount, if any: billed to WSG, numbered by its SkillsFuture Credit claim ID',
        'The net fee after the WSQ subsidy and the SFC claim, plus GST: the learner\'s tax invoice, numbered TC<yy>-<mmdd>-<last 6 of the enrolment ID>',
        'Switch on the Order Enrolment Emails page; off, nothing is billed',
      ] },
      { id: 's-invok', kind: 'decision', system: 'QuickBooks', title: 'Invoices made?', down: 'Yes', escalate: 'invoice_failed', side: { label: 'No', title: 'Escalated to Operations', lines: [] } },
      { id: 's-invmail', kind: 'email', system: 'Email', title: 'Invoices emailed', lines: [
        'To the learner: their invoice (PDF) with the enrolment ID, grant ID, SkillsFuture Credit claim ID and the net fee, Cc the Finance team and the template\'s Cc list',
        'To the Finance team: one email with the grant and SkillsFuture Credit invoices attached, Cc the template\'s Cc list',
        'Finance → All Course Runs shows the learner\'s enrolment ID, the grant IDs, the net-fee invoice number and the grant invoice number',
        'A learner using SkillsFuture Credit: the Claim ID typed on the form is used at once; with none on record (a skipped form: the learner claims after the proforma email) the SFC invoice and the emails wait for the claim ID (Finance\'s SkillsFuture Credit claim import), and the learner\'s invoice already takes off the amount given at checkout; a learner without SkillsFuture Credit is not held back',
        'The invoice never waits for a trainer: it is made as soon as the learner is enrolled, with the class Pending or Confirmed',
        'On the learner\'s invoice: the enrolment ID on the course line, the grant ID on the subsidy line and, when there is one, the SkillsFuture Credit claim ID on the credit line',
        'A wait (SSG grant not issued yet, or no claim ID) is tried again by the TMS itself: 5, 15 and 45 minutes after the enrolment, then with every Direct Application run (9 AM, noon, 3 PM, 6 PM); also on the next website order, Retry on the order, or POST /api/external/order-invoices',
      ] },
      { id: 's-reach', kind: 'process', system: 'TMS', title: 'Upload Reach Subscribers Subflow', opens: REACH_SUBFLOW, lines: [
        'The buyer\'s and the learner\'s emails are added to the newsletter list on Hostinger Reach within the hour of the order and the form',
        'It runs beside this flow: no step waits for it. Someone who unsubscribed stays unsubscribed',
      ] },
    ],
  },
  company: {
    label: 'Company-sponsored', hint: 'The employer pays',
    nodes: [
      { id: 'c-route', kind: 'decision', system: 'TMS', title: 'WSQ course?', routes: [
        { label: 'Yes: WSQ course (most orders)', nodes: [
          { id: 'c-mail', kind: 'email', system: 'Email', escalate: 'form_not_sent', title: 'Company SWDA Form emailed to the client', lines: [
            'Template: Company SWDA Form', 'Option 1: a QR code; Option 2: the link /company-enrol/<token>', 'It asks for the UEN and the supporting documents',
          ] },
          { id: 'c-form', kind: 'human', system: 'Company', title: 'Company fills in the Company SWDA Form', lines: [
        'Company name, UEN and contact person',
        'As many learners as it is sending: name, NRIC / FIN, date of birth, email, mobile, qualification',
        'One supporting documents section for all the learners: evidence of employment (CPF statement, payslip or employment letter)',
        'Two declarations: the details are true, and the documents show every learner as an employee',
        'Will the company use its $10K Enhanced SFEC for this course? A switch, Off by default; On when Enhanced SFEC was the payment option at checkout',
        'Every entry is checked before it is sent (UEN, NRIC check letter, mobile, email); no document or no declaration, no submit',
      ] },
          { id: 'c-drive', kind: 'process', system: 'Google Drive', title: 'Documents saved to WSQ Supporting Document', lines: ['Tertiary WSQ Projects / WSQ Supporting Document /', '<date> - <company name>'] },
        ] },
        { label: 'No: IBF course', nodes: [
          { id: 'c-ibf-mail', kind: 'email', system: 'Email', escalate: 'form_not_sent', title: 'IBF Company Form emailed to the client', lines: [
            'Template: IBF Company Form', 'Option 1: a QR code; Option 2: the link /ibf-company-enrol/<token>', 'It asks for the UEN and the supporting documents',
          ] },
          { id: 'c-ibf-form', kind: 'human', system: 'Company', title: 'Company fills in the IBF Company Form', lines: [
            'The Company SWDA Form\'s fields, documents and declarations, checked the same way',
            'Plus the IBF-STS section: the kind of company and the IBF declaration',
            'Will the company use its $10K Enhanced SFEC for this course? A switch, Off by default; On when Enhanced SFEC was the payment option at checkout',
            'The IBF-STS answers are facts for Finance; they never block the enrolment',
          ] },
          { id: 'c-ibf-drive', kind: 'process', system: 'Google Drive', title: 'Documents saved to IBF Supporting Document', lines: ['Tertiary WSQ Projects / IBF Supporting Document /', '<date> - <company name>'] },
        ] },
      ] },
      { id: 'c-check', kind: 'process', system: 'TMS', title: 'Documents checked automatically', lines: [
        'Each learner is looked for in the documents\' text (name, NRIC)',
        'Complete, Check needed, or a scanned file to check by hand',
        'Then one company application per learner is saved, waiting for verification: nobody is enrolled yet',
      ] },
      { id: 'c-staff', kind: 'email', system: 'Email', title: 'Completed form and supporting documents emailed to Finance and Operations', lines: [
        'Template: Form Data to Staff, sent at once when the company submits, before anyone is enrolled',
        'The body summarises the company, the number of learners and how many will be enrolled now or wait for staff; every learner\'s details are in the attached Excel file (Summary and Learners sheets), with the supporting documents attached',
        'To the Finance team, Cc the Operations team (Company Setting → Teams), plus the template\'s own To and Cc',
        'Carries the automatic document check and a link to the review page: the completed form and all the supporting documents, downloadable as one ZIP (TMS sign-in)',
      ] },
      { id: 'c-verify', kind: 'decision', system: 'TMS', title: 'All supporting documents received?', down: 'Yes', side: {
        label: 'No', title: 'Staff verify, then Enrol all learners', rejoin: true, lines: [
          'A learner the documents do not name, a declaration missing, or the Auto-enrol switch off: the learners wait',
          'An Admin or Training Provider clicks Enrol all learners on the review page (or verifies each learner in Check Supporting Document)',
        ] } },
      { id: 'c-enrol', kind: 'process', system: 'TPGateway', title: 'TPG Enrollment Subflow', opens: TPG_SUBFLOW, lines: [
        'Each released learner is enrolled on the course run, in the background: the company sees "Thank you. We have received your form." at once',
        'With or without the Enhanced SFEC: it never holds back the enrolment',
        'Each enrolment ID and SSG grant ID is saved on the learner\'s company application',
        'Enrolment data to Finance (To) and Operations (Cc) once the grants are in: Enrolment Result to Finance, also as an Excel file',
      ] },
      { id: 'c-ok', kind: 'decision', system: 'TPGateway', title: 'Enrolled on TPGateway?', down: 'Yes', escalate: 'enrolment_refused', side: { label: 'No', title: 'Escalated to Operations', lines: [] } },
      { id: 'c-class', kind: 'process', system: 'Admin Calendar', title: 'Class Creation Subflow', opens: CLASS_SUBFLOW, lines: [
        'Right after the enrolment data has gone to Finance and Operations: the class never waits for the Enhanced SFEC or the invoice',
        'Existing class: the enrolled learners are added. New class: created in the TMS with the course run ID',
        'Admin Calendar, one Google Calendar event and one Google Meet; the learners are guests with no Google email',
        'Class and trainer onboarding follow: the Trainer Assignment Subflow below, then the Pre Class Info emails',
      ] },
      ...trainerSteps('c', 'c-sfec'),
      { id: 'c-sfec', kind: 'decision', system: 'TMS', title: 'Enhanced SFEC payment option?', down: 'No', opens: SFEC_WORKFLOW, side: {
        label: 'Yes', title: 'Enhanced SFEC Subflow', rejoin: true, lines: [
          'Enhanced SFEC chosen as the payment option at checkout (sent with the order), or switched on in the company form',
          'The how-to-claim guide with a QR code to the Enhanced SFEC Claim form; the company sends the claim ID (photo optional)',
          'The claim goes to Finance and Operations; the company invoice email waits for it. The learners are on the class already',
        ] } },
      { id: 'c-inv', kind: 'process', system: 'QuickBooks', title: 'Company Invoice Subflow', opens: COMPANY_INVOICE_SUBFLOW, lines: [
        'Always, Enhanced SFEC or not',
        'The company is found in QuickBooks by its UEN, then its name, or created from the form',
        'Once every enrolled learner has their SSG grant: one tax invoice at the net fee for all the company\'s learners of the class, and one SWDA grant invoice per learner, billed to SSG',
        'An Enhanced SFEC claim that is in: its own SFEC invoice, and the claim amount deducted on the company invoice, like a personal learner\'s SkillsFuture Credit (SFEC never pays the GST)',
      ] },
      { id: 'c-invok', kind: 'decision', system: 'QuickBooks', title: 'Invoices made?', down: 'Yes', escalate: 'invoice_failed', side: { label: 'No', title: 'Escalated to Operations', lines: [] } },
      { id: 'c-invmail', kind: 'email', system: 'Email', title: 'Invoice emailed to the company, Cc Finance and Operations', lines: [
        'The company invoice (PDF) to the company contact on the form; Cc QuickBooks\' default invoice Cc, the Finance team and the Operations team',
        'While Company Application → Auto-send invoice email is on',
        'Enhanced SFEC payment option: held until the claim is in; then the Enhanced SFEC Subflow emails it once, at the net fee less the SFEC',
        'Grant invoices are not emailed: they are billed to SSG',
      ] },
      { id: 'c-reach', kind: 'process', system: 'TMS', title: 'Upload Reach Subscribers Subflow', opens: REACH_SUBFLOW, lines: [
        'The buyer\'s, the contact person\'s and the learners\' emails are added to the newsletter list on Hostinger Reach within the hour of the order and the form',
        'It runs beside this flow: no step waits for it. Someone who unsubscribed stays unsubscribed',
      ] },
    ],
  },
};

/**
 * The Enhanced SFEC Subflow (user requests, 2026-12-17 and 2026-12-19), as the code runs it: the order's
 * Enhanced SFEC payment option at checkout or the company form's switch (lib/orderIntake/orderIntake.ts → sendCompanySfecGuide,
 * steps in lib/finance/sfecApplyGuideRule.ts), the Enhanced SFEC Claim form (pages/sfec-claim/[token].tsx,
 * lib/orderIntake/sfecClaimSubmission.ts, rule lib/finance/sfecClaimFormRule.ts),
 * the held company invoice email (holdInvoiceForSfec in sendCompanyApplicationInvoiceEmails.ts), the claim
 * Finance records (lib/finance/sfecClaims.ts), the SFEC invoice and the deduction (createSfecClaimInvoice,
 * lib/finance/sfecInvoiceRule.ts) and the two emails (lib/finance/sfecInvoiceEmail.ts).
 */
const SFEC_LANE: { label: string; hint: string; nodes: FlowNode[] } = {
  label: 'Enhanced SFEC', hint: 'The company pays part of the fee with its Enhanced SFEC',
  nodes: [
    { id: 'f-guide', kind: 'email', system: 'Email', title: 'Enhanced SFEC procedure emailed to the company, with a QR code', lines: [
      'Sent when the company chose Enhanced SFEC as its payment option at checkout on the website (or switched it on in the company form), after the learners are enrolled, the enrolment data has gone to Finance and Operations and the learners are on the class',
      'Template: SFEC: How to Claim (Company); To the company contact, Cc the template\'s Cc and the Finance team',
      'The four steps below as numbered cards; the last one carries the QR code and the link to the Enhanced SFEC Claim form',
    ] },
    { id: 'f-unlock', kind: 'human', system: 'Company', title: '1. Company unlocks its $10K Enhanced SFEC', lines: [
      'On the SkillsFuture Enterprise Credit portal, with Corppass', 'Checks that the balance covers this course',
    ] },
    { id: 'f-claim', kind: 'human', system: 'Company', title: '2. Company submits the claim', lines: [
      'Chooses the course run and the learners', 'Amount: up to the fee left after the SkillsFuture grant, before GST',
    ] },
    { id: 'f-pay', kind: 'human', system: 'Staff', title: '3. Training provider requests the payment', lines: [
      'Finance requests the payment on the company\'s claim', 'Nothing for the company to do here',
    ] },
    { id: 'f-id', kind: 'human', system: 'Company', title: '4. Company sends the claim ID on the Enhanced SFEC Claim form', lines: [
      'Opened from the QR code or the link in the email (/sfec-claim/<token>)',
      'The claim ID (SFEC-YYYY-NNNNNNN) and the amount claimed for each enrolled learner',
      'Optional: a photo of the claim screen, taken with the phone camera, or a screenshot file',
    ] },
    { id: 'f-record', kind: 'process', system: 'TMS', title: 'Claim recorded in the TMS', lines: [
      'Saved on Finance → Claim Management → Enhanced SFEC Claim, and on each learner\'s company application (SFC / SFEC Claims on All Course Runs)',
      'The photo is saved with the company\'s supporting documents on Google Drive',
      'Finance can still enter or correct a claim there by hand',
    ] },
    { id: 'f-staff', kind: 'email', system: 'Email', title: 'Enhanced SFEC data emailed to Finance and Operations', lines: [
      'Template: Enhanced SFEC: claim from the company, to Finance; the claim ID, each learner and amount, the photo attached',
      'To the Finance team, Cc the Operations team, plus the template\'s own To and Cc',
    ] },
    { id: 'f-inv', kind: 'process', system: 'QuickBooks', title: 'Enhanced SFEC invoice made', lines: [
      'Billed to SWDA, numbered by the claim ID, PO# = the company invoice, term 25 Days SFC',
      'Made at once when the company invoice exists; otherwise with the company invoices, after the grants',
      'Never made twice for one claim',
      'Its PDF is saved to the Google Drive invoices folder as SFEC_Invoice_<claim ID>.pdf; a PDF already there is kept, and a claim with an invoice but no Drive copy gets only the Drive save',
    ] },
    { id: 'f-ok', kind: 'decision', system: 'QuickBooks', title: 'Company invoice can take the SFEC?', down: 'Yes', side: {
      label: 'No', title: 'Company invoice not changed; company not emailed', rejoin: true, rejoinAt: 'f-fin', lines: [
        'A payment is already applied to the company invoice, or the SFEC is more than the fee before GST: no deduction, shown to Finance on the claim',
        'The SFEC invoice is still recorded on the claim and emailed to Finance; only the net-fee email to the company is skipped',
        'SFEC cannot pay the GST; Finance decides and corrects the claim',
      ] } },
    { id: 'f-deduct', kind: 'process', system: 'QuickBooks', title: 'SFEC deducted on the company invoice', lines: [
      'The claim amount as one negative Out of Scope line on the company invoice, citing the claim ID, like a personal learner\'s SkillsFuture Credit',
      'The company invoice is now at the net fee: course fee, less the grant, less the SFEC; the GST stays',
      'The company invoice\'s Google Drive PDF is overwritten with the updated invoice, keeping its link; an old copy stays only in Drive\'s version history',
    ] },
    { id: 'f-fin', kind: 'email', system: 'Email', title: 'SFEC invoice emailed to Finance', lines: [
      'Template: SFEC Invoice to Finance; while its To is empty, To the Finance team', 'Once per claim, whether or not the company invoice took the SFEC',
    ] },
    { id: 'f-co', kind: 'email', system: 'Email', title: 'Net-fee invoice emailed to the company, Cc Finance and Operations', lines: [
      'Template: SFEC: Net Fee Invoice to Company: the updated invoice (PDF), saying SFEC cannot pay the GST',
      'Only when the company invoice carries the SFEC deduction; once per claim, while Company Application → Auto-send invoice email is on',
      'It counts as the company invoice email: the held email is never sent after it',
    ] },
  ],
};
const SUBS: Record<SubView, { label: string; hint: string; nodes: FlowNode[] }> = { ...LANES, sfec: SFEC_LANE };

const TAIL: FlowNode[] = [
  { id: 'calendar', kind: 'process', system: 'Storefront', title: 'Website order set to Enrolled', lines: [
    'Once the learners are on the class (Class Creation Subflow) and it shows on the Admin Calendar with them',
    'The TMS tells the storefront, which sets the order to Enrolled when every funded item of the order is reported',
    'Each order is reported once; a call that fails is tried again with the next run',
  ] },
  { id: 'done', kind: 'end', system: 'TMS', title: 'Order enrolled and invoiced', opens: INVOICE_SUBFLOW, lines: [
    'Every learner on the order is enrolled on the class\'s TPGateway course run, has an enrolment ID, and the invoices are sent',
    'Self-sponsored: the Invoice Generation Subflow\'s invoices (grant, SkillsFuture Credit if any, net fee); company-sponsored: the company invoice',
    'The order\'s status changes to Enrolled in the TMS list of website orders',
    'Where to see it: Training Provider sidebar → Templates → Order Enrolment Emails. That page runs this flow: its on/off switches, its email templates with their To and Cc lists and, at the bottom, the Recent orders table',
    'Recent orders shows one row per website order: order number and date, course, class date and course run ID, who pays, buyer, and status',
    'Statuses on the way: Received → Course run being created → Form emailed → Form received → Enrolled. Needs attention shows the reason and a Retry button; Order cancelled when the buyer cancels',
  ] },
];

const SYSTEM_CHIP: Record<System, string> = {
  Storefront: 'bg-surface-elevated text-on-surface-secondary',
  TMS: 'bg-info-bg text-info',
  TPGateway: 'bg-warning-bg text-warning',
  QuickBooks: 'bg-success-bg text-success',
  'Admin Calendar': 'bg-success-bg text-success',
  'Google Calendar': 'bg-success-bg text-success',
  'Google Drive': 'bg-success-bg text-success',
  Email: 'bg-danger-bg text-danger',
  Staff: 'bg-surface-elevated text-on-surface-secondary',
  Buyer: 'bg-surface-elevated text-on-surface-secondary',
  Company: 'bg-surface-elevated text-on-surface-secondary',
  Trainer: 'bg-surface-elevated text-on-surface-secondary',
  Scheduler: 'bg-info-bg text-info',
};
const KIND_ICON: Partial<Record<Kind, string>> = { trigger: '⚡ ', email: '✉ ', human: '👤 ', end: '✓ ' };
export const STEP_MS = 1700;

interface Lists { enabled: boolean; staffTo: string[]; staffCc: string[]; formCc: string[] }

/** The To/Cc lists saved in Training Provider → Order Enrolment Emails (staff roles only). */
function useLists(): Lists | null {
  const [value, setValue] = useState<Lists | null>(null);
  useEffect(() => {
    let live = true;
    const split = (v: unknown) => String(v || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    fetch('/api/training-provider/order-enrolment-settings').then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!live || !data?.templates) return;
      setValue({
        enabled: !!data.settings?.enabled,
        staffTo: split(data.templates.staff_form_data?.to), staffCc: split(data.templates.staff_form_data?.cc),
        formCc: split(data.templates.swda_form_request?.cc),
      });
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return value;
}

/**
 * The split under "Who pays?" and the merge before the calendars, drawn as one SVG over the chart
 * from the boxes' measured positions, so every line meets its box at any width: diamond → bar →
 * both lanes, and both lanes → bar → the calendars. Solid while idle, running dashes when lit,
 * like every other connector (user request, 2026-12-17).
 */
function useSplitPaths(card: React.RefObject<HTMLDivElement | null>, deps: unknown[]): { split: string; merge: string; w: number; h: number } | null {
  const [paths, setPaths] = useState<{ split: string; merge: string; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const root = card.current;
    if (!root) return;
    const measure = () => {
      const base = root.getBoundingClientRect();
      const box = (sel: string) => {
        const el = root.querySelector(sel) as HTMLElement | null;
        if (!el || !el.offsetParent) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left - base.left + r.width / 2, top: r.top - base.top, bottom: r.bottom - base.top, mid: r.top - base.top + r.height / 2 };
      };
      const from = box('[data-oe-split-from] .oe-flow-diamond');
      const bar = box('[data-oe-split-bar]');
      const in1 = box('[data-oe-lane-in="self"]');
      const in2 = box('[data-oe-lane-in="company"]');
      const out1 = box('[data-oe-lane-out="self"]');
      const out2 = box('[data-oe-lane-out="company"]');
      const mbar = box('[data-oe-merge-bar]');
      const tail = box('[data-oe-tail]');
      if (!from || !bar || !in1 || !in2 || !out1 || !out2 || !mbar || !tail) { setPaths(null); return; }
      const f = (n: number) => n.toFixed(1);
      const split = `M${f(from.x)} ${f(from.bottom)} V${f(bar.mid)}`
        + ` M${f(Math.min(from.x, in1.x))} ${f(bar.mid)} H${f(Math.max(from.x, in2.x))}`
        + ` M${f(in1.x)} ${f(bar.mid)} V${f(in1.top)} M${f(in2.x)} ${f(bar.mid)} V${f(in2.top)}`;
      const merge = `M${f(out1.x)} ${f(out1.bottom)} V${f(mbar.mid)} M${f(out2.x)} ${f(out2.bottom)} V${f(mbar.mid)}`
        + ` M${f(out1.x)} ${f(mbar.mid)} H${f(out2.x)} M${f(tail.x)} ${f(mbar.mid)} V${f(tail.top)}`;
      setPaths({ split, merge, w: base.width, h: base.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return paths;
}

export const Connector: React.FC<{ lit: boolean; label?: string }> = ({ lit, label }) => {
  const reach = useConnectorReach('oe');
  return (
  <div ref={reach} className="z-[1] relative mx-auto flex h-8 w-0.5 justify-center" aria-hidden="true">
    <span className={`absolute inset-0 rounded ${lit ? 'oe-flow-dash' : 'oe-flow-line'}`} />
    {label && <span className="absolute left-2 top-1 text-[10px] font-bold uppercase text-success">{label}</span>}
    {lit && <span className="oe-flow-packet absolute h-2.5 w-2.5 left-1/2 -ml-[5px] rounded-full bg-primary" />}
  </div>
  );
};

/** `wide`: a box with long lines (the two that end the main chart) is drawn wider, so it is shorter (user request, 2026-12-17). */
export const NodeBox: React.FC<{ node: FlowNode; state: 'idle' | 'done' | 'active'; dim?: boolean; wide?: boolean; onClick: () => void }> = ({ node, state, dim, wide, onClick }) => {
  const lit = state !== 'idle';
  const active = state === 'active';
  return (
    <button type="button" onClick={onClick} aria-label={node.title} aria-current={active ? 'step' : undefined}
      className={`relative flex w-full items-center justify-center self-stretch focus:outline-none transition-opacity duration-500 ${dim ? 'opacity-40' : ''}`}>
      {node.kind === 'decision' && node.side && <span aria-hidden="true" className={`oe-flow-spine ${lit ? 'oe-flow-dash' : 'oe-flow-line'}`} />}
      {/* The branch starts at the diamond's right corner and runs across the empty part of the column
          to the arrow, as on the Direct Application chart: one unbroken line from node to side box. */}
      {node.kind === 'decision' && node.side && (
        <>
          <span aria-hidden="true" className={`oe-flow-branch-stem hidden md:block ${active ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
          <span aria-hidden="true" className="oe-flow-branch-label hidden text-[10px] font-bold uppercase text-danger md:block">{node.side.label}</span>
        </>
      )}
      {/* A box with a side or escalation card: its branch line starts at the box's right edge (as on the DA chart). */}
      {node.kind !== 'decision' && (node.side || node.escalate) && (
        <span aria-hidden="true" className={`oe-flow-branch-stem oe-flow-branch-stem-box hidden md:block ${active ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
      )}
      {node.kind === 'decision' ? (
        <div className={`oe-flow-diamond ${active ? 'oe-flow-diamond-active' : ''} ${lit ? 'oe-flow-lit' : ''}`}>
          <span className="oe-flow-diamond-inner"><span className="oe-flow-diamond-text text-sm font-bold text-warning">{lit && !active && <span className="oe-flow-tick mr-0.5 text-success" aria-label="Done">✓</span>}{node.title}</span></span>
        </div>
      ) : (
        <div className={`w-full ${wide ? 'max-w-3xl' : 'max-w-md'} border-2 px-4 py-3 text-left transition-all duration-500 ${
          node.kind === 'human' || node.kind === 'trigger' ? 'rounded-2xl border-dashed' : 'rounded-xl'
        } ${node.kind === 'end' ? 'bg-success-bg' : node.kind === 'email' ? 'bg-danger-bg' : 'bg-surface'} ${
          active ? 'oe-flow-active border-primary' : lit ? 'border-success' : 'border-default'
        }`}>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words font-bold text-on-surface">
              {lit && !active ? <span className="oe-flow-tick mr-1 text-success" aria-label="Done">✓</span> : KIND_ICON[node.kind] ?? ''}{node.title}
            </span>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${SYSTEM_CHIP[node.system]}`}>{node.system}</span>
          </div>
          {!!node.lines?.length && (
            <ul className="mt-1 space-y-0.5 text-xs leading-snug text-on-surface-secondary">
              {node.lines.map((l) => <li key={l}>• {l}</li>)}
            </ul>
          )}
        </div>
      )}
    </button>
  );
};

const REVIEW_MAIL = 'To the Needs Attention Alert template\'s To (while it is empty: the Scheduler Escalation Recipients), with its Cc, plus the Operations team (Company Setting → Teams) on Cc; the Operations team is the To only when nobody else is set; once a day per order until it is fixed';
const STOREFRONT_MAIL = 'Sent by the storefront: To and Cc on its Agentic Workflows → Registration → Email alerts and escalation';
const mailOf = (kind: OrderEscalationKind) => (ORDER_ESCALATION_POINTS[kind].emailed === 'storefront' ? STOREFRONT_MAIL : REVIEW_MAIL);

/** A numbered escalation checkpoint, as on the Direct Application chart: red card, E-number, what staff do, who is emailed. */
const EscalationCard: React.FC<{ kind: OrderEscalationKind; live: boolean; prefix?: string }> = ({ kind, live, prefix }) => {
  const point = ORDER_ESCALATION_POINTS[kind];
  return (
    <div className={`rounded-xl border-l-4 border-danger bg-danger-bg px-3 py-2 text-left transition-all duration-500 ${live ? 'oe-flow-side-live' : ''}`}>
      <p className="text-xs font-bold text-danger">
        <span className="mr-1 rounded bg-danger px-1.5 py-0.5 text-on-primary">{point.no}</span>
        {prefix ?? ''}✉ {point.title}
      </p>
      <p className="mt-0.5 text-xs text-on-surface-secondary">{point.action}</p>
      <p className="mt-1 text-[11px] font-semibold text-danger">✉ {mailOf(kind)}</p>
    </div>
  );
};

/**
 * A checkpoint inside a lane (half width): the main line carries on down the middle and the
 * escalation leaves it to the right, to its card, under the step.
 */

const Chips: React.FC<{ items: string[]; tone: string; empty: string }> = ({ items, tone, empty }) => (
  <div className="mt-1 flex flex-wrap gap-1.5">
    {items.length
      ? items.map((a) => <span key={a} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone}`}>{a}</span>)
      : <span className="text-xs text-muted">{empty}</span>}
  </div>
);

/** The two subflows open as their own workflows (user request, 2026-12-17), in the Admin category. */
export const SUBFLOW_WORKFLOW: Record<Path, { id: string; title: string }> = {
  self: { id: 'storefront-order-personal', title: 'Website Registration - Personal Subflow' },
  company: { id: 'storefront-order-company', title: 'Website Registration - Company Subflow' },
};
const MAIN_WORKFLOW = { id: 'storefront-order', title: 'Website Course Registration Agentic Flow' };
/** Checkpoints each view draws (the main flow lists them all). */
const VIEW_CHECKPOINTS: Record<'main' | SubView, OrderEscalationKind[]> = {
  main: ORDER_ESCALATION_ORDER,
  sfec: [],
  self: ['form_not_sent', 'enrolment_refused', 'invoice_failed'],
  company: ['form_not_sent', 'enrolment_refused', 'invoice_failed'],
};

type Variant = 'main' | SubView;

const OrderEnrolmentFlowChart: React.FC<{
  lead?: React.ReactNode; trail?: React.ReactNode;
  /** main = order → checks → the two subflows → calendars; self / company / sfec = that subflow, full width. */
  variant?: Variant;
  onOpenWorkflow?: (workflowId: string) => void;
}> = ({ lead, trail, variant = 'main', onOpenWorkflow }) => {
  const reduceMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(!reduceMotion);
  const lists = useLists();

  // One step per box, in order; on the main flow both subflow cards light together.
  const sub = variant === 'main' ? null : SUBS[variant];
  const seq: string[] = useMemo(() => (variant === 'main'
    ? [...TRUNK.map((n) => n.id), 'sub', ...TAIL.map((n) => n.id)]
    : ['from', ...SUBS[variant].nodes.flatMap((n) => [n.id, ...routeSteps(n)]), 'to']), [variant]);
  const total = seq.length;
  useEffect(() => { setActive(0); }, [variant]);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % (total + 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, total]);

  // A box on a route takes its step from its place on the route (both routes light together).
  const routeStepOf = useMemo(() => {
    const map: Record<string, string> = {};
    (sub?.nodes ?? []).forEach((n) => n.routes?.forEach((r) => r.nodes.forEach((rn, k) => { map[rn.id] = `${n.id}#${k}`; })));
    return map;
  }, [sub]);
  const stateOf = (id: string): 'idle' | 'done' | 'active' => {
    const at = seq.indexOf(routeStepOf[id] ?? id);
    if (at < 0) return 'idle';
    return active === at ? 'active' : active > at ? 'done' : 'idle';
  };
  const jump = (id: string) => { setActive(Math.max(0, seq.indexOf(routeStepOf[id] ?? id))); setPlaying(false); };
  const grid = 'grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]';
  const cardRef = useRef<HTMLDivElement | null>(null);
  const paths = useSplitPaths(cardRef, [active, variant]);
  const splitLit = variant === 'main' && active >= seq.indexOf('sub');
  const mergeLit = variant === 'main' && stateOf(TAIL[0].id) !== 'idle';
  const open = (id: string) => onOpenWorkflow?.(id);
  /** The workflow a subflow's start and end pills go back to: the Enhanced SFEC Subflow belongs to the Company Subflow. */
  const parent = variant === 'sfec' ? SUBFLOW_WORKFLOW.company : MAIN_WORKFLOW;

  /** One row of a vertical chart, as on the Direct Application chart: box, branch line, side or escalation card. */
  const row = (node: FlowNode, i: number, list: FlowNode[], extra?: Record<string, string>) => {
    const state = stateOf(node.id);
    const sideHasLines = !!node.side && node.side.lines.length > 0;
    const prefix = node.kind === 'decision' ? `${node.side?.label || 'No'} → ` : node.kind === 'trigger' ? 'Not confirmed → ' : 'Fails → ';
    // Where a side answer comes back into the flow, and which side answers come back at this box.
    const rejoinIndex = (n: FlowNode, at: number) => (n.side?.rejoinAt ? list.findIndex((m) => m.id === n.side!.rejoinAt) : at + 1);
    const rejoinTo = node.side?.rejoin ? list[rejoinIndex(node, i)] : undefined;
    const joinsHere = list.filter((n, j) => j < i && n.side?.rejoin && rejoinIndex(n, j) === i);
    return (
      <React.Fragment key={node.id}>
        {i > 0 && <div className={grid}><Connector lit={state !== 'idle'} label={list[i - 1].down} /></div>}
        {joinsHere.map((n) => (
          <div key={`join-${n.id}`} className={grid}>
            <p className="justify-self-center rounded-full border border-success bg-success-bg px-3 py-0.5 text-[11px] font-semibold text-success">
              ↩ Also reached from “{n.title}” → {n.side!.label}
            </p>
            <span className="hidden md:block" /><span className="hidden md:block" />
          </div>
        ))}
        <div className={grid} {...(extra || {})}>
          <NodeBox node={node} state={state} onClick={() => jump(node.id)} />
          {node.side || node.escalate ? (
            <div className="relative hidden items-center md:flex" aria-hidden="true">
              <span className={`h-0.5 flex-1 ${state === 'active' ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
              <span className={`text-xs font-bold ${state === 'active' ? 'text-primary' : 'text-on-surface-secondary'}`}>▶</span>
            </div>
          ) : <span className="hidden md:block" />}
          {sideHasLines ? (
            <div className={`rounded-xl border border-default bg-surface-elevated px-3 py-2 transition-all duration-500 ${state === 'active' ? 'oe-flow-side-live' : ''}`}>
              <p className="text-xs font-bold text-on-surface">{node.side!.label} → {node.side!.title}</p>
              <ul className="mt-0.5 text-xs text-on-surface-secondary">{node.side!.lines.map((l) => <li key={l}>• {l}</li>)}</ul>
              {node.side!.opens && (
                <button type="button" onClick={() => (onOpenWorkflow ? open(node.side!.opens!.id) : jump(node.id))}
                  className="mt-1.5 rounded-lg border border-primary bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-surface-hover">
                  ⧉ Open the {node.side!.opens.title} →
                </button>
              )}
              {node.side!.rejoin && (
                <p className="mt-1 text-[11px] font-semibold text-success">
                  ↩ Then on to {rejoinTo ? <>“{rejoinTo.title}”</> : 'the next step'}{node.down ? `, like the ${node.down} answer` : ''}
                </p>
              )}
              {node.escalate && <div className="mt-2"><EscalationCard kind={node.escalate} live={false} prefix="Cannot: " /></div>}
            </div>
          ) : node.escalate ? (
            <EscalationCard kind={node.escalate} live={state === 'active'} prefix={prefix} />
          ) : <span className="hidden md:block" />}
        </div>
        {node.opens && (
          <div className={grid}>
            <button type="button" onClick={() => (onOpenWorkflow ? open(node.opens!.id) : jump(node.id))}
              className="justify-self-center rounded-lg border border-primary bg-surface px-3 py-1 text-xs font-semibold text-primary hover:bg-surface-hover">
              ⧉ Open the {node.opens.title} →
            </button>
            <span className="hidden md:block" /><span className="hidden md:block" />
          </div>
        )}
        {node.routes && routesBlock(node)}
      </React.Fragment>
    );
  };

  /** A decision's two routes side by side under it, joined again below (SWDA form | IBF form). */
  const routesBlock = (node: FlowNode) => {
    const routes = node.routes!;
    const lit = (k: number) => stateOf(`${node.id}#${k}`) !== 'idle';
    const firstLit = lit(0);
    const lastLit = lit(Math.max(...routes.map((r) => r.nodes.length)) - 1);
    return (
      <div className={grid}>
        <div className="relative grid grid-cols-2">
          <div className="col-span-2"><Connector lit={firstLit} /></div>
          <span aria-hidden="true" className={`absolute left-1/4 right-1/4 top-8 h-0.5 ${firstLit ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
          {routes.map((r) => (
            <div key={r.label} className="flex min-w-0 flex-col items-stretch px-1.5 pt-0">
              <Connector lit={firstLit} />
              <p className="mb-1 text-center text-[11px] font-bold uppercase tracking-wider text-success">{r.label}</p>
              {r.nodes.map((rn, k) => (
                <React.Fragment key={rn.id}>
                  {k > 0 && <Connector lit={stateOf(rn.id) !== 'idle'} />}
                  <NodeBox node={{ ...rn, escalate: undefined }} state={stateOf(rn.id)} onClick={() => jump(rn.id)} />
                  {rn.escalate && (
                    <p className="mt-1 text-center text-[11px] font-bold text-danger">
                      {ORDER_ESCALATION_POINTS[rn.escalate].no} {ORDER_ESCALATION_POINTS[rn.escalate].decision}
                    </p>
                  )}
                </React.Fragment>
              ))}
              {/* The shorter route's line runs on down to the join. */}
              <div className="flex min-h-8 flex-1 justify-center" aria-hidden="true">
                <span className={`w-0.5 rounded ${lastLit ? 'oe-flow-dash' : 'oe-flow-line'}`} />
              </div>
            </div>
          ))}
          <span aria-hidden="true" className={`absolute bottom-8 left-1/4 right-1/4 h-0.5 ${lastLit ? 'oe-flow-branch-dash' : 'oe-flow-line-strong'}`} />
          <div className="col-span-2"><Connector lit={lastLit} /></div>
        </div>
        <span className="hidden md:block" /><span className="hidden md:block" />
      </div>
    );
  };

  /** A start or end pill of a subflow, linking back to the main workflow. */
  const pill = (id: 'from' | 'to', title: string, line: string) => {
    const state = stateOf(id);
    return (
      <div className={grid}>
        <button type="button" onClick={() => (onOpenWorkflow ? open(parent.id) : jump(id))}
          className={`w-full max-w-md justify-self-center rounded-xl border-2 px-4 py-2 text-left break-words transition-all duration-500 ${
            id === 'to' ? 'bg-success-bg' : 'bg-surface'} ${state === 'active' ? 'oe-flow-active border-primary' : state === 'done' ? 'border-success' : 'border-default'}`}>
          <span className="block text-sm font-bold text-on-surface">{state === 'done' ? <span className="oe-flow-tick mr-1 text-success" aria-label="Done">✓</span> : id === 'from' ? '▶ ' : '✓ '}{title}</span>
          <span className="block text-xs text-on-surface-secondary">{line}</span>
          {onOpenWorkflow && <span className="mt-0.5 block text-[11px] font-semibold text-primary">Open {parent.title} →</span>}
        </button>
        <span className="hidden md:block" /><span className="hidden md:block" />
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="btn btn-outline" onClick={() => { setActive(0); setPlaying(true); }}>Restart</button>
        {trail && <div className="ml-auto flex flex-wrap items-center gap-2">{trail}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">
          {variant === 'main'
            ? 'Who pays decides the subflow: click a subflow card to open it. Click any box to stop the animation there.'
            : `Part of ${parent.title}. Click any box to stop the animation there.`}
        </span>
        <div className="ml-auto flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-info">▭ Automatic step</span>
          <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">◆ Decision</span>
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-danger">✉ Email</span>
          <span className="rounded-full bg-danger px-2 py-0.5 text-on-primary">E Escalation checkpoint</span>
          <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-on-surface-secondary">👤 A person acts</span>
        </div>
      </div>

      {variant === 'main' && (
      <div className="card border-l-4 border-danger p-4">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <div className="min-w-0 flex-1 basis-64 text-sm">
            <p className="font-bold text-on-surface">✉ Emails in this flow</p>
            <p className="mt-0.5 text-on-surface-secondary">
              The form request (to the learner or the company), the form data to staff (To the Finance team, Cc the Operations team), the enrolment result,
              the invoices (to the learner and Finance, or to the company) and the Needs Attention Alert when an order stops. Wording, To and Cc are edited in
              Training Provider → Templates → Order Enrolment Emails; every email with its live lists is on the Email Alerts tab of each subflow.
            </p>
            {lists && (
              <p className={`mt-1 text-xs font-semibold ${lists.enabled ? 'text-success' : 'text-warning'}`}>
                {lists.enabled ? '● The flow is ON' : '○ The flow is OFF: orders are not processed until it is switched on'}
              </p>
            )}
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Form data to staff: To</p>
            <Chips items={lists?.staffTo ?? []} tone="bg-danger-bg text-danger" empty={lists ? 'Not set yet' : 'Set in Order Enrolment Emails'} />
          </div>
          <div className="text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-secondary">Cc</p>
            <Chips items={lists?.staffCc ?? []} tone="bg-info-bg text-info" empty={lists ? 'None' : 'Set in Order Enrolment Emails'} />
          </div>
        </div>
      </div>
      )}

      <div ref={cardRef} className="card relative overflow-x-auto p-4 md:p-6">
        <div className="mb-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
          <p className="text-xs font-bold uppercase tracking-wider text-on-surface-secondary">{variant === 'main' ? 'Automatic flow' : `${sub!.label} subflow`}</p>
          <span />
          <p className="hidden text-xs font-bold uppercase tracking-wider text-danger md:block">
            {VIEW_CHECKPOINTS[variant].length ? `Escalation to Operations (${VIEW_CHECKPOINTS[variant].length} checkpoints)` : 'Other branch'}
          </p>
        </div>

        {variant === 'main' ? (
          <>
            {paths && (
              <svg className="pointer-events-none absolute left-0 top-0 z-[1] hidden md:block" width={paths.w} height={paths.h} aria-hidden="true">
                <path d={paths.split} className={splitLit ? 'oe-flow-svg oe-flow-svg-lit' : 'oe-flow-svg'} />
                <path d={paths.merge} className={mergeLit ? 'oe-flow-svg oe-flow-svg-lit' : 'oe-flow-svg'} />
              </svg>
            )}
            {TRUNK.map((node, i) => row(node, i, TRUNK, i === TRUNK.length - 1 ? { 'data-oe-split-from': '' } : undefined))}

            {/* The split into the two subflows */}
            <div data-oe-split-bar className="mt-2 hidden h-6 md:block" aria-hidden="true" />
            <div className="mt-2 grid gap-6 md:mt-0 md:grid-cols-2">
              {(['self', 'company'] as Path[]).map((p) => {
                const lane = LANES[p];
                const state = stateOf('sub');
                const checks = flatNodes(lane.nodes).map((n) => n.escalate).filter((k): k is OrderEscalationKind => !!k)
                  .filter((k, idx, all) => all.indexOf(k) === idx);
                return (
                  <div key={p}>
                    <div data-oe-lane-in={p}><Connector lit={state !== 'idle'} /></div>
                    <button type="button" onClick={() => (onOpenWorkflow ? open(SUBFLOW_WORKFLOW[p].id) : jump('sub'))}
                      className={`w-full rounded-2xl border-2 p-4 text-left transition-all duration-500 ${
                        state === 'active' ? 'oe-flow-active border-primary' : state === 'done' ? 'border-success' : 'border-default'} bg-surface hover:bg-surface-hover`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-on-surface">{state === 'done' ? <span className="oe-flow-tick mr-1 text-success" aria-label="Done">✓</span> : '⧉ '}{SUBFLOW_WORKFLOW[p].title}</span>
                        <span className="shrink-0 rounded-full bg-info-bg px-2 py-0.5 text-[10px] font-semibold text-info">{lane.label}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{lane.hint}</p>
                      <ol className="mt-2 space-y-0.5 text-xs text-on-surface-secondary">
                        {lane.nodes.filter((n) => n.kind !== 'decision' || n.routes).map((n, k) => (
                          <li key={n.id}>{k + 1}. {n.routes ? n.routes.map((r) => r.nodes[0]?.title.replace(/ emailed to the .*$/, '')).join(' or ') + ' (by course type)' : n.title}</li>
                        ))}
                      </ol>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {checks.map((k) => (
                          <span key={k} className="rounded bg-danger-bg px-1.5 py-0.5 text-[11px] font-bold text-danger">{ORDER_ESCALATION_POINTS[k].no} {ORDER_ESCALATION_POINTS[k].decision}</span>
                        ))}
                      </div>
                      <span className="mt-2 block text-xs font-semibold text-primary">Open the subflow →</span>
                    </button>
                    <div data-oe-lane-out={p}><Connector lit={stateOf(TAIL[0].id) !== 'idle'} /></div>
                  </div>
                );
              })}
            </div>
            <div data-oe-merge-bar className="hidden h-6 md:block" aria-hidden="true" />

            {/* Tail: calendars → done */}
            {TAIL.map((node, i) => (
              <React.Fragment key={node.id}>
                {i > 0 && <Connector lit={stateOf(node.id) !== 'idle'} />}
                <div className="mx-auto max-w-3xl" {...(i === 0 ? { 'data-oe-tail': '' } : {})}><NodeBox node={node} wide state={stateOf(node.id)} onClick={() => jump(node.id)} /></div>
              </React.Fragment>
            ))}
          </>
        ) : (
          <>
            {variant === 'sfec'
              ? pill('from', `From ${parent.title}`, 'Enhanced SFEC payment option? → Yes')
              : pill('from', `From ${MAIN_WORKFLOW.title}`, `Who pays? → ${sub!.label} (${sub!.hint.toLowerCase()})`)}
            <div className={grid}><Connector lit={stateOf(sub!.nodes[0].id) !== 'idle'} /></div>
            {sub!.nodes.map((node, i) => row(node, i, sub!.nodes))}
            <div className={grid}><Connector lit={stateOf('to') !== 'idle'} label={sub!.nodes[sub!.nodes.length - 1].down} /></div>
            {variant === 'sfec'
              ? pill('to', `Back to ${parent.title}`, 'The company has one invoice, at the net fee after the grant and the Enhanced SFEC')
              : pill('to', `Back to ${MAIN_WORKFLOW.title}`, 'Admin Calendar updates Google Calendar → Order enrolled and invoiced')}
          </>
        )}
      </div>

      <OeFlowStyles />
    </div>
  );
};

/** The escalation checkpoints of a Website Course Registration flow, shown on the Email Alerts tab (user request, 2026-12-17). */
export const OrderEscalationCheckpoints: React.FC<{ variant?: Variant }> = ({ variant = 'main' }) => (
  <div className="card border-l-4 border-danger p-4 text-sm">
    <p className="font-bold text-on-surface">✉ Escalation checkpoints ({VIEW_CHECKPOINTS[variant].length})</p>
    <p className="mt-0.5 text-on-surface-secondary">
      When the flow cannot go on by itself, the order stops at <span className="font-semibold text-danger">Needs attention</span> with
      the reason and its checkpoint number, and staff are emailed (template Needs Attention Alert). The order stays stopped until
      staff fix the cause and press Retry on it: Training Provider → Templates → Order Enrolment Emails → Recent orders.
    </p>
    <div className="mt-3 overflow-x-auto">
      <table className="table w-full text-xs">
        <thead>
          <tr><th className="text-left">No.</th><th className="text-left">Checkpoint</th><th className="text-left">Alert sent when</th><th className="text-left">What staff do</th><th className="text-left">Who is emailed</th></tr>
        </thead>
        <tbody>
          {VIEW_CHECKPOINTS[variant].map((kind) => {
            const point = ORDER_ESCALATION_POINTS[kind];
            return (
              <tr key={kind} className="align-top">
                <td><span className="rounded bg-danger-bg px-1.5 py-0.5 font-bold text-danger">{point.no}</span></td>
                <td className="font-semibold text-on-surface">{point.decision}</td>
                <td className="text-on-surface-secondary">{point.title}</td>
                <td className="text-on-surface-secondary">{point.action}</td>
                <td className="text-on-surface-secondary">{point.emailed === 'storefront' ? 'The storefront\'s escalation list (ai-mms Agentic Workflows → Registration)' : 'The Needs Attention Alert template\'s To and Cc (else the Scheduler Escalation Recipients), Cc the Operations team'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  </div>
);

/** The chart styles, shared with the other vertical SOP charts (TrainerAssignmentFlowChart). */
export const OeFlowStyles: React.FC = () => (
  <style jsx global>{`
    /* Resting connectors are dotted too (user request, 2026-12-17); the live one runs (oe-flow-dash). */
    .oe-flow-line { background-image: repeating-linear-gradient(180deg, rgb(var(--c-border-strong)) 0 6px, transparent 6px 10px); }
    /* Runs the full height of a decision row, behind the diamond: no gap when the side card is taller. */
    .oe-flow-spine { position: absolute; top: -1px; bottom: -1px; left: 50%; width: 2px; margin-left: -1px; border-radius: 2px; }
    .oe-flow-diamond { position: relative; }
    .oe-flow-line-strong { background-image: repeating-linear-gradient(90deg, rgb(var(--c-border-strong)) 0 6px, transparent 6px 10px); }
    /* Branch line: from the diamond's right corner (diamond 15rem wide) to the end of the column, plus the grid gap (0.75rem). */
    .oe-flow-branch-stem { position: absolute; top: 50%; height: 2px; transform: translateY(-50%); left: calc(50% + 7.5rem); right: -0.75rem; z-index: 0; }
    /* From a box (max-w-md, 28rem wide, centred) rather than the diamond's corner. */
    .oe-flow-branch-stem-box { left: calc(50% + min(50%, 14rem)); }
    /* NO on the branch, just past the diamond's right corner. */
    .oe-flow-branch-label { position: absolute; top: calc(50% - 1.15rem); left: calc(50% + 7.5rem + 0.5rem); line-height: 1; }
    /* The live branch: dashes running towards the side box. */
    .oe-flow-branch-dash {
      background-image: repeating-linear-gradient(90deg, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
      background-size: 20px 100%; animation: oeFlowDashX 0.6s linear infinite;
    }
    @keyframes oeFlowDashX { to { background-position: 20px 0; } }
    /* The measured split and merge lines (useSplitPaths). */
    .oe-flow-svg { fill: none; stroke: rgb(var(--c-border-strong)); stroke-width: 2; stroke-dasharray: 6 4; transition: stroke 0.4s; }
    .oe-flow-svg-lit { stroke: rgb(var(--c-primary)); stroke-dasharray: 6 4; animation: oeFlowSvgDash 0.6s linear infinite; }
    @keyframes oeFlowSvgDash { to { stroke-dashoffset: -20; } }
    .oe-flow-diamond {
      width: 15rem; height: 7.5rem; padding: 3px 6px; display: flex;
      clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
      background: rgb(var(--c-border-strong)); transition: transform 0.4s, background 0.4s;
    }
    .oe-flow-diamond.oe-flow-lit { background: rgb(var(--c-warning)); }
    .oe-flow-diamond-inner {
      flex: 1; display: flex; align-items: center; justify-content: center;
      clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); background: rgb(var(--c-warning-bg));
    }
    .oe-flow-diamond-text { max-width: 9rem; text-align: center; line-height: 1.15; }
    .oe-flow-diamond-active { transform: scale(1.08); animation: oeFlowBlink 1.2s ease-in-out infinite; }
    @keyframes oeFlowBlink { 50% { background: rgb(var(--c-primary)); } }
    .oe-flow-active { animation: oeFlowPulse 1.2s ease-in-out infinite; }
    /* A finished step gets a green tick that pops in as the flow passes it (as on the Pre Class Info Agentic Flow). */
    .oe-flow-tick { display: inline-block; animation: oeTickPop 0.45s ease-out both; }
    @keyframes oeTickPop { 0% { transform: scale(0); opacity: 0; } 60% { transform: scale(1.45); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
    .oe-flow-side-live { animation: oeFlowPulse 1.2s ease-in-out infinite; }
    .oe-flow-dash {
      background-image: repeating-linear-gradient(180deg, rgb(var(--c-primary)) 0 6px, transparent 6px 10px);
      background-size: 100% 20px; animation: oeFlowDash 0.6s linear infinite;
    }
    .oe-flow-packet { top: 0; animation: oeFlowPacket 1.7s ease-in-out infinite; /* = STEP_MS, written out: an interpolated value loses the duration in the dev build */ box-shadow: 0 0 0.5rem rgb(var(--c-primary)); }
    @keyframes oeFlowPulse {
      0%, 100% { box-shadow: 0 0 0 0 rgb(var(--c-primary) / 0.45); }
      50% { box-shadow: 0 0 0 0.45rem rgb(var(--c-primary) / 0); }
    }
    @keyframes oeFlowDash { to { background-position: 0 20px; } }
    /* The dot travels the whole line: the connector plus the spine of a decision row on either side (useConnectorReach). */
    @keyframes oeFlowPacket { 0% { top: calc(0px - var(--flow-before, 0px)); opacity: 0; } 15% { opacity: 1; } 100% { top: calc(100% + var(--flow-after, 0px) - 0.6rem); opacity: 0.2; } }
    @media (prefers-reduced-motion: reduce) {
      .oe-flow-active, .oe-flow-tick, .oe-flow-diamond-active, .oe-flow-dash, .oe-flow-packet, .oe-flow-side-live, .oe-flow-branch-dash, .oe-flow-svg-lit { animation: none; }
    }
  `}</style>
);

export default OrderEnrolmentFlowChart;
