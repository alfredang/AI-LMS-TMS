export interface FeedTarget { providerId: string; siteKey: string; storeId: number; countryCode: 'SG' }
export interface FeedCursor { modifiedAt: string; itemId: number }
export interface MmsCalendarReceipt {
  orderId: number; orderItemId: number; productId: number; registrationNumber: string; modifiedAt: string;
  courseCode: string; courseTitle: string; sourceStatus: 'Received' | 'Cancelled';
  startDate: string | null; endDate: string | null; externalRunId: string | null;
  person: { email: string | null; name: string }; sessions: { startAt: string; endAt: string; deliveryMode: string; venue: string | null }[];
  facts: { quantity: string; courseDateLabel?: string; courseStartTime?: string; courseEndTime?: string;
    currentAssignment?: unknown; nativeRosterObservation?: { activeRunIds: number[] }; [key: string]: unknown };
  nativeClass?: { runId: number; classId: string; eventId: string | null } | null;
  issues: string[];
}
export interface FeedRequest { schemaVersion: 1; mode: 'feed'; purpose?: 'calendar'; target: FeedTarget; scan: 'changes' | 'snapshot' | 'upcoming'; includePlacementDates?: true;
  limit: number; after: FeedCursor; through?: string; throughItemId?: number; classStartFrom?: string }
export interface FeedPage { schemaVersion: 1; mode: 'feed'; target: FeedTarget; scan: FeedRequest['scan'];
  through: string; throughItemId: number; classStartFrom?: string; complete: true; hasMore: boolean; next: FeedCursor; receipts: MmsCalendarReceipt[];
  placedAtByItem?: Record<string, string> }
/** Pass the booking's effective dates after resolving any transfer. */
export function mmsCalendarStartsOnOrAfter(receipt: MmsCalendarReceipt, today: string): boolean {
  const start = receipt.startDate;
  return typeof start === 'string' && start >= today && timestamp(start + ' 00:00:00');
}
const timestamp = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
  && Number.isFinite(Date.parse(s.replace(' ', 'T') + 'Z')) && new Date(s.replace(' ', 'T') + 'Z').toISOString().slice(0,19).replace('T',' ') === s;
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const sameTarget = (a: FeedTarget, b: FeedTarget) => !!a && a.providerId === b.providerId && a.siteKey === b.siteKey && a.storeId === b.storeId && a.countryCode === b.countryCode;
const compare = (a: FeedCursor, b: FeedCursor) => a.modifiedAt.localeCompare(b.modifiedAt) || a.itemId - b.itemId;

/** Validate a whole page before storing any receipt or advancing its cursor. */
export function validateMmsFeedPage(raw: unknown, request: FeedRequest): FeedPage {
  const page = raw as FeedPage;
  if (!page || page.schemaVersion !== 1 || page.mode !== 'feed' || page.scan !== request.scan || page.complete !== true
    || !sameTarget(page.target, request.target)
    || request.scan === 'upcoming' && (!request.classStartFrom || page.classStartFrom !== request.classStartFrom)
    || !timestamp(page.through) || !Number.isSafeInteger(page.throughItemId) || page.throughItemId < 0
    || request.through && page.through !== request.through || request.throughItemId !== undefined && page.throughItemId !== request.throughItemId
    || typeof page.hasMore !== 'boolean' || !Array.isArray(page.receipts) || page.receipts.length > request.limit
    || !page.next || !timestamp(page.next.modifiedAt) || !Number.isSafeInteger(page.next.itemId) || page.next.itemId < 0) throw new Error('invalid_mms_feed_page');
  let previous = request.after;
  for (const receipt of page.receipts) {
    if (!positive(receipt.orderId) || !positive(receipt.orderItemId) || !positive(receipt.productId) || !receipt.registrationNumber
      || !timestamp(receipt.modifiedAt) || receipt.modifiedAt > page.through || receipt.orderItemId > page.throughItemId
      || typeof receipt.courseCode !== 'string' || receipt.courseCode.length > 100 || typeof receipt.courseTitle !== 'string' || receipt.courseTitle.length > 500
      || !['Received', 'Cancelled'].includes(receipt.sourceStatus) || !Array.isArray(receipt.sessions) || receipt.sessions.length > 120
      || !Array.isArray(receipt.issues) || receipt.issues.length > 100 || receipt.issues.some(i => typeof i !== 'string')
      || !receipt.person || typeof receipt.person.name !== 'string' || typeof receipt.person.email !== 'string' && receipt.person.email !== null
      || !receipt.facts || typeof receipt.facts.quantity !== 'string') throw new Error('invalid_mms_feed_receipt');
    const next = { modifiedAt: receipt.modifiedAt, itemId: receipt.orderItemId };
    if (request.scan === 'changes' ? compare(next, previous) <= 0 : next.itemId <= previous.itemId) throw new Error('unordered_mms_feed');
    previous = next;
  }
  if (page.hasMore && page.receipts.length === 0 || page.next.itemId !== previous.itemId || page.next.modifiedAt !== previous.modifiedAt) throw new Error('nonprogressing_mms_feed');
  if (page.placedAtByItem !== undefined) {
    if (!request.includePlacementDates || !page.placedAtByItem || typeof page.placedAtByItem !== 'object' || Array.isArray(page.placedAtByItem)) throw new Error('invalid_mms_placement_dates');
    const modifications = new Map(page.receipts.map(receipt => [String(receipt.orderItemId), receipt.modifiedAt]));
    for (const [itemId, placedAt] of Object.entries(page.placedAtByItem)) {
      const modifiedAt = modifications.get(itemId);
      if (!timestamp(placedAt) || !modifiedAt || placedAt > modifiedAt) throw new Error('invalid_mms_placement_dates');
    }
  }
  return page;
}

export async function readMmsFeed(url: string, apiKey: string, request: FeedRequest, fetcher = fetch): Promise<FeedPage> {
  const endpoint = new URL('/courses/api_tms_registration_feed', url);
  if (endpoint.protocol !== 'https:' && !['127.0.0.1','localhost'].includes(endpoint.hostname) || endpoint.username || endpoint.password) throw new Error('invalid_mms_feed_origin');
  const response = await fetcher(endpoint, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
    body: JSON.stringify(request), signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`mms_feed_http_${response.status}`);
  const text = await response.text();
  if (text.length > 2_000_000) throw new Error('mms_feed_response_too_large');
  return validateMmsFeedPage(JSON.parse(text), request);
}
