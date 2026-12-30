import React, { useEffect, useState } from 'react';
import { Card } from '../ui/Card';
import { trainingProviderService } from '@lib/services/trainingProviderService';

interface Shown { passwordLogin: boolean; googleSignIn: boolean }
const NOTHING: Shown = { passwordLogin: false, googleSignIn: false };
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
      return { passwordLogin: r.data?.passwordLogin === true, googleSignIn: r.data?.googleSignIn === true };
    });
    answer.then((value) => { if (shown) setOn(value); });
    return () => { shown = false; };
  }, []);
  return on;
}

export const usePasswordLogin = (): boolean => useSignInPolicy().passwordLogin;

/** Login Details on a profile where everyone signs in with the email code. */
export const OtpLoginDetails: React.FC<{ loginId: string }> = ({ loginId }) => (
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
  </Card>
);
