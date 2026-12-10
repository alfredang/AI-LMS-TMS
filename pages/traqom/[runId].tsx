import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { TRAQOM_SURVEY_URL } from '../../lib/traqom/scanLink';

// PUBLIC page behind the class's TRAQOM Survey QR code (lib/traqom/scan.ts). It ticks TQ on the
// trainer's grading roster for the learner who scanned it, then redirects to the SSG TRAQOM survey.
// A learner who opens it from the phone app is recognised by the signed ticket (?k=) in the app's
// link, one who checked in for digital attendance on this phone by the same signed ticket, which the
// check-in saved for this class (lmsTraqomTickets: it names their TMS account, so a different email
// typed at check-in does not matter), one signed in to the LMS on this phone by their session, and
// else by the email/phone/name that check-in remembers (lmsCheckinProfiles, written by
// pages/checkin/[token].tsx, the same source the Course Feedback form fills in from). Only when
// none of these finds them does the form show, with their Name and Email already filled in, the
// email of the TMS account signed in on the phone first (both remembered for the next class).

const FALLBACK_SURVEY_URL = TRAQOM_SURVEY_URL;
const EMAIL_KEY = 'traqom_scan_email';
const NAME_KEY = 'traqom_scan_name';

interface CourseInfo { title: string; courseRunId: string }
interface Checkin { name: string; email: string; phone: string }

