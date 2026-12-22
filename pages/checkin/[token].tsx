import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import SignaturePad, { type SignaturePadHandle } from '../../components/attendance/SignaturePad';
import { roleOnClass, type CheckinProfile, type CheckinRole } from '../../lib/attendance/checkinProfileRule';

// PUBLIC page behind the trainer's Take Attendance QR codes (E-Attendance page): the class-wide
// Manual Attendance QR in the top card (the clock picks the session: AM 8am–12pm, PM 12pm–6pm)
// and the per-session QR on each session tab. No login.
//  - Learner: Name, Email, Contact (optional) and a finger signature. A learner not yet on the
//    class is registered on their first check-in and can then sign in to the portal with an
//    email code. A returning learner's phone number alone finds them.
//  - Trainer: the class's trainer signs the session (same record as "Sign as Trainer" on the
//    E-Attendance page); they are never added as a learner. The page then reads "Trainer Check In".
//    The Trainer Check In button beside Take Attendance (trainer view of E-Attendance) opens this
//    page with ?as=trainer, Trainer chosen and filled in from the trainer's TMS sign-in.
// Course Title, Course Code, Course Run ID, session, date and time are filled in from the QR.
// The phone's browser remembers the name and email it checked in with (localStorage, never sent
// anywhere else): from the next scan the page shows them filled in, so the learner only signs and
// taps Check In ("Not you?" opens the full form); a learner found by phone alone is remembered by
// that number. A browser signed in to the TMS is filled in from that account (the API returns `me`,
// the viewer's own details only). The class's first session is titled
// "Register on TMS and Take Attendance" (learners are registered as they check in); later ones
// "Take Attendance". The signature prints on the signed attendance sheet. This marks the class's
// attendance in the LMS only; SSG e-attendance is still taken with the SSG QR.
// After a learner checks in to the class's first session, the page shows the class WhatsApp group
// (link + QR code) when the trainer has set one on the class page (lib/class/whatsappGroup.ts), so
// they can join it; other sessions do not show it (the learner's class page always does).

type Status = 'open' | 'not_yet' | 'closed' | 'no_session';
type Role = CheckinRole;
interface Ctx {
  status: Status;
  classWide: boolean;
  firstSession?: boolean;
  hours: string;
  course: { title: string; code: string | null; courseRunId: string };
  session: { label: string; date: string };
  /** The signed-in TMS account viewing the page (their own details), if any. */
  me?: { role: Role; name: string; email: string; phone?: string } | null;
}
interface Done { name: string; message: string; registered: boolean; trainer: boolean; email: string; session: string; at: string; whatsappGroupLink: string | null }
type Profile = CheckinProfile;
const roleOn = roleOnClass;

const STORE = 'lmsCheckinProfiles';
const loadProfiles = (): Profile[] => {
  try { const v = JSON.parse(localStorage.getItem(STORE) || '[]'); return Array.isArray(v) ? v.slice(0, 5) : []; } catch { return []; }
};
const saveProfile = (p: Profile) => {
  try {
    const rest = loadProfiles().filter(x => (p.email ? x.email !== p.email : x.phone !== p.phone));
    localStorage.setItem(STORE, JSON.stringify([p, ...rest].slice(0, 5)));
  } catch { /* private mode */ }
};

/** The class's TRAQOM ticket (the learner's TMS account), read by pages/traqom/[runId].tsx. */
const TRAQOM_STORE = 'lmsTraqomTickets';
const saveTraqomTicket = (run: string, k: string) => {
  try {
    const all = JSON.parse(localStorage.getItem(TRAQOM_STORE) || '{}');
    const map: Record<string, string> = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    delete map[run];
    const kept = Object.entries(map).slice(-9); // the last 10 classes
    localStorage.setItem(TRAQOM_STORE, JSON.stringify(Object.fromEntries([...kept, [run, k]])));
  } catch { /* private mode */ }
};

