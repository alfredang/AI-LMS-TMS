import {
  WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill,
  platformAuthenticatorIsAvailable, startAuthentication, startRegistration,
} from '@simplewebauthn/browser';
import { PASSKEY_ASK_AGAIN_DAYS, PASSKEY_MESSAGES } from './auth/passkeyRule';
import { authService, type AuthResponse } from './services/authService';

/** Passkeys in the browser (rule: lib/auth/passkeyRule.ts). */
const HERE = 'tms_passkey_here';
const LATER = 'tms_passkey_later';
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private mode */ }
};

/** Has a passkey been made or used in this browser? Then the login page puts it first. */
export const passkeyOnThisDevice = () => read(HERE) === '1';
export const canUsePasskeys = () => browserSupportsWebAuthn();
/** Can this device make one with its own face, fingerprint or screen lock? */
export const canAddPasskey = async () => browserSupportsWebAuthn() && platformAuthenticatorIsAvailable().catch(() => false);

export async function shouldOfferPasskey(): Promise<boolean> {
  const later = Number(read(LATER) || 0);
  if (passkeyOnThisDevice() || Date.now() - later < PASSKEY_ASK_AGAIN_DAYS * 86_400_000) return false;
  return canAddPasskey();
}
export const askLater = () => write(LATER, String(Date.now()));
export const cancelPasskeyPrompt = () => WebAuthnAbortService.cancelCeremony();

const post = async (url: string, body: unknown) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({ success: false }));
};
/** The person closed the prompt, or another prompt replaced it: nothing to report. */
const dismissed = (e: unknown) => ['NotAllowedError', 'AbortError'].includes((e as Error)?.name);

/** Adds a passkey for the signed-in account. `cancelled` = the person closed the prompt. */
export async function addPasskey(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  try {
    const start = await post('/api/profile/passkeys', { action: 'options' });
    if (!start.success) {
      if (start.problem === 'reauth') { write(LATER, null); write(HERE, null); } // offered right after the next sign-in
      return { ok: false, error: start.error || PASSKEY_MESSAGES.failed };
    }
    const response = await startRegistration({ optionsJSON: start.options });
    const saved = await post('/api/profile/passkeys', { action: 'save', response });
    if (!saved.success) return { ok: false, error: saved.error || PASSKEY_MESSAGES.failed };
    write(HERE, '1');
    return { ok: true };
  } catch (e) {
    // This device already holds a passkey for the account.
    if ((e as Error)?.name === 'InvalidStateError') { write(HERE, '1'); return { ok: true }; }
    if (dismissed(e)) return { ok: false, cancelled: true };
    return { ok: false, error: 'The passkey could not be set up on this device. You can keep using the one-time code (OTP).' };
  }
}

/**
 * Signs in with a passkey. `autofill` waits quietly and shows the passkey in the email box's
 * suggestions; null = nothing happened (closed, replaced, or not supported).
 */
export async function signInWithPasskey(autofill = false): Promise<AuthResponse | null> {
  try {
    if (autofill && !(await browserSupportsWebAuthnAutofill())) return null;
    const start = await post('/api/auth/passkey-options', {});
    if (!start.success) return autofill ? null : { success: false, error: start.error || PASSKEY_MESSAGES.failed };
    const response = await startAuthentication({ optionsJSON: start.options, useBrowserAutofill: autofill });
    const answer = await authService.completePasskeySignIn(response);
    if (answer.success) write(HERE, '1');
    else if (answer.problem === 'unknown') write(HERE, null);
    return answer;
  } catch (e) {
    return autofill || dismissed(e) ? null : { success: false, error: PASSKEY_MESSAGES.failed };
  }
}
