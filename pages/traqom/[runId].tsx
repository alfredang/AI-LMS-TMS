import React, { useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { TRAQOM_SURVEY_URL } from '../../lib/traqom/scanLink';

// PUBLIC page behind the class's TRAQOM Survey QR code (lib/traqom/scan.ts). It asks the learner
// nothing (user rule, 2026-12-10: no name or email on the scan): it recognises them from what the
// phone already holds, ticks TQ on the trainer's grading roster, and always redirects to the SSG
// TRAQOM survey. In order: the signed ticket (?k=) in the phone app's link, else the ticket the
// phone's attendance check-in saved for this class (lmsTraqomTickets: it names their TMS account,
// so whatever email they typed at check-in does not matter), the LMS session on the phone, an
// email/name saved by an earlier scan, and the email/phone/name the check-in remembers
// (lmsCheckinProfiles, written by pages/checkin/[token].tsx, the same source the Course Feedback
// form fills in from). A learner none of these finds still goes straight to the survey; the
// trainer can tick TQ by hand on the grading roster.

const FALLBACK_SURVEY_URL = TRAQOM_SURVEY_URL;
const EMAIL_KEY = 'traqom_scan_email';
const NAME_KEY = 'traqom_scan_name';
/** Never keep the learner waiting for the tick: the survey opens after this at the latest. */
const MAX_WAIT_MS = 6000;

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

/** The ticket this phone's attendance check-in saved for the class (pages/checkin/[token].tsx). */
const storedTicket = (run: string): string => {
  try {
    const map = JSON.parse(window.localStorage.getItem('lmsTraqomTickets') || '{}');
    return map && typeof map[run] === 'string' ? map[run] : '';
  } catch { return ''; }
};

const read = (key: string) => { try { return window.localStorage.getItem(key) || ''; } catch { return ''; } };

export default function TraqomScanPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === 'string' ? router.query.runId : '';
  const urlTicket = typeof router.query.k === 'string' ? router.query.k : '';
  const started = useRef(false);

  useEffect(() => {
    if (!router.isReady || started.current) return;
    started.current = true;
    let surveyUrl = FALLBACK_SURVEY_URL;
    let gone = false;
    const go = () => {
      if (gone) return;
      gone = true;
      window.location.replace(surveyUrl);
    };
    const timer = window.setTimeout(go, MAX_WAIT_MS);

    (async () => {
      try {
        if (!runId) return;
        const k = urlTicket || storedTicket(runId);
        const email = read(EMAIL_KEY);
        const name = read(NAME_KEY);
        const checkins = phoneCheckins();
        const hasSession = !!read('auth_token');
        if (!k && !hasSession && !email && !name && !checkins.length) return; // nothing to recognise them by
        const res = await fetch('/api/public/traqom-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            run: runId,
            k: k || undefined,
            email: email || undefined,
            name: name || checkins[0]?.name || undefined,
            checkins: checkins.length ? checkins : undefined,
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (typeof j.surveyUrl === 'string' && j.surveyUrl) surveyUrl = j.surveyUrl;
      } catch { /* the survey opens anyway */ } finally {
        window.clearTimeout(timer);
        go();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, runId]);

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6">
      <Head>
        <title>TRAQOM Survey</title>
        {/* The survey opens as if SWDA's own QR code was scanned: no cookie, nothing added to the URL, no Referer. */}
        <meta name="referrer" content="no-referrer" />
      </Head>
      <p className="text-on-surface-secondary">Opening the TRAQOM survey…</p>
    </div>
  );
}
