import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { SignaturePad, SignaturePadHandle } from '@components/trainer/SignaturePad';
import { Spinner } from '@components/ui';

// PUBLIC page behind a sign-on-phone QR code (rule: lib/assessment/signOnPhoneRule.ts).
// The token in the link was issued to the person who showed the QR code while signed in,
// so the phone needs no sign-in. It saves their signature and, with a class, signs the
// Assessment Summary Record: a learner signs their Candidate block, an assessor signs the
// Assessor block of every learner still unsigned. The computer picks the result up.

interface Signer { name: string; nric: string; signaturePng: string | null }
interface ClassInfo {
  courseRunId: string;
  runCode: string | null;
  courseTitle: string | null;
  courseCode: string | null;
  startDate: string | null;
  endDate: string | null;
  hasTemplate: boolean;
  defaultSignDate: string;
}
interface PartyState { signDate: string | null }
interface OwnRecord { learner: PartyState | null; trainer: PartyState | null; file: { url: string } | null }
interface LearnerLine { learnerUserId: string; name: string; learnerSignDate: string | null; trainerSignDate: string | null }
interface Ctx {
  kind: 'learner' | 'assessor';
  expiresAt: string;
  signer: Signer;
  class: ClassInfo | null;
  record: OwnRecord | null;
  learners?: LearnerLine[];
}
interface Done { title: string; lines: string[]; fileUrl?: string | null }

const fmt = (iso: string | null | undefined) => {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || '';
};

