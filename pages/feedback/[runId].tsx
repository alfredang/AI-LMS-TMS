import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import type { FeedbackFormField, FeedbackFormSection } from '../../types';
import { getLocalYMD } from '../../lib/dateHelpers';

interface RunContext {
  course_run_id: string;
  course_run_code: string;
  course_title: string;
  course_code: string;
  start_date: string | null;
  end_date: string | null;
  trainer_name: string | null;
}

interface TemplatePayload {
  id: string;
  title: string;
  sections: FeedbackFormSection[];
  run_context: RunContext | null;
  /** The learner on this phone (check-in ticket or TMS session): their TMS name and sign-in email. */
  me?: { name: string; email: string } | null;
}

// Course run dates are stored as Asia/Singapore midnight (e.g. 2026-07-08 00:00 SGT =
// "2026-07-07T16:00:00.000Z"). Format the calendar day in Singapore time — toISOString()
// would render the UTC day and shift the date back by one.
const fmtDate = (v: string | null) => (v ? getLocalYMD(v) : '');

const StarIcon: React.FC<{ className?: string; filled?: boolean }> = ({ className, filled }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
  </svg>
);

// The digital attendance check-in form (pages/checkin/[token].tsx) remembers on the phone the
// name, email and phone each learner checked in with (newest first). The learner scans this
// form's QR on the same phone, so it is filled in from there: no sign-in, no typing, only the
// ratings and the comment. The email/phone go with the response so the server can link it to
// the learner's account in this class (pages/api/feedback-form/submit.ts), which ticks Course
// Feedback (CF) on the trainer's grading roster exactly.
interface CheckinProfile { name: string; email: string; phone: string; role?: string }
const CHECKIN_STORE = 'lmsCheckinProfiles';
const lastCheckin = (): CheckinProfile | null => {
  try {
    const list = JSON.parse(localStorage.getItem(CHECKIN_STORE) || '[]');
    if (!Array.isArray(list)) return null;
    const p = list.find((x: CheckinProfile) => x && x.role !== 'trainer' && String(x.name || '').trim());
    return p ? { name: String(p.name).trim(), email: String(p.email || ''), phone: String(p.phone || '') } : null;
  } catch { return null; }
};
/** The class ticket this phone's attendance check-in saved (pages/checkin/[token].tsx): it names the
 *  learner's TMS account, so the server fills in their name and TMS sign-in email (user rule,
 *  2026-12-10: the learner types neither). */
const storedTicket = (run: string): string => {
  try {
    const map = JSON.parse(localStorage.getItem('lmsTraqomTickets') || '{}');
    return map && typeof map[run] === 'string' ? map[run] : '';
  } catch { return ''; }
};
const isNameField = (f: FeedbackFormField) => f.id === 'learner_name' || f.label.toLowerCase().includes('name');
const isEmailField = (f: FeedbackFormField) => f.id === 'learner_email' || f.type === 'email';

const resolveAutofill = (field: FeedbackFormField, ctx: RunContext | null): string => {
  if (!ctx || !field.autofill) return '';
  switch (field.autofill) {
    case 'course_title': return ctx.course_title || '';
    case 'course_code': return ctx.course_code || '';
    case 'start_date': return fmtDate(ctx.start_date);
    case 'end_date': return fmtDate(ctx.end_date);
    default: return '';
  }
};

