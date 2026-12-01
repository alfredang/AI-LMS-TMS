import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, RefreshCw, Trophy, X } from 'lucide-react';

/**
 * Full-screen quiz leaderboard for the classroom screen (Quiz Results → Leaderboard).
 * A podium for the top three, with a trophy for the winner, and a bar per learner,
 * split into one coloured segment per quiz (best score), longest first. The aggregate
 * score is a percentage: the sum of the best scores over the points of all quizzes.
 *
 * The stage is a fixed dark "projector" design in both themes, like the quiz QR overlay,
 * so its colours are set here rather than from the theme tokens.
 */

export interface LeaderboardQuiz { id: string; label: string; title: string; questionCount: number }
export interface LeaderboardRow {
  userId: string;
  name: string;
  rank: number | null;
  score: number;
  taken: number;
  attempts: number;
  /** best score per quiz id */
  best: Record<string, { score: number; total: number; attempts: number }>;
}

const STAGE_BG = 'radial-gradient(1200px 600px at 15% -10%, rgba(99,102,241,0.35), transparent 60%), radial-gradient(900px 500px at 110% 110%, rgba(236,72,153,0.22), transparent 60%), linear-gradient(160deg, #0b1023 0%, #151a3a 55%, #1d1442 100%)';
const QUIZ_COLOURS = ['#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#22d3ee', '#fb923c', '#a3e635', '#f87171', '#2dd4bf'];
const MEDAL = {
  1: { ring: '#fbbf24', from: '#fde68a', to: '#d97706', text: '#451a03', name: 'Gold' },
  2: { ring: '#cbd5e1', from: '#f1f5f9', to: '#94a3b8', text: '#1e293b', name: 'Silver' },
  3: { ring: '#f59e0b', from: '#fdba74', to: '#b45309', text: '#431407', name: 'Bronze' },
} as const;
const PODIUM_HEIGHT = { 1: 100, 2: 74, 3: 56 } as const;