export default function SignOnPhonePage() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';

  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nric, setNric] = useState('');
  const [redraw, setRedraw] = useState(true);
  const [padEmpty, setPadEmpty] = useState(true);
  const [signDate, setSignDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const padRef = useRef<SignaturePadHandle>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const r = await fetch(`/api/public/sign-on-phone?t=${encodeURIComponent(token)}`);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) throw new Error(j?.error || 'This QR code could not be opened.');
      setCtx(j);
      setName(j.signer?.name || '');
      setNric(j.signer?.nric || '');
      setRedraw(!j.signer?.signaturePng);
      setSignDate(prev => prev || j.class?.defaultSignDate || '');
    } catch (e: any) {
      setLoadError(e.message || 'This QR code could not be opened.');
    }
  }, [token]);

  useEffect(() => { if (router.isReady) load(); }, [router.isReady, load]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch('/api/public/sign-on-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, ...body }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw new Error(j?.error || 'Something went wrong. Please try again.');
    return j;
  };

  const saveSignature = async (): Promise<boolean> => {
    if (!name.trim()) { setError('Please enter your name.'); return false; }
    let signaturePng: string | undefined;
    if (redraw) {
      const drawn = padRef.current?.toDataURL() || null;
      if (!drawn && !ctx?.signer.signaturePng) { setError('Please sign inside the box.'); return false; }
      signaturePng = drawn || undefined;
    }
    const j = await post({ action: 'save', name: name.trim(), nric: nric.trim(), signaturePng });
    setCtx(prev => (prev ? { ...prev, signer: j.signer } : prev));
    return true;
  };

  const isAssessor = ctx?.kind === 'assessor';
  const klass = ctx?.class || null;
  const unsigned = (ctx?.learners || []).filter(l => !l.trainerSignDate);

  const submit = async (alsoSign: boolean) => {
    if (!ctx) return;
    setError(null);
    setBusy(true);
    try {
      if (!(await saveSignature())) return;

      if (!alsoSign || !klass) {
        setDone({
          title: 'Signature saved',
          lines: ['Go back to your computer: your signature is ready to use there.'],
        });
        return;
      }

      if (!isAssessor) {
        const j = await post({ action: 'sign', signDate });
        setDone({
          title: 'Assessment Summary Record signed',
          lines: [
            `Signed on ${fmt(signDate)} for ${klass.courseTitle || 'your class'}.`,
            ...(j.generationError ? [`Your signature is saved, but the PDF could not be updated yet (${j.generationError}). Please let your trainer know.`] : []),
          ],
          fileUrl: j.record?.file?.url || null,
        });
        return;
      }

      const todo = unsigned;
      const failures: string[] = [];
      const warnings = new Set<string>();
      setProgress({ done: 0, total: todo.length });
      for (let i = 0; i < todo.length; i++) {
        try {
          const j = await post({ action: 'sign', signDate, learnerUserId: todo[i].learnerUserId });
          if (j.generationError) warnings.add(j.generationError);
        } catch (e: any) {
          failures.push(`${todo[i].name}: ${e.message}`);
        }
        setProgress({ done: i + 1, total: todo.length });
      }
      setDone({
        title: failures.length === todo.length && todo.length > 0 ? 'Nothing was signed' : 'Assessor block signed',
        lines: [
          `${todo.length - failures.length} of ${todo.length} record${todo.length === 1 ? '' : 's'} signed on ${fmt(signDate)}.`,
          ...failures,
          ...(warnings.size ? [`Signatures are saved, but some PDFs could not be updated: ${[...warnings].join(' · ')}`] : []),
          'Your computer shows the result when you go back to it.',
        ],
      });
    } catch (e: any) {
      setError(e.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const title = isAssessor ? 'Assessor signature' : 'Learner signature';

  if (!router.isReady || (!ctx && !loadError)) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <>
      <Head>
        <title>{`${klass ? 'Sign Assessment Summary Record' : title}`}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
      </Head>
      <div className="min-h-screen bg-background flex items-start sm:items-center justify-center p-3 sm:p-6">
        <div className="card w-full max-w-lg p-5 sm:p-6">
          {loadError ? (
            <div className="text-center">
              <h1 className="text-xl font-bold text-on-surface mb-2">QR code expired</h1>
              <p className="text-on-surface-secondary">{loadError}</p>
            </div>
          ) : done ? (
            <div className="text-center space-y-3">
              <div className="mx-auto w-14 h-14 rounded-full bg-success-bg text-success flex items-center justify-center text-3xl">✓</div>
              <h1 className="text-xl font-bold text-on-surface">{done.title}</h1>
              {done.lines.map((l, i) => <p key={i} className="text-sm text-on-surface-secondary">{l}</p>)}
              {done.fileUrl && (
                <a href={done.fileUrl} target="_blank" rel="noopener noreferrer" className="btn btn-outline inline-flex">
                  Open the signed record
                </a>
              )}
            </div>
          ) : ctx && (
            <form onSubmit={e => { e.preventDefault(); submit(!!klass); }} className="space-y-4" noValidate>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                  {klass ? `Assessment Summary Record · ${isAssessor ? 'Assessor' : 'Candidate'}` : title}
                </p>
                {klass ? (
                  <>
                    <h1 className="text-lg font-bold text-on-surface mt-1">{klass.courseTitle}</h1>
                    <p className="text-xs text-muted">
                      {[klass.courseCode, klass.runCode ? `Run ${klass.runCode}` : null, klass.startDate ? `${fmt(klass.startDate)} - ${fmt(klass.endDate)}` : null]
                        .filter(Boolean).join(' · ')}
                    </p>
                  </>
                ) : (
                  <h1 className="text-lg font-bold text-on-surface mt-1">Draw your signature</h1>
                )}
              </div>

              {klass && !klass.hasTemplate && (
                <p className="text-xs text-warning bg-warning-bg rounded-md p-3">
                  This course has no Assessment Summary Record template yet. Your signature is saved, but the signed PDF is made only once the template is set.
                </p>
              )}

              {!isAssessor && ctx.record?.learner && (
                <p className="text-sm text-success bg-success-bg rounded-md p-3">
                  You signed this record on {fmt(ctx.record.learner.signDate)}. Signing again replaces that signature.
                  {ctx.record.file && <> <a href={ctx.record.file.url} target="_blank" rel="noopener noreferrer" className="underline font-semibold">Open it</a></>}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-xs font-medium text-on-surface-secondary mb-1">{isAssessor ? 'Assessor name' : 'Name (as in NRIC)'}</span>
                  <input className="input w-full" value={name} onChange={e => setName(e.target.value)} autoComplete="name" />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-on-surface-secondary mb-1">NRIC</span>
                  <input className="input w-full" value={nric} onChange={e => setNric(e.target.value.toUpperCase())} placeholder="e.g. S1234567A" autoComplete="off" />
                  <span className="block text-[11px] text-muted mt-1">Only the last 3 digits and letter are printed.</span>
                </label>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-on-surface-secondary">Signature</span>
                  <div className="flex gap-2">
                    {redraw && (
                      <button type="button" className="btn btn-ghost text-xs px-2 py-1" disabled={padEmpty} onClick={() => padRef.current?.clear()}>
                        Clear
                      </button>
                    )}
                    {ctx.signer.signaturePng && (
                      <button type="button" className="btn btn-ghost text-xs px-2 py-1" onClick={() => { setRedraw(r => !r); setPadEmpty(true); }}>
                        {redraw ? 'Use saved signature' : 'Redraw'}
                      </button>
                    )}
                  </div>
                </div>
                {redraw ? (
                  <>
                    <SignaturePad ref={padRef} onChange={setPadEmpty} />
                    <p className="text-[11px] text-muted mt-1">Sign inside the box with your finger.</p>
                  </>
                ) : (
                  <div className="rounded-lg border border-default bg-white p-3 flex items-center justify-center">{/* design-tokens-allow */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={ctx.signer.signaturePng!} alt="Your saved signature" className="max-h-24 object-contain" />
                  </div>
                )}
              </div>

              {klass && (
                <label className="block">
                  <span className="block text-xs font-medium text-on-surface-secondary mb-1">Date</span>
                  <input type="date" className="input w-full" value={signDate} onChange={e => setSignDate(e.target.value)} />
                </label>
              )}

              {isAssessor && klass && (
                <div className="rounded-md border border-default">
                  <p className="px-3 py-2 text-xs font-semibold text-on-surface-secondary border-b border-default">
                    {unsigned.length} of {(ctx.learners || []).length} record{(ctx.learners || []).length === 1 ? '' : 's'} still need your signature
                  </p>
                  <ul className="max-h-48 overflow-y-auto divide-y divide-default">
                    {(ctx.learners || []).map(l => (
                      <li key={l.learnerUserId} className="px-3 py-2 flex items-center justify-between gap-2 text-sm">
                        <span className="text-on-surface truncate">{l.name}</span>
                        <span className={`text-[11px] whitespace-nowrap ${l.trainerSignDate ? 'text-success' : 'text-muted'}`}>
                          {l.trainerSignDate ? `Signed ${fmt(l.trainerSignDate)}` : 'Not signed'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {error && <p className="text-sm text-danger">{error}</p>}
              {progress && (
                <p className="text-sm text-on-surface-secondary">Signing {progress.done} of {progress.total}…</p>
              )}

              <div className="flex flex-col gap-2">
                <button type="submit" className="btn btn-primary w-full py-3 text-base" disabled={busy || (isAssessor && !!klass && unsigned.length === 0)}>
                  {busy
                    ? 'Saving…'
                    : !klass
                      ? 'Save signature'
                      : isAssessor
                        ? unsigned.length > 0 ? `Sign ${unsigned.length} record${unsigned.length === 1 ? '' : 's'}` : 'All records are signed'
                        : 'Sign my Assessment Summary Record'}
                </button>
                {klass && isAssessor && (
                  <button type="button" className="btn btn-outline w-full" disabled={busy} onClick={() => submit(false)}>
                    Save signature only
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted text-center">
                This link works for 30 minutes from when the QR code was shown.
              </p>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
