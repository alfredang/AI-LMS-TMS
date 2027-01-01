import React, { useEffect, useState } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { addPasskey, canAddPasskey } from '@lib/passkeyClient';
import { trainingProviderService } from '@lib/services/trainingProviderService';

interface Shown { passwordLogin: boolean; googleSignIn: boolean; passkeySignIn: boolean }
const NOTHING: Shown = { passwordLogin: false, googleSignIn: false, passkeySignIn: false };
let answer: Promise<Shown> | undefined;

/**
 * What this TMS accepts (lib/auth/signInPolicyRule.ts). Off until the server says it is on, so a
 * password control never shows where passwords are switched off.
 */
export function useSignInPolicy(): Shown {
  const [on, setOn] = useState(NOTHING);
  useEffect(() => {
    let shown = true;
    answer ||= trainingProviderService.getTrainingProviderInfo().then((r) => {
      if (!r.success) answer = undefined; // asked again by the next screen
      return {
        passwordLogin: r.data?.passwordLogin === true,
        googleSignIn: r.data?.googleSignIn === true,
        passkeySignIn: r.data?.passkeySignIn === true,
      };
    });
    answer.then((value) => { if (shown) setOn(value); });
    return () => { shown = false; };
  }, []);
  return on;
}

export const usePasswordLogin = (): boolean => useSignInPolicy().passwordLogin;

interface Passkey { id: string; device: string; createdAt: string; lastUsedAt: string | null }
const day = (value: string) => new Date(value).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });

/** The person's own passkeys: Face ID, fingerprint or screen lock (lib/auth/passkeyRule.ts). */
const Passkeys: React.FC = () => {
  const [list, setList] = useState<Passkey[] | null>(null);
  const [canAdd, setCanAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = async () => {
    const r = await fetch('/api/profile/passkeys').then((x) => x.json()).catch(() => null);
    if (r?.success) setList(r.passkeys);
  };
  useEffect(() => { load(); canAddPasskey().then(setCanAdd); }, []);
  const add = async () => {
    setBusy(true);
    setNote(null);
    const added = await addPasskey();
    if (added.ok) await load();
    setNote(added.ok ? 'Done. You can use it the next time you sign in on this device.' : added.error || null);
    setBusy(false);
  };
  const remove = async (id: string) => {
    setBusy(true);
    const r = await fetch('/api/profile/passkeys', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    }).catch(() => null);
    setNote(r?.ok ? 'Removed.' : 'It could not be removed. Please try again.');
    await load();
    setBusy(false);
  };
  return (
    <div className="mt-6 border-t border-default pt-6">
      <p className="font-semibold text-on-surface">Face ID, fingerprint or screen lock (passkey)</p>
      <p className="mt-1 text-sm text-muted">Sign in on your own device without waiting for a code. The OTP keeps working.</p>
      {!!list?.length && (
        <ul className="mt-4 space-y-2">
          {list.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-default px-4 py-3">
              <span>
                <span className="block font-semibold text-on-surface">{k.device}</span>
                <span className="text-sm text-muted">
                  Added {day(k.createdAt)}{k.lastUsedAt ? `, last used ${day(k.lastUsedAt)}` : ''}
                </span>
              </span>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => remove(k.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      {list && !list.length && <p className="mt-4 text-sm text-muted">No passkey added yet.</p>}
      {canAdd && <Button className="mt-4" size="sm" disabled={busy} onClick={add}>Add a passkey on this device</Button>}
      {note && <p role="status" className="mt-3 text-sm text-on-surface">{note}</p>}
    </div>
  );
};

/** Login Details on a profile where everyone signs in with the email code. */
export const OtpLoginDetails: React.FC<{ loginId: string }> = ({ loginId }) => {
  const { passkeySignIn } = useSignInPolicy();
  return (
  <Card className="p-8 mt-8">
    <h2 className="text-xl font-bold mb-4">Login Details</h2>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4">
      <div>
        <p className="text-sm text-muted">Login ID</p>
        <p className="font-semibold text-on-surface break-words">{loginId}</p>
      </div>
      <div>
        <p className="text-sm text-muted">Sign-in</p>
        <p className="font-semibold text-on-surface">One-time code (OTP) sent to your email. No password is needed.</p>
      </div>
    </div>
    {passkeySignIn && <Passkeys />}
  </Card>
  );
};