export default function FeedbackFormPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  const [tmpl, setTmpl] = useState<TemplatePayload | null>(null);
  const [values, setValues] = useState<Record<string, string | number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkin, setCheckin] = useState<CheckinProfile | null>(null);
  // Asked only when the phone has no check-in to fill in from and the form has no email field.
  const [extraEmail, setExtraEmail] = useState('');
  // Name and email came from the learner's TMS account: filled in for them, still editable in case
  // anything is wrong (the response stays linked to the account through the phone's ticket).
  const [fromAccount, setFromAccount] = useState(false);
  const ticket = useRef('');

  useEffect(() => {
    if (!runId) return;
    ticket.current = storedTicket(runId);
    const k = ticket.current ? `&k=${encodeURIComponent(ticket.current)}` : '';
    fetch(`/api/feedback-form/template?course_run_id=${encodeURIComponent(runId)}${k}`)
      .then(r => r.json())
      .then(j => {
        if (!j.success) { setError(j.error || 'Failed to load form'); return; }
        const data: TemplatePayload = j.data;
        setTmpl(data);
        const initial: Record<string, string | number> = {};
        const account = data.me && data.me.name ? data.me : null;
        // The TMS account first (its sign-in email, never a typed one), else this phone's check-in.
        const me: CheckinProfile | null = account
          ? { name: account.name, email: account.email, phone: '' }
          : lastCheckin();
        setFromAccount(!!account);
        if (account?.email) setExtraEmail(account.email);
        data.sections.forEach(s => s.fields.forEach(f => {
          initial[f.id] = resolveAutofill(f, data.run_context);
          if (me && isNameField(f) && !f.autofill) initial[f.id] = me.name;
          if (me && me.email && isEmailField(f)) initial[f.id] = me.email;
        }));
        setCheckin(me);
        setValues(initial);
      })
      .catch(e => setError(String(e)));
  }, [runId]);

  const learnerName = useMemo(() => {
    const f = tmpl?.sections.flatMap(s => s.fields).find(isNameField);
    return f ? String(values[f.id] || '') : '';
  }, [tmpl, values]);

  const learnerEmail = useMemo(() => {
    const f = tmpl?.sections.flatMap(s => s.fields).find(isEmailField);
    return f ? String(values[f.id] || '') : extraEmail.trim();
  }, [tmpl, values, extraEmail]);
  const hasEmailField = !!tmpl?.sections.some(s => s.fields.some(isEmailField));

  const onChange = (fid: string, v: string | number) => setValues(prev => ({ ...prev, [fid]: v }));

  // The check-in details count only while the name is still the one checked in with: someone
  // else using this phone types their own name, and the response is not linked to the owner.
  const asCheckedIn = !!checkin && learnerName.trim().toLowerCase() === checkin.name.toLowerCase();
  // The email box: filled in from the TMS account (editable), or asked when the phone knows nobody.
  const askEmail = !hasEmailField && (!asCheckedIn || fromAccount);
  const notMe = () => {
    const f = tmpl?.sections.flatMap(s => s.fields).find(isNameField);
    if (f) onChange(f.id, '');
    const ef = tmpl?.sections.flatMap(s => s.fields).find(isEmailField);
    if (ef && fromAccount) onChange(ef.id, '');
    setCheckin(null);
    setFromAccount(false);
    ticket.current = '';
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tmpl) return;
    for (const s of tmpl.sections) {
      for (const f of s.fields) {
        if (f.required && (values[f.id] === '' || values[f.id] === undefined || values[f.id] === null)) {
          setError(`Please fill: ${f.label}`);
          return;
        }
      }
    }
    if (askEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(extraEmail.trim())) {
      setError('Please fill: Email (the one you registered for the class with)');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch('/api/feedback-form/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: tmpl.id,
          course_run_id: runId,
          learner_email: learnerEmail || (asCheckedIn ? checkin!.email : ''),
          learner_phone: asCheckedIn ? checkin!.phone : '',
          k: ticket.current || undefined,
          learner_name: learnerName,
          answers: values,
        }),
      });
      const j = await r.json();
      if (j.success) setDone(true);
      else setError(j.error || 'Submit failed');
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (error && !tmpl) return <div className="max-w-2xl mx-auto p-6 text-danger">{error}</div>;
  if (!tmpl) return <div className="max-w-2xl mx-auto p-6">Loading…</div>;

  if (done) {
    return (
      <div className="max-w-2xl mx-auto p-6">
        <h1 className="text-2xl font-bold mb-2">Thank you!</h1>
        <p className="text-on-surface-secondary">Your feedback has been recorded.</p>
      </div>
    );
  }

  return (
    <>
      <Head><title>{tmpl.title}</title></Head>
      <div className="min-h-screen bg-surface-elevated py-8">
        <form onSubmit={submit} className="max-w-2xl mx-auto bg-surface rounded-xl shadow p-6 space-y-6">
          <div>
            <h1 className="text-2xl font-bold text-on-surface">{tmpl.title}</h1>
            {tmpl.run_context && (
              <p className="text-sm text-muted mt-1">
                {tmpl.run_context.course_code} — {tmpl.run_context.course_title}
              </p>
            )}
          </div>

          {tmpl.sections.map(section => (
            <div key={section.id} className="space-y-4">
              <h2 className="text-lg font-semibold text-on-surface border-b pb-1">{section.title}</h2>
              {section.fields.map(field => (
                <React.Fragment key={field.id}>
                  <FieldInput
                    field={field}
                    value={values[field.id] ?? ''}
                    onChange={v => onChange(field.id, v)}
                  />
                  {checkin && isNameField(field) && !field.autofill && (asCheckedIn || fromAccount) && (
                    <p className="text-xs text-muted -mt-2">
                      {fromAccount
                        ? 'Filled in from your TMS account. Correct anything that is wrong.'
                        : 'Filled in from your attendance check-in on this phone.'}{' '}
                      <button type="button" onClick={notMe} className="text-primary underline">Not you?</button>
                    </p>
                  )}
                  {askEmail && isNameField(field) && !field.autofill && (
                    <div>
                      <label htmlFor="fb-email" className="block text-sm font-medium text-on-surface-secondary mb-1">
                        Email<span className="text-danger"> *</span>
                      </label>
                      <input
                        id="fb-email"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        required
                        value={extraEmail}
                        onChange={e => setExtraEmail(e.target.value)}
                        className="w-full px-3 py-2 border border-strong rounded-lg bg-surface text-on-surface"
                      />
                      <p className="text-xs text-muted mt-1">{fromAccount ? 'The email you sign in to the TMS with.' : 'The email you registered for the class with.'}</p>
                    </div>
                  )}
                  {field.autofill === 'course_code' && tmpl.run_context?.trainer_name && (
                    <div>
                      <label className="block text-sm font-medium text-on-surface-secondary mb-1">
                        Trainer Name
                      </label>
                      <input
                        type="text"
                        readOnly
                        value={tmpl.run_context.trainer_name}
                        className="w-full px-3 py-2 border border-strong rounded-lg text-on-surface bg-surface-elevated"
                      />
                    </div>
                  )}
                </React.Fragment>
              ))}
            </div>
          ))}

          {error && <p className="text-danger text-sm">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="btn btn-primary w-full py-2.5 disabled:opacity-50"
          >
            {submitting ? 'Submitting…' : 'Submit Feedback'}
          </button>
        </form>
      </div>
    </>
  );
}

