import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { TRAQOM_SURVEY_URL, isSurveyRunId } from '../../lib/traqom/scanLink';

// PUBLIC page behind the class's TRAQOM Survey QR code (lib/traqom/scan.ts). It asks the learner
// nothing (user rule, 2026-12-10: no name or email on the scan): it recognises them from what the
// phone already holds, ticks TQ on the trainer's grading roster, then shows the Course Run ID with one
// button that copies it and opens SWDA's survey, so the learner pastes the ID instead of typing it
// (user request, 2026-12-21: phones got "invalid ID"; a browser copies only on a tap). With no run ID
// to copy, the survey opens by itself. Recognised, in order: the signed ticket (?k=) in the phone app's link, else the ticket the
// phone's attendance check-in saved for this class (lmsTraqomTickets: it names their TMS account,
// so whatever email they typed at check-in does not matter), the LMS session on the phone, an
// email/name saved by an earlier scan, and the email/phone/name the check-in remembers
// (lmsCheckinProfiles, written by pages/checkin/[token].tsx, the same source the Course Feedback
// form fills in from). A learner none of these finds still goes straight to the survey; the
// trainer can tick TQ by hand on the grading roster.

const EMAIL_KEY = 'traqom_scan_email';
const NAME_KEY = 'traqom_scan_name';
/** Never keep the learner waiting: with no run ID to show by then, the survey opens by itself. */
const MAX_WAIT_MS = 6000;

/** Copy on the learner's tap. Never throws: the survey opens whether or not the phone allows it. */
const copyText = async (text: string) => {
  try {
    await Promise.race([
      navigator.clipboard.writeText(text),
      new Promise((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 1000)),
    ]);
  } catch {
    try {
      const box = document.createElement('textarea');
      box.value = text;
      box.style.position = 'fixed';
      box.style.opacity = '0';
      document.body.appendChild(box);
      box.select();
      document.execCommand('copy');
      box.remove();
    } catch { /* the ID is on the screen to type */ }
  }
};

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

  const [courseRunId, setCourseRunId] = useState('');

  useEffect(() => {
    if (!router.isReady || started.current) return;
    started.current = true;
    let settled = false;
    const openSurvey = () => {
      if (settled) return;
      settled = true;
      window.location.replace(TRAQOM_SURVEY_URL);
    };
    if (!runId) { openSurvey(); return; }
    const timer = window.setTimeout(openSurvey, MAX_WAIT_MS);

    // Tick TQ in the background; keepalive lets it finish when the learner taps at once.
    const k = urlTicket || storedTicket(runId);
    const email = read(EMAIL_KEY);
    const name = read(NAME_KEY);
    const checkins = phoneCheckins();
    if (k || read('auth_token') || email || name || checkins.length) {
      fetch('/api/public/traqom-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          run: runId,
          k: k || undefined,
          email: email || undefined,
          name: name || checkins[0]?.name || undefined,
          checkins: checkins.length ? checkins : undefined,
        }),
      }).catch(() => { /* the trainer can tick TQ */ });
    }

    (async () => {
      try {
        const res = await fetch(`/api/public/traqom-scan?run=${encodeURIComponent(runId)}`);
        const j = await res.json().catch(() => ({}));
        const id = String(j?.course?.courseRunId || '').trim();
        if (!settled && isSurveyRunId(id)) {
          settled = true;
          window.clearTimeout(timer);
          setCourseRunId(id);
          return;
        }
      } catch { /* the survey opens anyway */ }
      window.clearTimeout(timer);
      openSurvey();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, runId]);

  const copyAndOpen = async () => {
    await copyText(courseRunId);
    // assign, not replace: Back returns here to copy the ID again.
    window.location.assign(TRAQOM_SURVEY_URL);
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6">
      <Head>
        <title>TRAQOM Survey</title>
        {/* The survey opens as if SWDA's own QR code was scanned: no cookie, nothing added to the URL, no Referer. */}
        <meta name="referrer" content="no-referrer" />
      </Head>
      {courseRunId ? (
        <div className="card w-full max-w-sm p-6 text-center space-y-5">
          <h1 className="page-title">TRAQOM Survey</h1>
          <div>
            <p className="text-sm text-on-surface-secondary">Course Run ID</p>
            <p className="text-4xl font-bold text-on-surface tracking-wide select-all">{courseRunId}</p>
          </div>
          <button type="button" onClick={copyAndOpen} className="btn btn-primary w-full py-3 text-base">
            Click to copy the Course Run ID
          </button>
          {/* The steps follow the order of the boxes on SWDA's form, with its own labels. */}
          <ol className="list-decimal pl-5 space-y-2 text-left text-sm text-on-surface">
            <li>
              Click the button above. It <strong>copies the Course Run ID</strong> for you and opens the TRAQOM survey.
            </li>
            <li>
              In the survey, key in the <strong>last 4 characters of your NRIC/FIN</strong> in CAPITALS (e.g. 123A).
            </li>
            <li>
              In the <strong>Course run ID</strong> box, <strong>paste</strong> the ID you copied: press and hold the box, then
              tap Paste (on a computer, right-click and choose Paste).
            </li>
          </ol>
          <p className="text-xs text-on-surface-secondary">
            If it does not paste, key in <span className="font-semibold">{courseRunId}</span> with no spaces.
          </p>
        </div>
      ) : (
        <p className="text-on-surface-secondary">Opening the TRAQOM survey…</p>
      )}
    </div>
  );
}