const pct = (score: number, max: number) => (max > 0 ? Math.round((score / max) * 100) : 0);
const initials = (name: string) =>
  name.replace(/\b(s\/o|d\/o|bin|binte|bte)\b/gi, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?';
const medalOf = (rank: number | null) => (rank === 1 || rank === 2 || rank === 3 ? MEDAL[rank] : null);

const QuizLeaderboardOverlay: React.FC<{
  classTitle: string;
  quizzes: LeaderboardQuiz[];
  rows: LeaderboardRow[];
  maxTotal: number;
  learnerCount: number;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}> = ({ classTitle, quizzes, rows, maxTotal, learnerCount, refreshing, onRefresh, onClose }) => {
  const [grown, setGrown] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.fullscreenElement) onClose(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setGrown(true)));
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
      document.body.style.overflow = prevOverflow;
      cancelAnimationFrame(frame);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [onClose]);

  // Live while open: scores arrive as learners finish.
  useEffect(() => {
    const timer = setInterval(onRefresh, 15000);
    return () => clearInterval(timer);
  }, [onRefresh]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  if (typeof document === 'undefined') return null;

  const ranked = rows.filter(r => r.rank !== null);
  const notYet = rows.filter(r => r.rank === null);
  const podium = ranked.slice(0, 3);
  // Podium order on screen: 2nd, 1st, 3rd.
  const podiumSlots = [podium[1], podium[0], podium[2]];
  const colourOf = (i: number) => QUIZ_COLOURS[i % QUIZ_COLOURS.length];

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex flex-col text-white overflow-hidden"
      style={{ background: STAGE_BG }}
      role="dialog"
      aria-modal="true"
      aria-label="Quiz leaderboard full screen"
    >
      {/* Header */}
      <header className="flex items-center gap-4 px-6 md:px-10 pt-6 pb-4">
        <div
          className="flex items-center justify-center w-14 h-14 rounded-2xl shrink-0"
          style={{ background: 'linear-gradient(135deg, #fde68a, #f59e0b)', boxShadow: '0 10px 30px -8px rgba(245,158,11,0.7)' }}
        >
          <Trophy className="w-8 h-8" style={{ color: '#78350f' }} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight">Quiz Leaderboard</h2>
          <p className="text-sm md:text-base truncate" style={{ color: 'rgba(255,255,255,0.7)' }}>
            {classTitle} · {ranked.length} of {learnerCount} learner{learnerCount === 1 ? '' : 's'} on the board · {quizzes.length} quiz{quizzes.length === 1 ? '' : 'zes'} · score = all best scores as a % of {maxTotal} points
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <StageButton onClick={onRefresh} label={refreshing ? 'Refreshing' : 'Refresh'}>
            <RefreshCw className={`w-5 h-5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
          </StageButton>
          <StageButton onClick={toggleFullscreen} label={isFullscreen ? 'Exit full screen' : 'Full screen'}>
            {isFullscreen ? <Minimize2 className="w-5 h-5" aria-hidden /> : <Maximize2 className="w-5 h-5" aria-hidden />}
          </StageButton>
          <StageButton onClick={onClose} label="Close leaderboard">
            <X className="w-6 h-6" aria-hidden />
          </StageButton>
        </div>
      </header>

      {ranked.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center px-6">
          <Trophy className="w-20 h-20" style={{ color: 'rgba(253,230,138,0.6)' }} aria-hidden />
          <p className="text-2xl font-semibold">No scores yet</p>
          <p style={{ color: 'rgba(255,255,255,0.7)' }}>The board fills in as learners finish a quiz. It refreshes by itself.</p>
        </div>
      ) : (
        <main className="flex-1 min-h-0 grid grid-cols-1 content-start xl:content-stretch xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-6 px-6 md:px-10 pb-8 overflow-y-auto xl:overflow-hidden">
          {/* Podium */}
          <section aria-label="Top three" className="flex flex-col justify-end xl:min-h-0">
            <div className="grid grid-cols-3 items-end gap-3 md:gap-5 xl:h-full xl:max-h-[640px]">
              {podiumSlots.map((r, slot) => {
                const place = (slot === 1 ? 1 : slot === 0 ? 2 : 3) as 1 | 2 | 3;
                if (!r) return <div key={`empty-${place}`} />;
                const medal = medalOf(r.rank) ?? MEDAL[place];
                const isWinner = r.rank === 1;
                return (
                  <div key={r.userId} className="flex flex-col items-center justify-end xl:h-full min-w-0">
                    {isWinner && (
                      <div className="relative mb-2 lb-float">
                        <div className="absolute inset-0 rounded-full blur-2xl" style={{ background: 'rgba(251,191,36,0.55)' }} />
                        <Trophy className="relative w-16 h-16 md:w-20 md:h-20" style={{ color: '#fbbf24', filter: 'drop-shadow(0 6px 18px rgba(251,191,36,0.6))' }} aria-label="Winner" />
                      </div>
                    )}
                    <div className="relative">
                      <div
                        className={`flex items-center justify-center rounded-full font-bold ${isWinner ? 'w-24 h-24 text-3xl' : 'w-20 h-20 text-2xl'}`}
                        style={{
                          background: `linear-gradient(135deg, ${medal.from}, ${medal.to})`,
                          color: medal.text,
                          boxShadow: `0 0 0 4px ${medal.ring}, 0 12px 30px -10px ${medal.ring}`,
                        }}
                      >
                        {initials(r.name)}
                      </div>
                    </div>
                    <p className={`mt-3 text-center font-semibold leading-tight line-clamp-2 ${isWinner ? 'text-xl md:text-2xl' : 'text-lg md:text-xl'}`} title={r.name}>
                      {r.name}
                    </p>
                    <p className="mt-1 text-center tabular-nums leading-none">
                      <span className={`font-extrabold text-white ${isWinner ? 'text-4xl md:text-5xl' : 'text-3xl md:text-4xl'}`}>{pct(r.score, maxTotal)}%</span>
                    </p>
                    <p className="mt-1 text-center text-sm tabular-nums" style={{ color: 'rgba(255,255,255,0.7)' }}>
                      {r.score}/{maxTotal} points
                    </p>
                    <div
                      className="mt-3 w-full rounded-t-2xl flex items-start justify-center transition-[height] duration-1000 ease-out motion-reduce:transition-none"
                      style={{
                        height: grown ? `${PODIUM_HEIGHT[place] * 2.2}px` : '0px',
                        transitionDelay: `${place === 1 ? 300 : place === 2 ? 150 : 0}ms`,
                        background: `linear-gradient(180deg, ${medal.from}, ${medal.to})`,
                        boxShadow: `inset 0 2px 0 rgba(255,255,255,0.5), 0 20px 40px -20px ${medal.ring}`,
                      }}
                    >
                      <span className="pt-3 text-4xl md:text-5xl font-black" style={{ color: medal.text, opacity: 0.85 }}>{r.rank}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Bar chart */}
          <section aria-label="All scores" className="flex flex-col xl:min-h-0 rounded-3xl p-5 md:p-6" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)' }}>
            <div className="flex flex-wrap gap-x-4 gap-y-2 mb-4">
              {quizzes.map((q, i) => (
                <span key={q.id} className="inline-flex items-center gap-2 text-sm" title={`${q.title} · ${q.questionCount} questions`}>
                  <span className="w-3 h-3 rounded-sm" style={{ background: colourOf(i) }} />
                  <span className="font-semibold">{q.label}</span>
                  <span className="max-w-[14rem] truncate" style={{ color: 'rgba(255,255,255,0.65)' }}>{q.title.replace(/^topic\s*\d+\s*quiz\s*:\s*/i, '')}</span>
                </span>
              ))}
            </div>
            <ol className="xl:flex-1 xl:min-h-0 xl:overflow-y-auto pr-1 space-y-2.5">
              {ranked.map((r, i) => {
                const medal = medalOf(r.rank);
                return (
                  <li key={r.userId} className="grid grid-cols-[2.5rem_minmax(0,12rem)_minmax(0,1fr)_5.5rem] items-center gap-3">
                    <span
                      className="flex items-center justify-center w-9 h-9 rounded-full text-sm font-bold tabular-nums"
                      style={medal
                        ? { background: `linear-gradient(135deg, ${medal.from}, ${medal.to})`, color: medal.text }
                        : { background: 'rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.85)' }}
                    >
                      {r.rank}
                    </span>
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate font-medium" title={r.name}>{r.name}</span>
                      {r.rank === 1 && <Trophy className="w-4 h-4 shrink-0" style={{ color: '#fbbf24' }} aria-label="Winner" />}
                    </span>
                    <div className="h-8 rounded-full overflow-hidden flex" style={{ background: 'rgba(255,255,255,0.08)' }}>
                      {quizzes.map((q, qi) => {
                        const c = r.best[q.id];
                        if (!c || c.score <= 0 || maxTotal <= 0) return null;
                        return (
                          <div
                            key={q.id}
                            className="h-full transition-[width] duration-1000 ease-out motion-reduce:transition-none first:rounded-l-full last:rounded-r-full"
                            style={{
                              width: grown ? `${(c.score / maxTotal) * 100}%` : '0%',
                              transitionDelay: `${200 + i * 70}ms`,
                              background: `linear-gradient(180deg, ${colourOf(qi)}, ${colourOf(qi)}cc)`,
                              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35)',
                            }}
                            title={`${q.label} ${q.title}: best ${c.score}/${c.total} · ${c.attempts} attempt${c.attempts === 1 ? '' : 's'}`}
                          />
                        );
                      })}
                    </div>
                    <span className="text-right tabular-nums">
                      <span className="block text-xl font-extrabold leading-tight">{pct(r.score, maxTotal)}%</span>
                      <span className="block text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>{r.score}/{maxTotal}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
            {notYet.length > 0 && (
              <p className="mt-4 pt-3 text-sm" style={{ borderTop: '1px solid rgba(255,255,255,0.12)', color: 'rgba(255,255,255,0.65)' }}>
                <span className="font-semibold" style={{ color: 'rgba(255,255,255,0.85)' }}>Not on the board yet:</span>{' '}
                {notYet.map(r => r.name).join(', ')}
              </p>
            )}
          </section>
        </main>
      )}

      <style>{`
        @keyframes lb-float { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-6px) } }
        .lb-float { animation: lb-float 3s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .lb-float { animation: none; } }
      `}</style>
    </div>,
    document.body
  );
};

const StageButton: React.FC<{ onClick: () => void; label: string; children: React.ReactNode }> = ({ onClick, label, children }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    title={label}
    className="flex items-center justify-center w-11 h-11 rounded-full text-white transition-colors hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
    style={{ background: 'rgba(255,255,255,0.12)' }}
  >
    {children}
  </button>
);

export default QuizLeaderboardOverlay;
