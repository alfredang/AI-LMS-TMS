import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { COMPANY_FORM_CLASS_PENDING_TEXT, companyDocumentsError, SUPPORTING_DOC_ACCEPT, SUPPORTING_DOC_FORMATS, SUPPORTING_DOC_MUST_SHOW, SUPPORTING_DOC_TYPES, supportingDocAllowed, validateCompanySubmission } from '../../lib/orderIntake/orderIntakeRule';
import { enrolmentFormName, formRouteRedirect, IBF_COMPANY_TYPES, IBF_DECLARATION, IBF_STS_NOTE, validateIbfCompany } from '../../lib/forms/ibfFormRule';

// PUBLIC page behind the link emailed to a company for its company-sponsored storefront order
// (lib/orderIntake). It replaces the Employer-Sponsored Excel template: the company fills in
// its details once, adds as many learners as it is sending, and uploads the supporting
// documents. Staff verify the documents before anyone is enrolled on TPGateway.

interface Learner {
  fullName: string; identityType: string; idType: string; nric: string; dateOfBirth: string;
  email: string; mobile: string; qualification: string; fundedBefore: 'Yes' | 'No';
}
interface Company {
  companyName: string; uen: string; contactName: string; contactDesignation: string; contactPhone: string; contactEmail: string;
  consentTerms: boolean; declarationTrue: boolean; declarationDocuments: boolean; consentMarketing: boolean;
  documentTypes: string[]; declarationVisible: boolean;
  /** The company's network blocks uploads: it emails the documents instead. */
  documentsByEmail: boolean;
  /** IBF class only: the IBF-STS section of the IBF Company Form. */
  ibfCompanyType: string; ibfDeclaration: boolean;
  /** Will the company use the Enhanced SFEC for this course? (lib/finance/sfecApplyGuideRule.ts) */
  plansSfec: boolean;
}
interface Info {
  /** An IBF class: the page is the IBF Company Form. */
  ibf?: boolean;
  /** The class is not in the TMS yet: the form is kept and run when it is. */
  classPending?: boolean;
  order: { orderNumber: string | null; seats: number; submittedBefore: boolean };
  course: { title: string; code: string; courseRunId: string; startDate: string | null; endDate: string | null };
  prefill: Partial<Company>;
  options: { identityTypes: string[]; idTypes: string[]; qualifications: string[]; designations: string[]; maxLearners: number; maxFiles: number; maxFileBytes: number };
}

const newLearner = (): Learner => ({
  fullName: '', identityType: 'NRIC', idType: '', nric: '', dateOfBirth: '', email: '', mobile: '', qualification: '', fundedBefore: 'No',
});
const EMPTY: Company = {
  companyName: '', uen: '', contactName: '', contactDesignation: '', contactPhone: '', contactEmail: '',
  consentTerms: false, declarationTrue: false, declarationDocuments: false, consentMarketing: false,
  documentTypes: [], declarationVisible: false, documentsByEmail: false,
  ibfCompanyType: '', ibfDeclaration: false, plansSfec: false,
};

