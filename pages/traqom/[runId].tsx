import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { TRAQOM_SURVEY_URL } from '../../lib/traqom/scanLink';

// PUBLIC page behind the class's TRAQOM Survey QR code (lib/traqom/scan.ts). It ticks TQ on the
// trainer's grading roster for the learner who scanned it, then redirects to the SSG TRAQOM survey.
// A learner who opens it from the phone app is recognised by the signed ticket (?k=) in the app's
// link, one signed in to the LMS on this phone by their session, and one who checked in for digital
// attendance on this phone by the email/phone that check-in remembers (lmsCheckinProfiles, written
// by pages/checkin/[token].tsx, the same source the Course Feedback form fills in from). Only when
// none of these finds them do they enter the email they registered with (remembered for next time).

const FALLBACK_SURVEY_URL = TRAQOM_SURVEY_URL;
const EMAIL_KEY = 'traqom_scan_email';

interface CourseInfo { title: string; courseRunId: string }
interface Checkin { email: string; phone: string }

const CHECKIN_STORE = 'lmsCheckinProfiles';
/** The learner check-ins this phone remembers, newest first (trainer check-ins left out). */
const phoneCheckins = (): Checkin[] => {
  try {
    const list = JSON.parse(window.localStorage.getItem(CHECKIN_STORE) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((x: any) => x && x.role !== 'trainer' && (x.email || x.phone))
      .slice(0, 5)
      .map((x: any) => ({ email: String(x.email || ''), phone: String(x.phone || '') }));
  } catch { return []; }
};

export default function TraqomScanPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  const ticket = typeof router.query.k === 'string' ? router.query.k : '';
  const [course, setCourse] = useState<CourseInfo | null>(null);
  const [surveyUrl, setSurveyUrl] = useState(FALLBACK_SURVEY_URL);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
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

  const record = async (emailToTry: string) => {
    const res = await fetch('/api/public/traqom-scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run: runId,
        k: ticket || undefined,
        email: emailToTry || undefined,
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
        let saved = '';
        try { saved = window.localStorage.getItem(EMAIL_KEY) || ''; } catch { /* private mode */ }
        checkins.current = phoneCheckins();
        setEmail(saved || checkins.current.find(c => c.email)?.email || '');
        const hasSession = (() => { try { return !!window.localStorage.getItem('auth_token'); } catch { return false; } })();
        if (ticket || hasSession || saved || checkins.current.length) {
          const j = await record(saved);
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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) { setError('Please enter a valid email address.'); return; }
    setBusy(true);
    try {
      const j = await record(value);
      if (j.recorded) {
        try { window.localStorage.setItem(EMAIL_KEY, value); } catch { /* private mode */ }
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
            Enter the email you registered for this class with, so your trainer knows you have done the survey.
          </p>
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
              required
            />
          </div>
          {error && <p className="text-danger text-sm">{error}</p>}
          {notFound && (
            <p className="text-warning text-sm">
              We could not find this email in the class. Check the email you registered with, or continue to the survey anyway.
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
