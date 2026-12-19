/**
 * Website list price for a course code, from ai-mms GET /courses/api_courses?sku=<code>
 * (data.fee.list_price_raw). Read only. Key: AI_MMS_COURSE_PRICE_KEY (sent as X-API-Key).
 * A course ai-mms does not know returns null (the caller sets a flagged fee, never guesses).
 */
const DEFAULT_BASE = 'https://www.tertiarycourses.com.sg';

function baseUrl(): string {
  return (process.env.AI_MMS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

export async function fetchListPrice(courseCode: string, key: string): Promise<number | null> {
  const url = `${baseUrl()}/courses/api_courses?sku=${encodeURIComponent(courseCode)}`;
  const res = await fetch(url, {
    headers: { 'X-API-Key': key, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`ai-mms course price answered HTTP ${res.status} for ${courseCode}`);
  const body: any = await res.json();
  const v = Number(body?.data?.fee?.list_price_raw);
  return Number.isFinite(v) && v >= 0 ? v : null;
}
