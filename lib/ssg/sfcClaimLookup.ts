import crypto from 'crypto';
import { getSSGCredentialsService } from './services/credentials-service';
import { HttpClient, HTTPRequestBuilder, HttpMethod } from './utils/http-utils';

/**
 * SSG "View Claim Details": GET /skillsFutureCredits/claims/{claimId}?nric=… (x-api-version v2).
 * Only the app1 TPG credentials may call it (app2/3/4 get 403), so SFC_CLAIMS_SSG_APP defaults to app1.
 * The answer may come back AES-encrypted; `data.claim` carries the status and the amount.
 *
 * Used by the SWDA / IBF Personal forms to check a learner's Claim ID (lib/proforma/proformaRule.ts
 * claimCheck) and by the Financial Dashboard refresh (lib/services/tpgStatusRefresh.ts).
 */
export const SFC_CLAIMS_SSG_APP = (process.env.SFC_CLAIMS_SSG_APP || 'app1').trim() || 'app1';

export type SfcClaimLookup =
  | { kind: 'found'; status: string; amount: number | null; courseCode: string | null; raw: any }
  | { kind: 'not_found' }
  | { kind: 'unavailable'; reason: string };

const pick = (...v: unknown[]) => {
  for (const x of v) { const s = String(x ?? '').trim(); if (s) return s; }
  return null;
};

export async function lookupSfcClaim(claimId: string, nric: string): Promise<SfcClaimLookup> {
  const id = String(claimId || '').trim();
  const who = String(nric || '').trim().toUpperCase();
  if (!id || !who) return { kind: 'not_found' };
  let credentials: any;
  try {
    credentials = await getSSGCredentialsService().getSSGCredentials(undefined, SFC_CLAIMS_SSG_APP);
  } catch (e: any) {
    return { kind: 'unavailable', reason: `SSG ${SFC_CLAIMS_SSG_APP} credentials could not be read: ${e?.message || e}` };
  }
  if (!credentials?.certificateContent || !credentials.privateKeyContent) {
    return { kind: 'unavailable', reason: `SSG ${SFC_CLAIMS_SSG_APP} credentials not configured` };
  }
  const base = credentials.ssgApiBaseUrl || process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
  try {
    const req = new HTTPRequestBuilder()
      .withEndpoint(base, `/skillsFutureCredits/claims/${encodeURIComponent(id)}`)
      .withMethod(HttpMethod.GET)
      .withHeader('x-api-version', 'v2')
      .withParam('nric', who)
      .withCertificate(credentials.certificateContent, credentials.privateKeyContent)
      .build();
    const res = await new HttpClient(base, { Accept: 'application/json' }).request(req);
    const decrypt = (text: string): string => {
      const key = Buffer.from(credentials.encryptionKey, 'base64');
      const de = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from('SSGAPIInitVector', 'utf8'));
      return de.update(text, 'base64', 'utf8') + de.final('utf8');
    };
    // SSG answers an unknown claim (or one that is not this NRIC's) with 404, its error text encrypted
    // (seen 2026-12-18). Anything else that is not 200, a 400 included, is kept for Finance to check:
    // a learner is never told their claim does not exist unless SSG said so.
    if (res.status === 404) return { kind: 'not_found' };
    if (res.status !== 200) {
      let detail = typeof res.data === 'string' ? res.data : String((res.data as any)?.error ?? JSON.stringify(res.data ?? ''));
      try { if (credentials.encryptionKey && /^[A-Za-z0-9+/=]{24,}$/.test(detail)) detail = decrypt(detail); } catch { /* keep the raw text */ }
      return { kind: 'unavailable', reason: `SSG returned ${res.status}: ${detail.slice(0, 200)}` };
    }
    let body: any = res.data;
    if (typeof body === 'string' && credentials.encryptionKey) body = JSON.parse(decrypt(body));
    const claim = body?.data?.claim;
    const status = pick(claim?.status);
    if (!claim || !status) return { kind: 'not_found' };
    const amount = Number(claim.amount ?? claim.claimAmount);
    return {
      kind: 'found',
      status,
      amount: Number.isFinite(amount) ? amount : null,
      courseCode: pick(claim.course?.referenceNumber, claim.course?.id, claim.courseReferenceNumber, claim.courseId),
      raw: claim,
    };
  } catch (e: any) {
    return { kind: 'unavailable', reason: e?.message || String(e) };
  }
}
