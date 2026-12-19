import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { validateSfecClaimForm } from '../../lib/finance/sfecClaimFormRule';

// PUBLIC page behind the QR code and link in the Enhanced SFEC how-to-claim email of a company order
// (user rule, 2026-12-19). The company sends its Enhanced SFEC claim ID with the amount claimed for each
// enrolled learner, and may add a photo or screenshot of the claim: on a phone the camera opens from
// "Take a photo". Server: pages/api/public/sfec-claim.ts → lib/orderIntake/sfecClaimSubmission.ts.

interface Info {
  course: { title: string; code: string; courseRunId: string; startDate: string | null; endDate: string | null };
  company: { name: string; uen: string };
  learners: Array<{ enrolmentId: string; name: string; nric: string }>;
  submitted: { claimId: string; at: string } | null;
  maxFileBytes: number;
}

const fmtDay = (d: string | null) => {
  if (!d) return '';
  const t = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const fmtSize = (n: number) => `${Math.round(n / 1048576)} MB`;
const money = (n: number) => `$${n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function SfecClaimPage() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [claimId, setClaimId] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [picture, setPicture] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ claimId: string; total: number; learners: number } | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/public/sfec-claim?token=${encodeURIComponent(token)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!j.success) { setLoadError(j.error || 'This form link is not valid.'); return; }
        setInfo(j);
        if (j.submitted?.claimId) setClaimId(j.submitted.claimId);
      })
      .catch(() => setLoadError('Could not load this page. Please check your connection and try again.'));
  }, [token]);

  useEffect(() => {
    if (!picture || !picture.type.startsWith('image/')) { setPreview(null); return; }
    const url = URL.createObjectURL(picture);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [picture]);

  const dates = useMemo(() => (info
    ? [fmtDay(info.course.startDate), fmtDay(info.course.endDate)].filter(Boolean).filter((d, i, a) => a.indexOf(d) === i).join(' – ') : ''), [info]);
  const total = useMemo(() => Object.values(amounts).reduce((s, v) => s + (Number(String(v).replace(/[$,\s]/g, '')) || 0), 0), [amounts]);

  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (!f || !info) return;
    if (f.size > info.maxFileBytes) { setError(`The picture is larger than ${fmtSize(info.maxFileBytes)}.`); return; }
    setPicture(f); setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info) return;
    const payload = { claimId, trainees: info.learners.map((l) => ({ enrolmentId: l.enrolmentId, amount: amounts[l.enrolmentId] || '' })) };
    // The same check the server makes.
    const check = validateSfecClaimForm(payload, info.learners.map((l) => ({ ...l, nric: '' })));
    if (!check.ok) { setError(check.error); return; }
    setBusy(true); setError(null);
    try {
      const body = new FormData();
      body.append('token', token);
      body.append('payload', JSON.stringify(payload));
      if (picture) body.append('screenshot', picture, picture.name || 'screenshot.jpg');
      const res = await fetch('/api/public/sfec-claim', { method: 'POST', body });
      const json = await res.json();
      if (!res.ok || !json.success) { setError(json.error || 'Could not send the claim.'); return; }
      setDone({ claimId: json.claimId, total: json.total, learners: json.learners });
      window.scrollTo({ top: 0 });
    } catch {
      setError('Could not send the claim. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (loadError) body = <p className="text-sm text-danger">{loadError}</p>;
  else if (!info) body = <p className="text-sm text-on-surface-secondary">Loading…</p>;
  else if (done) {
    body = (
      <div className="rounded-lg border border-success bg-success-bg p-4" role="status">
        <p className="font-semibold text-success">Submit Successful</p>
        <p className="mt-1 text-sm text-on-surface">
          We have received Enhanced SFEC claim {done.claimId} for {done.learners} learner{done.learners === 1 ? '' : 's'}, {money(done.total)} in all.
          We will send you the invoice at the net fee: the course fee less the SkillsFuture grant and the Enhanced SFEC, with GST.
        </p>
      </div>
    );
  } else {
    body = (
      <form onSubmit={submit} className="space-y-6" noValidate>
        <section className="card card-body grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><p className="text-xs font-semibold uppercase tracking-wide text-on-surface-secondary">Course</p><p className="font-semibold text-on-surface">{info.course.title}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Course code</p><p className="text-sm text-on-surface">{info.course.code}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Course run ID</p><p className="text-sm text-on-surface">{info.course.courseRunId || '—'}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Dates</p><p className="text-sm text-on-surface">{dates || '—'}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Company</p><p className="text-sm text-on-surface">{info.company.name} ({info.company.uen})</p></div>
        </section>
        {info.submitted && (
          <p className="rounded-lg border border-warning bg-warning-bg p-3 text-sm text-on-surface">
            Claim {info.submitted.claimId} was already sent for this order. Send it again only to correct it.
          </p>
        )}
        {!info.learners.length && (
          <p className="rounded-lg border border-warning bg-warning-bg p-3 text-sm text-on-surface">
            Your learners are still being enrolled. Please come back to this page in a few minutes.
          </p>
        )}

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">1. Claim ID</h2>
          <p className="text-sm text-on-surface-secondary">The ID the SkillsFuture Enterprise Credit portal gave your claim, for example SFEC-2026-0000380.</p>
          <input
            id="sfec-claim-id" className="input w-full sm:w-80" value={claimId} placeholder="SFEC-2026-0000000"
            onChange={(e) => setClaimId(e.target.value.toUpperCase().replace(/\s+/g, ''))} autoCapitalize="characters" aria-label="SFEC claim ID"
          />
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">2. Amount claimed for each learner</h2>
          <p className="text-sm text-on-surface-secondary">
            As on your claim. The Enhanced SFEC pays part of the fee left after the SkillsFuture grant, not the GST. Leave a learner empty if the claim does not cover them.
          </p>
          <div className="overflow-x-auto">
            <table className="table w-full">
              <thead><tr><th>Learner</th><th>Enrolment ID</th><th className="text-right">SFEC claimed (S$)</th></tr></thead>
              <tbody>
                {info.learners.map((l) => (
                  <tr key={l.enrolmentId}>
                    <td><span className="text-on-surface">{l.name}</span><span className="block text-xs text-on-surface-secondary">{l.nric}</span></td>
                    <td className="text-sm">{l.enrolmentId}</td>
                    <td className="text-right">
                      <input
                        className="input w-32 text-right" inputMode="decimal" placeholder="0.00" aria-label={`SFEC claimed for ${l.name}`}
                        value={amounts[l.enrolmentId] || ''} onChange={(e) => setAmounts((a) => ({ ...a, [l.enrolmentId]: e.target.value }))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={2} className="font-semibold">Total</td><td className="text-right font-semibold">{money(total)}</td></tr></tfoot>
            </table>
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">3. Photo or screenshot of the claim (optional)</h2>
          <p className="text-sm text-on-surface-secondary">
            Take a photo of the claim on your screen, or choose a screenshot or PDF, up to {fmtSize(info.maxFileBytes)}. It helps our Finance team check the claim.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-outline" onClick={() => cameraRef.current?.click()}>Take a photo</button>
            <button type="button" className="btn btn-outline" onClick={() => fileRef.current?.click()}>Choose a file</button>
            {picture && <button type="button" className="btn btn-ghost" onClick={() => setPicture(null)}>Remove</button>}
          </div>
          {/* capture opens the camera on a phone; a computer shows its file picker. */}
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
          {picture && (
            <div className="space-y-2">
              <p className="text-sm text-on-surface">{picture.name || 'Photo'} · {Math.max(1, Math.round(picture.size / 1024))} KB</p>
              {preview && <img src={preview} alt="The photo or screenshot to send" className="max-h-64 rounded-lg border border-default" />}
            </div>
          )}
        </section>

        {error && <p className="rounded-lg border border-danger bg-danger-bg p-3 text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary w-full sm:w-auto" disabled={busy || !info.learners.length}>
          {busy ? 'Sending…' : 'Send the claim'}
        </button>
      </form>
    );
  }

  return (
    <>
      <Head>
        <title>Enhanced SFEC Claim</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className="min-h-screen bg-background px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-5 rounded-xl border border-default bg-surface p-5 shadow-card sm:p-8">
          <div>
            <h1 className="page-title">Enhanced SFEC Claim</h1>
            <p className="mt-1 text-sm text-on-surface-secondary">
              Send us your Enhanced SkillsFuture Enterprise Credit (SFEC) claim ID, so we can invoice you at the net fee.
            </p>
          </div>
          {body}
        </div>
      </div>
    </>
  );
}