const FieldInput: React.FC<{
  field: FeedbackFormField;
  value: string | number;
  onChange: (v: string | number) => void;
}> = ({ field, value, onChange }) => {
  const base = 'w-full px-3 py-2 border border-strong rounded-lg bg-surface text-on-surface';
  const labelEl = (
    <label className="block text-sm font-medium text-on-surface-secondary mb-1">
      {field.label}{field.required && <span className="text-danger"> *</span>}
    </label>
  );

  if (field.type === 'rating1to5') {
    return (
      <div>
        {labelEl}
        <div className="mt-3">
          <div className="flex flex-nowrap items-center justify-between sm:justify-start sm:gap-12">
            {[1, 2, 3, 4, 5].map(n => {
              const current = Number(value);
              const filled = current >= n;
              return (
                <button
                  key={n}
                  type="button"
                  onClick={() => onChange(n)}
                  className="flex flex-col items-center gap-1 group focus:outline-none flex-shrink-0"
                  aria-label={`Rate ${n} out of 5`}
                >
                  <StarIcon className={`w-9 h-9 sm:w-11 sm:h-11 transition-colors ${filled ? 'text-yellow-400' : 'text-muted group-hover:text-yellow-300'}`} filled={filled} />
                  <span className={`text-xs font-medium ${current === n ? 'text-yellow-500' : 'text-muted'}`}>{n}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted mt-2">1 = Poor, 5 = Best</p>
        </div>
      </div>
    );
  }

  if (field.type === 'textarea') {
    return (
      <div>
        {labelEl}
        <textarea
          className={base}
          rows={4}
          value={String(value)}
          required={field.required}
          readOnly={field.readonly}
          onChange={e => onChange(e.target.value)}
        />
      </div>
    );
  }

  if (field.type === 'select') {
    return (
      <div>
        {labelEl}
        <select
          className={base}
          value={String(value)}
          required={field.required}
          onChange={e => onChange(e.target.value)}
        >
          <option value="">— Select —</option>
          {(field.options || []).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
    );
  }

  const htmlType = field.type === 'email' ? 'email' : field.type === 'date' ? 'date' : 'text';
  return (
    <div>
      {labelEl}
      <input
        type={htmlType}
        className={`${base} ${field.readonly ? 'bg-surface-elevated' : ''}`}
        value={String(value)}
        required={field.required}
        readOnly={field.readonly}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
};
