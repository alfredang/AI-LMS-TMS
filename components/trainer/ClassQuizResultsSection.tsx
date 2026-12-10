import React, { useCallback, useState } from 'react';
import { Card } from '../ui/Card';
import { Icon, IconName } from '../ui/Icon';
import { Maximize2 } from 'lucide-react';
import QuizLeaderboardOverlay from './QuizLeaderboardOverlay';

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
  quizzes: Array<{ id: string; title: string; topic: string; questionCount: number; removed?: boolean }>;
  learners: Array<{ userId: string; name: string; results: Record<string, QuizCell> }>;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const tone = (score: number, total: number) =>
  total > 0 && score === total ? 'text-success' : total > 0 && score * 2 >= total ? 'text-warning' : 'text-danger';

/** Short column headers: "T1" from "Topic 1 quiz: …" (else the topic's title), "Q<n>" when no topic number is found or two quizzes share one. */
export function quizShortLabels(quizzes: Array<{ title: string; topic: string }>): string[] {
  const labels = quizzes.map((q, i) => {
    const m = /\btopic\s*(\d+)/i.exec(q.title) || /\b(?:topic|learning unit|lu)\s*(\d+)/i.exec(q.topic);
    return m ? `T${m[1]}` : `Q${i + 1}`;
  });
  return new Set(labels).size === labels.length ? labels : quizzes.map((_, i) => `Q${i + 1}`);
}

/**
 * Leaderboard order: highest total of best scores first, then more quizzes taken, then
 * fewer attempts, then name. Learners who have taken no quiz come last, unranked.
 */
export function rankLearners<L extends { name: string; results: Record<string, QuizCell> }>(learners: L[], quizIds: string[]) {
  const rows = learners.map(l => {
    const cells = quizIds.map(id => l.results[id]).filter(Boolean) as QuizCell[];
    return {
      learner: l,
      score: cells.reduce((n, c) => n + c.bestScore, 0),
      taken: cells.length,
      attempts: cells.reduce((n, c) => n + c.attempts, 0),
    };
  });
  rows.sort((a, b) => b.score - a.score || b.taken - a.taken || a.attempts - b.attempts || a.learner.name.localeCompare(b.learner.name));
  let rank = 0;
  return rows.map((r, i) => {
    if (r.taken === 0) return { ...r, rank: null as number | null };
    const prev = rows[i - 1];
    if (!prev || prev.score !== r.score || prev.taken !== r.taken) rank = i + 1;
    return { ...r, rank: rank as number | null };
  });
}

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
  const [showBoard, setShowBoard] = useState(false);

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
  const labels = data ? quizShortLabels(data.quizzes) : [];
  const ranked = data ? rankLearners(data.learners, data.quizzes.map(q => q.id)) : [];
  const maxTotal = data ? data.quizzes.reduce((n, q) => n + q.questionCount, 0) : 0;

  return (
    <Card className="p-6">
      <div className="flex items-center gap-2">
        <button type="button" onClick={toggle} className="flex-1 min-w-0 flex items-center justify-between text-left" aria-expanded={open}>
          <h3 className="text-xl font-bold text-on-surface">Quiz Results</h3>
        </button>
        {open && data && data.quizzes.length > 0 && data.learners.length > 0 && (
          <button type="button" onClick={() => setShowBoard(true)} className="btn btn-outline btn-sm inline-flex items-center gap-1.5" title="Show the leaderboard full screen">
            <Maximize2 className="w-4 h-4" aria-hidden />
            Leaderboard
          </button>
        )}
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
              <p className="text-xs text-on-surface-secondary">
                {taken} of {data.learners.length} learner{data.learners.length === 1 ? ' has' : 's have'} taken a quiz. Ranked by the total of best scores, shown as a percentage of all quiz points; hover a score for the last score and attempts.
              </p>
              {data.quizzes.some(q => q.removed) && (
                <p className="text-xs text-on-surface-secondary">* No longer in the Lesson; this class's scores on it are kept.</p>
              )}
              <div className="overflow-x-auto rounded-xl border border-default">
                <table className="text-sm">
                  <thead className="bg-surface-elevated">
                    <tr>
                      <th className="px-2 py-1.5 text-center font-semibold text-on-surface w-8">#</th>
                      <th className="px-2 py-1.5 text-left font-semibold text-on-surface whitespace-nowrap">Learner</th>
                      {data.quizzes.map((q, i) => (
                        <th key={q.id} className="px-2 py-1.5 text-center font-semibold text-on-surface whitespace-nowrap" title={`${q.title} · ${q.questionCount} questions${q.removed ? ' · no longer in the Lesson' : ''}`}>
                          {labels[i]}{q.removed ? '*' : ''}
                        </th>
                      ))}
                      <th className="px-2 py-1.5 text-center font-semibold text-on-surface whitespace-nowrap">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map(({ learner: l, rank, score }) => (
                      <tr key={l.userId} className="border-t border-default">
                        <td className="px-2 py-1 text-center text-muted">{rank ?? '–'}</td>
                        <td className="px-2 py-1 text-on-surface whitespace-nowrap">{l.name}</td>
                        {data.quizzes.map(q => {
                          const c = l.results[q.id];
                          return (
                            <td
                              key={q.id}
                              className="px-2 py-1 text-center whitespace-nowrap"
                              title={c ? `${q.title}: last ${c.lastScore}/${c.lastTotal} · ${c.attempts} attempt${c.attempts === 1 ? '' : 's'} · ${fmtTime(c.lastAt)}` : `${q.title}: not attempted`}
                            >
                              {c ? (
                                <span className={`font-semibold ${tone(c.bestScore, c.bestTotal)}`}>{c.bestScore}/{c.bestTotal}</span>
                              ) : (
                                <span className="text-muted">–</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-2 py-1 text-center whitespace-nowrap font-semibold text-on-surface">
                          {rank ? (
                            <span title={`${score}/${maxTotal} points`}>{maxTotal > 0 ? Math.round((score / maxTotal) * 100) : 0}%</span>
                          ) : <span className="font-normal text-muted">–</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}
        </div>
      )}
      {showBoard && data && (
        <QuizLeaderboardOverlay
          classTitle={data.title}
          quizzes={data.quizzes.map((q, i) => ({ id: q.id, label: labels[i], title: q.title, questionCount: q.questionCount }))}
          rows={ranked.map(r => ({
            userId: r.learner.userId,
            name: r.learner.name,
            rank: r.rank,
            score: r.score,
            taken: r.taken,
            attempts: r.attempts,
            best: Object.fromEntries(Object.entries(r.learner.results).map(([id, c]) => [id, { score: c.bestScore, total: c.bestTotal, attempts: c.attempts }])),
          }))}
          maxTotal={maxTotal}
          learnerCount={data.learners.length}
          refreshing={loading}
          onRefresh={load}
          onClose={() => setShowBoard(false)}
        />
      )}
    </Card>
  );
};

export default ClassQuizResultsSection;
