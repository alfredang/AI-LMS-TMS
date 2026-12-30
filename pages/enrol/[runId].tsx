import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { NATIONALITY_OPTIONS } from '../../lib/learner/nationality';
import { validateEnrolmentDetails } from '../../lib/learner/enrolmentDetailRules';
import { enrolmentFormName, formRouteRedirect, IBF_DECLARATION, IBF_EMPLOYER_TYPES, IBF_STS_NOTE, validateIbfPersonal } from '../../lib/forms/ibfFormRule';
import { claimIdFormatValid, cleanClaimId, SFC_REMARK } from '../../lib/proforma/proformaRule';

// PUBLIC page behind the class's SWDA Enrolment QR code (class page → SWDA Enrolment): the SWDA Personal
// Form, and for an IBF class the IBF Personal Form (the same page plus an IBF-STS section,
// lib/forms/ibfFormRule.ts). White, ai-mms style, in steps (user rules, 2026-12-18):
//   1. Details: the learner's enrolment details, and "Will you use SkillsFuture Credit?" (default No).
//   2. SkillsFuture Credit (Yes only): the Proforma Invoice Subflow makes the proforma (download link, a
//      copy on the learner's Billing History), the course's MySkillsFuture page takes the claim, and the
//      learner enters the Claim ID, which is checked with SSG before Next.
//   3. Submit: the details to check, then Submit → "Submit Successful". No to SkillsFuture Credit goes
//      from Details straight here.
// On submit the server checks the class's SWDA enrolments by NRIC/FIN or exact name: a learner already
// enrolled is told so and nothing more is stored; anyone else's details go to staff (or, from a website
// order, to TPGateway) for enrolment. The result screen sends them to sign in with the exact email that
// opens the class (or lets them correct that email).

type Sponsorship = 'Individual' | 'Employer';
type Step = 'details' | 'sfc' | 'submit';

interface FormState {
  traineeName: string;
  nric: string;
  dateOfBirth: string;
  nationality: string;
  email: string;
  contactNumber: string;
  sponsorshipType: Sponsorship;
  /** Self-sponsored: will the learner use SkillsFuture Credit. Starts at No (user rule, 2026-12-18). */
  usesSfc: 'yes' | 'no';
  employerName: string;
  employerUen: string;
  employerContactName: string;
  employerContactEmail: string;
  employerContactNumber: string;
  /** IBF class only: the IBF-STS section. */
  ibfBasedInSingapore: '' | 'yes' | 'no';
  ibfEmployerType: string;
  ibfJobTitle: string;
  ibfDeclaration: boolean;
}

/** How the learner signs in to the class after submitting. */
interface SignIn {
  registered: boolean;
  /** True: the email they typed opens the class. False: another email (shown masked) does. */
  withThisEmail: boolean;
  email: string | null;
  issue: string | null;
}

interface CourseInfo { title: string; code: string | null; courseRunId: string; startDate: string | null; endDate: string | null }
interface Proforma { number: string; url: string; fee: number; grant: number; grantLabel: string | null; gst: number; netFee: number }
interface Claim { claimId: string; verified: boolean; status: string | null; amount: number | null }

const EMPTY: FormState = {
  traineeName: '', nric: '', dateOfBirth: '', nationality: '', email: '', contactNumber: '', sponsorshipType: 'Individual',
  usesSfc: 'no',
  employerName: '', employerUen: '', employerContactName: '', employerContactEmail: '', employerContactNumber: '',
  ibfBasedInSingapore: '', ibfEmployerType: '', ibfJobTitle: '', ibfDeclaration: false,
};

const inputCls = (err?: string) =>
  `w-full px-3 py-2.5 rounded-lg border text-base bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 ${
    err ? 'border-red-500' : 'border-slate-400'
  }`;
