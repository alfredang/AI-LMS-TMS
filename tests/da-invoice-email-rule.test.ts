import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  daFinanceEmailState, daInvoiceDetailsHtml, daLearnerEmailState, daPaymentNote, memoWithTpgPayment, netFeeOf, usesSkillsFutureCredit,
} from '../lib/directApplicationInvoiceEmailRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES } from '../lib/orderIntake/orderIntakeRule';
import { EMAIL_TEAM_CC, EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../lib/staffTeams/staffTeamRule';
import { DA_ESCALATION_POINTS } from '../lib/directApplicationEscalationRule';

const base = {
  application_status: 'Confirmed', enrolment_id: 'ENR-2612-050178', trainee_email: 'learner@example.com',
  invoice_id: '164713', grant_invoice_id: '164714', sfc_invoice_id: '164715', grant_id: 'GRN-2612-086128',
  skillsfuture_credit: '312.00', skillsfuture_credit_claim_id: '2005163226',
};

test('the learner is emailed once enrolment, invoice and claim ID are there', () => {
  assert.equal(daLearnerEmailState(base), 'ready');
  assert.equal(daLearnerEmailState({ ...base, enrolment_id: '' }), 'not_enrolled');
  assert.equal(daLearnerEmailState({ ...base, invoice_id: 'MANUAL' }), 'no_invoice');
  assert.equal(daLearnerEmailState({ ...base, trainee_email: '' }), 'no_learner_email');
  assert.equal(daLearnerEmailState({ ...base, application_status: 'Cancelled' }), 'cancelled');
});

test('an application that uses SkillsFuture Credit waits for its claim ID; one that does not is never held', () => {
  assert.equal(daLearnerEmailState({ ...base, skillsfuture_credit_claim_id: '' }), 'waiting_claim_id');
  assert.equal(daFinanceEmailState({ ...base, skillsfuture_credit_claim_id: null }), 'waiting_claim_id');
  // No SkillsFuture Credit (the learner may have used theirs up): the claim ID is skipped.
  const noSfc = { ...base, skillsfuture_credit: null, skillsfuture_credit_claim_id: null, sfc_invoice_id: null };
  assert.equal(usesSkillsFutureCredit(noSfc), false);
  assert.equal(daLearnerEmailState(noSfc), 'ready');
  assert.equal(daFinanceEmailState(noSfc), 'ready');
  assert.equal(usesSkillsFutureCredit({ ...base, skillsfuture_credit: '0.00' }), false);
});

test('Finance gets one email, so it waits for both the grant and the SkillsFuture Credit invoice', () => {
  assert.equal(daFinanceEmailState(base), 'ready');
  assert.equal(daFinanceEmailState({ ...base, grant_invoice_id: null }), 'waiting_grant_invoice');
  assert.equal(daFinanceEmailState({ ...base, sfc_invoice_id: '' }), 'waiting_sfc_invoice');
  assert.equal(daFinanceEmailState({ ...base, grant_id: null, grant_invoice_id: null, skillsfuture_credit: 0, sfc_invoice_id: null }), 'nothing_to_send');
});

test('net fee and the payment note', () => {
  assert.equal(netFeeOf({ courseFee: 800, gst: 72, grantAmount: 560, skillsFutureCredit: 0 }), 312);
  assert.equal(netFeeOf({ courseFee: 800, gst: 72, grantAmount: 560, skillsFutureCredit: 312 }), 0);
  assert.match(daPaymentNote('paid', 312), /\$312\.00 paid on TPGateway\. No further payment is needed/);
  assert.match(daPaymentNote('pending', 312), /payable: \$312\.00.*pending/);
  assert.match(daPaymentNote('unknown', 0), /No payment is due/);
});

test('an invoice paid on TPGateway says so once, in words only', () => {
  assert.equal(memoWithTpgPayment('', 'paid', 312), 'Net fee of $312.00 paid on TPGateway.');
  assert.equal(memoWithTpgPayment('Thank you', 'paid', 312), 'Thank you\nNet fee of $312.00 paid on TPGateway.');
  assert.equal(memoWithTpgPayment('Net fee of $312.00 paid on TPGateway.', 'paid', 312), null);
  assert.equal(memoWithTpgPayment('', 'pending', 312), null);
  assert.equal(memoWithTpgPayment('', 'paid', 0), null);
});

test('the invoice details table shows the IDs and the net fee, and leaves out what does not apply', () => {
  const html = daInvoiceDetailsHtml({
    invoiceNumber: 'TC26-1216-050178', enrolmentId: 'ENR-2612-050178', grantIds: ['GRN-2612-086128'], claimId: '',
    courseFee: 800, gst: 72, grantAmount: 560, skillsFutureCredit: 0, netFee: 312,
  });
  for (const text of ['TC26-1216-050178', 'ENR-2612-050178', 'GRN-2612-086128', 'Net fee payable', '$312.00']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('claim ID'));
  assert.ok(!html.includes('Less SkillsFuture Credit'));
});

test('templates: the learner invoice is copied to Finance, the Finance email goes To the Finance team', () => {
  assert.deepEqual(EMAIL_TEAM_CC.da_invoice_learner, ['finance']);
  assert.equal(EMAIL_TEAM_TO_FALLBACK.da_invoice_finance, 'finance');
  assert.ok(ORDER_EMAIL_STAFF_KEYS.includes('da_invoice_finance'));
  assert.ok(!ORDER_EMAIL_STAFF_KEYS.includes('da_invoice_learner'));
  assert.deepEqual(ccWithTeams('da_invoice_learner', [], { finance: [{ name: 'F', email: 'fin@x.sg' }] }, ['learner@x.sg']), ['fin@x.sg']);
  for (const key of ['da_invoice_learner', 'da_invoice_finance'] as const) {
    const t = DEFAULT_ORDER_EMAIL_TEMPLATES[key];
    assert.equal(t.to, ''); assert.equal(t.cc, '');
    assert.ok(t.body.includes(`{${ORDER_EMAIL_REQUIRED_VARIABLE[key]!.name}}`));
    for (const used of `${t.subject} ${t.body}`.match(/\{[A-Z_]+\}/g) || []) assert.ok(ORDER_EMAIL_VARIABLES[key].includes(used.slice(1, -1)), `${key} ${used}`);
  }
});

test('wiring: sent after each scheduled run, QuickBooks does not send a second copy, a missing claim ID is escalated', () => {
  assert.match(fs.readFileSync('lib/directApplicationAutomation.ts', 'utf8'), /sendDaInvoiceEmails\(\{ dryRun: false \}\)/);
  assert.match(fs.readFileSync('lib/autoEnrolDirectApplications.ts', 'utf8'), /!tmsEmailsInvoice &&/);
  const service = fs.readFileSync('lib/directApplicationInvoiceEmail.ts', 'utf8');
  assert.match(service, /if \(!settings\.daInvoiceEmailEnabled && !dryRun && !previewTo\) return summary;/);
  assert.match(service, /avoidDuplicateRetry: true/);
  assert.ok(DA_ESCALATION_POINTS.claim_id_waiting);
  for (const file of ['lib/orderIntake/orderIntakeSchema.ts', 'database/migrations/order_intake.sql']) {
    const sql = fs.readFileSync(file, 'utf8');
    assert.match(sql, /da_invoice_email_enabled BOOLEAN NOT NULL DEFAULT FALSE/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS da_invoice_email_log/);
  }
});
