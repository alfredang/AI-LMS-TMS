import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { useLms } from '@contexts/LmsContext';
import LoginScreen from '@components/LoginScreen';
import QuizTakerModal, { QuizQuestion } from '@components/QuizTakerModal';
import { Spinner } from '@components/ui';

// The page behind a quiz QR code. Every score is saved to the learner's own account:
//   - ?t=<ticket>: the learner's PERSONAL QR code from their class page. No sign-in.
//   - the trainer's shared QR on the classroom screen: a phone that is not signed in
//     asks for the learner's name and email, matched to a learner in this course's
//     classes (the ticket is kept in sessionStorage for this quiz).
//   - a signed-in learner takes it on their account, as before.
// See lib/quiz/quizAccess.ts. On a phone with the mobile app installed the same link
// opens in the app instead (app links).
//
// The route params are `cid`/`qid`, not `courseId`: LmsContext reads `courseId` from
// the URL to select a course in the main app. `?run=` is the class (course_run.id) the
// QR code was shown in; the score is recorded against it.

interface QuizInfo {
  id: string;
  courseId: string;
  title: string;
  courseTitle: string;
  courseCode: string | null;
  questions: QuizQuestion[];
}
interface QuizHeader { title: string; courseTitle: string; questionCount: number }
type Score = { score: number; total: number };

const storageKey = (cid: string, qid: string) => `quizTicket:${cid}:${qid}`;
const readStored = (cid: string, qid: string) => {
  try { return sessionStorage.getItem(storageKey(cid, qid)); } catch { return null; }
};
const writeStored = (cid: string, qid: string, t: string | null) => {
  try {
    if (t) sessionStorage.setItem(storageKey(cid, qid), t);
    else sessionStorage.removeItem(storageKey(cid, qid));
  } catch { /* private mode: the ticket lives for this page only */ }
};

const loadErrorText = (error?: string) => (error === 'Quiz not found' || /no longer available/.test(error || '')
  ? 'This quiz is no longer available. Ask your trainer for the latest QR code.'
  : 'The quiz could not be loaded. Please try again.');