const inputCls = 'w-full px-3 py-2.5 rounded-lg border border-strong text-base bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary';
// Read-only boxes are divs, not inputs, so a long session name wraps instead of being cut off.
const roCls = 'w-full min-h-[2.875rem] px-3 py-2.5 rounded-lg border border-default text-base bg-surface-elevated text-on-surface-secondary break-words';
const labelCls = 'block text-sm font-semibold text-on-surface mb-1.5';
const qrSrc = (url: string, size: number) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(url)}`;
const nowSgt = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const sgtDate = () => new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric' });
const sgtTime = () => new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit', hour12: true });

/** A pre-filled, read-only field (class info the QR code already knows). */
const ReadOnly: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="min-w-0">
    <p className={labelCls}>{label}</p>
    <div className={roCls} aria-label={label}>{value || '—'}</div>
  </div>
);

export default function CheckinPage() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [role, setRole] = useState<Role>('learner');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [known, setKnown] = useState<{ name: string; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sigError, setSigError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  // Details remembered on this phone: show them filled in, so the learner only signs.
  const [remembered, setRemembered] = useState(false);
  const [clock, setClock] = useState<{ date: string; time: string }>({ date: '', time: '' });
  const honeypot = useRef<HTMLInputElement>(null);
  const lastLookup = useRef('');
  const pad = useRef<SignaturePadHandle | null>(null);

  // ?k=: the Trainer Check In QR's ticket, so the trainer's phone fills in their name and email.
  const ticket = typeof router.query.k === 'string' ? router.query.k : '';
  const load = useCallback(() => {
    if (!token) return;
    fetch(`/api/public/attendance-checkin?t=${encodeURIComponent(token)}${ticket ? `&k=${encodeURIComponent(ticket)}` : ''}`)
      .then(r => r.json())
      .then(j => { if (!j.success) setLoadError(j.error || 'This check-in link is not valid.'); else setCtx(j); })
      .catch(() => setLoadError('Could not load this page. Please check your connection and try again.'));
  }, [token, ticket]);
  useEffect(load, [load]);

  useEffect(() => {
    const tick = () => setClock({ date: sgtDate(), time: sgtTime() });
    tick();
    const t = setInterval(tick, 30000);
    return () => clearInterval(t);
  }, []);

  const runId = ctx?.course.courseRunId;
  const fill = (p: Profile, as: Role) => { setName(p.name); setEmail(p.email); setPhone(p.phone || ''); setRole(as); };
  // ?as=trainer: opened from Trainer Check In on E-Attendance.
  const asTrainer = router.query.as === 'trainer';
  // Waits for the class (runId), because a remembered trainer role belongs to one class only.
  useEffect(() => {
    if (!router.isReady || !runId) return;
    const p = loadProfiles();
    setProfiles(p);
    if (asTrainer) {
      // This phone's last Trainer Check In, until the ticket or the TMS sign-in fills it in.
      const t = router.query.new ? undefined : p.find(x => x.role === 'trainer' && x.email);
      if (t) { fill(t, 'trainer'); setRemembered(true); } else setRole('trainer');
      return;
    }
    if (!router.query.new && p.length) {
      fill(p[0], roleOn(p[0], runId));
      // A learner found by phone alone has no email stored: the phone finds them again.
      setRemembered(!!(p[0].name && (p[0].email || p[0].phone)));
    }
  }, [router.isReady, router.query.new, asTrainer, runId]);

  // A browser signed in to the TMS fills in from that account: the class's trainer on Trainer
  // Check In, a learner account on the learners' form.
  useEffect(() => {
    if (!ctx?.me || router.query.new) return;
    if (ctx.me.role !== (asTrainer ? 'trainer' : 'learner')) return;
    fill({ name: ctx.me.name, email: ctx.me.email, phone: ctx.me.phone || '' }, ctx.me.role);
    setRemembered(true);
  }, [ctx, router.query.new, asTrainer]);

  // Returning learner: the phone number finds them on this class. The email comes back masked.
  const lookup = useCallback(async (value: string) => {
    const d = value.replace(/\D+/g, '');
    if (d === lastLookup.current) return;
    lastLookup.current = d;
    if (d.length < 8) { setKnown(null); return; }
    try {
      const res = await fetch('/api/public/attendance-checkin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ t: token, action: 'lookup', phone: value }),
      });
      const j = await res.json();
      setKnown(j.found ? { name: j.name, email: j.email } : null);
      // Remembered by phone alone but not found on this class: open the form to type the details.
      if (!j.found && !email.trim()) setRemembered(false);
    } catch { setKnown(null); }
  }, [token, email]);

  useEffect(() => {
    if (!ctx || !phone || role !== 'learner') return;
    const t = setTimeout(() => lookup(phone), 600);
    return () => clearTimeout(t);
  }, [phone, ctx, role, lookup]);

  const onNameInput = (v: string) => {
    setName(v);
    const hit = profiles.find(p => p.name.toLowerCase() === v.trim().toLowerCase());
    if (hit) fill(hit, roleOn(hit, runId));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const signature = pad.current?.toDataUrl() || null;
    if (!signature) {
      setSigError(true);
      document.getElementById('ci-sig')?.focus();
      return;
    }
    setBusy(true);
    try {
      const usePhoneOnly = role === 'learner' && !!known && !email.trim();
      const res = await fetch('/api/public/attendance-checkin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          t: token, action: 'checkin', role,
          phone: role === 'learner' ? phone : '',
          name: usePhoneOnly ? '' : name, email: usePhoneOnly ? '' : email,
          signature,
          website: honeypot.current?.value || '',
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) {
        // This class's own trainer on the learners' form (e.g. a phone that remembered them from
        // before trainer check-ins were kept per class): switch to Trainer, keep the signature.
        if (j.code === 'IS_TRAINER' && role === 'learner') {
          setRole('trainer');
          setError('You are the trainer of this class. Tap Check In again to sign as the trainer.');
          return;
        }
        setError(j.error || 'Check-in failed. Please try again.');
        return;
      }
      // Found by phone alone: the email was never typed here, so it is not stored on the phone.
      if (j.traqom?.run && j.traqom?.k) saveTraqomTicket(j.traqom.run, j.traqom.k);
      saveProfile({
        name: j.name || name, email: j.byPhone ? '' : email.trim().toLowerCase(), phone: role === 'learner' ? phone : '', role,
        ...(role === 'trainer' && ctx ? { run: ctx.course.courseRunId } : {}),
      });
      setDone({
        name: j.name || name, message: j.message, registered: !!j.registered, trainer: !!j.trainer,
        email: j.email || '', session: j.session || ctx?.session.label || '', at: nowSgt(),
        whatsappGroupLink: typeof j.whatsappGroupLink === 'string' && j.whatsappGroupLink ? j.whatsappGroupLink : null,
      });
    } catch {
      setError('Check-in failed. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const again = () => {
    setDone(null); setName(''); setEmail(''); setPhone(''); setKnown(null); setError(null); setRole('learner'); setRemembered(false); lastLookup.current = '';
  };
  const notMe = () => {
    setRemembered(false); setName(''); setEmail(''); setPhone(''); setKnown(null); setError(null); setRole('learner'); lastLookup.current = '';
  };
  // Trainer: "Trainer Check In". Learner: "Register on TMS and Take Attendance" on the class's first
  // session, then "Take Attendance".
  const heading = (done ? done.trainer : role === 'trainer')
    ? 'Trainer Check In'
    : ctx?.firstSession ? 'Register on TMS and Take Attendance' : 'Take Attendance';

  let body: React.ReactNode;
  if (loadError) {
    body = <p className="rounded-lg bg-danger-bg text-danger p-4 text-sm" role="alert">{loadError}</p>;
  } else if (!ctx) {
    body = <p className="text-muted text-sm">Loading…</p>;
  } else if (done) {
    body = (
      <div className="space-y-4">
        <div className="rounded-lg bg-success-bg p-4">
          <p className="font-semibold text-success">{done.message}</p>
        </div>
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
          <dt className="text-muted">Name</dt><dd className="font-medium text-on-surface">{done.name}</dd>
          <dt className="text-muted">Session</dt><dd className="text-on-surface">{done.session}</dd>
          <dt className="text-muted">Time</dt><dd className="text-on-surface">{done.at}</dd>
        </dl>
        {done.whatsappGroupLink && (
          <div className="rounded-lg border-2 border-success bg-success-bg p-4 space-y-3 text-center">
            <p className="text-base font-semibold text-on-surface">Join the class WhatsApp group</p>
            <p className="text-sm text-on-surface-secondary">Your trainer shares class updates and materials in this group.</p>
            <a href={done.whatsappGroupLink} target="_blank" rel="noopener noreferrer"
              className="w-full btn btn-primary py-3 text-base font-semibold">
              Join WhatsApp Group
            </a>
            <img src={qrSrc(done.whatsappGroupLink, 240)} alt="QR code of the class WhatsApp group"
              width={200} height={200} className="mx-auto rounded-lg border border-default" />
            <p className="text-xs text-muted">Or scan the QR code with another phone</p>
            <a href={done.whatsappGroupLink} target="_blank" rel="noopener noreferrer"
              className="block text-sm text-primary underline break-all">{done.whatsappGroupLink}</a>
          </div>
        )}
        {done.registered && (
          <div className="rounded-lg bg-info-bg p-4 space-y-2">
            <p className="text-sm text-info">
              You are now registered for this class. To get the course material, sign in to the learning portal with
              {done.email ? <> <strong>{done.email}</strong></> : ' your email'} and the one-time code we email you.
            </p>
            <a href="/" className="inline-block text-sm font-medium text-primary underline">Open the learning portal</a>
          </div>
        )}
        <button type="button" onClick={again} className="text-sm text-primary hover:underline">Check in someone else on this phone</button>
      </div>
    );
  } else if (ctx.status !== 'open') {
    const msg = ctx.status === 'no_session'
      ? `No session open now (${ctx.hours}). Please scan again when your session starts, or speak to your trainer.`
      : ctx.status === 'not_yet' ? 'Check-in for this session is not open yet. Please speak to your trainer.'
        : 'Check-in for this class has closed. Please speak to your trainer.';
    body = (
      <div className="space-y-3">
        <p className="rounded-lg bg-danger-bg text-danger p-4 text-sm" role="alert">{msg}</p>
        {ctx.status === 'no_session' && (
          <button type="button" onClick={load} className="text-sm text-primary hover:underline">Try again</button>
        )}
      </div>
    );
  } else {
    const isTrainer = role === 'trainer';
    body = (
      <form onSubmit={submit} className="space-y-4" autoComplete="on">
        {remembered ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3">
              <ReadOnly label={isTrainer ? 'Name (Trainer)' : 'Name'} value={name} />
              <ReadOnly label="Email" value={email || known?.email || (phone ? `Found by your phone number (${phone})` : '')} />
            </div>
            <button type="button" onClick={notMe} className="text-sm text-primary hover:underline">Not you? Change details</button>
          </div>
        ) : (
        <>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-elevated border border-default" role="radiogroup" aria-label="I am checking in as">
          {(['learner', 'trainer'] as Role[]).map(r => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={role === r}
              onClick={() => { setRole(r); setError(null); }}
              className={`py-2 rounded-md text-sm font-semibold transition-colors ${role === r ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-secondary hover:bg-surface-hover'}`}
            >
              {r === 'learner' ? 'Learner' : 'Trainer'}
            </button>
          ))}
        </div>
        <div>
          <label htmlFor="ci-name" className={labelCls}>Name</label>
          <input id="ci-name" type="text" autoComplete="name" maxLength={200} list="ci-saved" className={inputCls}
            required={isTrainer || !known} placeholder={(!isTrainer && known?.name) || ''} value={name} onChange={e => onNameInput(e.target.value)} />
          <datalist id="ci-saved">{profiles.map(p => <option key={`${p.name}|${p.email}`} value={p.name} />)}</datalist>
        </div>
        <div>
          <label htmlFor="ci-email" className={labelCls}>Email</label>
          <input id="ci-email" type="email" autoComplete="email" maxLength={255} className={inputCls}
            required={isTrainer || !known} placeholder={(!isTrainer && known?.email) || ''} value={email} onChange={e => setEmail(e.target.value)} />
          {isTrainer && <p className="text-xs text-muted mt-1">Use the email of your trainer account for this class.</p>}
        </div>
        {!isTrainer && (
          <div>
            <label htmlFor="ci-phone" className={labelCls}>Contact <span className="font-normal text-muted">(optional)</span></label>
            <input id="ci-phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={40} className={inputCls}
              value={phone} onChange={e => setPhone(e.target.value)} onBlur={() => lookup(phone)} />
            <p className="text-xs text-muted mt-1" role="status">
              {known ? `Welcome back, ${known.name}. Sign below, then tap Check In.` : 'Checked in before? Your phone number is enough to fill in the rest.'}
            </p>
          </div>
        )}
        </>
        )}
        <ReadOnly label="Course Title" value={ctx.course.title} />
        <div className="grid grid-cols-[3fr_2fr] gap-3">
          <ReadOnly label="Course Code" value={ctx.course.code || ''} />
          <ReadOnly label="Course Run ID" value={ctx.course.courseRunId} />
        </div>
        <ReadOnly label="Session" value={ctx.session.label} />
        <div className="grid grid-cols-2 gap-3">
          <ReadOnly label="Date" value={clock.date} />
          <ReadOnly label="Time" value={clock.time} />
        </div>
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span id="ci-sig-label" className="text-sm font-semibold text-on-surface">Signature</span>
            <button type="button" onClick={() => pad.current?.clear()} className="text-sm text-primary hover:underline">Clear</button>
          </div>
          <SignaturePad padRef={pad} invalid={sigError} onInk={() => setSigError(false)} />
          <p id="ci-sig-hint" className={`text-xs mt-1 ${sigError ? 'text-danger' : 'text-muted'}`}>
            {sigError ? 'Please sign inside the box with your finger.' : 'Sign inside the box with your finger.'}
          </p>
        </div>
        <input ref={honeypot} name="website" type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: 'absolute', left: '-9999px' }} />
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" disabled={busy} className="w-full btn btn-primary py-3 text-base font-semibold disabled:opacity-50">
          {busy ? 'Checking in…' : 'Check In'}
        </button>
      </form>
    );
  }

  return (
    <>
      <Head>
        <title>{heading}</title>
        <meta name="robots" content="noindex" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <div className="min-h-screen bg-background py-6 px-4">
        <div className="max-w-md mx-auto bg-surface rounded-xl border border-default shadow p-6 space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-on-surface">{heading}</h1>
            {/* The form shows the course in its own fields; other screens name it here. */}
            {ctx && (ctx.status !== 'open' || done) && (
              <>
                <p className="text-base font-semibold text-on-surface mt-1">{ctx.course.title}</p>
                {ctx.course.code && <p className="text-sm text-muted">Course Code: {ctx.course.code}</p>}
              </>
            )}
          </div>
          {ctx?.course.courseRunId && (
            <div className="rounded-xl border-2 border-primary bg-info-bg px-4 py-3 text-center">
              <p className="text-xs font-semibold tracking-widest uppercase text-primary">Course Run ID</p>
              <p className="text-3xl font-bold text-on-surface tracking-wide">{ctx.course.courseRunId}</p>
            </div>
          )}
          {body}
        </div>
      </div>
    </>
  );
}
