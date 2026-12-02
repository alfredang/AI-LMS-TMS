import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, IconName } from './ui/Icon';

/**
 * The link a quiz QR code carries: opens the quiz in the browser, or in the mobile app when installed.
 * `?run=<course_run.id>` records the score against the class the QR code was shown in.
 */
export function quizLink(courseId: string, quizId: string, courseRunId?: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const run = courseRunId ? `?run=${encodeURIComponent(courseRunId)}` : '';
  return `${origin}/quiz/${encodeURIComponent(courseId)}/${encodeURIComponent(quizId)}${run}`;
}

interface Tally { attempts: number; learners: number; average: number | null }

/**
 * Full-screen quiz QR code for the classroom screen (same pattern as the
 * feedback QR zoom). Learners scan it and enter their name and email (or are
 * already signed in), so each score is saved to their own account; the counter
 * underneath refreshes while the overlay is open so the trainer can see who
 * has finished.
 */
const QuizQrOverlay: React.FC<{
  courseId: string;
  quizId: string;
  /** course_run.id of the class: scores are recorded against it and the counter counts it only. */
  courseRunId?: string;
  title: string;
  questionCount: number;
  onClose: () => void;
}> = ({ courseId, quizId, courseRunId, title, questionCount, onClose }) => {
  const link = quizLink(courseId, quizId, courseRunId);
  const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=1000x1000&data=${encodeURIComponent(link)}`;
  const [tally, setTally] = useState<Tally | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  useEffect(() => {
    let stop = false;
    const load = () => {
      const run = courseRunId ? `&courseRunId=${encodeURIComponent(courseRunId)}` : '';
      fetch(`/api/courses/quiz?courseId=${encodeURIComponent(courseId)}&quizId=${encodeURIComponent(quizId)}&tally=1${run}`)
        .then(r => (r.ok ? r.json() : null))
        .then(j => { if (!stop && j?.success && j.tally) setTally(j.tally); })
        .catch(() => { /* the counter is optional */ });
    };
    load();
    const timer = setInterval(load, 10000);
    return () => { stop = true; clearInterval(timer); };
  }, [courseId, quizId, courseRunId]);

  if (typeof document === 'undefined') return null;
  const qrSize = 'min(64vh, 86vw)';
  return createPortal(
    <div
      className="fixed inset-0 z-[1000] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out" // design-tokens-allow
      role="dialog"
      aria-modal="true"
      aria-label="Quiz QR code full screen"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-4 right-4 p-2 rounded-full text-white bg-white/10 hover:bg-white/25 transition-colors" // design-tokens-allow
        aria-label="Close full screen quiz QR code"
      >
        <Icon name={IconName.Close} className="w-7 h-7" />
      </button>
      <div className="flex flex-col items-center min-w-0">
        <h2 className="text-xl md:text-4xl font-bold mb-1 text-green-300 text-center">{title || 'Quiz'}</h2>
        <p className="mb-4 text-sm md:text-xl text-white">{/* design-tokens-allow */}
          Scan, enter your name and email · {questionCount} question{questionCount === 1 ? '' : 's'}
        </p>
        <div className="bg-white p-3 md:p-5 rounded-2xl">{/* design-tokens-allow */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrSrc}
            alt={`QR code for ${title || 'the quiz'}`}
            className="object-contain"
            style={{ width: qrSize, height: qrSize, imageRendering: 'pixelated' }}
          />
        </div>
        {tally && (
          <p className="mt-4 text-base md:text-2xl text-white font-medium">{/* design-tokens-allow */}
            {tally.learners} learner{tally.learners === 1 ? '' : 's'} completed
            {tally.average !== null ? ` · average ${tally.average}%` : ''}
          </p>
        )}
        <p className="mt-1 text-xs md:text-sm text-muted break-all text-center" style={{ maxWidth: qrSize }}>{link}</p>
      </div>
    </div>,
    document.body
  );
};

export default QuizQrOverlay;

/**
 * The learner's OWN quiz QR code, from their class page. The link carries a quiz ticket
 * issued to the signed-in learner (/api/courses/quiz-ticket), so they scan it with their
 * phone, take the quiz without signing in, and the score is saved to their account. The
 * overlay watches for the new attempt and passes the score back to the class page.
 */
export const MyQuizQrOverlay: React.FC<{
  courseId: string;
  quizId: string;
  /** course_run.id of the class: the score is recorded against it. */
  courseRunId?: string;
  title: string;
  questionCount: number;
  onClose: () => void;
  onScore?: (result: { score: number; total: number }) => void;
}> = ({ courseId, quizId, courseRunId, title, questionCount, onClose, onScore }) => {
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ score: number; total: number } | null>(null);
  const onScoreRef = useRef(onScore);
  onScoreRef.current = onScore;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  useEffect(() => {
    let stop = false;
    fetch('/api/courses/quiz-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseId, quizId, ...(courseRunId ? { courseRunId } : {}) }),
    })
      .then(async r => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (stop) return;
        if (!ok || !body?.success || !body.t) { setError('Your QR code could not be made. Use Take Quiz instead.'); return; }
        setLink(`${quizLink(courseId, quizId, courseRunId)}${courseRunId ? '&' : '?'}t=${encodeURIComponent(body.t)}`);
      })
      .catch(() => { if (!stop) setError('Your QR code could not be made. Check your connection.'); });
    return () => { stop = true; };
  }, [courseId, quizId, courseRunId]);

  // Watch for the attempt made on the phone.
  useEffect(() => {
    if (!link) return;
    let stop = false;
    let baseline: string | null | undefined;
    const run = courseRunId ? `&courseRunId=${encodeURIComponent(courseRunId)}` : '';
    const check = () => {
      fetch(`/api/courses/quiz?courseId=${encodeURIComponent(courseId)}&quizId=${encodeURIComponent(quizId)}${run}`)
        .then(r => (r.ok ? r.json() : null))
        .then(j => {
          if (stop || !j?.success) return;
          const at: string | null = j.previous?.completedAt ?? null;
          if (baseline === undefined) { baseline = at; return; }
          if (at && at !== baseline) {
            baseline = at;
            const result = { score: j.previous.score, total: j.previous.total };
            setSaved(result);
            onScoreRef.current?.(result);
          }
        })
        .catch(() => { /* keep watching */ });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { stop = true; clearInterval(timer); };
  }, [link, courseId, quizId, courseRunId]);

  if (typeof document === 'undefined') return null;
  const qrSize = 'min(56vh, 80vw)';
  return createPortal(
    <div
      className="fixed inset-0 z-[1000] bg-black/90 flex items-center justify-center p-4" // design-tokens-allow
      role="dialog"
      aria-modal="true"
      aria-label="Your quiz QR code"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-4 right-4 p-2 rounded-full text-white bg-white/10 hover:bg-white/25 transition-colors" // design-tokens-allow
        aria-label="Close your quiz QR code"
      >
        <Icon name={IconName.Close} className="w-7 h-7" />
      </button>
      <div className="flex flex-col items-center min-w-0" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-xl md:text-3xl font-bold mb-1 text-green-300 text-center">{title || 'Quiz'}</h2>
        <p className="mb-4 text-sm md:text-lg text-white text-center">{/* design-tokens-allow */}
          Your own QR code · scan it with your phone · {questionCount} question{questionCount === 1 ? '' : 's'}
        </p>
        <div className="bg-white p-3 md:p-5 rounded-2xl flex items-center justify-center" style={{ minWidth: qrSize, minHeight: qrSize }}>{/* design-tokens-allow */}
          {link ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=1000x1000&data=${encodeURIComponent(link)}`}
              alt={`Your QR code for ${title || 'the quiz'}`}
              className="object-contain"
              style={{ width: qrSize, height: qrSize, imageRendering: 'pixelated' }}
            />
          ) : (
            <p className="text-sm text-muted p-6 text-center">{error || 'Making your QR code…'}</p>
          )}
        </div>
        {saved ? (
          <p className="mt-4 text-base md:text-2xl text-green-300 font-semibold text-center">
            Score saved: {saved.score} / {saved.total}
          </p>
        ) : (
          <p className="mt-4 text-xs md:text-sm text-white/80 text-center max-w-md">{/* design-tokens-allow */}
            This code is yours only: the score is saved to your account and shows on this page. Don&apos;t share it.
          </p>
        )}
      </div>
    </div>,
    document.body
  );
};
