import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { useLms } from '@contexts/LmsContext';
import LoginScreen from '@components/LoginScreen';
import { Spinner } from '@components/ui';

// The class QR code a trainer shows on the Assessment Summary Record section, so learners
// sign their record on their own phone (rule: lib/assessment/signOnPhoneRule.ts).
// A phone that is not signed in signs in with the usual email code first; then the page
// asks for a sign-on-phone ticket for the learner's own record and opens /sign/<ticket>.
// Signing in proves who is signing: a learner can only ever sign their own record.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function ClassSignPage() {
  const router = useRouter();
  const { isAuthenticated, isLoading, currentUser, logout } = useLms();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    if (!router.isReady || isLoading || !isAuthenticated || asked.current) return;
    if (!UUID_RE.test(runId)) { setError('This QR code is not valid. Ask your trainer to show it again.'); return; }
    asked.current = true;
    fetch('/api/assessments/sign-on-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'learner', courseRunId: runId }),
    })
      .then(async r => ({ ok: r.ok, j: await r.json().catch(() => null) }))
      .then(({ ok, j }) => {
        if (ok && j?.success && j.t) router.replace(`/sign/${encodeURIComponent(j.t)}`);
        else setError(j?.error || 'Your record could not be opened. Please try again.');
      })
      .catch(() => setError('Your record could not be opened. Check your connection and try again.'));
  }, [router, runId, isAuthenticated, isLoading]);

  if (!router.isReady || isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        <Head><title>Sign in to sign your Assessment Summary Record</title></Head>
        <div className="bg-info-bg text-info text-center text-sm font-semibold px-4 py-2">
          Sign in with the email you registered for the class. You will come straight back to sign your Assessment Summary Record.
        </div>
        <LoginScreen />
      </>
    );
  }

  return (
    <>
      <Head><title>Sign your Assessment Summary Record</title></Head>
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="card w-full max-w-md p-6 text-center space-y-3">
          {error ? (
            <>
              <h1 className="text-xl font-bold text-on-surface">Cannot open your record</h1>
              <p className="text-on-surface-secondary text-sm">{error}</p>
              <p className="text-xs text-muted">Signed in as {currentUser?.email || currentUser?.fullName}</p>
              <button
                type="button"
                className="btn btn-outline"
                onClick={async () => { await logout(); asked.current = false; setError(null); }}
              >
                Sign in with another email
              </button>
            </>
          ) : (
            <>
              <Spinner size="lg" />
              <p className="text-on-surface-secondary text-sm">Opening your Assessment Summary Record…</p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
