import React, { useEffect, useMemo, useState } from 'react';

interface Trainee { enrolmentId: string; traineeName: string; traineeNric: string; claimAmount: number | string; claimStatus: string; reason: string }
interface Claim {
  id?: string; claimId: string; courseRunId: string; courseCode: string; courseTitle: string;
  courseStartDate: string | null; courseEndDate: string | null; employerName: string; employerUen: string;
  offsetAmount: number | string; availableForPayout: number | string; amountDisbursed: number | string;
  claimStatus: string; lapseDate: string | null; invoiceRef: string; notes: string; trainees: Trainee[];
  updatedBy?: string | null; updatedAt?: string;
  sfecInvoiceId?: string | null; sfecInvoiceDocNumber?: string | null; sfecInvoiceAt?: string | null;
}
interface InvoicePlan {
  claimId: string; dryRun: boolean; invoiceId: string | null; docNumber: string; amount: number; customer: string; product: string;
  reusedExisting: boolean; lines: { description: string; amount: number }[];
  mainInvoices: { docNumber: string; amount: number; action: string; note?: string; newTotal?: number }[]; unlinked: string[];
  emails: { kind: 'finance' | 'company'; result: string; to?: string; cc?: string[]; detail?: string }[];
}
const EMAIL_RESULT: Record<string, string> = { sent: 'sent', would_send: 'will be sent', already_sent: 'already sent', skipped: 'not sent', failed: 'failed' };
const MAIN_ACTION: Record<string, [string, string]> = {
  added: ['SFEC offset line will be added', 'SFEC offset line added'],
  replaced: ['SFEC offset line will be corrected', 'SFEC offset line corrected'],
  none: ['No change', 'No change'], skipped: ['Left unchanged', 'Left unchanged'],
  not_found: ['Not found in QuickBooks', 'Not found in QuickBooks'], failed: ['Could not be read', 'Could not be updated'],
};

const emptyTrainee = (): Trainee => ({ enrolmentId: '', traineeName: '', traineeNric: '', claimAmount: '', claimStatus: '', reason: '' });
const emptyClaim = (): Claim => ({
  claimId: '', courseRunId: '', courseCode: '', courseTitle: '', courseStartDate: null, courseEndDate: null, employerName: '', employerUen: '',
  offsetAmount: '', availableForPayout: '', amountDisbursed: '', claimStatus: 'Processing', lapseDate: null, invoiceRef: '', notes: '',
  trainees: [emptyTrainee()],
});

