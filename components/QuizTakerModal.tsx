import React, { useEffect, useState } from 'react';
import { Button } from './ui/Button';
import Spinner from './ui/Spinner';

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  /** Only in the course editor; learner responses never carry the answer key. */
  correctIndex?: number;
  explanation?: string;
}

interface QuizTakerModalProps {
  title: string;
  questions: QuizQuestion[];
  userId: string;
  courseId: string;
  quizId: string;
  /** course_run.id of the class the quiz is taken in; the score is recorded against it. */
  courseRunId?: string;
  // Optional previous score for this learner on this quiz (in this class), shown at
  // the top of the modal so they can see what they're aiming to beat.
  previousScore?: { score: number; total: number } | null;
  onClose: () => void;
  // Called after a successful submission so the parent can refresh its
  // local "latest attempt" state and re-render the score label on the card.
  onSubmitted?: (result: { score: number; total: number }) => void;
  // Sends the answers somewhere other than /api/courses/submit-quiz (the quiz page on
  // a phone that is not signed in submits with its quiz ticket). Must resolve to the
  // scored result or throw with a message for the learner.
  submitAnswers?: (answers: Record<string, number>) => Promise<{ score: number; total: number; breakdown: BreakdownItem[] }>;
}

type BreakdownItem = {
  questionId: string;
  correct: boolean;
  correctIndex: number;
  selectedIndex: number | null;
  correctOption?: string;
  explanation?: string;
};

/**
 * Learner-facing quiz dialog. Opens when the learner clicks "Take Quiz"
 * on a Quiz-type resource link in the Course Detail view, or from the quiz QR page.
 *
 * Flow:
 *   1. One question at a time; the learner picks one option per question and can
 *      go Back to change an answer. Nothing is marked in the browser: the quiz
 *      arrives without its answer key.
 *   2. Submit (on the last question) POSTs to /api/courses/submit-quiz, which marks
 *      the answers on the server and records the attempt against the class.
 *   3. The result screen shows the score at the top, then every question: green
 *      when right, the learner's wrong pick in red, the correct answer marked, and
 *      the trainer's explanation underneath.
 *   4. The score bubbles up to the parent so the course card can show "Last: 4/5"
 *      without a refetch.
 */