const fmtDay = (ymd: string | null) => {
  if (!ymd) return '';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const fmtSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

const Field: React.FC<{ id: string; label: string; error?: string; hint?: string; children: React.ReactNode }> = ({ id, label, error, hint, children }) => (
  <div className="min-w-0">
    <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-on-surface">{label}</label>
    {children}
    {hint && !error && <p className="mt-1 text-xs text-on-surface-secondary">{hint}</p>}
    {error && <p id={`${id}-err`} className="mt-1 text-xs text-danger">{error}</p>}
  </div>
);

export default function CompanyEnrolmentPage() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [company, setCompany] = useState<Company>(EMPTY);
  const [sfecFromOrder, setSfecFromOrder] = useState(false);
  const [learners, setLearners] = useState<Learner[]>([newLearner()]);
  const [companyDocs, setCompanyDocs] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ learners: number; documents: number; byEmail: boolean; classPending: boolean; folder: { name: string; url: string | null; emailed: boolean } | null } | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/public/company-enrolment?token=${encodeURIComponent(token)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!j.success) { setLoadError(j.error || 'This form link is not valid.'); return; }
        setInfo(j);
        // Each form has its own address: an IBF class's company form lives at /ibf-company-enrol.
        const moveTo = formRouteRedirect(window.location.pathname, 'company', !!j.ibf);
        if (moveTo) router.replace(`${moveTo}${window.location.search}`);
        setCompany((c) => ({ ...c, ...Object.fromEntries(Object.entries(j.prefill || {}).filter(([, v]) => v)) }));
        // Enhanced SFEC chosen as the payment option at checkout sets the switch (user rules, 2026-12-19 and 2026-12-20).
        setSfecFromOrder(j.prefill?.plansSfec === true);
        setLearners((rows) => (rows.length === 1 && !rows[0].fullName && j.order.seats > 1
          ? Array.from({ length: Math.min(j.order.seats, j.options.maxLearners) }, newLearner) : rows));
      })
      .catch(() => setLoadError('Could not load this page. Please check your connection and try again.'));
  }, [token]);

  const clear = (key: string) => setErrors((e) => { if (!e[key]) return e; const n = { ...e }; delete n[key]; return n; });
  const inputCls = (key: string) => `input w-full ${errors[key] ? 'border-danger' : ''}`;
  const setC = (k: keyof Company, value: string | boolean | string[]) => { setCompany((c) => ({ ...c, [k]: value })); clear(k); };
  const setL = (i: number, k: keyof Learner, value: string) => {
    const v = k === 'nric' ? value.toUpperCase().trim() : value;
    setLearners((rows) => rows.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
    clear(`learners.${i}.${k}`);
  };
  const removeLearner = (i: number) => {
    setLearners((rows) => rows.filter((_, n) => n !== i));
    setErrors({});
  };
  const totalFiles = companyDocs.length;
  const dates = useMemo(() => (info
    ? [fmtDay(info.course.startDate), fmtDay(info.course.endDate)].filter(Boolean).filter((d, i, a) => a.indexOf(d) === i).join(' – ') : ''), [info]);

  const addCompanyDocs = (files: FileList | null) => {
    if (!files || !info) return;
    const picked = Array.from(files);
    const wrongType = picked.find((f) => !supportingDocAllowed(f.name));
    if (wrongType) { setErrors((e) => ({ ...e, documents: `${wrongType.name} cannot be used. Upload ${SUPPORTING_DOC_FORMATS}` })); return; }
    const tooBig = picked.find((f) => f.size > info.options.maxFileBytes);
    if (tooBig) { setErrors((e) => ({ ...e, documents: `${tooBig.name} is larger than ${fmtSize(info.options.maxFileBytes)}` })); return; }
    setCompanyDocs((d) => [...d, ...picked].slice(0, info.options.maxFiles));
    clear('documents');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Every entry is checked here first, with the same rules the server applies (user rule, 2026-12-17).
    const check = validateCompanySubmission({ ...company, learners });
    const found: Record<string, string> = check.ok ? {} : { ...check.errors };
    const ibfCheck = info?.ibf ? validateIbfCompany(company) : null;
    if (ibfCheck && !ibfCheck.ok) Object.assign(found, ibfCheck.errors);
    // Ticked "we will email them": no file goes with the form, because the company's network would block it.
    const docs = company.documentsByEmail ? [] : companyDocs;
    const missing = companyDocumentsError(docs.length, company.documentsByEmail);
    if (missing) found.documents = missing;
    if (Object.keys(found).length) {
      setErrors(found);
      setError('Please correct the fields marked in red.');
      return;
    }
    setBusy(true); setError(null); setErrors({});
    try {
      const body = new FormData();
      body.append('token', token);
      body.append('payload', JSON.stringify({ ...company, plansSfec: company.plansSfec ? 'yes' : 'no', learners }));
      docs.forEach((f) => body.append('doc', f, f.name));
      const res = await fetch('/api/public/company-enrolment', { method: 'POST', body });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setErrors(json.fieldErrors || {});
        setError(json.error || 'Could not submit the form.');
        return;
      }
      setDone({ learners: json.learners, documents: json.documents, byEmail: company.documentsByEmail, classPending: !!json.classPending, folder: json.uploadFolder ?? null });
      window.scrollTo({ top: 0 });
    } catch {
      setError(docs.length
        ? 'Could not submit the form. Please check your connection and try again. If your company network blocks file uploads, tick "we will email the supporting documents" in section 3 and submit again.'
        : 'Could not submit the form. Please check your connection and try again.');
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
        <p className="font-semibold text-success">Thank you. We have received your form.</p>
        <p className="mt-1 text-sm text-on-surface">
          Submitted for {info.course.title}: {done.learners} learner{done.learners === 1 ? '' : 's'}{done.byEmail ? '' : ` and ${done.documents} document${done.documents === 1 ? '' : 's'}`}.
          {done.classPending ? ' We keep your form and enrol the learners when the class is ready. You do not need to fill it in again. ' : done.byEmail ? ' ' : ' We will verify the documents and enrol the learners. '}You do not need to send the Excel form.
        </p>
        {done.byEmail && (
          <p className="mt-2 text-sm font-semibold text-on-surface">
            One more step: {done.folder?.url ? 'add the supporting documents to your Google Drive folder below, or ' : done.folder?.emailed ? 'add the supporting documents to your Google Drive folder (we have emailed you the link), or ' : ''}
            reply to our email that brought you to this form, with the supporting documents attached. {done.classPending ? 'We check them and enrol the learners when the class is ready.' : 'We enrol the learners once we have checked them.'}
          </p>
        )}
        {done.folder?.url && (
          <div className="mt-3 rounded-lg border border-default bg-surface p-3 text-sm text-on-surface">
            <p className="font-semibold">{done.byEmail ? 'Your supporting documents folder' : 'To add another document later, use your folder'}</p>
            <p className="mt-1 break-words"><a className="text-primary underline" href={done.folder.url} target="_blank" rel="noreferrer">{done.folder.name}</a></p>
            <p className="mt-1 text-on-surface-secondary">
              Accepted files: {SUPPORTING_DOC_FORMATS}. Sign in to any Google account to add files. Anyone who has this link can open and change the folder, so share it only with colleagues who need it.
              {done.folder.emailed ? ' We have also emailed you the link.' : ' Keep this link: you can copy it now.'}
            </p>
          </div>
        )}
      </div>
    );
  } else {
    const o = info.options;
    body = (
      <form onSubmit={submit} className="space-y-6" noValidate>
        <section className="card card-body grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><p className="text-xs font-semibold uppercase tracking-wide text-on-surface-secondary">Course</p><p className="font-semibold text-on-surface">{info.course.title}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Course code</p><p className="text-sm text-on-surface">{info.course.code}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Course run ID</p><p className="text-sm text-on-surface">{info.course.courseRunId || (info.classPending ? 'To be confirmed' : '—')}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Dates</p><p className="text-sm text-on-surface">{dates || '—'}</p></div>
          <div><p className="text-xs text-on-surface-secondary">Order</p><p className="text-sm text-on-surface">{info.order.orderNumber || '—'} · {info.order.seats} seat{info.order.seats === 1 ? '' : 's'}</p></div>
        </section>
        {info.classPending && (
          <p className="rounded-lg border border-default bg-surface-elevated p-3 text-sm text-on-surface">{COMPANY_FORM_CLASS_PENDING_TEXT}</p>
        )}
        {info.order.submittedBefore && (
          <p className="rounded-lg border border-warning bg-warning-bg p-3 text-sm text-on-surface">
            A form was already submitted for this order. Submit again only to add learners or correct details.
          </p>
        )}

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">1. Company</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="c-name" label="Company name" error={errors.companyName}>
              <input id="c-name" className={inputCls('companyName')} value={company.companyName} onChange={(e) => setC('companyName', e.target.value)} autoComplete="organization" />
            </Field>
            <Field id="c-uen" label="UEN" error={errors.uen}>
              <input id="c-uen" className={inputCls('uen')} value={company.uen} onChange={(e) => setC('uen', e.target.value.toUpperCase().trim())} />
            </Field>
            <Field id="c-contact" label="Contact person" error={errors.contactName}>
              <input id="c-contact" className={inputCls('contactName')} value={company.contactName} onChange={(e) => setC('contactName', e.target.value)} autoComplete="name" />
            </Field>
            <Field id="c-des" label="Designation" error={errors.contactDesignation}>
              <select id="c-des" className={inputCls('contactDesignation')} value={company.contactDesignation} onChange={(e) => setC('contactDesignation', e.target.value)}>
                <option value="">Choose…</option>
                {o.designations.map((d) => <option key={d}>{d}</option>)}
              </select>
            </Field>
            <Field id="c-phone" label="Contact number" error={errors.contactPhone}>
              <input id="c-phone" className={inputCls('contactPhone')} value={company.contactPhone} onChange={(e) => setC('contactPhone', e.target.value)} inputMode="tel" autoComplete="tel" />
            </Field>
            <Field id="c-email" label="Contact email" error={errors.contactEmail}>
              <input id="c-email" type="email" className={inputCls('contactEmail')} value={company.contactEmail} onChange={(e) => setC('contactEmail', e.target.value)} autoComplete="email" />
            </Field>
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">2. Learners ({learners.length})</h2>
          <p className="text-sm text-on-surface-secondary">
            Fill in one block for each learner the company is sending. Use <strong>Add another learner</strong> below the last learner to add more.
          </p>
          {errors.learners && <p className="text-sm text-danger">{errors.learners}</p>}
          {learners.map((l, i) => {
            const k = (f: keyof Learner) => `learners.${i}.${f}`;
            const id = (f: string) => `l${i}-${f}`;
            return (
              <fieldset key={i} className="card card-body space-y-4">
                <legend className="sr-only">Learner {i + 1}</legend>
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-on-surface">Learner {i + 1}</p>
                  {learners.length > 1 && <button type="button" className="btn btn-ghost text-danger" onClick={() => removeLearner(i)}>Remove</button>}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id={id('name')} label="Full name (as in NRIC/FIN)" error={errors[k('fullName')]}>
                    <input id={id('name')} className={inputCls(k('fullName'))} value={l.fullName} onChange={(e) => setL(i, 'fullName', e.target.value)} />
                  </Field>
                  <Field id={id('nric')} label="NRIC / FIN" error={errors[k('nric')]}>
                    <input id={id('nric')} className={inputCls(k('nric'))} value={l.nric} onChange={(e) => setL(i, 'nric', e.target.value)} autoCapitalize="characters" />
                  </Field>
                  <Field id={id('identity')} label="Identity type" error={errors[k('identityType')]}>
                    <select id={id('identity')} className={inputCls(k('identityType'))} value={l.identityType} onChange={(e) => setL(i, 'identityType', e.target.value)}>
                      {o.identityTypes.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                  <Field id={id('idtype')} label="ID type" error={errors[k('idType')]}>
                    <select id={id('idtype')} className={inputCls(k('idType'))} value={l.idType} onChange={(e) => setL(i, 'idType', e.target.value)}>
                      <option value="">Choose…</option>
                      {o.idTypes.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                  <Field id={id('dob')} label="Date of birth" error={errors[k('dateOfBirth')]}>
                    <input id={id('dob')} type="date" className={inputCls(k('dateOfBirth'))} value={l.dateOfBirth} onChange={(e) => setL(i, 'dateOfBirth', e.target.value)} />
                  </Field>
                  <Field id={id('qual')} label="Highest qualification" error={errors[k('qualification')]}>
                    <select id={id('qual')} className={inputCls(k('qualification'))} value={l.qualification} onChange={(e) => setL(i, 'qualification', e.target.value)}>
                      <option value="">Choose…</option>
                      {o.qualifications.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                  <Field id={id('email')} label="Email" error={errors[k('email')]} hint="The learner signs in to the class with this email">
                    <input id={id('email')} type="email" className={inputCls(k('email'))} value={l.email} onChange={(e) => setL(i, 'email', e.target.value)} />
                  </Field>
                  <Field id={id('mobile')} label="Mobile number" error={errors[k('mobile')]}>
                    <input id={id('mobile')} className={inputCls(k('mobile'))} value={l.mobile} onChange={(e) => setL(i, 'mobile', e.target.value)} inputMode="tel" />
                  </Field>
                  <Field id={id('funded')} label="Received SSG funding before?">
                    <select id={id('funded')} className="input w-full" value={l.fundedBefore} onChange={(e) => setL(i, 'fundedBefore', e.target.value)}>
                      <option>No</option><option>Yes</option>
                    </select>
                  </Field>
                </div>
              </fieldset>
            );
          })}
          <button type="button" className="btn btn-outline w-full py-3" disabled={learners.length >= o.maxLearners}
            onClick={() => setLearners((rows) => [...rows, newLearner()])}>+ Add another learner</button>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">3. Supporting documents</h2>
          <p className="text-sm text-on-surface-secondary">
            Upload the documents for all the learners here, in one place. You can choose several files, or one file that covers every learner.
            Accepted files: {SUPPORTING_DOC_FORMATS}, up to {fmtSize(o.maxFileBytes)} each.
          </p>
          <div className="rounded-lg border border-default bg-surface-elevated p-3 text-sm text-on-surface">
            <p className="font-semibold">We require a supporting document for the grant application, for every learner.</p>
            <p className="mt-1 text-on-surface-secondary">
              It can be one of the following, but is not limited to. A CPF contribution supporting document would be best.
              You can block out the numbers and other personal information.
            </p>
          </div>
          <fieldset className="space-y-2" aria-describedby={errors.documentTypes ? 'doc-types-err' : undefined}>
            <legend className="text-sm font-semibold text-on-surface">Tick the supporting document(s) you are sending *</legend>
            {SUPPORTING_DOC_TYPES.map((t, i) => (
              <label key={t.key} className="flex items-start gap-3 text-sm text-on-surface">
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={company.documentTypes.includes(t.key)}
                  onChange={(e) => setC('documentTypes', e.target.checked ? [...company.documentTypes, t.key] : company.documentTypes.filter((k) => k !== t.key))} />
                <span>{t.label}{i < SUPPORTING_DOC_TYPES.length - 2 ? '; OR' : ''}</span>
              </label>
            ))}
            {errors.documentTypes && <p id="doc-types-err" className="text-sm text-danger">{errors.documentTypes}</p>}
          </fieldset>
          {!company.documentsByEmail && (
            <>
              <input id="company-docs" type="file" multiple accept={SUPPORTING_DOC_ACCEPT} aria-label="Supporting documents" className="block w-full text-sm text-on-surface-secondary"
                aria-describedby={errors.documents ? 'docs-err' : undefined}
                onChange={(e) => { addCompanyDocs(e.target.files); e.target.value = ''; }} />
              {companyDocs.length > 0 && (
                <ul className="divide-y divide-default rounded-lg border border-default">
                  {companyDocs.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-on-surface">
                      <span className="min-w-0 truncate">{f.name} <span className="text-on-surface-secondary">· {fmtSize(f.size)}</span></span>
                      <button type="button" className="btn btn-ghost text-danger" onClick={() => setCompanyDocs((d) => d.filter((_, n) => n !== i))}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-on-surface-secondary">{totalFiles} file{totalFiles === 1 ? '' : 's'} chosen</p>
            </>
          )}
          {errors.documents && <p id="docs-err" className="text-sm text-danger">{errors.documents}</p>}
          <label className="flex items-start gap-3 rounded-lg border border-default p-3 text-sm text-on-surface">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={company.documentsByEmail}
              onChange={(e) => { setC('documentsByEmail', e.target.checked); clear('documents'); }} />
            <span>
              <strong>Our company network blocks file uploads. We will send the supporting documents after this form.</strong>
              <span className="mt-1 block text-on-surface-secondary">
                Submit this form first. You then get a Google Drive folder for your company to add the documents to, or reply to our email that brought you here with the documents attached. We enrol the learners once we have checked them.
              </span>
            </span>
          </label>
          <div className="rounded-lg border border-default p-3">
            <label className="flex items-start gap-3 text-sm text-on-surface">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={company.declarationVisible} onChange={(e) => setC('declarationVisible', e.target.checked)} />
              <span>
                Sensitive information is masked, but the following are <strong>clearly visible</strong> on the documents, for every learner: *
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-on-surface-secondary">
                  {SUPPORTING_DOC_MUST_SHOW.map((m) => <li key={m}>{m}</li>)}
                </ul>
              </span>
            </label>
            {errors.declarationVisible && <p className="ml-7 mt-1 text-xs text-danger">{errors.declarationVisible}</p>}
          </div>
        </section>

        {info?.ibf && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-on-surface">IBF-STS funding</h2>
            <p className="text-sm text-on-surface-secondary">{IBF_STS_NOTE}</p>
            <Field id="ibf-company-type" label="Kind of company" error={errors.ibfCompanyType}>
              <select id="ibf-company-type" className={inputCls('ibfCompanyType')} value={company.ibfCompanyType}
                onChange={(e) => setC('ibfCompanyType', e.target.value)} aria-invalid={!!errors.ibfCompanyType || undefined}>
                <option value="" disabled>Select…</option>
                {IBF_COMPANY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
            <div>
              <label className="flex items-start gap-3 text-sm text-on-surface">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={company.ibfDeclaration} onChange={(e) => setC('ibfDeclaration', e.target.checked)} />
                <span>{IBF_DECLARATION.replace(/^I confirm/, 'We confirm').replace('I understand', 'we understand')}</span>
              </label>
              {errors.ibfDeclaration && <p className="ml-7 mt-1 text-xs text-danger">{errors.ibfDeclaration}</p>}
            </div>
          </section>
        )}

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">Enhanced SkillsFuture Enterprise Credit (SFEC)</h2>
          <p className="text-sm text-on-surface-secondary">
            An eligible employer can pay part of the fee left after the SkillsFuture grant with its Enhanced SFEC (not the GST).
            Switch it on and, once your learners are enrolled, we email you how to claim it in four steps, with a form to send us
            the claim ID. Your invoice then comes at the net fee, less the Enhanced SFEC.
          </p>
          <div className="space-y-2 rounded-lg border border-strong p-4">
            <div className="flex items-center justify-between gap-3">
              <span id="plans-sfec-label" className="text-sm font-medium text-on-surface">
                Will the company use its $10,000 Enhanced SFEC for this course?
              </span>
              <button
                id="plans-sfec"
                type="button"
                role="switch"
                aria-checked={company.plansSfec}
                aria-labelledby="plans-sfec-label"
                onClick={() => setC('plansSfec', !company.plansSfec)}
                className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border p-1 transition ${company.plansSfec ? 'border-primary bg-primary' : 'border-strong bg-surface-hover'}`}
              >
                <span className={`h-6 w-6 rounded-full bg-surface shadow transition ${company.plansSfec ? 'translate-x-6' : 'translate-x-0'}`} />
              </button>
            </div>
            <p className="text-sm font-medium text-on-surface">{company.plansSfec ? 'Yes, we will claim the Enhanced SFEC' : 'No'}</p>
            {sfecFromOrder && (
              <p className="text-xs text-on-surface-secondary">Set from your order: you chose Enhanced SFEC as the payment option at checkout.</p>
            )}
            {company.plansSfec && (
              <p className="text-xs text-on-surface-secondary">
                We enrol your learners as usual, then email you how to submit the Enhanced SFEC claim in four steps and send us the claim ID on our Enhanced SFEC Claim form.
              </p>
            )}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface">4. Declaration</h2>
          {([
            ['consentTerms', 'We consent to the collection and use of the learners\' personal data for SkillsFuture Singapore (SSG) course enrolment and training grant applications, and accept the SSG terms for funded training.', true],
            ['declarationTrue', 'We declare that the information given is true and that the learners are employees of the company.', true],
            ['declarationDocuments', 'We declare that the supporting documents we upload or email (for example the latest CPF contribution report) show every learner on this form as an employee of the company.', true],
            ['consentMarketing', 'We would like to receive course updates and promotions (optional).', false],
          ] as Array<[keyof Company, string, boolean]>).map(([key, label]) => (
            <div key={key}>
              <label className="flex items-start gap-3 text-sm text-on-surface">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={!!company[key]} onChange={(e) => setC(key, e.target.checked)} />
                <span>{label}</span>
              </label>
              {errors[key] && <p className="ml-7 mt-1 text-xs text-danger">{errors[key]}</p>}
            </div>
          ))}
        </section>

        {error && <p className="rounded-lg border border-danger bg-danger-bg p-3 text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary w-full py-3 text-base" disabled={busy}>
          {busy ? 'Submitting…' : `Submit ${learners.length} learner${learners.length === 1 ? '' : 's'}`}
        </button>
      </form>
    );
  }

  return (
    <>
      <Head>
        <title>{enrolmentFormName('company', !!info?.ibf)}</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className="min-h-screen bg-background px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-5 rounded-xl border border-default bg-surface p-5 shadow-card sm:p-8">
          <div>
            <h1 className="page-title">{enrolmentFormName('company', !!info?.ibf)}</h1>
            <p className="mt-1 text-sm text-on-surface-secondary">
              For a company-sponsored (corporate) application: company details with UEN, the learners, and the supporting documents for the
              {info?.ibf ? ' IBF-accredited class enrolment and IBF-STS funding.' : ' SkillsFuture (SWDA) class enrolment.'}
            </p>
          </div>
          {body}
        </div>
      </div>
    </>
  );
}