const money = (v: number | string) => `$${Number(v || 0).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (v: string | null) => {
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const STATUS_CHIP: Record<string, string> = { Processing: 'chip-warning', Processed: 'chip-info', Completed: 'chip-success', Withdrawn: 'chip-neutral' };
const STATUS_DOT: Record<string, string> = { Processing: 'bg-warning', Processed: 'bg-info', Completed: 'bg-success', Withdrawn: 'bg-muted' };

/**
 * Finance → Claim Management → Enhanced SFEC Claim. The employer makes the SFEC claim on the SkillsFuture
 * portal; Finance records the claim ID, the course run, the employer and each trainee (by enrolment ID) here.
 */
export default function SfecClaimView() {
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [traineeStatuses, setTraineeStatuses] = useState<string[]>([]);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState<Claim | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [lookup, setLookup] = useState<{ row: number; text: string; type: 'info' | 'error' } | null>(null);
  const [invoice, setInvoice] = useState<{ claimId: string; busy: boolean; plan?: InvoicePlan; error?: string } | null>(null);

  /** Preview first (nothing is written), then create on the second press. */
  const runInvoice = async (claimId: string, dryRun: boolean) => {
    setInvoice((v) => ({ claimId, busy: true, plan: dryRun ? undefined : v?.plan }));
    try {
      const res = await fetch('/api/finance/sfec-claims', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'invoice', claimId, dryRun }),
      });
      const d = await res.json();
      if (!res.ok || !d.success) { setInvoice({ claimId, busy: false, error: d.error || 'Could not reach QuickBooks.' }); return; }
      setInvoice({ claimId, busy: false, plan: d.invoice });
      if (!dryRun) await load();
    } catch { setInvoice({ claimId, busy: false, error: 'Could not reach QuickBooks. Check your connection and try again.' }); }
  };

  const load = () => fetch('/api/finance/sfec-claims').then((r) => r.json()).then((d) => {
    if (!d?.success) { setLoadError(d?.error || 'Could not load the claims.'); return; }
    setLoadError(''); setClaims(d.claims); setStatuses(d.statuses); setTraineeStatuses(d.traineeStatuses);
  }).catch(() => setLoadError('Could not load the claims. Check your connection and reload.'));
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (claims || []).filter((c) => (!statusFilter || c.claimStatus === statusFilter) && (!q || [
      c.claimId, c.courseRunId, c.courseCode, c.courseTitle, c.employerName, c.employerUen,
      ...c.trainees.flatMap((t) => [t.enrolmentId, t.traineeName, t.traineeNric]),
    ].some((v) => String(v || '').toLowerCase().includes(q))));
  }, [claims, search, statusFilter]);

  const startAdd = () => { setForm(emptyClaim()); setEditing(false); setFormError(''); setLookup(null); setNotice(''); };
  const startEdit = (c: Claim) => {
    setForm({ ...c, trainees: c.trainees.map((t) => ({ ...t })) }); setEditing(true); setFormError(''); setLookup(null); setNotice('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const set = (patch: Partial<Claim>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const setTrainee = (i: number, patch: Partial<Trainee>) => setForm((f) => (f ? { ...f, trainees: f.trainees.map((t, n) => (n === i ? { ...t, ...patch } : t)) } : f));

  /** Fill the trainee, and the empty course and employer fields, from the learner's SSG enrolment. */
  const findEnrolment = async (i: number) => {
    const id = form?.trainees[i]?.enrolmentId.trim();
    if (!id) return;
    setLookup({ row: i, text: 'Looking up…', type: 'info' });
    try {
      const res = await fetch(`/api/finance/sfec-claims?enrolmentId=${encodeURIComponent(id)}`);
      const d = await res.json();
      if (!res.ok || !d.success) { setLookup({ row: i, text: d.error || 'Not found.', type: 'error' }); return; }
      const e = d.enrolment;
      setForm((f) => (f ? {
        ...f,
        courseRunId: f.courseRunId || e.courseRunId, courseCode: f.courseCode || e.courseCode, courseTitle: f.courseTitle || e.courseTitle,
        courseStartDate: f.courseStartDate || e.courseStartDate, courseEndDate: f.courseEndDate || e.courseEndDate,
        employerName: f.employerName || e.employerName, employerUen: f.employerUen || e.employerUen,
        trainees: f.trainees.map((t, n) => (n === i ? { ...t, enrolmentId: e.enrolmentId, traineeName: e.traineeName || t.traineeName, traineeNric: e.traineeNric || t.traineeNric } : t)),
      } : f));
      const other = (e.onClaims as string[]).filter((c) => c !== form?.claimId.trim().toUpperCase());
      setLookup({
        row: i, type: other.length ? 'error' : 'info',
        text: other.length ? `Found ${e.traineeName}. Already on ${other.join(', ')}.` : `Found ${e.traineeName}, run ${e.courseRunId}${e.sponsorshipType ? ` (${e.sponsorshipType} sponsored)` : ''}.`,
      });
    } catch { setLookup({ row: i, text: 'Could not look up the enrolment. Check your connection.', type: 'error' }); }
  };

  const save = async () => {
    if (!form) return;
    setSaving(true); setFormError('');
    try {
      const res = await fetch('/api/finance/sfec-claims', {
        method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claim: form }),
      });
      const d = await res.json();
      if (!res.ok || !d.success) { setFormError(d.error || 'Could not save the claim.'); return; }
      setNotice(`${d.claim.claimId} ${editing ? 'updated' : 'added'}.`);
      setForm(null); setOpen((o) => ({ ...o, [d.claim.claimId]: true }));
      await load();
    } catch { setFormError('Could not save the claim. Check your connection and try again.'); } finally { setSaving(false); }
  };

  const field = (label: string, node: React.ReactNode, wide = false) => (
    <div className={wide ? 'sm:col-span-2' : ''}><label className="label">{label}</label>{node}</div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-on-surface-secondary">SkillsFuture Enterprise Credit (SFEC)</p>
          <h1 className="page-title">Enhanced SFEC Claim</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Record the Enhanced SFEC claim ID here, with the course run and each trainee. A company is then billed like a personal learner, in three invoices: the company's net fee, the grant, and the Enhanced SFEC.
          </p>
        </div>
        {!form && <button className="btn btn-primary" onClick={startAdd}>Add SFEC claim</button>}
      </div>

      {notice && <div className="rounded-lg bg-success-bg px-4 py-3 text-sm text-success" role="status">{notice}</div>}
      {loadError && <div className="rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger" role="alert">{loadError}</div>}

      {form && (
        <div className="card">
          <div className="card-header">
            <h2 className="text-lg font-bold text-on-surface">{editing ? `Update ${form.claimId}` : 'Add SFEC claim'}</h2>
            <p className="mt-0.5 text-sm text-on-surface-secondary">Copy the details from the claim on the SkillsFuture portal. Enter a trainee&apos;s enrolment ID and choose Find to fill in the rest.</p>
          </div>
          <div className="space-y-6 p-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {field('SFEC Claim ID', <input className="input" value={form.claimId} disabled={editing} placeholder="SFEC-2026-0000380" onChange={(e) => set({ claimId: e.target.value })} />)}
              {field('Claim status', (
                <select className="input" value={form.claimStatus} onChange={(e) => set({ claimStatus: e.target.value })}>
                  {statuses.map((s) => <option key={s}>{s}</option>)}
                </select>
              ))}
              {field('Lapse date', <input type="date" className="input" value={form.lapseDate || ''} onChange={(e) => set({ lapseDate: e.target.value || null })} />)}
              {field('Invoice', <input className="input" value={form.invoiceRef} placeholder="Invoice number or file name" onChange={(e) => set({ invoiceRef: e.target.value })} />)}
            </div>

            <div>
              <h3 className="mb-2 text-sm font-bold text-on-surface">Trainees</h3>
              <div className="space-y-3">
                {form.trainees.map((t, i) => (
                  <div key={i} className="rounded-lg border border-default p-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                      <div className="lg:col-span-2">
                        <label className="label">Enrolment ID</label>
                        <div className="flex gap-2">
                          <input className="input" value={t.enrolmentId} placeholder="ENR-2611-095671" onChange={(e) => setTrainee(i, { enrolmentId: e.target.value })}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); findEnrolment(i); } }} />
                          <button type="button" className="btn btn-secondary" onClick={() => findEnrolment(i)} disabled={!t.enrolmentId.trim()}>Find</button>
                        </div>
                      </div>
                      <div className="lg:col-span-2"><label className="label">Trainee name</label><input className="input" value={t.traineeName} onChange={(e) => setTrainee(i, { traineeName: e.target.value })} /></div>
                      <div><label className="label">NRIC</label><input className="input" value={t.traineeNric} onChange={(e) => setTrainee(i, { traineeNric: e.target.value })} /></div>
                      <div><label className="label">Claim amount ($)</label><input className="input" inputMode="decimal" value={t.claimAmount} onChange={(e) => setTrainee(i, { claimAmount: e.target.value })} /></div>
                      <div className="lg:col-span-2">
                        <label className="label">Trainee claim status</label>
                        <input className="input" list="sfec-trainee-statuses" value={t.claimStatus} placeholder="Requested Payout" onChange={(e) => setTrainee(i, { claimStatus: e.target.value })} />
                      </div>
                      <div className="lg:col-span-3"><label className="label">Rejection or withdrawal reason</label><input className="input" value={t.reason} onChange={(e) => setTrainee(i, { reason: e.target.value })} /></div>
                      <div className="flex items-end justify-end">
                        {form.trainees.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm({ ...form, trainees: form.trainees.filter((_, n) => n !== i) })}>Remove trainee</button>}
                      </div>
                    </div>
                    {lookup?.row === i && <p className={`mt-2 text-sm ${lookup.type === 'error' ? 'text-danger' : 'text-on-surface-secondary'}`} role="status">{lookup.text}</p>}
                  </div>
                ))}
              </div>
              <datalist id="sfec-trainee-statuses">{traineeStatuses.map((s) => <option key={s} value={s} />)}</datalist>
              <button type="button" className="btn btn-outline btn-sm mt-3" onClick={() => setForm({ ...form, trainees: [...form.trainees, emptyTrainee()] })}>Add another trainee</button>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-bold text-on-surface">Course run and employer</h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {field('Course title', <input className="input" value={form.courseTitle} onChange={(e) => set({ courseTitle: e.target.value })} />, true)}
                {field('Course reference', <input className="input" value={form.courseCode} placeholder="TGS-…" onChange={(e) => set({ courseCode: e.target.value })} />)}
                {field('Course run ID', <input className="input" value={form.courseRunId} onChange={(e) => set({ courseRunId: e.target.value })} />)}
                {field('Course start date', <input type="date" className="input" value={form.courseStartDate || ''} onChange={(e) => set({ courseStartDate: e.target.value || null })} />)}
                {field('Course end date', <input type="date" className="input" value={form.courseEndDate || ''} onChange={(e) => set({ courseEndDate: e.target.value || null })} />)}
                {field('Employer', <input className="input" value={form.employerName} onChange={(e) => set({ employerName: e.target.value })} />)}
                {field('Employer UEN', <input className="input" value={form.employerUen} onChange={(e) => set({ employerUen: e.target.value })} />)}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-bold text-on-surface">Amounts</h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {field('SFEC offset amount ($)', <input className="input" inputMode="decimal" value={form.offsetAmount} placeholder="Blank = trainees' total" onChange={(e) => set({ offsetAmount: e.target.value })} />)}
                {field('Available for payout ($)', <input className="input" inputMode="decimal" value={form.availableForPayout} onChange={(e) => set({ availableForPayout: e.target.value })} />)}
                {field('Amount disbursed ($)', <input className="input" inputMode="decimal" value={form.amountDisbursed} onChange={(e) => set({ amountDisbursed: e.target.value })} />)}
              </div>
              <div className="mt-4">{field('Notes', <textarea className="input" rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />)}</div>
            </div>

            {formError && <div className="rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger" role="alert">{formError}</div>}
            <div className="flex gap-2">
              <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add claim'}</button>
              <button className="btn btn-ghost" onClick={() => setForm(null)} disabled={saving}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {statuses.map((s) => {
          const n = (claims || []).filter((c) => c.claimStatus === s).length;
          const on = statusFilter === s;
          return (
            <button key={s} onClick={() => setStatusFilter(on ? '' : s)} aria-pressed={on}
              className={`card p-4 text-left transition-colors hover:bg-surface-hover ${on ? 'ring-2 ring-primary' : ''}`}>
              <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-on-surface-secondary">
                <span className={`h-2 w-2 rounded-full ${STATUS_DOT[s] || 'bg-muted'}`} />{s}
              </span>
              <span className="mt-1 block text-2xl font-bold text-on-surface">{n}</span>
              <span className="text-xs text-muted">{n === 1 ? 'claim' : 'claims'}</span>
            </button>
          );
        })}
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center gap-3 p-4">
          <input className="input max-w-md" value={search} placeholder="Search claim ID, learner, enrolment ID, run or employer" aria-label="Search claims" onChange={(e) => setSearch(e.target.value)} />
          {statusFilter && <button className="btn btn-ghost btn-sm" onClick={() => setStatusFilter('')}>Showing {statusFilter}: show all</button>}
          <span className="ml-auto text-sm text-muted">{shown.length} of {(claims || []).length} claims</span>
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Claim ID</th><th>Course title / Reference</th><th>Course run ID / Duration</th><th>Employer</th>
                <th className="text-right">SFEC offset amount</th><th>Claim status</th><th>Lapse date</th><th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {claims === null && !loadError && <tr><td colSpan={8} className="text-center text-muted">Loading…</td></tr>}
              {claims !== null && shown.length === 0 && (
                <tr><td colSpan={8} className="py-8 text-center text-muted">{claims.length ? 'No claim matches the search.' : 'No SFEC claim recorded yet. Choose Add SFEC claim to record the first one.'}</td></tr>
              )}
              {shown.map((c) => (
                <React.Fragment key={c.claimId}>
                  <tr>
                    <td className="whitespace-nowrap">
                      <button className="font-mono font-semibold text-primary hover:underline" aria-expanded={!!open[c.claimId]} onClick={() => setOpen({ ...open, [c.claimId]: !open[c.claimId] })}>
                        {open[c.claimId] ? '▾' : '▸'} {c.claimId}
                      </button>
                    </td>
                    <td>{c.courseTitle || '-'}<div className="text-xs text-muted">{c.courseCode}</div></td>
                    <td className="whitespace-nowrap">{c.courseRunId || '-'}<div className="text-xs text-muted">{[day(c.courseStartDate), day(c.courseEndDate)].filter(Boolean).join(' - ')}</div></td>
                    <td>{c.employerName || '-'}<div className="text-xs text-muted">{c.employerUen}</div></td>
                    <td className="text-right font-semibold tabular-nums">{money(c.offsetAmount)}</td>
                    <td><span className={`chip ${STATUS_CHIP[c.claimStatus] || 'chip-neutral'}`}>{c.claimStatus}</span></td>
                    <td className="whitespace-nowrap">{day(c.lapseDate) || '-'}</td>
                    <td className="text-right"><button className="btn btn-secondary btn-sm" onClick={() => startEdit(c)}>Update</button></td>
                  </tr>
                  {open[c.claimId] && (
                    <tr>
                      <td colSpan={8} className="bg-surface-elevated">
                        <dl className="mb-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm lg:grid-cols-4">
                          <div><dt className="text-xs text-muted">Available for payout</dt><dd className="font-semibold tabular-nums">{money(c.availableForPayout)}</dd></div>
                          <div><dt className="text-xs text-muted">Amount disbursed</dt><dd className="font-semibold tabular-nums">{money(c.amountDisbursed)}</dd></div>
                          <div><dt className="text-xs text-muted">Invoice</dt><dd>{c.invoiceRef || '-'}</dd></div>
                          <div><dt className="text-xs text-muted">Last updated</dt><dd>{c.updatedAt ? `${day(c.updatedAt)}${c.updatedBy ? ` by ${c.updatedBy}` : ''}` : '-'}</dd></div>
                          {c.notes && <div className="col-span-2 lg:col-span-4"><dt className="text-xs text-muted">Notes</dt><dd>{c.notes}</dd></div>}
                        </dl>
                        <div className="mb-3 rounded-lg border border-default bg-surface p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="mr-auto">
                              <div className="font-semibold text-on-surface">Enhanced SFEC invoice (QuickBooks)</div>
                              <div className="text-on-surface-secondary">
                                {c.sfecInvoiceDocNumber
                                  ? `Invoice ${c.sfecInvoiceDocNumber} made${c.sfecInvoiceAt ? ` on ${day(c.sfecInvoiceAt)}` : ''}.`
                                  : 'Not made yet. It is billed to SWDA for the SFEC offset, and the same amount comes off the company\u2019s invoice.'}
                              </div>
                            </div>
                            <button className="btn btn-secondary btn-sm" disabled={invoice?.claimId === c.claimId && invoice.busy} onClick={() => runInvoice(c.claimId, true)}>
                              {invoice?.claimId === c.claimId && invoice.busy && !invoice.plan ? 'Checking QuickBooks…' : c.sfecInvoiceDocNumber ? 'Check invoice' : 'Preview SFEC invoice'}
                            </button>
                          </div>
                          {invoice?.claimId === c.claimId && invoice.error && <p className="mt-2 text-danger" role="alert">{invoice.error}</p>}
                          {invoice?.claimId === c.claimId && invoice.plan && (() => {
                            const p = invoice.plan; const done = !p.dryRun;
                            const changes = p.mainInvoices.some((m) => m.action === 'added' || m.action === 'replaced') || (p.emails || []).some((e) => e.result === 'would_send');
                            return (
                              <div className="mt-3 space-y-2 border-t border-default pt-3" role="status">
                                <p className="text-on-surface">
                                  {done ? (p.reusedExisting ? 'Invoice already in QuickBooks: ' : 'Invoice created: ') : (p.reusedExisting ? 'Already in QuickBooks: ' : 'Will create: ')}
                                  <strong>{p.docNumber}</strong> for <strong>{money(p.amount)}</strong>, billed to {p.customer} ({p.product}).
                                </p>
                                {p.mainInvoices.map((m) => (
                                  <p key={m.docNumber} className="text-on-surface-secondary">
                                    Company invoice <strong>{m.docNumber}</strong>: {(MAIN_ACTION[m.action] || [m.action, m.action])[done ? 1 : 0]}
                                    {m.action === 'added' || m.action === 'replaced' ? ` (less ${money(m.amount)}; new total ${money(m.newTotal || 0)})` : ''}{m.note ? `: ${m.note}` : ''}.
                                  </p>
                                ))}
                                {(p.emails || []).map((e) => (
                                  <p key={e.kind} className={e.result === 'failed' ? 'text-danger' : 'text-on-surface-secondary'}>
                                    {e.kind === 'finance' ? 'SFEC invoice to the Finance team' : 'Net fee invoice to the company'}: {EMAIL_RESULT[e.result] || e.result}
                                    {e.to ? ` (To ${e.to}${e.cc?.length ? `, Cc ${e.cc.join(', ')}` : ''})` : ''}{e.detail ? `: ${e.detail}` : ''}.
                                  </p>
                                ))}
                                <p className="text-xs text-muted">SFEC cannot pay the GST: the company invoice keeps its GST, and the offset is refused when it is more than the fee before GST.</p>
                                {p.unlinked.length > 0 && <p className="text-warning">No company invoice found in the TMS for {p.unlinked.join(', ')}: no offset line is added for them.</p>}
                                {!done && (!p.reusedExisting || changes) && (
                                  <div className="flex gap-2 pt-1">
                                    <button className="btn btn-primary btn-sm" disabled={invoice.busy} onClick={() => runInvoice(c.claimId, false)}>
                                      {invoice.busy ? 'Working…' : p.reusedExisting ? 'Update and send' : 'Create SFEC invoice and send'}
                                    </button>
                                    <button className="btn btn-ghost btn-sm" disabled={invoice.busy} onClick={() => setInvoice(null)}>Cancel</button>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                        <table className="table">
                          <thead><tr><th>No.</th><th>Trainee name</th><th>NRIC</th><th>Enrolment ID</th><th className="text-right">Trainee claim amount</th><th>Trainee claim status</th><th>Rejection / Withdrawal reason</th></tr></thead>
                          <tbody>
                            {c.trainees.map((t, i) => (
                              <tr key={t.enrolmentId}>
                                <td>{String(i + 1).padStart(3, '0')}</td><td>{t.traineeName || '-'}</td><td className="font-mono">{t.traineeNric || '-'}</td>
                                <td className="font-mono">{t.enrolmentId}</td><td className="text-right font-semibold tabular-nums">{money(t.claimAmount)}</td>
                                <td>{t.claimStatus ? <span className="chip chip-warning">{t.claimStatus}</span> : '-'}</td><td>{t.reason || 'N/A'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