const QuizTakerModal: React.FC<QuizTakerModalProps> = ({
  title,
  questions,
  userId,
  courseId,
  quizId,
  courseRunId,
  previousScore,
  onClose,
  onSubmitted,
  submitAnswers,
}) => {
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<{
    score: number;
    total: number;
    breakdown: BreakdownItem[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);

  const currentQuestion = questions[currentIndex];
  const currentQid = currentQuestion?.id;
  const currentAnswer = currentQid !== undefined ? answers[currentQid] : undefined;
  const isLastQuestion = currentIndex === questions.length - 1;
  const answeredCount = questions.filter(q => typeof answers[q.id] === 'number').length;
  const allAnswered = answeredCount === questions.length;

  // Lock body scroll while modal is open + close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  const handleSelect = (questionId: string, optionIndex: number) => {
    if (isSubmitting || result) return;
    setAnswers(prev => ({ ...prev, [questionId]: optionIndex }));
  };

  const handleBack = () => {
    if (currentIndex > 0) setCurrentIndex(i => i - 1);
  };

  const handleNext = () => {
    if (!currentQuestion || typeof answers[currentQuestion.id] !== 'number') return;
    if (isLastQuestion) {
      if (allAnswered) handleSubmit();
      else setCurrentIndex(questions.findIndex(q => typeof answers[q.id] !== 'number'));
      return;
    }
    setCurrentIndex(i => Math.min(i + 1, questions.length - 1));
  };

  const handleSubmit = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      let data: { score: number; total: number; breakdown?: BreakdownItem[] };
      if (submitAnswers) {
        data = await submitAnswers(answers);
      } else {
        const res = await fetch('/api/courses/submit-quiz', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId, courseId, quizId, answers, ...(courseRunId ? { courseRunId } : {}) }),
        });
        const body = await res.json();
        if (!res.ok || !body.success) {
          throw new Error(body.error || 'Failed to submit quiz');
        }
        data = body;
      }
      setResult({
        score: data.score,
        total: data.total,
        breakdown: data.breakdown || [],
      });
      onSubmitted?.({ score: data.score, total: data.total });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit quiz');
    } finally {
      setIsSubmitting(false);
    }
  };

  const scoreTone = result
    ? result.score === result.total
      ? { bg: 'bg-success-bg', text: 'text-success', line: 'Perfect score!' }
      : result.score >= Math.ceil(result.total * 0.5)
        ? { bg: 'bg-warning-bg', text: 'text-warning', line: 'Good effort!' }
        : { bg: 'bg-danger-bg', text: 'text-danger', line: 'Keep learning and try again' }
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-4 bg-black/50 backdrop-blur-sm overflow-y-auto"
      draggable={false}
      onDragStart={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-surface rounded-lg shadow-xl max-w-2xl w-full my-8 flex flex-col max-h-[90vh]"
        draggable={false}
        onDragStart={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Quiz'}
      >
        {/* Header — quiz title + close */}
        <div className="px-6 py-4 border-b border-default flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex-shrink-0 w-8 h-8 rounded-md bg-info-bg flex items-center justify-center text-primary text-sm font-bold">
              ?
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-on-surface truncate">
                {title || 'Quiz'}
              </h2>
              {previousScore && !result && (
                <p className="text-[11px] text-muted">
                  Your last score: {previousScore.score}/{previousScore.total}
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-muted hover:text-on-surface text-2xl leading-none p-1 flex-shrink-0"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* Progress row — one segment per question + answered counter */}
        {!result && (
          <div className="px-6 py-3 border-b border-default flex items-center gap-3 flex-shrink-0">
            <div className="flex-1 flex gap-1">
              {questions.map((q, i) => {
                const isAnswered = typeof answers[q.id] === 'number';
                const isCurrent = i === currentIndex;
                return (
                  <button
                    type="button"
                    key={q.id}
                    onClick={() => setCurrentIndex(i)}
                    disabled={isSubmitting}
                    aria-label={`Question ${i + 1}${isAnswered ? ', answered' : ''}`}
                    className={`h-1.5 flex-1 rounded-full transition-colors ${
                      isCurrent ? 'bg-primary' : isAnswered ? 'bg-primary/50' : 'bg-primary/15'
                    }`}
                  />
                );
              })}
            </div>
            <span className="text-xs font-medium text-muted whitespace-nowrap">
              {currentIndex + 1} / {questions.length}
            </span>
            <span className="inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-full bg-info-bg text-info whitespace-nowrap">
              {answeredCount} answered
            </span>
          </div>
        )}

        {/* Body */}
        <div className="px-6 py-5 overflow-y-auto flex-1">
          {/* Result screen */}
          {result && scoreTone ? (
            <div>
              <div className="text-center mb-6">
                <div className={`inline-flex items-center justify-center w-20 h-20 rounded-full mb-3 ${scoreTone.bg}`}>
                  <span className={`text-2xl font-bold ${scoreTone.text}`}>
                    {result.score}/{result.total}
                  </span>
                </div>
                <p className="text-base font-semibold text-on-surface">{scoreTone.line}</p>
                <p className="text-xs text-muted mt-1">
                  Your score has been saved to your class record. The correct answers are below.
                </p>
              </div>

              {/* Per-question review */}
              <ol className="space-y-3">
                {questions.map((q, qi) => {
                  const b = result.breakdown.find(x => x.questionId === q.id);
                  const wasCorrect = !!b?.correct;
                  const selectedIdx = b ? b.selectedIndex : (answers[q.id] ?? null);
                  const correctIdx = b ? b.correctIndex : -1;
                  return (
                    <li
                      key={q.id}
                      className={`p-3 rounded-lg border ${
                        !b ? 'border-default' : wasCorrect ? 'border-success bg-success-bg/40' : 'border-danger bg-danger-bg/40'
                      }`}
                    >
                      <div className="flex items-start gap-2 mb-2">
                        <span className={`flex-shrink-0 inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                          !b ? 'bg-surface-elevated text-muted' : wasCorrect ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'
                        }`}
                          aria-label={!b ? 'Not marked' : wasCorrect ? 'Correct' : 'Incorrect'}
                        >
                          {!b ? '–' : wasCorrect ? '✓' : '✗'}
                        </span>
                        <p className="text-sm font-semibold text-on-surface">
                          {qi + 1}. {q.question}
                        </p>
                      </div>
                      <div className="ml-8 space-y-1 text-xs">
                        {q.options.map((opt, oi) => {
                          const isCorrect = oi === correctIdx;
                          const isSelected = oi === selectedIdx;
                          return (
                            <div
                              key={oi}
                              className={`px-2 py-1 rounded flex items-start justify-between gap-2 ${
                                isCorrect
                                  ? 'bg-success-bg text-success font-semibold'
                                  : isSelected
                                    ? 'bg-danger-bg text-danger'
                                    : 'text-on-surface-secondary'
                              }`}
                            >
                              <span>
                                {isCorrect ? '✓ ' : isSelected ? '✗ ' : ''}
                                {String.fromCharCode(65 + oi)}. {opt}
                              </span>
                              {(isCorrect || isSelected) && (
                                <span className="flex-shrink-0 text-[10px] font-semibold uppercase tracking-wide">
                                  {isCorrect && isSelected ? 'Your answer · correct' : isCorrect ? 'Correct answer' : 'Your answer'}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {b?.explanation && (
                        <p className="ml-8 mt-2 text-xs text-on-surface-secondary leading-relaxed whitespace-pre-wrap">
                          <span className="font-semibold text-on-surface">Why: </span>
                          {b.explanation}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : currentQuestion ? (
            // Single-question view (Google-Forms style)
            <div>
              <div className="flex items-start gap-3 mb-6">
                <span className="flex-shrink-0 text-base font-semibold text-muted">
                  {currentIndex + 1}.
                </span>
                <p className="text-base font-medium text-on-surface flex-1 leading-relaxed">
                  {currentQuestion.question}
                </p>
              </div>
              <div className="space-y-3" role="radiogroup" aria-label={`Question ${currentIndex + 1}`}>
                {currentQuestion.options.map((opt, oi) => {
                  const isSelected = currentAnswer === oi;
                  const letter = String.fromCharCode(65 + oi); // A, B, C, D
                  return (
                    <button
                      key={oi}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => handleSelect(currentQuestion.id, oi)}
                      disabled={isSubmitting}
                      className={`w-full text-left flex items-center gap-4 px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
                        isSelected
                          ? 'border-primary bg-info-bg ring-2 ring-primary/30'
                          : 'border-default bg-surface-elevated hover:border-strong'
                      }`}
                    >
                      <span className={`flex-shrink-0 text-sm font-bold w-6 ${isSelected ? 'text-primary' : 'text-muted'}`}>
                        {letter}.
                      </span>
                      <span className="text-sm text-on-surface flex-1">
                        {opt}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {error && (
            <div className="mt-4 p-3 rounded-md bg-danger-bg border border-danger text-sm text-danger">
              {error}
            </div>
          )}
        </div>

        {/* Footer — Back / Cancel / Next or Submit */}
        <div className="px-6 py-4 border-t border-default flex items-center justify-between gap-2 flex-shrink-0">
          {result ? (
            <div className="w-full flex justify-end">
              <Button variant="primary" onClick={onClose}>Close</Button>
            </div>
          ) : (
            <>
              <Button
                variant="ghost"
                onClick={handleBack}
                disabled={currentIndex === 0 || isSubmitting}
              >
                Back
              </Button>
              <div className="flex items-center gap-2">
                <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={handleNext}
                  disabled={isSubmitting || typeof currentAnswer !== 'number'}
                >
                  {isSubmitting ? (
                    <div className="flex items-center gap-2">
                      <Spinner size="sm" />
                      Submitting…
                    </div>
                  ) : isLastQuestion ? (
                    'Submit'
                  ) : (
                    'Next'
                  )}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default QuizTakerModal;
