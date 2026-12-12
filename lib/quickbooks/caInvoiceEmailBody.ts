/**
 * The email a Company Application invoice goes out with.
 *
 * QuickBooks' own /send endpoint takes no message body, so the wording here is
 * sent through our Gmail sender with the invoice PDF attached.
 *
 * The payment details are the training provider's own bank and PayNow details,
 * so they come from configuration, not this file. Missing values fail the send
 * rather than emailing an employer an incomplete payment block.
 */

export interface CaInvoicePaymentDetails {
  paynowUen: string;
  bankName: string;
  bankSwift: string;
  accountType: string;
  accountName: string;
  accountNumber: string;
}

export function readCaInvoicePaymentDetails(env: NodeJS.ProcessEnv = process.env): CaInvoicePaymentDetails {
  const pick = (key: string): string => String(env[key] || '').trim();
  const details: CaInvoicePaymentDetails = {
    paynowUen: pick('CA_INVOICE_PAYNOW_UEN'),
    bankName: pick('CA_INVOICE_BANK_NAME'),
    bankSwift: pick('CA_INVOICE_BANK_SWIFT'),
    accountType: pick('CA_INVOICE_ACCOUNT_TYPE'),
    accountName: pick('CA_INVOICE_ACCOUNT_NAME'),
    accountNumber: pick('CA_INVOICE_ACCOUNT_NUMBER'),
  };
  const envNames: Record<keyof CaInvoicePaymentDetails, string> = {
    paynowUen: 'CA_INVOICE_PAYNOW_UEN',
    bankName: 'CA_INVOICE_BANK_NAME',
    bankSwift: 'CA_INVOICE_BANK_SWIFT',
    accountType: 'CA_INVOICE_ACCOUNT_TYPE',
    accountName: 'CA_INVOICE_ACCOUNT_NAME',
    accountNumber: 'CA_INVOICE_ACCOUNT_NUMBER',
  };
  const missing = (Object.keys(details) as (keyof CaInvoicePaymentDetails)[])
    .filter(key => !details[key])
    .map(key => envNames[key]);
  if (missing.length) {
    throw new Error(
      `Invoice email not sent: payment details are not configured (${missing.join(', ')}). ` +
        'Set the CA_INVOICE_* variables and try again.'
    );
  }
  return details;
}

/** The plain-text email, line for line in the agreed format. */
export function buildCaInvoiceEmailText(docNumber: string, p: CaInvoicePaymentDetails): string {
  return [
    `Attached is the invoice ${docNumber}`,
    'Payment may be made by one of the following methods:',
    `PayNow to UEN: ${p.paynowUen}`,
    '(Please indicate your name and/or invoice numbers as a reference when making the PayNow payment.)',
    '',
    `Bank: ${p.bankName} (SWIFT: ${p.bankSwift})`,
    '',
    `Account Type: ${p.accountType}`,
    `Account Name: ${p.accountName}`,
    `Account Number: ${p.accountNumber}`,
    'Please let us know once payment has been made so our finance team can check the status and attach a screenshot for reference.',
  ].join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildCaInvoiceEmailHtml(text: string): string {
  return `<pre style="font-family: Arial, sans-serif; font-size: 14px; color: #333; white-space: pre-wrap;">${escapeHtml(text)}</pre>`;
}

export function caInvoicePdfFileName(docNumber: string): string {
  const safe = String(docNumber || 'invoice').replace(/[^A-Za-z0-9._-]/g, '_');
  return `CA_QB_invoice_${safe}.pdf`;
}
