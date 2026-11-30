import React, { useCallback, useState } from 'react';
import { Card } from '../ui/Card';
import { Icon, IconName } from '../ui/Icon';

interface QuizCell {
  bestScore: number;
  bestTotal: number;
  lastScore: number;
  lastTotal: number;
  attempts: number;
  lastAt: string;
}

interface QuizResultsData {
  classId: string;
  title: string;
  quizzes: Array<{ id: string; title: string; topic: string; questionCount: number }>;
  learners: Array<{ userId: string; name: string; results: Record<string, QuizCell> }>;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const tone = (score: number, total: number) =>
  total > 0 && score === total ? 'text-success' : total > 0 && score * 2 >= total ? 'text-warning' : 'text-danger';

/**
 * Class page → Quiz Results (beside the Post Course Feedback Summary). Collapsed by default;
 * when opened it loads the class's quiz scores: learners down, quizzes across, the best score
 * in each cell ("–" when not attempted) with the last score and attempts on hover.
 */
export const ClassQuizResultsSection: React.FC<{ courseRunUuid: string }> = ({ courseRunUuid }) => {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<QuizResultsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!courseRunUuid) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/trainer/class-quiz-results?courseRunUuid=${encodeURIComponent(courseRunUuid)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Could not load the quiz results');
      setData(json.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the quiz results');
    } finally {
      setLoading(false);
    }
  }, [courseRunUuid]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !data && !loading) load();
  };

  const taken = data ? data.learners.filter(l => Object.keys(l.results).length > 0).length : 0;

  return (
    <Card className="p-6">
      <div className="flex items-center gap-2">
        <button type="button" onClick={toggle} className="flex-1 min-w-0 flex items-center justify-between text-left" aria-expanded={open}>
          <h3 className="text-xl font-bold text-on-surface">Quiz Results</h3>
        </button>
        {open && data && (
          <button type="button" onClick={load} disabled={loading} className="text-sm text-primary hover:underline disabled:opacity-50">
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
        <button type="button" onClick={toggle} aria-label={open ? 'Collapse' : 'Expand'} className="p-1">
          <Icon
            name={IconName.ChevronDown}
            className={`w-5 h-5 text-muted transition-transform duration-200 ${open ? 'rotate-0' : '-rotate-90'}`}
          />
        </button>
      </div>

      {open && (
        <div className="mt-4 space-y-3">
          {loading && !data && <p className="text-sm text-muted">Loading quiz results…</p>}
          {error && (
            <div className="flex items-center gap-3">
              <p className="text-sm text-danger">{error}</p>
              <button type="button" onClick={load} className="text-sm text-primary hover:underline">Try again</button>
            </div>
          )}
          {data && (data.quizzes.length === 0 ? (
            <p className="text-sm text-muted italic">This course has no quizzes. Add one to a sub topic in the course editor.</p>
          ) : data.learners.length === 0 ? (
            <p className="text-sm text-muted italic">No learners in this class yet.</p>
          ) : (
            <>
              <p className="text-sm text-on-surface-secondary">
                {taken} of {data.learners.length} learner{data.learners.length === 1 ? '' : 's'} have taken a quiz in this class. Best score shown; hover for the last score and attempts.
              </p>
              <div className="overflow-x-auto rounded-xl border border-default">
                <table className="w-full text-sm">
                  <thead className="bg-surface-elevated">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold text-on-surface whitespace-nowrap">Learner</th>
                      {data.quizzes.map(q => (
                        <th key={q.id} className="px-3 py-2 text-center font-semibold text-on-surface" title={q.topic ? `${q.topic} · ${q.questionCount} questions` : `${q.questionCount} questions`}>
                          <span className="block max-w-[10rem] mx-auto truncate">{q.title}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.learners.map(l => (
                      <tr key={l.userId} className="border-t border-default">
                        <td className="px-3 py-2 text-on-surface whitespace-nowrap">{l.name}</td>
                        {data.quizzes.map(q => {
                          const c = l.results[q.id];
                          return (
                            <td
                              key={q.id}
                              className="px-3 py-2 text-center whitespace-nowrap"
                              title={c ? `Last ${c.lastScore}/${c.lastTotal} · ${c.attempts} attempt${c.attempts === 1 ? '' : 's'} · ${fmtTime(c.lastAt)}` : 'Not attempted'}
                            >
                              {c ? (
                                <span className={`font-semibold ${tone(c.bestScore, c.bestTotal)}`}>
                                  {c.bestScore}/{c.bestTotal}
                                  {c.attempts > 1 && <span className="ml-1 text-xs font-normal text-muted">×{c.attempts}</span>}
                                </span>
                              ) : (
                                <span className="text-muted">–</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}
        </div>
      )}
    </Card>
  );
};

export default ClassQuizResultsSection;
