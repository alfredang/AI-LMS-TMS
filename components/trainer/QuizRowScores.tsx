import React, { useCallback, useEffect, useState } from 'react';
import { Icon, IconName } from '../ui/Icon';

/**
 * A class's quiz scores, shown on the quiz itself in the Lesson (class page, trainer and
 * staff): a Scores button on the quiz row ("Scores · 2 of 8 taken" = learners who have taken
 * it out of the learners in the class; never "2/8", which reads as a score next to the
 * question count) that opens the list of learners with their best score.
 * Same data as the Quiz Results section (`/api/trainer/class-quiz-results`); every topic's
 * rows share one request per class.
 */

interface QuizCell { bestScore: number; bestTotal: number; lastScore: number; lastTotal: number; attempts: number; lastAt: string }
export interface ClassQuizResults {
  learners: Array<{ userId: string; name: string; results: Record<string, QuizCell> }>;
}

const FRESH_MS = 20_000;
const cache = new Map<string, { at: number; promise: Promise<ClassQuizResults | null> }>();

function fetchResults(runUuid: string, force = false): Promise<ClassQuizResults | null> {
  const hit = cache.get(runUuid);
  if (!force && hit && Date.now() - hit.at < FRESH_MS) return hit.promise;
  const promise = fetch(`/api/trainer/class-quiz-results?courseRunUuid=${encodeURIComponent(runUuid)}`)
    .then(r => (r.ok ? r.json() : null))
    .then(j => (j?.success ? (j.data as ClassQuizResults) : null))
    .catch(() => null);
  cache.set(runUuid, { at: Date.now(), promise });
  return promise;
}

/** The class's quiz results for staff; null while loading, for a learner, or without a class. */
export function useClassQuizResults(runUuid: string | undefined, enabled: boolean) {
  const [data, setData] = useState<ClassQuizResults | null>(null);
  const refresh = useCallback((force = true) => {
    if (!runUuid || !enabled) return;
    fetchResults(runUuid, force).then(d => { if (d) setData(d); });
  }, [runUuid, enabled]);
  useEffect(() => { setData(null); refresh(false); }, [refresh]);
  return { data, refresh };
}

const tone = (score: number, total: number) =>
  total > 0 && score === total ? 'text-success' : total > 0 && score * 2 >= total ? 'text-warning' : 'text-danger';

export const QuizScoresButton: React.FC<{ data: ClassQuizResults | null; quizId: string; open: boolean; onToggle: () => void }> = ({ data, quizId, open, onToggle }) => {
  if (!data) return null;
  const taken = data.learners.filter(l => l.results[quizId]).length;
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      aria-expanded={open}
      className="btn btn-outline flex-shrink-0 !px-2.5 !py-1 !text-xs gap-1.5"
      title={`${taken} of ${data.learners.length} learners in this class have taken this quiz. Click for their scores.`}
    >
      <Icon name={IconName.ClipboardCheck} className="w-4 h-4" />
      Scores · {taken} of {data.learners.length} taken
    </button>
  );
};

export const QuizScoresPanel: React.FC<{ data: ClassQuizResults; quizId: string; onRefresh: () => void }> = ({ data, quizId, onRefresh }) => (
  <div className="mt-1 rounded-md border border-default bg-surface p-3">
    <div className="flex items-center justify-between mb-2">
      <p className="text-xs font-semibold text-on-surface-secondary">Scores in this class (best score)</p>
      <button type="button" onClick={(e) => { e.stopPropagation(); onRefresh(); }} className="text-xs text-primary hover:underline">Refresh</button>
    </div>
    {data.learners.length === 0 ? (
      <p className="text-sm text-muted italic">No learners in this class yet.</p>
    ) : (
      <ul className="divide-y divide-default">
        {[...data.learners].sort((a, b) => (b.results[quizId]?.bestScore ?? -1) - (a.results[quizId]?.bestScore ?? -1) || a.name.localeCompare(b.name)).map(l => {
          const c = l.results[quizId];
          return (
            <li key={l.userId} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="text-on-surface min-w-0 truncate">{l.name}</span>
              {c ? (
                <span className="flex-shrink-0 whitespace-nowrap">
                  <span className={`font-semibold ${tone(c.bestScore, c.bestTotal)}`}>{c.bestScore}/{c.bestTotal}</span>
                  {c.attempts > 1 && (
                    <span className="ml-2 text-xs text-muted">{c.attempts} attempts, last {c.lastScore}/{c.lastTotal}</span>
                  )}
                </span>
              ) : (
                <span className="flex-shrink-0 text-xs text-muted">Not taken yet</span>
              )}
            </li>
          );
        })}
      </ul>
    )}
  </div>
);
