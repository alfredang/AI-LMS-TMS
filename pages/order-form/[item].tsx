import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';

// PUBLIC page behind the form link and QR code of the storefront's course registration email
// (user rule, 2026-12-17). The storefront writes that email the moment the order is placed, so
// the link names the order item, signed (lib/orderIntake/storefrontLinkRule.ts). This page asks
// the TMS where the order's form is and goes there: the SWDA Personal form for a self-sponsored
// order (once its class is ready) or the Company SWDA form for a company-sponsored one. While the
// order is still on its way, it checks again every 20 seconds.

type Destination =
  | { kind: 'form'; url: string }
  | { kind: 'wait'; reason: 'not_received' | 'class_pending' }
  | { kind: 'closed'; reason: 'cancelled' | 'not_funded' };

const RETRY_MS = 20_000;

const WAIT_TEXT: Record<'not_received' | 'class_pending', string> = {
  not_received: 'We are still receiving your registration. This page opens your enrolment form by itself in a moment.',
  class_pending: 'We are getting your class ready. This page opens your enrolment form by itself as soon as it is ready.',
};

const CLOSED_TEXT: Record<'cancelled' | 'not_funded', string> = {
  cancelled: 'This registration was cancelled, so no enrolment form is needed. If this is a mistake, please contact us.',
  not_funded: 'This course does not need an enrolment form.',
};

export default function OrderFormPage() {
  const router = useRouter();
  const item = typeof router.query.item === 'string' ? router.query.item : '';
  const key = typeof router.query.k === 'string' ? router.query.k : '';
  const [destination, setDestination] = useState<Destination | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!router.isReady) return;
    if (!item || !key) { setError('This link is not complete. Please open it from your registration email.'); return; }
    let cancelled = false;
    fetch(`/api/public/storefront-link?t=form&i=${encodeURIComponent(item)}&k=${encodeURIComponent(key)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (cancelled) return;
        if (!r.ok || !data?.success) { setError(data?.error || 'This link is not valid.'); return; }
        const d: Destination = data.destination;
        setDestination(d);
        if (d.kind === 'form') window.location.replace(d.url);
      })
      .catch(() => { if (!cancelled) setError('We could not reach the enrolment system. Please try again in a minute.'); });
    return () => { cancelled = true; };
  }, [router.isReady, item, key, tries]);

  useEffect(() => {
    if (destination?.kind !== 'wait') return;
    const t = setTimeout(() => setTries((n) => n + 1), RETRY_MS);
    return () => clearTimeout(t);
  }, [destination, tries]);

  let body: React.ReactNode = <p className="text-sm text-on-surface-secondary">Opening your enrolment form…</p>;
  if (error) body = <p className="text-sm text-danger" role="alert">{error}</p>;
  else if (destination?.kind === 'wait') {
    body = (
      <div className="space-y-2">
        <p className="text-sm text-on-surface">{WAIT_TEXT[destination.reason]}</p>
        <p className="text-xs text-muted">Checked {tries + 1} time{tries ? 's' : ''}. You can also close this page and open the link again later.</p>
      </div>
    );
  } else if (destination?.kind === 'closed') {
    body = <p className="text-sm text-on-surface">{CLOSED_TEXT[destination.reason]}</p>;
  }

  return (
    <>
      <Head>
        <title>Enrolment Form</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className="min-h-screen bg-background px-4 py-10">
        <div className="mx-auto max-w-md space-y-4 rounded-xl border border-default bg-surface p-6 shadow">
          <h1 className="text-2xl font-bold text-on-surface">Enrolment Form</h1>
          {body}
        </div>
      </div>
    </>
  );
}