const CHECKIN_STORE = 'lmsCheckinProfiles';
/** The learner check-ins this phone remembers, newest first (trainer check-ins left out). */
const phoneCheckins = (): Checkin[] => {
  try {
    const list = JSON.parse(window.localStorage.getItem(CHECKIN_STORE) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((x: any) => x && x.role !== 'trainer' && (x.email || x.phone || x.name))
      .slice(0, 5)
      .map((x: any) => ({ name: String(x.name || '').trim(), email: String(x.email || ''), phone: String(x.phone || '') }));
  } catch { return []; }
};

/** The account signed in to the LMS on this phone (stored by lib/services/authService.ts), if any. */
const signedInUser = (): { name: string; email: string } | null => {
  try {
    const u = JSON.parse(window.localStorage.getItem('user_data') || 'null');
    if (!u || typeof u !== 'object') return null;
    return { name: String(u.name || u.fullName || u.full_name || '').trim(), email: String(u.email || '').trim() };
  } catch { return null; }
};

/** The ticket this phone's attendance check-in saved for the class (pages/checkin/[token].tsx). */
const storedTicket = (run: string): string => {
  try {
    const map = JSON.parse(window.localStorage.getItem('lmsTraqomTickets') || '{}');
    return map && typeof map[run] === 'string' ? map[run] : '';
  } catch { return ''; }
};

const read = (key: string) => { try { return window.localStorage.getItem(key) || ''; } catch { return ''; } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function TraqomScanPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  const urlTicket = typeof router.query.k === 'string' ? router.query.k : '';
  const ticketRef = useRef('');
  const [course, setCourse] = useState<CourseInfo | null>(null);
  const [surveyUrl, setSurveyUrl] = useState(FALLBACK_SURVEY_URL);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const started = useRef(false);
  const checkins = useRef<Checkin[]>([]);

  const goToSurvey = (url = surveyUrl) => {
    setRedirecting(true);
    window.location.replace(url);
  };

  const record = async (emailToTry: string, nameToTry = '') => {
    const res = await fetch('/api/public/traqom-scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run: runId,
        k: ticketRef.current || undefined,
        email: emailToTry || undefined,
        name: nameToTry || undefined,
        checkins: checkins.current.length ? checkins.current : undefined,
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (j.surveyUrl) setSurveyUrl(j.surveyUrl);
    return j as { success?: boolean; recorded?: boolean; error?: string; surveyUrl?: string };
  };

  // First try without asking: the app ticket, the LMS session on this phone, the email saved from a
  // past scan, or the phone's attendance check-in.
  useEffect(() => {
    if (!runId || started.current) return;
    started.current = true;
    (async () => {
      try {
        const info = await fetch(`/api/public/traqom-scan?run=${encodeURIComponent(runId)}`).then(r => r.json());
        if (info.surveyUrl) setSurveyUrl(info.surveyUrl);
        if (!info.success) { goToSurvey(info.surveyUrl || FALLBACK_SURVEY_URL); return; }
        setCourse(info.course);
        ticketRef.current = urlTicket || storedTicket(runId);
        const saved = read(EMAIL_KEY);
        const savedName = read(NAME_KEY);
        checkins.current = phoneCheckins();
        const me = checkins.current[0];
        const account = signedInUser();
        // Fill the form in, in case it is needed: the TMS account signed in on this phone first (the
        // email they sign in with), else this phone's last TRAQOM scan, else its attendance check-in.
        setEmail(account?.email || saved || checkins.current.find(c => c.email)?.email || '');
        setName(account?.name || savedName || me?.name || '');
        const hasSession = !!read('auth_token');
        if (ticketRef.current || hasSession || saved || savedName || checkins.current.length) {
          const j = await record(saved, savedName || me?.name || '');
          if (j.recorded) { goToSurvey(j.surveyUrl || info.surveyUrl); return; }
        }
      } catch { /* fall through to the form */ }
      setChecking(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotFound(false);
    const value = email.trim();
    const who = name.trim();
    if (value && !EMAIL_RE.test(value)) { setError('Please enter a valid email address.'); return; }
    if (!value && !who) { setError('Please enter your name or email.'); return; }
    setBusy(true);
    try {
      const j = await record(value, who);
      if (j.recorded) {
        try {
          if (value) window.localStorage.setItem(EMAIL_KEY, value);
          if (who) window.localStorage.setItem(NAME_KEY, who);
        } catch { /* private mode */ }
        goToSurvey(j.surveyUrl);
        return;
      }
      if (j.error) setError(j.error);
      else setNotFound(true);
    } catch {
      setError('Could not reach the server. You can still continue to the survey.');
    } finally {
      setBusy(false);
    }
  };

  if (checking || redirecting) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <Head><title>TRAQOM Survey</title></Head>
        <p className="text-on-surface-secondary">Opening the TRAQOM survey…</p>
      </div>
    );
  }

  return (
    <>
      <Head><title>TRAQOM Survey</title></Head>
      <div className="min-h-screen bg-background py-8 px-4">
        <form onSubmit={submit} className="card max-w-md mx-auto p-6 space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-on-surface">TRAQOM Survey</h1>
            {course && (
              <p className="text-sm text-muted mt-1">
                {course.title}{course.courseRunId ? ` · Course Run ID ${course.courseRunId}` : ''}
              </p>
            )}
          </div>
          <p className="text-on-surface-secondary text-sm">
            Check your name and email, so your trainer knows you have done the survey.
          </p>
          <div>
            <label htmlFor="traqom-name" className="block text-sm font-medium text-on-surface-secondary mb-1">Name</label>
            <input
              id="traqom-name"
              type="text"
              autoComplete="name"
              className="input w-full text-base"
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="traqom-email" className="block text-sm font-medium text-on-surface-secondary mb-1">Email</label>
            <input
              id="traqom-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              className="input w-full text-base"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          </div>
          {error && <p className="text-danger text-sm">{error}</p>}
          {notFound && (
            <p className="text-warning text-sm">
              We could not find you in this class. Check the name and email you registered with, or continue to the survey anyway.
            </p>
          )}
          <button type="submit" disabled={busy} className="btn btn-primary w-full disabled:opacity-50">
            {busy ? 'Please wait…' : 'Continue to the survey'}
          </button>
          <button type="button" onClick={() => goToSurvey()} className="btn btn-ghost w-full">
            Skip and open the survey
          </button>
        </form>
      </div>
    </>
  );
}