const roCls = 'w-full min-h-[2.875rem] px-3 py-2.5 rounded-lg border border-slate-300 text-base bg-slate-100 text-slate-700 break-words';
const labelCls = 'block text-sm font-semibold text-gray-900 mb-1.5';
const hintCls = 'text-xs text-gray-600'; // design-tokens-allow (this public form is always white)
const choiceOnCls = 'border-blue-600 bg-blue-50 text-blue-800'; // design-tokens-allow (always-white form)
const choiceOffCls = 'border-slate-400 text-gray-800'; // design-tokens-allow (always-white form)
const sfcBoxCls = 'space-y-3 p-4 rounded-lg bg-slate-50 border border-slate-200'; // design-tokens-allow (always-white form)
const linkCls = 'text-blue-700 underline'; // design-tokens-allow (always-white form)
const errCls = 'text-xs text-red-600 mt-1'; // design-tokens-allow (always-white form)
const mutedCls = 'text-gray-500'; // design-tokens-allow (always-white form)
const bodyCls = 'text-gray-900'; // design-tokens-allow (always-white form)
const backBtnCls = 'flex-1 border border-slate-400 text-gray-800 font-semibold py-3 rounded-lg'; // design-tokens-allow (always-white form)
const toggleOffCls = 'bg-slate-300'; // design-tokens-allow (always-white form)
const knobCls = 'inline-block h-6 w-6 rounded-full bg-white shadow transform transition'; // design-tokens-allow (always-white form)
const primaryBtnCls = 'flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-lg disabled:opacity-50';

const Field: React.FC<{ id: string; label: string; error?: string; children: React.ReactNode }> = ({ id, label, error, children }) => (
  <div>
    <label htmlFor={id} className={labelCls}>{label}</label>
    {children}
    {error && <p id={`${id}-err`} className="text-xs text-red-600 mt-1">{error}</p>}
  </div>
);

/** A pre-filled, read-only field (class info the QR code already knows). */
const ReadOnly: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="min-w-0">
    <p className={labelCls}>{label}</p>
    <div className={roCls} aria-label={label}>{value || '—'}</div>
  </div>
);

