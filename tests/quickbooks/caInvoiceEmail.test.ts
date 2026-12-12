import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCaInvoiceEmailText,
  caInvoicePdfFileName,
  readCaInvoicePaymentDetails,
} from '../../lib/quickbooks/caInvoiceEmailBody';

const env = {
  CA_INVOICE_PAYNOW_UEN: '201200696W',
  CA_INVOICE_BANK_NAME: 'DBS Singapore',
  CA_INVOICE_BANK_SWIFT: 'DBSS SGSG',
  CA_INVOICE_ACCOUNT_TYPE: 'Current Account',
  CA_INVOICE_ACCOUNT_NAME: 'Example Pte. Ltd.',
  CA_INVOICE_ACCOUNT_NUMBER: '000-000000-0',
} as unknown as NodeJS.ProcessEnv;

test('email body follows the agreed payment format', () => {
  const text = buildCaInvoiceEmailText('TC26-1205-018928', readCaInvoicePaymentDetails(env));
  assert.equal(text, [
    'Attached is the invoice TC26-1205-018928',
    'Payment may be made by one of the following methods:',
    'PayNow to UEN: 201200696W',
    '(Please indicate your name and/or invoice numbers as a reference when making the PayNow payment.)',
    '',
    'Bank: DBS Singapore (SWIFT: DBSS SGSG)',
    '',
    'Account Type: Current Account',
    'Account Name: Example Pte. Ltd.',
    'Account Number: 000-000000-0',
    'Please let us know once payment has been made so our finance team can check the status and attach a screenshot for reference.',
  ].join('\n'));
});

test('missing payment configuration fails the send instead of emailing a partial block', () => {
  const partial = { ...env, CA_INVOICE_ACCOUNT_NUMBER: '' } as unknown as NodeJS.ProcessEnv;
  assert.throws(() => readCaInvoicePaymentDetails(partial), /CA_INVOICE_ACCOUNT_NUMBER/);
});

test('PDF attachment name matches the invoice number', () => {
  assert.equal(caInvoicePdfFileName('TC26-1205-018928'), 'CA_QB_invoice_TC26-1205-018928.pdf');
});