export default function QuizPage() {
  const router = useRouter();
  const { isAuthenticated, isLoading, currentUser, trainingProviderProfile } = useLms();
  const courseId = typeof router.query.cid === 'string' ? router.query.cid : '';
  const quizId = typeof router.query.qid === 'string' ? router.query.qid : '';
  const urlTicket = typeof router.query.t === 'string' ? router.query.t : '';
  const runParam = typeof router.query.run === 'string' ? router.query.run : '';
  const courseRunId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runParam) ? runParam : '';
  const runQuery = courseRunId ? `?run=${encodeURIComponent(courseRunId)}` : '';

  // Who the attempt is saved to: a quiz ticket (personal QR, or name + email) or the signed-in account.
  const [ticket, setTicket] = useState<string | null>(null);
  const [ticketChecked, setTicketChecked] = useState(false);
  const [useForm, setUseForm] = useState(false);   // signed in, but chose "Not you?"
  const [showLogin, setShowLogin] = useState(false);

  const [quiz, setQuiz] = useState<QuizInfo | null>(null);
  const [learnerName, setLearnerName] = useState('');
  const [last, setLast] = useState<Score | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const [justFinished, setJustFinished] = useState(false);

  // Name + email form
  const [header, setHeader] = useState<QuizHeader | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [identifying, setIdentifying] = useState(false);

  // Pick up the ticket: the personal QR's ?t= wins, then one saved for this quiz in this tab.
  useEffect(() => {
    if (!router.isReady || !courseId || !quizId) return;
    setTicket(urlTicket || readStored(courseId, quizId));
    setTicketChecked(true);
  }, [router.isReady, courseId, quizId, urlTicket]);

  const showQuiz = useCallback((body: any) => {
    setQuiz(body.quiz);
    setLearnerName(body.learner?.name || '');
    setLast(body.previous ? { score: body.previous.score, total: body.previous.total } : null);
    // First visit goes straight into the quiz; a learner who has already done it
    // sees their score and chooses whether to retake.
    if (!body.previous && body.quiz.questions.length > 0) setTaking(true);
  }, []);

  // Ticket: load the quiz for the learner the ticket belongs to.
  useEffect(() => {
    if (!ticketChecked || !ticket || quiz) return;
    let stop = false;
    fetch(`/api/public/quiz?t=${encodeURIComponent(ticket)}`)
      .then(async r => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (stop) return;
        if (body?.expired) {
          writeStored(courseId, quizId, null);
          setTicket(null);
          if (urlTicket) setLoadError(body.error);
          return;
        }
        if (!ok || !body?.success) { setLoadError(loadErrorText(body?.error)); return; }
        showQuiz(body);
      })
      .catch(() => { if (!stop) setLoadError('The quiz could not be loaded. Please check your connection and try again.'); });
    return () => { stop = true; };
  }, [ticketChecked, ticket, quiz, courseId, quizId, urlTicket, showQuiz]);

  // Signed in, no ticket: the learner's own account.
  const viaAccount = ticketChecked && !ticket && isAuthenticated && !useForm;
  useEffect(() => {
    if (!viaAccount || !courseId || !quizId || quiz) return;
    let stop = false;
    setLoadError(null);
    const run = courseRunId ? `&courseRunId=${encodeURIComponent(courseRunId)}` : '';
    fetch(`/api/courses/quiz?courseId=${encodeURIComponent(courseId)}&quizId=${encodeURIComponent(quizId)}${run}`)
      .then(async r => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (stop) return;
        if (!ok || !body?.success) { setLoadError(loadErrorText(body?.error)); return; }
        showQuiz({ ...body, learner: { name: currentUser?.fullName || '' } });
      })
      .catch(() => { if (!stop) setLoadError('The quiz could not be loaded. Please check your connection and try again.'); });
    return () => { stop = true; };
  }, [viaAccount, courseId, quizId, courseRunId, quiz, currentUser?.fullName, showQuiz]);

  // Name + email form: show which quiz this is.
  const viaForm = ticketChecked && !ticket && !isLoading && (!isAuthenticated || useForm) && !showLogin;
  useEffect(() => {
    if (!viaForm || header || !courseId || !quizId) return;
    fetch(`/api/public/quiz?courseId=${encodeURIComponent(courseId)}&quizId=${encodeURIComponent(quizId)}`)
      .then(async r => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (!ok || !body?.success) { setLoadError(loadErrorText(body?.error)); return; }
        setHeader(body.quiz);
      })
      .catch(() => setLoadError('The quiz could not be loaded. Please check your connection and try again.'));
  }, [viaForm, header, courseId, quizId]);

  const identify = async (e: React.FormEvent) => {
    e.preventDefault();
    setIdentifying(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const r = await fetch('/api/public/quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'identify', courseId, quizId, name, email, ...(courseRunId ? { courseRunId } : {}) }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok || !body?.success) {
        setFormError(body?.error || 'We could not check your details. Please try again.');
        setFieldErrors(body?.fieldErrors || {});
        return;
      }
      writeStored(courseId, quizId, body.t);
      setTicket(body.t);
      showQuiz(body);
    } catch {
      setFormError('We could not check your details. Please check your connection and try again.');
    } finally {
      setIdentifying(false);
    }
  };

  const submitWithTicket = useCallback(async (answers: Record<string, number>) => {
    const r = await fetch('/api/public/quiz', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit', t: ticket, answers }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok || !body?.success) throw new Error(body?.error || 'Failed to submit quiz');
    return body;
  }, [ticket]);

  const notMe = () => {
    writeStored(courseId, quizId, null);
    setTicket(null);
    setQuiz(null);
    setLast(null);
    setTaking(false);
    setJustFinished(false);
    setLoadError(null);
    setUseForm(true);
    setShowLogin(false);
    if (urlTicket) router.replace(`/quiz/${encodeURIComponent(courseId)}/${encodeURIComponent(quizId)}${runQuery}`, undefined, { shallow: true });
  };

  const closeTaker = useCallback(() => setTaking(false), []);
  const appTitle = trainingProviderProfile?.companyShortname || 'LMS TMS';
  const pageTitle = quiz ? `${quiz.title} - ${appTitle}` : `Quiz - ${appTitle}`;

  if (!router.isReady || !ticketChecked || (!ticket && isLoading)) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (showLogin && !isAuthenticated) {
    return (
      <>
        <Head><title>{`Sign in to take the quiz - ${appTitle}`}</title></Head>
        <div className="bg-info-bg text-info text-center text-sm font-semibold px-4 py-2">
          Sign in to take the quiz. You will come straight back to it.{' '}
          <button type="button" className="underline" onClick={() => setShowLogin(false)}>Use name and email instead</button>
        </div>
        <LoginScreen />
      </>
    );
  }

  const showingForm = !quiz && !loadError && viaForm;

  return (
    <>
      <Head><title>{pageTitle}</title></Head>
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="card w-full max-w-md p-6 text-center">
          {loadError ? (
            <>
              <h1 className="text-xl font-bold text-on-surface mb-2">Quiz unavailable</h1>
              <p className="text-on-surface-secondary mb-5">{loadError}</p>
              <button type="button" className="btn btn-outline" onClick={() => router.reload()}>Try again</button>
            </>
          ) : showingForm ? (
            <form onSubmit={identify} className="text-left" noValidate>
              <p className="text-sm text-muted mb-1 text-center">{header?.courseTitle || ' '}</p>
              <h1 className="text-2xl font-bold text-on-surface mb-1 text-center">{header?.title || 'Quiz'}</h1>
              <p className="text-on-surface-secondary mb-5 text-center">
                {header ? `${header.questionCount} question${header.questionCount === 1 ? '' : 's'} · ` : ''}
                Enter the name and email you registered for the class with, so your score is saved to your account.
              </p>
              <label htmlFor="quiz-name" className="block text-sm font-semibold text-on-surface mb-1">Full name</label>
              <input
                id="quiz-name"
                className="input w-full mb-1"
                autoComplete="name"
                value={name}
                onChange={e => setName(e.target.value)}
                aria-invalid={!!fieldErrors.name}
                required
              />
              {fieldErrors.name && <p className="text-xs text-danger mb-2">{fieldErrors.name}</p>}
              <label htmlFor="quiz-email" className="block text-sm font-semibold text-on-surface mb-1 mt-3">Email</label>
              <input
                id="quiz-email"
                type="email"
                inputMode="email"
                className="input w-full mb-1"
                autoComplete="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                aria-invalid={!!fieldErrors.email}
                required
              />
              {fieldErrors.email && <p className="text-xs text-danger mb-2">{fieldErrors.email}</p>}
              {formError && <p className="text-sm text-danger mt-3" role="alert">{formError}</p>}
              <button type="submit" className="btn btn-primary w-full mt-5" disabled={identifying || !name.trim() || !email.trim()}>
                {identifying ? 'Checking…' : 'Start Quiz'}
              </button>
              {!isAuthenticated && (
                <button type="button" className="btn btn-ghost w-full mt-2" onClick={() => setShowLogin(true)}>
                  Sign in to my account instead
                </button>
              )}
            </form>
          ) : !quiz ? (
            <div className="py-8 flex justify-center"><Spinner size="lg" /></div>
          ) : (
            <>
              <p className="text-sm text-muted mb-1">{quiz.courseTitle}</p>
              <h1 className="text-2xl font-bold text-on-surface mb-1">{quiz.title}</h1>
              <p className="text-on-surface-secondary mb-1">
                {quiz.questions.length} question{quiz.questions.length === 1 ? '' : 's'}
              </p>
              {learnerName && (
                <p className="text-sm text-on-surface-secondary mb-5">
                  Score saved to <span className="font-semibold text-on-surface">{learnerName}</span>
                  {' · '}
                  <button type="button" className="underline text-primary" onClick={notMe}>Not you?</button>
                </p>
              )}
              {quiz.questions.length === 0 ? (
                <p className="text-on-surface-secondary">This quiz has no questions yet.</p>
              ) : (
                <>
                  {last && (
                    <div className="rounded-lg bg-success-bg text-success font-semibold px-4 py-3 mb-5">
                      {justFinished ? 'Quiz submitted. ' : 'Your last score: '}
                      {last.score} / {last.total}
                      {justFinished && <span className="block text-sm font-normal mt-1">It is shown on your class page.</span>}
                    </div>
                  )}
                  <div className="flex flex-col gap-3">
                    <button type="button" className="btn btn-primary w-full" onClick={() => setTaking(true)}>
                      {last ? 'Retake Quiz' : 'Start Quiz'}
                    </button>
                    {isAuthenticated && !ticket && (
                      <button type="button" className="btn btn-outline w-full" onClick={() => router.push('/')}>
                        Go to my courses
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
      {taking && quiz && (ticket || currentUser?.id) && (
        <QuizTakerModal
          title={quiz.title}
          questions={quiz.questions}
          userId={ticket ? '' : currentUser!.id}
          courseId={quiz.courseId}
          quizId={quiz.id}
          courseRunId={courseRunId || undefined}
          previousScore={last}
          onClose={closeTaker}
          onSubmitted={(result) => { setLast(result); setJustFinished(true); }}
          submitAnswers={ticket ? submitWithTicket : undefined}
        />
      )}
    </>
  );
}
