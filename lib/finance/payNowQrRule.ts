/**
 * The PayNow QR code of a payment to the company (user request, 2026-12-17: the registration
 * email shows a PayNow QR for the net fee). Pure: builds the SGQR / EMVCo text a banking app
 * reads. The company's UEN and name are tenant data (Company Settings), never code.
 *
 * Layout (EMVCo merchant-presented QR, PayNow proxy):
 *   00 "01"                       payload format
 *   01 "12"                       dynamic (one payment)
 *   26  00 "SG.PAYNOW"            PayNow
 *       01 "2"                    proxy type UEN
 *       02 <UEN>
 *       03 "1" | "0"              the payer may change the amount (1) or not (0)
 *   52 "0000"  53 "702" (SGD)  54 <amount>  58 "SG"  59 <payee name>  60 "Singapore"
 *   62  01 <bill reference>
 *   63 <CRC-16/CCITT-FALSE of everything before it, including "6304">
 */
export interface PayNowQrInput {
  uen: string;
  /** Shown by the banking app; at most 25 characters are used. */
  payeeName: string;
  /** In dollars. 0 or less leaves the amount for the payer to type. */
  amount: number;
  /** The payer may change the amount (default true: a learner using SkillsFuture Credit pays less). */
  editable?: boolean;
  /** Bill reference, e.g. the order number. Letters, digits, space and - only; at most 25. */
  reference: string;
}

const field = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;

export function crc16Ccitt(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export const isUen = (v: unknown): boolean => /^[0-9A-Z]{9,10}$/.test(String(v ?? '').trim().toUpperCase());

/** The QR text, or null when there is no valid UEN to pay to. */
export function payNowQrText(input: PayNowQrInput): string | null {
  const uen = String(input.uen || '').trim().toUpperCase();
  if (!isUen(uen)) return null;
  const amount = Number.isFinite(input.amount) && input.amount > 0 ? Math.round(input.amount * 100) / 100 : 0;
  const editable = amount === 0 ? true : input.editable !== false;
  const name = (input.payeeName || 'NA').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 25) || 'NA';
  const reference = (input.reference || '').replace(/[^A-Za-z0-9 -]/g, '').trim().slice(0, 25);
  const body = [
    field('00', '01'),
    field('01', '12'),
    field('26', field('00', 'SG.PAYNOW') + field('01', '2') + field('02', uen) + field('03', editable ? '1' : '0')),
    field('52', '0000'),
    field('53', '702'),
    amount > 0 ? field('54', amount.toFixed(2)) : '',
    field('58', 'SG'),
    field('59', name),
    field('60', 'Singapore'),
    reference ? field('62', field('01', reference)) : '',
    '6304',
  ].join('');
  return body + crc16Ccitt(body);
}
