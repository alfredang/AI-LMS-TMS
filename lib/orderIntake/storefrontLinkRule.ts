import { createHmac, timingSafeEqual } from 'crypto';
import { formRoute } from '../forms/ibfFormRule';

/**
 * Links the storefront puts in its course registration email (user rule, 2026-12-17: the
 * storefront sends the registration email, with the QR code and the link of the SWDA form).
 *
 * The storefront writes the email the moment the order is placed, before the TMS has found the
 * class or made the order's form token. So the email carries a link the storefront can build on
 * its own: the storefront order item ID, signed with the API key the two systems already share.
 * The TMS checks the signature and takes the learner to the right form.
 *
 *   form    /order-form/<item>?k=<signature>      → the Personal or the Company SWDA form
 *   change  /class-request?i=<item>&k=<signature> → Request for Postponement / Withdrawal
 *   paynow  QR picture only: the PayNow code of the order (reference and amount are signed)
 *
 * Pure (no database). The storefront twin is MMD_Email_Helper_Registration::signature in ai-mms:
 * change both together (tests/storefront-link-rule.test.ts pins the bytes).
 */
export type StorefrontLinkKind = 'form' | 'change' | 'paynow';

export const STOREFRONT_LINK_KINDS: StorefrontLinkKind[] = ['form', 'change', 'paynow'];
export const isStorefrontLinkKind = (v: unknown): v is StorefrontLinkKind => STOREFRONT_LINK_KINDS.includes(v as StorefrontLinkKind);

/** What is signed. `subject` is the order item ID (form, change) or `<order number>:<amount>` (paynow). */
export function storefrontLinkMessage(kind: StorefrontLinkKind, subject: string): string {
  return `storefront-link:${kind}:${subject}`;
}

/** 32 hex characters of HMAC-SHA256: short enough for a QR code, long enough not to be guessed. */
export function storefrontLinkSignature(secret: string, kind: StorefrontLinkKind, subject: string): string {
  return createHmac('sha256', secret).update(storefrontLinkMessage(kind, subject)).digest('hex').slice(0, 32);
}

/** True when the signature was made with one of the keys the storefront may hold. */
export function storefrontLinkValid(secrets: Array<string | undefined | null>, kind: StorefrontLinkKind, subject: string, signature: unknown): boolean {
  const given = String(signature ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(given)) return false;
  for (const secret of secrets) {
    if (!secret) continue;
    const want = storefrontLinkSignature(secret, kind, subject);
    if (timingSafeEqual(Buffer.from(want), Buffer.from(given))) return true;
  }
  return false;
}

export const isOrderItemId = (v: unknown): boolean => /^[1-9][0-9]{0,14}$/.test(String(v ?? ''));

const trimSite = (site: string) => site.replace(/\/+$/, '');

/** The link in the registration email that opens the order's SWDA form. */
export function orderFormEntryUrl(site: string, orderItemId: string | number, signature: string): string {
  return `${trimSite(site)}/order-form/${orderItemId}?k=${signature}`;
}

/** The link in the registration email that opens the Request for Postponement / Withdrawal form. */
export function classRequestEntryUrl(site: string, orderItemId: string | number, signature: string): string {
  return `${trimSite(site)}/class-request?i=${orderItemId}&k=${signature}`;
}

/** The subject signed for a PayNow QR: the order number and the amount in cents ("0" = the payer types it). */
export function payNowSubject(orderNumber: string, amountCents: number): string {
  return `${orderNumber}:${Math.max(0, Math.round(amountCents))}`;
}

/** Where the order's form link leads, from what the TMS holds about the order. */
export type OrderFormDestination =
  | { kind: 'form'; url: string }
  | { kind: 'wait'; reason: 'not_received' | 'class_pending' }
  | { kind: 'closed'; reason: 'cancelled' | 'not_funded' };

export function orderFormDestination(order: {
  state: string; sponsorship: string; formKind: string | null; token: string; courseRunUuid: string | null; cancelled: boolean;
  /** The class is an IBF course: the IBF Personal / IBF Company form address. */
  ibf?: boolean;
  /** A company form can be taken before the class is there (companyFormOpensBeforeClass). */
  opensBeforeClass?: boolean;
} | null): OrderFormDestination {
  if (!order) return { kind: 'wait', reason: 'not_received' };
  if (order.cancelled || order.state === 'cancelled') return { kind: 'closed', reason: 'cancelled' };
  if (order.state === 'skipped') return { kind: 'closed', reason: 'not_funded' };
  // The Personal Form needs the class. The Company Form is kept until the class is there (user request,
  // 2027-01-02; order 100043091 was refused its own link as "not valid" on 2026-12-29).
  if (!order.courseRunUuid && !order.opensBeforeClass) return { kind: 'wait', reason: 'class_pending' };
  const company = order.formKind ? order.formKind === 'company' : order.sponsorship === 'company';
  if (company) return { kind: 'form', url: `${formRoute('company', !!order.ibf)}/${order.token}` };
  return { kind: 'form', url: `${formRoute('personal', !!order.ibf)}/${order.courseRunUuid}?order=${encodeURIComponent(order.token)}` };
}
