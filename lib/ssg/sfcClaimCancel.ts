import crypto from 'crypto';
import { getSSGCredentialsService } from './services/credentials-service';
import { HttpClient, HTTPRequestBuilder, HttpMethod } from './utils/http-utils';
import { SFC_CLAIMS_SSG_APP } from './sfcClaimLookup';

/**
 * SSG "Cancel Claim": POST /skillsFutureCredits/claims/{claimId} (x-api-version v2), body
 * { nric, claimCancelCode } AES-encrypted and sent with the TPG certificate, as SSG's sample application
 * does (ssg-wsg/Sample-Codes, app/core/credit/cancel_claims.py: post_encrypted). The same app1
 * credentials as View Claim Details (./sfcClaimLookup.ts: app2/3/4 get 403).
 *
 * Cancelling a claim cannot be undone: the learner has to submit a new one. Callers look the claim
 * up first (lookupSfcClaim) and cancel only a claim that is this learner's, for this course and
 * still open. Used by the Withdrawal Subflow (lib/reschedule/withdrawalSfcClaim.ts).
 * Never throws.
 */
export type SfcClaimCancel = { ok: true } | { ok: false; reason: string };

const IV = Buffer.from('SSGAPIInitVector', 'utf8');

export async function cancelSfcClaim(claimId: string, nric: string, claimCancelCode: string): Promise<SfcClaimCancel> {
  const id = String(claimId || '').trim();
  const who = String(nric || '').trim().toUpperCase();
  const code = String(claimCancelCode || '').trim();
  if (!id || !who || !code) return { ok: false, reason: 'claim ID, NRIC and cancel code are all needed' };
  let credentials: any;
  try {
    credentials = await getSSGCredentialsService().getSSGCredentials(undefined, SFC_CLAIMS_SSG_APP);
  } catch (e: any) {
    return { ok: false, reason: `SSG ${SFC_CLAIMS_SSG_APP} credentials could not be read: ${e?.message || e}` };
  }
  if (!credentials?.certificateContent || !credentials.privateKeyContent || !credentials.encryptionKey) {
    return { ok: false, reason: `SSG ${SFC_CLAIMS_SSG_APP} credentials not configured` };
  }
  const base = credentials.ssgApiBaseUrl || process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
  try {
    const key = Buffer.from(credentials.encryptionKey, 'base64');
    const cipher = crypto.createCipheriv('aes-256-cbc', key, IV);
    const body = cipher.update(JSON.stringify({ nric: who, claimCancelCode: code }), 'utf8', 'base64') + cipher.final('base64');
    const decrypt = (text: string): string => {
      const de = crypto.createDecipheriv('aes-256-cbc', key, IV);
      return de.update(text, 'base64', 'utf8') + de.final('utf8');
    };
    const req = new HTTPRequestBuilder()
      .withEndpoint(base, `/skillsFutureCredits/claims/${encodeURIComponent(id)}`)
      .withMethod(HttpMethod.POST)
      .withHeader('x-api-version', 'v2')
      .withBody(body)
      .withCertificate(credentials.certificateContent, credentials.privateKeyContent)
      .build();
    const res = await new HttpClient(base, { 'Content-Type': 'application/json', Accept: 'application/json' }).request(req);

    // The answer may be encrypted or plain JSON, success and failure alike.
    let parsed: any = res.data;
    if (typeof parsed === 'string') {
      const raw = parsed;
      try { parsed = JSON.parse(decrypt(raw)); } catch {
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
      }
    } else if (typeof parsed?.error === 'string' && /^[A-Za-z0-9+/=]{24,}$/.test(parsed.error)) {
      try { parsed = { ...parsed, error: decrypt(parsed.error) }; } catch { /* keep the raw text */ }
    }
    const inner = Number(parsed?.status);
    const refused = res.status !== 200 || (Number.isFinite(inner) && inner >= 400);
    if (refused) {
      const detail = parsed?.error?.details?.[0]?.message || parsed?.error?.message
        || (typeof parsed?.error === 'string' ? parsed.error : '') || (typeof parsed === 'string' ? parsed : '');
      const status = res.status !== 200 ? res.status : inner;
      return { ok: false, reason: `SSG returned ${status}${detail ? `: ${String(detail).slice(0, 200)}` : ''}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, reason: e?.message || String(e) };
  }
}
