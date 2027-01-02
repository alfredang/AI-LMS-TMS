import { useCallback, useEffect, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';

/**
 * /supporting-documents/<submission id>: the review page of one submitted company enrolment
 * form (user rule, 2026-12-16), opened from the submitted-form email. A signed-in staff member,
 * or any Finance or Operations team member, sees the completed form and downloads it with every
 * supporting document as one ZIP; an Admin or Training Provider then enrols all the learners
 * with one button (pages/api/admin/supporting-documents-zip.ts). The link alone opens nothing.
 */
type LearnerState = 'waiting' | 'in_progress' | 'enrolled' | 'failed' | 'cancelled';
interface Info {
  canEnrol: boolean;
  submission: {
    companyName: string; uen: string; contactName: string | null; contactDesignation: string | null; contactPhone: string | null;
    contactEmail: string | null; submittedAt: string; orderNumber: string | null; courseCode: string | null; driveFolderLink: string | null;
  };
  learners: Array<{
    id: string; fullName: string; nric: string; dateOfBirth: string; email: string; mobile: string; qualification: string;
    state: LearnerState; enrolmentId: string | null; autoEnrolError: string | null;
  }>;
  documents: Array<{ name: string; bytes: number; forLearner: boolean }>;
  /** In the company's folder, but not PDF, DOCX, XLSX or an image. */
  otherFiles?: string[];
}

const API = '/api/admin/supporting-documents-zip';
const fmtSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const STATE: Record<LearnerState, { label: string; chip: string }> = {
  waiting: { label: 'Waiting for review', chip: 'bg-warning-bg text-warning' },
  in_progress: { label: 'Enrolment in progress', chip: 'bg-info-bg text-info' },
  enrolled: { label: 'Enrolled', chip: 'bg-success-bg text-success' },
  failed: { label: 'Enrolment failed', chip: 'bg-danger-bg text-danger' },
  cancelled: { label: 'Cancelled', chip: 'bg-surface-elevated text-on-surface-secondary' },
};

export default function SupportingDocumentsPage() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [info, setInfo] = useState<Info | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'signin' | 'forbidden' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'' | 'download' | 'enrol'>('');
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    let signedIn = false;
    try { signedIn = !!window.localStorage.getItem('auth_token'); } catch { /* storage unavailable */ }
    if (!signedIn) return setState('signin');
    try {
      const r = await fetch(`${API}?id=${encodeURIComponent(id)}`);
      if (r.status === 401) return setState('signin');
      if (r.status === 403) return setState('forbidden');
      const data = await r.json().catch(() => null);
      if (!r.ok || !data?.success) { setMessage(data?.error || 'This form was not found.'); return setState('error'); }
      setInfo(data);
      setState('ready');
    } catch {
      setMessage('The page could not be loaded. Please try again.');
      setState('error');
    }
  }, [id]);

  useEffect(() => { if (router.isReady && id) void load(); }, [router.isReady, id, load]);

  const download = useCallback(async () => {
    setBusy('download');
    setMessage('');
    try {
      const r = await fetch(`${API}?id=${encodeURIComponent(id)}&download=1`);
      if (!r.ok) {
        const data = await r.json().catch(() => null);
        throw new Error(data?.error || 'The documents could not be downloaded.');
      }
      const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || 'Company form.zip';
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setMessage(e?.message || 'The documents could not be downloaded.');
    } finally {
      setBusy('');
    }
  }, [id]);

  const enrolAll = useCallback(async () => {
    setBusy('enrol');
    setMessage('');
    setNotice('');
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action: 'enrol-all' }) });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data?.success) throw new Error(data?.error || 'The learners could not be enrolled.');
      setNotice(data.started
        ? `Enrolment started for ${data.started} learner${data.started === 1 ? '' : 's'}. It runs in the background; refresh in a minute to see the result.`
        : 'No learner was waiting: everyone on this form is already enrolled or in progress.');
      setConfirming(false);
      await load();
    } catch (e: any) {
      setMessage(e?.message || 'The learners could not be enrolled.');
    } finally {
      setBusy('');
    }
  }, [id, load]);

  const waiting = info ? info.learners.filter((l) => l.state === 'waiting').length : 0;
  const s = info?.submission;

  return (
    <>
      <Head><title>Company enrolment form review</title><meta name="robots" content="noindex" /></Head>
      <main className="min-h-screen bg-background px-4 py-10">
        <div className="card mx-auto max-w-4xl space-y-5 p-6">
          <h1 className="page-title">Company enrolment form</h1>

          {state === 'loading' && <p className="text-sm text-on-surface-secondary">Loading…</p>}

          {state === 'signin' && (
            <div className="space-y-3">
              <p className="text-sm text-on-surface">Sign in to the TMS with your staff account, then open this link again.</p>
              <a className="btn btn-primary" href="/">Sign in</a>
            </div>
          )}

          {state === 'forbidden' && (
            <p className="rounded-lg border border-warning bg-warning-bg p-3 text-sm text-on-surface" role="alert">
              Your account cannot open this form. It is open to staff and to members of the Finance team and the Operations team
              (Company Setting → Teams). Ask an Admin to add you to a team.
            </p>
          )}

          {state === 'error' && <p className="rounded-lg border border-danger bg-danger-bg p-3 text-sm text-danger" role="alert">{message}</p>}

          {state === 'ready' && info && s && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-bold text-on-surface">1. Company</h2>
                <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-on-surface-secondary">Company</dt><dd className="text-on-surface">{s.companyName} (UEN {s.uen})</dd>
                  <dt className="text-on-surface-secondary">Contact</dt>
                  <dd className="text-on-surface">{[s.contactName, s.contactDesignation, s.contactPhone, s.contactEmail].filter(Boolean).join(' · ') || '-'}</dd>
                  <dt className="text-on-surface-secondary">Order</dt><dd className="text-on-surface">{s.orderNumber || '-'}{s.courseCode ? ` · ${s.courseCode}` : ''}</dd>
                  <dt className="text-on-surface-secondary">Submitted</dt>
                  <dd className="text-on-surface">{new Date(s.submittedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' })}</dd>
                </dl>
              </section>

              <section className="space-y-2">
                <h2 className="text-lg font-bold text-on-surface">2. Learners ({info.learners.length})</h2>
                <div className="overflow-x-auto rounded-lg border border-default">
                  <table className="table w-full text-sm">
                    <thead>
                      <tr><th>#</th><th>Full name</th><th>NRIC / FIN</th><th>Date of birth</th><th>Email</th><th>Mobile</th><th>Qualification</th><th>Status</th></tr>
                    </thead>
                    <tbody>
                      {info.learners.map((l, i) => (
                        <tr key={l.id}>
                          <td>{i + 1}</td><td>{l.fullName}</td><td>{l.nric}</td><td>{l.dateOfBirth}</td><td>{l.email}</td><td>{l.mobile}</td><td>{l.qualification}</td>
                          <td>
                            <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATE[l.state].chip}`}>{STATE[l.state].label}</span>
                            {l.enrolmentId && <span className="mt-0.5 block text-xs text-on-surface-secondary">{l.enrolmentId}</span>}
                            {l.state === 'failed' && l.autoEnrolError && <span className="mt-0.5 block text-xs text-danger">{l.autoEnrolError}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="space-y-2">
                <h2 className="text-lg font-bold text-on-surface">3. Supporting documents ({info.documents.length})</h2>
                {info.documents.length === 0 ? (
                  <p className="text-sm text-on-surface-secondary">No supporting document yet: the company adds them to its Google Drive folder or emails them. Files added to the folder show here when you open this page again. Check them before you enrol the learners.</p>
                ) : (
                  <ul className="divide-y divide-default rounded-lg border border-default">
                    {info.documents.map((d, i) => (
                      <li key={`${d.name}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-on-surface">
                        <span className="min-w-0 truncate">{d.name}</span>
                        <span className="shrink-0 text-on-surface-secondary">{d.bytes ? fmtSize(d.bytes) : ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!!info.otherFiles?.length && (
                  <p className="rounded-lg border border-warning bg-warning-bg p-3 text-sm text-on-surface" role="status">
                    Also in the folder, but not an accepted type (PDF, DOCX, XLSX or images), so not listed above and not in the ZIP: {info.otherFiles.join(', ')}.
                    Open the folder to look at them, or ask the company for the right type.
                  </p>
                )}
                <button type="button" className="btn btn-outline w-full py-3" onClick={download} disabled={!!busy}>
                  {busy === 'download' ? 'Preparing the ZIP…' : 'Download the completed form and all documents (ZIP)'}
                </button>
                {s.driveFolderLink && (
                  <p className="text-sm text-on-surface-secondary">
                    The files are in the company&apos;s <a className="text-primary underline" href={s.driveFolderLink} target="_blank" rel="noreferrer">Google Drive folder</a>.
                  </p>
                )}
              </section>

              <section className="space-y-2">
                <h2 className="text-lg font-bold text-on-surface">4. Enrol</h2>
                {!info.canEnrol ? (
                  <p className="text-sm text-on-surface-secondary">After the review, an Admin or Training Provider enrols the learners from this page.</p>
                ) : waiting === 0 ? (
                  <p className="text-sm text-on-surface-secondary">No learner is waiting: everyone on this form is enrolled, in progress or cancelled.</p>
                ) : !confirming ? (
                  <>
                    <p className="text-sm text-on-surface-secondary">
                      Check the form and the documents first. Enrolling marks the documents as verified and enrols each waiting learner on TPGateway; the grant and the invoice follow.
                    </p>
                    <button type="button" className="btn btn-primary w-full py-3" onClick={() => setConfirming(true)} disabled={!!busy}>
                      Enrol all {waiting} learner{waiting === 1 ? '' : 's'}
                    </button>
                  </>
                ) : (
                  <div className="space-y-3 rounded-lg border border-warning bg-warning-bg p-3">
                    <p className="text-sm text-on-surface">
                      Enrol {waiting} learner{waiting === 1 ? '' : 's'} of {s.companyName} on TPGateway now? This cannot be undone from this page.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn btn-primary" onClick={enrolAll} disabled={!!busy}>{busy === 'enrol' ? 'Starting…' : 'Yes, enrol them'}</button>
                      <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={!!busy}>Not yet</button>
                    </div>
                  </div>
                )}
              </section>

              {notice && <p className="rounded-lg border border-success bg-success-bg p-3 text-sm text-on-surface" role="status">{notice}</p>}
              {message && <p className="rounded-lg border border-danger bg-danger-bg p-3 text-sm text-danger" role="alert">{message}</p>}
            </>
          )}
        </div>
      </main>
    </>
  );
}