const fmtDay = (ymd: string | null) => {
  if (!ymd) return '';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const sgd = (n: number) => `${n < 0 ? '-' : ''}S$${Math.abs(n).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const masked = (nric: string) => (nric ? `${nric[0]}XXXX${nric.slice(-4)}` : '');

/** The details fields that live on the first step (a server error on one sends the learner back there). */
const SFC_FIELDS = new Set(['claimId']);

export default function EnrolmentRequestPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  // Set when the form was opened from a storefront order's email (lib/orderIntake).
  const orderToken = typeof router.query.order === 'string' ? router.query.order : '';
  // Set when the form was opened from the email of a Direct Application with no NRIC / ID.
  const daToken = typeof router.query.da === 'string' ? router.query.da : '';
  const linkQuery = `${orderToken ? `&order=${encodeURIComponent(orderToken)}` : ''}${daToken ? `&da=${encodeURIComponent(daToken)}` : ''}`;
  const [course, setCourse] = useState<CourseInfo | null>(null);
  const [available, setAvailable] = useState(true);
  const [closedReason, setClosedReason] = useState('');
  // An IBF class: the IBF Personal Form.
  // The address says IBF before the class has loaded, so the first paint (title, heading) is already right.
  const [ibf, setIbf] = useState(() => router.pathname.startsWith('/ibf-enrol'));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [step, setStep] = useState<Step>('details');
  const [proforma, setProforma] = useState<Proforma | null>(null);
  const [msfUrl, setMsfUrl] = useState('');
  const [claimId, setClaimId] = useState('');
  const [claim, setClaim] = useState<Claim | null>(null);
  const [result, setResult] = useState<
    | null
    | ({ kind: 'enrolled'; ref: string } & SignIn)
    | ({ kind: 'submitted' } & SignIn)
  >(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!runId) return;
    fetch(`/api/public/enrolment-request?run=${encodeURIComponent(runId)}${linkQuery}`)
      .then(r => r.json())
      .then(j => {
        if (!j.success) { setLoadError(j.error || 'This enrolment link is not valid.'); return; }
        setCourse(j.course);
        setAvailable(!!j.available);
        setClosedReason(j.closedReason || '');
        setIbf(!!j.ibf);
        // Each form has its own address: an IBF class's form lives at /ibf-enrol, a WSQ class's at /enrol.
        const moveTo = formRouteRedirect(window.location.pathname, 'personal', !!j.ibf);
        if (moveTo) router.replace(`${moveTo}${window.location.search}`);
        // Opened from a storefront order's email: start with the buyer's own name and email, and the
        // NRIC/FIN, date of birth and nationality the storefront checkout collected (orderLearnerPrefill).
        if (j.prefill) {
          setForm(f => ({
            ...f,
            traineeName: f.traineeName || j.prefill.traineeName || '',
            email: f.email || j.prefill.email || '',
            contactNumber: f.contactNumber || j.prefill.contactNumber || '',
            nric: f.nric || j.prefill.nric || '',
            dateOfBirth: f.dateOfBirth || j.prefill.dateOfBirth || '',
            nationality: f.nationality || j.prefill.nationality || '',
            usesSfc: j.prefill.usesSfc === 'yes' ? 'yes' : f.usesSfc,
          }));
        }
      })
      .catch(() => setLoadError('Could not load this page. Please check your connection and try again.'));
  }, [runId, orderToken, daToken]);

  const go = (s: Step) => { setStep(s); setError(null); if (typeof window !== 'undefined') window.scrollTo({ top: 0 }); };
  const clearErr = (k: string) => { if (fieldErrors[k]) setFieldErrors(fe => { const n = { ...fe }; delete n[k]; return n; }); };
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = k === 'nric' || k === 'employerUen' ? e.target.value.toUpperCase().trim() : e.target.value;
    setForm(f => ({ ...f, [k]: value }));
    clearErr(k);
  };
  const inp = (k: Exclude<keyof FormState, 'ibfDeclaration' | 'usesSfc'>) => ({
    id: `enr-${k}`,
    className: inputCls(fieldErrors[k]),
    value: form[k],
    onChange: set(k),
    'aria-invalid': !!fieldErrors[k] || undefined,
    'aria-describedby': fieldErrors[k] ? `enr-${k}-err` : undefined,
  });

  const employer = form.sponsorshipType === 'Employer';
  const usesSfc = !employer && form.usesSfc === 'yes';
  const payload = () => ({ run: runId, ...(orderToken ? { order: orderToken } : {}), ...(daToken ? { da: daToken } : {}), ...form });

  const showErrors = (errs: Record<string, string>, message: string) => {
    setFieldErrors(errs);
    setError(message);
    const first = Object.keys(errs)[0];
    if (first) setTimeout(() => document.getElementById(`enr-${first}`)?.focus(), 50);
  };

  // Step 1 → Next: every entry is checked here first, with the rules the server applies (user rule, 2026-12-17).
  const nextFromDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateEnrolmentDetails(form);
    const ibfCheck = ibf ? validateIbfPersonal(form) : null;
    const errs = { ...(check.ok ? {} : check.errors), ...(ibfCheck && !ibfCheck.ok ? ibfCheck.errors : {}) };
    if (Object.keys(errs).length) { showErrors(errs, 'Please correct the fields marked in red.'); return; }
    setFieldErrors({});
    if (!usesSfc) { go('submit'); return; }
    // SkillsFuture Credit: the Proforma Invoice Subflow makes the learner's proforma.
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/public/enrolment-request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload(), action: 'proforma' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) { showErrors(json.fieldErrors || {}, json.error || 'Could not make your proforma invoice.'); return; }
      setProforma(json.proforma);
      setMsfUrl(json.mySkillsFutureUrl || '');
      go('sfc');
    } catch {
      setError('Could not make your proforma invoice. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // Step 2 → Next: the Claim ID is checked with SSG and recorded.
  const nextFromSfc = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = cleanClaimId(claimId);
    if (!claimIdFormatValid(id)) {
      showErrors({ claimId: 'Enter the Claim ID shown on MySkillsFuture after you submitted the claim.' }, 'Please enter your Claim ID.');
      return;
    }
    setBusy(true); setError(null); setFieldErrors({});
    try {
      const res = await fetch('/api/public/enrolment-request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run: runId, action: 'claim', nric: form.nric, claimId: id }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) { showErrors(json.fieldErrors || {}, json.error || 'Could not check your Claim ID.'); return; }
      setClaim(json.claim);
      go('submit');
    } catch {
      setError('Could not check your Claim ID. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // Step 3 → Submit.
  const submit = async () => {
    setBusy(true); setError(null); setFieldErrors({});
    try {
      const res = await fetch('/api/public/enrolment-request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload(), action: 'submit', ...(usesSfc && claim ? { claimId: claim.claimId } : {}) }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        const errs: Record<string, string> = json.fieldErrors || {};
        const keys = Object.keys(errs);
        // Send the learner back to the step that holds the field.
        if (keys.length) go(keys.every(k => SFC_FIELDS.has(k)) ? 'sfc' : 'details');
        showErrors(errs, json.error || 'Could not submit your details.');
        return;
      }
      const signIn: SignIn = {
        registered: !!json.registered, withThisEmail: !!json.signInWithThisEmail,
        email: json.email || null, issue: json.registrationIssue || null,
      };
      setResult(json.enrolled ? { kind: 'enrolled', ref: json.enrolmentRef || '', ...signIn } : { kind: 'submitted', ...signIn });
      if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
    } catch {
      setError('Could not submit your details. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const startOver = () => {
    setForm(EMPTY); setFieldErrors({}); setError(null); setResult(null);
    setProforma(null); setClaim(null); setClaimId(''); setStep('details');
  };
  // Back to the form with everything still filled in, to correct the email and submit again.
  const changeEmail = () => {
    setError(null); setResult(null); setStep('details');
    setTimeout(() => { const el = document.getElementById('enr-email') as HTMLInputElement | null; el?.focus(); el?.select(); }, 100);
  };

  // What the learner does next: sign in with the email that opens the class.
  const signInBlock = (r: SignIn) => (
    <>
      {r.registered && r.withThisEmail && (
        <div className="rounded-lg border border-green-300 bg-green-50 p-4 space-y-3">
          <p className="text-sm text-green-800">You are registered for this class. Sign in with this email to see your class and course materials:</p>
          <p className="text-base font-semibold text-green-900 break-all">{r.email}</p>
          <a
            href={`/?signin=${encodeURIComponent(r.email || '')}`}
            className="block w-full text-center bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-lg"
          >
            Sign in to my class
          </a>
          <p className="text-xs text-green-800">
            We email a one-time code to this address. Always sign in with this same email.{' '}
            <button type="button" onClick={changeEmail} className="font-semibold underline">Wrong email? Change it</button>
          </p>
        </div>
      )}
      {r.registered && !r.withThisEmail && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-2">
          <p className="text-sm text-amber-800">
            You are already registered for this class with another email{r.email ? <>: <strong className="break-all">{r.email}</strong></> : ''}.
            Sign in with that email to see your class. To use a different email, ask your trainer.
          </p>
          <a href="/" className="inline-block text-sm font-medium text-amber-800 underline">Open the learning portal</a>
        </div>
      )}
      {!r.registered && r.issue && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-1">
          <p className="text-sm text-amber-800">{r.issue}</p>
          <button type="button" onClick={changeEmail} className="text-sm font-semibold text-amber-800 underline">Use a different email</button>
        </div>
      )}
    </>
  );

  const dates = course
    ? [fmtDay(course.startDate), fmtDay(course.endDate)].filter(Boolean).filter((d, i, a) => a.indexOf(d) === i).join(' – ')
    : '';
  const stepNames: Array<[Step, string]> = usesSfc
    ? [['details', 'Details'], ['sfc', 'SkillsFuture Credit'], ['submit', 'Submit']]
    : [['details', 'Details'], ['submit', 'Submit']];
  const stepIndex = stepNames.findIndex(([s]) => s === step);

  const classFacts = course && (
    <>
      <div className="grid grid-cols-5 gap-3">
        <div className="col-span-3"><ReadOnly label="Course Code" value={course.code || ''} /></div>
        <div className="col-span-2"><ReadOnly label="Course Run ID" value={course.courseRunId} /></div>
      </div>
      <ReadOnly label="Date" value={dates} />
    </>
  );

  let body: React.ReactNode;
  if (loadError) {
    body = <p className="text-red-600 text-sm">{loadError}</p>;
  } else if (!course) {
    body = <p className={`${mutedCls} text-sm`}>Loading…</p>;
  } else if (!available) {
    body = <p className="text-gray-700 text-sm">{closedReason || `This class is not open for ${ibf ? 'IBF' : 'SWDA'} enrolment.`} Please speak to your trainer.</p>;
  } else if (result) {
    body = (
      <div className="space-y-4">
        <div className="rounded-lg border border-green-300 bg-green-50 p-4" role="status">
          <p className="text-lg font-bold text-green-800">✓ Submit Successful</p>
          {result.kind === 'enrolled' ? (
            <>
              <p className="text-sm text-green-800 mt-1">You are already enrolled in this class. There is nothing more to submit for your enrolment.</p>
            </>
          ) : (
            <p className="text-sm text-green-800 mt-1">
              Thank you, {form.traineeName}. Your enrolment details are submitted.
              {orderToken
                ? ' We enrol you on SkillsFuture now and email you when it is done.'
                : ' Your trainer or our admin team will complete your enrolment for this class. You do not need to do anything else for it.'}
            </p>
          )}
          {usesSfc && claim && (
            <p className="text-sm text-green-800 mt-2">
              Your SkillsFuture Credit Claim ID <strong>{claim.claimId}</strong> is recorded with your enrolment
              {claim.verified ? '.' : '; our team will check it with SkillsFuture.'} Your proforma invoice is in Billing History when you sign in.
            </p>
          )}
        </div>
        <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
          <dt className={mutedCls}>Name</dt><dd className={`font-medium ${bodyCls}`}>{form.traineeName}</dd>
          <dt className={mutedCls}>NRIC/FIN</dt><dd className={bodyCls}>{masked(form.nric)}</dd>
          {result.kind === 'enrolled' && result.ref && (<><dt className={mutedCls}>Enrolment ID</dt><dd className={`font-mono ${bodyCls}`}>{result.ref}</dd></>)}
        </dl>
        {signInBlock(result)}
        <button type="button" onClick={startOver} className="text-sm text-blue-700 hover:underline">Enrol someone else on this phone</button>
      </div>
    );
  } else if (step === 'sfc' && proforma) {
    body = (
      <form onSubmit={nextFromSfc} noValidate className="space-y-5">
        <section className={sfcBoxCls}>
          <p className={labelCls}>1. Download your proforma invoice</p>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
            <dt className={mutedCls}>Course fee</dt><dd className={`text-right ${bodyCls}`}>{sgd(proforma.fee)}</dd>
            {proforma.grant > 0 && (<><dt className={mutedCls}>{(proforma.grantLabel || 'Less: WSQ Subsidy').replace(/^Less: /, 'Less ')}</dt><dd className={`text-right ${bodyCls}`}>{sgd(-proforma.grant)}</dd></>)}
            <dt className={mutedCls}>Add GST</dt><dd className={`text-right ${bodyCls}`}>{sgd(proforma.gst)}</dd>
            <dt className={`font-semibold ${bodyCls}`}>Net fee to pay</dt><dd className={`text-right font-semibold ${bodyCls}`}>{sgd(proforma.netFee)}</dd>
          </dl>
          <a href={`${proforma.url}&download=1`} target="_blank" rel="noopener noreferrer"
            className="block w-full text-center bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-lg">
            Download Proforma Invoice (PDF)
          </a>
          <p className={hintCls}>Proforma {proforma.number}. A copy is saved to Billing History in your account.</p>
        </section>

        <section className={sfcBoxCls}>
          <p className={labelCls}>2. Submit your SkillsFuture Credit claim</p>
          <ol className={`list-decimal pl-5 space-y-1 text-sm ${bodyCls}`}>
            <li>Open this course on MySkillsFuture and sign in with Singpass.</li>
            <li>Choose the class that starts on {fmtDay(course.startDate) || 'your class date'} (Course Run ID {course.courseRunId}).</li>
            <li>Claim up to the net fee payable, {sgd(proforma.netFee)}, and upload the proforma invoice.</li>
            <li>Submit the claim and note the Claim ID it shows.</li>
          </ol>
          <a href={msfUrl} target="_blank" rel="noopener noreferrer"
            className="block w-full text-center border-2 border-blue-600 text-blue-700 font-semibold py-3 rounded-lg">
            Submit SFC claim on MySkillsFuture ↗
          </a>
          <p className={hintCls}>{SFC_REMARK}</p>
        </section>

        <section className="space-y-2">
          <p className={labelCls}>3. Enter your Claim ID</p>
          <input
            id="enr-claimId"
            className={inputCls(fieldErrors.claimId)}
            value={claimId}
            onChange={(e) => { setClaimId(e.target.value); clearErr('claimId'); }}
            inputMode="numeric" autoComplete="off" maxLength={20} placeholder="e.g. 2004827743"
            aria-invalid={!!fieldErrors.claimId || undefined}
            aria-describedby={fieldErrors.claimId ? 'enr-claimId-err' : undefined}
          />
          {fieldErrors.claimId && <p id="enr-claimId-err" className={errCls}>{fieldErrors.claimId}</p>}
          <p className={hintCls}>When you press Next we check the Claim ID with SkillsFuture.</p>
        </section>

        {error && !fieldErrors.claimId && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <div className="flex gap-3">
          <button type="button" onClick={() => go('details')} className={backBtnCls}>Back</button>
          <button type="submit" disabled={busy} className={primaryBtnCls}>{busy ? 'Checking…' : 'Next'}</button>
        </div>
      </form>
    );
  } else if (step === 'submit') {
    const row = (k: string, v: React.ReactNode) => (<><dt className={mutedCls}>{k}</dt><dd className={`${bodyCls} break-words`}>{v || '—'}</dd></>);
    body = (
      <div className="space-y-5">
        <p className={`text-sm ${bodyCls}`}>Check your details, then press Submit.</p>
        <dl className="grid grid-cols-[8.5rem_1fr] gap-y-2 text-sm">
          {row('Name', form.traineeName)}
          {row('NRIC/FIN', masked(form.nric))}
          {row('Date of birth', fmtDay(form.dateOfBirth))}
          {row('Nationality', form.nationality)}
          {row('Email', form.email)}
          {row('Contact number', form.contactNumber)}
          {row('Sponsorship', employer ? `Company sponsored: ${form.employerName}` : 'Self sponsored')}
          {!employer && row('SkillsFuture Credit', usesSfc && claim
            ? <>Yes, Claim ID <strong>{claim.claimId}</strong>{claim.verified ? ` (SkillsFuture: ${claim.status})` : ' (our team will check it)'}</>
            : 'No')}
          {ibf && row('IBF-STS', `${form.ibfEmployerType}${form.ibfJobTitle ? `, ${form.ibfJobTitle}` : ''}`)}
        </dl>
        {classFacts}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <div className="flex gap-3">
          <button type="button" onClick={() => go(usesSfc ? 'sfc' : 'details')} className={backBtnCls}>Back</button>
          <button type="button" onClick={submit} disabled={busy} className={primaryBtnCls}>{busy ? 'Submitting…' : 'Submit'}</button>
        </div>
        <p className={`text-xs ${mutedCls}`}>
          If you are already enrolled in this class, we tell you and nothing more is submitted.{' '}
          {orderToken ? 'You join the class once your enrolment is confirmed.' : 'Either way you are registered for the class and can sign in with an email code.'}
        </p>
      </div>
    );
  } else {
    body = (
      <form onSubmit={nextFromDetails} noValidate className="space-y-4">
        <Field id="enr-traineeName" label="Trainee Name (as in NRIC/FIN)" error={fieldErrors.traineeName}>
          <input {...inp('traineeName')} autoComplete="name" maxLength={200} />
        </Field>
        <Field id="enr-nric" label="NRIC/FIN" error={fieldErrors.nric}>
          <input {...inp('nric')} placeholder="S1234567A" maxLength={9} autoComplete="off" autoCapitalize="characters" />
        </Field>
        <Field id="enr-dateOfBirth" label="Date of Birth" error={fieldErrors.dateOfBirth}>
          <input type="date" {...inp('dateOfBirth')} className={`${inputCls(fieldErrors.dateOfBirth)} h-[2.875rem] appearance-none`} max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <Field id="enr-nationality" label="Nationality" error={fieldErrors.nationality}>
          <select
            id="enr-nationality"
            value={form.nationality}
            onChange={e => { setForm(f => ({ ...f, nationality: e.target.value })); clearErr('nationality'); }}
            aria-invalid={!!fieldErrors.nationality || undefined}
            aria-describedby={fieldErrors.nationality ? 'enr-nationality-err' : undefined}
            className={`${inputCls(fieldErrors.nationality)} h-[2.875rem] ${form.nationality ? '' : 'text-gray-400'}`}
          >
            <option value="" disabled>Select…</option>
            {NATIONALITY_OPTIONS.map(n => <option key={n} value={n} className="text-gray-900">{n}</option>)}
          </select>
        </Field>
        <Field id="enr-email" label="Email" error={fieldErrors.email}>
          <input type="email" {...inp('email')} autoComplete="email" maxLength={255} />
          <p className={`${hintCls} mt-1`}>Use an email you can open now. You sign in to your class with this same email.</p>
        </Field>
        <Field id="enr-contactNumber" label="Contact Number" error={fieldErrors.contactNumber}>
          <input type="tel" {...inp('contactNumber')} placeholder="91234567" inputMode="tel" autoComplete="tel" maxLength={20} />
        </Field>

        <fieldset>
          <legend className={labelCls}>Sponsorship</legend>
          <div className="grid grid-cols-2 gap-3">
            {([['Individual', 'Self Sponsored'], ['Employer', 'Company Sponsored']] as const).map(([value, label]) => (
              <label
                key={value}
                className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border cursor-pointer text-sm ${form.sponsorshipType === value ? choiceOnCls : choiceOffCls}`}
              >
                <input
                  type="radio"
                  name="sponsorshipType"
                  value={value}
                  checked={form.sponsorshipType === value}
                  onChange={() => setForm(f => ({ ...f, sponsorshipType: value }))}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        {!employer && (
          <div className={sfcBoxCls}>
            <div className="flex items-center justify-between gap-3">
              <span id="enr-usesSfc-label" className={`text-sm font-semibold ${bodyCls}`}>Will you use SkillsFuture Credit (SFC) to pay part of the fee?</span>
              <button
                id="enr-usesSfc"
                type="button"
                role="switch"
                aria-checked={usesSfc}
                aria-labelledby="enr-usesSfc-label"
                onClick={() => setForm(f => ({ ...f, usesSfc: f.usesSfc === 'yes' ? 'no' : 'yes' }))}
                className={`relative shrink-0 inline-flex h-8 w-14 items-center rounded-full p-1 transition ${usesSfc ? 'bg-blue-600' : toggleOffCls}`}
              >
                <span className={`${knobCls} ${usesSfc ? 'translate-x-6' : 'translate-x-0'}`} />
              </button>
            </div>
            <p className={`text-sm font-medium ${bodyCls}`}>{usesSfc ? 'Yes' : 'No'}</p>
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">{SFC_REMARK}</p>
            {usesSfc && (
              <p className={hintCls}>
                Next, you get your proforma invoice and submit the claim on MySkillsFuture with Singpass, from 60 days before the class
                and no later than the class start date. Do not pay the amount you claim.
              </p>
            )}
          </div>
        )}

        {employer && (
          <div className="space-y-4 p-4 rounded-lg bg-slate-50 border border-slate-200">
            <Field id="enr-employerName" label="Company Name" error={fieldErrors.employerName}>
              <input {...inp('employerName')} autoComplete="organization" />
            </Field>
            <p className={hintCls}>
              Only the company name is needed. Leave the UEN and contact details blank if you do not know them: our team will get them.
            </p>
            <Field id="enr-employerUen" label="Company UEN (optional)" error={fieldErrors.employerUen}>
              <input {...inp('employerUen')} placeholder="201200696W" maxLength={10} autoCapitalize="characters" />
            </Field>
            <Field id="enr-employerContactName" label="Company Contact Person, e.g. HR (optional)" error={fieldErrors.employerContactName}>
              <input {...inp('employerContactName')} />
            </Field>
            <Field id="enr-employerContactEmail" label="Company Contact Email (optional)" error={fieldErrors.employerContactEmail}>
              <input type="email" {...inp('employerContactEmail')} />
            </Field>
            <Field id="enr-employerContactNumber" label="Company Contact Number (optional)" error={fieldErrors.employerContactNumber}>
              <input {...inp('employerContactNumber')} inputMode="tel" />
            </Field>
          </div>
        )}

        {ibf && (
          <fieldset className={sfcBoxCls}>
            <legend className={labelCls}>IBF-STS funding</legend>
            <p className={hintCls}>{IBF_STS_NOTE}</p>
            <div>
              <p className={labelCls}>Are you physically based in Singapore?</p>
              <div className="grid grid-cols-2 gap-3">
                {([['yes', 'Yes'], ['no', 'No']] as const).map(([value, label]) => (
                  <label key={value} className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border cursor-pointer text-sm ${form.ibfBasedInSingapore === value ? choiceOnCls : choiceOffCls}`}>
                    <input type="radio" name="ibfBasedInSingapore" value={value} checked={form.ibfBasedInSingapore === value}
                      onChange={() => { setForm(f => ({ ...f, ibfBasedInSingapore: value })); clearErr('ibfBasedInSingapore'); }} />
                    {label}
                  </label>
                ))}
              </div>
              {fieldErrors.ibfBasedInSingapore && <p className={errCls}>{fieldErrors.ibfBasedInSingapore}</p>}
            </div>
            <Field id="enr-ibfEmployerType" label="Who do you work for?" error={fieldErrors.ibfEmployerType}>
              <select
                id="enr-ibfEmployerType"
                value={form.ibfEmployerType}
                onChange={e => { const v = e.target.value; setForm(f => ({ ...f, ibfEmployerType: v })); setFieldErrors(fe => { const n = { ...fe }; delete n.ibfEmployerType; delete n.ibfJobTitle; return n; }); }}
                aria-invalid={!!fieldErrors.ibfEmployerType || undefined}
                className={`${inputCls(fieldErrors.ibfEmployerType)} h-[2.875rem]`}
              >
                <option value="" disabled>Select…</option>
                {IBF_EMPLOYER_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
            {form.ibfEmployerType && form.ibfEmployerType !== 'Not employed' && (
              <Field id="enr-ibfJobTitle" label="Job title" error={fieldErrors.ibfJobTitle}>
                <input {...inp('ibfJobTitle')} maxLength={120} autoComplete="organization-title" />
              </Field>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input id="enr-ibfDeclaration" type="checkbox" className="mt-1" checked={form.ibfDeclaration}
                onChange={(e) => { const v = e.target.checked; setForm(f => ({ ...f, ibfDeclaration: v })); clearErr('ibfDeclaration'); }} />
              <span>{IBF_DECLARATION}</span>
            </label>
            {fieldErrors.ibfDeclaration && <p className={errCls}>{fieldErrors.ibfDeclaration}</p>}
          </fieldset>
        )}

        {classFacts}

        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <button type="submit" disabled={busy} className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-lg disabled:opacity-50">
          {busy ? 'Making your proforma invoice…' : 'Next'}
        </button>
        <p className={`text-xs ${mutedCls}`}>Enter your name and date of birth exactly as on your NRIC/FIN card.</p>
      </form>
    );
  }

  return (
    <>
      <Head>
        <title>{enrolmentFormName('personal', ibf)}</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className="min-h-screen bg-slate-50 py-6 px-4">
        <div className="max-w-md mx-auto bg-white rounded-xl shadow p-6 space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{enrolmentFormName('personal', ibf)}</h1>
            {course && <p className={`text-sm ${mutedCls} mt-1`}>{course.title}</p>}
          </div>
          {course && available && !result && (
            <ol className="flex items-center gap-2 text-xs" aria-label="Steps">
              {stepNames.map(([s, name], i) => (
                <li key={s} className="flex items-center gap-2" aria-current={s === step ? 'step' : undefined}>
                  <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full font-semibold ${
                    i < stepIndex ? 'bg-green-600 text-white' : i === stepIndex ? 'bg-blue-600 text-white' : toggleOffCls
                  }`}>{i < stepIndex ? '✓' : i + 1}</span>
                  <span className={i === stepIndex ? `font-semibold ${bodyCls}` : mutedCls}>{name}</span>
                  {i < stepNames.length - 1 && <span className={mutedCls} aria-hidden>›</span>}
                </li>
              ))}
            </ol>
          )}
          {body}
        </div>
      </div>
    </>
  );
}
