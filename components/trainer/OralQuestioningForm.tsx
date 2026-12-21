import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, IconName } from '../ui/Icon';
import {
  OralAnswer,
  OralQuestion,
  OralQuestionResult,
  kaType,
  oralOverallResult,
} from '@lib/assessment/oralQuestioningRule';

/**
 * Oral Questioning form (user request, 2026-12-21): the assessor grades one learner
 * question by question (K or A, the question, C / NYC and a comment), adds an overall
 * comment and submits; the grading roster then ticks OQ. The course's question set is
 * edited on the same form ("Edit questions") and kept for every class of the course.
 * API: /api/trainer/oral-questioning. Rule: lib/assessment/oralQuestioningRule.ts.
 */

export interface OralLearnerRef {
  name: string;
  /** Every enrolment row of the learner in this class (merged learners have several). */
  enrolmentIds: string[];
}

interface Props {
  courseRunId: string;
  learner: OralLearnerRef;
  onClose: () => void;
  /** Called after a successful submit. */
  onSubmitted?: (result: string) => void;
}

type DraftQuestion = OralQuestion & { key: string };
let draftSeq = 0;
const draftKey = () => `d${++draftSeq}`;

/**
 * A text box as tall as its text, so a long comment is read without scrolling. An
 * invisible copy of the text in the same grid cell sets the height: it follows typing,
 * loaded answers and screen width, with no measuring and no scroll jump.
 */
const GrowingTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }> = ({ className = '', ...props }) => (
  <div className="grid w-full min-w-0">
    <div aria-hidden="true" className={`${className} col-start-1 row-start-1 min-w-0 invisible whitespace-pre-wrap break-words`}>
      {(props.value || props.placeholder || '') + '\u200b'}
    </div>
    <textarea {...props} className={`${className} col-start-1 row-start-1 min-w-0 h-full resize-none overflow-hidden`} />
  </div>
);

const kaChipClass = (ka: string) =>
  kaType(ka) === 'A' ? 'bg-info-bg text-info' : 'bg-warning-bg text-warning';

export const OralQuestioningForm: React.FC<Props> = ({ courseRunId, learner, onClose, onSubmitted }) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [questions, setQuestions] = useState<OralQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, { result: OralQuestionResult | null; comment: string }>>({});
  const [overallComment, setOverallComment] = useState('');
  const [lastSubmitted, setLastSubmitted] = useState<{ at: string; by: string | null; result: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DraftQuestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const enrolmentParam = learner.enrolmentIds.join(',');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/trainer/oral-questioning?courseRunId=${encodeURIComponent(courseRunId)}&enrolmentIds=${encodeURIComponent(enrolmentParam)}`)
      .then(async r => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json.error || 'Could not load the Oral Questioning form');
        return json;
      })
      .then(json => {
        if (cancelled) return;
        const qs: OralQuestion[] = Array.isArray(json.questions) ? json.questions : [];
        setQuestions(qs);
        const g = json.grading;
        const map: Record<string, { result: OralQuestionResult | null; comment: string }> = {};
        if (g && Array.isArray(g.answers)) {
          (g.answers as OralAnswer[]).forEach(a => { map[a.questionId] = { result: a.result, comment: a.comment || '' }; });
          setOverallComment(g.overallComment || '');
          setLastSubmitted({ at: g.updatedAt, by: g.assessorName, result: g.result });
        }
        setAnswers(map);
        if (qs.length === 0) startEditing([]);
      })
      .catch(e => { if (!cancelled) setLoadError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [courseRunId, enrolmentParam]);

  const startEditing = (from: OralQuestion[]) => {
    setDraft(from.length
      ? from.map(q => ({ ...q, key: draftKey() }))
      : [{ id: '', ka: 'K1', kaText: '', question: '', key: draftKey() }]);
    setEditing(true);
    setError(null);
  };

  const nextKa = (type: 'K' | 'A') => {
    const nums = draft.filter(d => kaType(d.ka) === type).map(d => Number(d.ka.replace(/\D/g, '')) || 0);
    return `${type}${(nums.length ? Math.max(...nums) : 0) + 1}`;
  };

  const saveQuestions = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch('/api/trainer/oral-questioning', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseRunId, questions: draft.map(({ key: _k, ...q }) => q) }),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error || 'Could not save the questions');
      setQuestions(json.questions);
      setEditing(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const setAnswer = (id: string, patch: Partial<{ result: OralQuestionResult | null; comment: string }>) =>
    setAnswers(prev => ({ ...prev, [id]: { result: prev[id]?.result ?? null, comment: prev[id]?.comment ?? '', ...patch } }));

  const unmarked = questions.filter(q => !answers[q.id]?.result);
  const preview = useMemo(
    () => oralOverallResult(questions.map(q => ({ result: answers[q.id]?.result ?? null }))),
    [questions, answers],
  );

  const markAll = (result: OralQuestionResult) =>
    setAnswers(prev => {
      const next = { ...prev };
      questions.forEach(q => { next[q.id] = { result, comment: prev[q.id]?.comment ?? '' }; });
      return next;
    });

  const submit = async () => {
    if (unmarked.length) {
      setError(`Mark C or NYC for ${unmarked.map(q => q.ka).join(', ')}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await fetch('/api/trainer/oral-questioning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseRunId,
          enrolmentIds: learner.enrolmentIds,
          overallComment,
          answers: questions.map(q => ({ questionId: q.id, result: answers[q.id]?.result, comment: answers[q.id]?.comment || '' })),
        }),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error || 'Could not submit the form');
      const g = json.grading;
      setLastSubmitted({ at: g.updatedAt, by: g.assessorName, result: g.result });
      setDone(g.result);
      onSubmitted?.(g.result);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <div
      className="fixed inset-0 z-[1000] flex items-start sm:items-center justify-center bg-black/50 p-2 sm:p-4" // design-tokens-allow
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Oral Questioning: ${learner.name}`}
        className="card w-full max-w-3xl max-h-[95vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-default">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Oral Questioning{editing ? ' · Questions' : ''}</p>
            <h3 className="text-lg font-bold text-on-surface truncate">{learner.name}</h3>
            {lastSubmitted && !editing && (
              <p className="text-xs text-muted mt-0.5">
                Submitted {new Date(lastSubmitted.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                {lastSubmitted.by ? ` by ${lastSubmitted.by}` : ''} · {lastSubmitted.result}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} className="icon-btn-round" aria-label="Close">
            <Icon name={IconName.Close} className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <p className="text-sm text-muted flex items-center gap-2"><Icon name={IconName.Spinner} className="w-4 h-4 animate-spin" /> Loading…</p>
          ) : loadError ? (
            <p className="text-sm text-danger">{loadError}</p>
          ) : done ? (
            <div className="text-center py-8 space-y-3">
              <Icon name={IconName.CheckCircle} className="w-12 h-12 text-success mx-auto" />
              <p className="text-lg font-semibold text-on-surface">Oral Questioning submitted</p>
              <p className="text-sm text-on-surface-secondary">
                {learner.name}: <span className={done === 'Competent' ? 'text-success font-semibold' : 'text-warning font-semibold'}>{done}</span>. OQ is now ticked on the grading roster.
              </p>
            </div>
          ) : editing ? (
            <>
              <p className="text-sm text-on-surface-secondary">
                Set the course's oral questions once: each names the Knowledge (K) or Ability (A) it assesses. Every class of this course uses the same set.
              </p>
              <div className="space-y-3">
                {draft.map((d, i) => (
                  <div key={d.key} className="rounded-lg border border-default p-3 space-y-2 bg-surface">
                    <div className="flex items-center gap-2">
                      <input
                        value={d.ka}
                        onChange={e => setDraft(prev => prev.map((x, j) => j === i ? { ...x, ka: e.target.value.toUpperCase() } : x))}
                        className="input w-20 font-semibold text-center"
                        aria-label={`K/A of question ${i + 1}`}
                        placeholder="K1"
                        maxLength={5}
                      />
                      <input
                        value={d.kaText}
                        onChange={e => setDraft(prev => prev.map((x, j) => j === i ? { ...x, kaText: e.target.value } : x))}
                        className="input flex-1"
                        aria-label={`K/A statement of question ${i + 1}`}
                        placeholder="K/A statement (optional)"
                      />
                      <button
                        type="button"
                        onClick={() => setDraft(prev => prev.filter((_, j) => j !== i))}
                        className="icon-btn-round text-danger"
                        aria-label={`Remove question ${i + 1}`}
                        title="Remove this question"
                      >
                        <Icon name={IconName.Delete} className="w-4 h-4" />
                      </button>
                    </div>
                    <GrowingTextarea
                      value={d.question}
                      onChange={e => setDraft(prev => prev.map((x, j) => j === i ? { ...x, question: e.target.value } : x))}
                      className="input w-full min-h-[64px]"
                      aria-label={`Question ${i + 1}`}
                      placeholder="The question the assessor asks"
                    />
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-outline inline-flex items-center gap-1"
                  onClick={() => setDraft(prev => [...prev, { id: '', ka: nextKa('K'), kaText: '', question: '', key: draftKey() }])}>
                  <Icon name={IconName.Plus} className="w-4 h-4" /> Add K question
                </button>
                <button type="button" className="btn btn-outline inline-flex items-center gap-1"
                  onClick={() => setDraft(prev => [...prev, { id: '', ka: nextKa('A'), kaText: '', question: '', key: draftKey() }])}>
                  <Icon name={IconName.Plus} className="w-4 h-4" /> Add A question
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-on-surface-secondary">
                  Ask each question, mark <b>C</b> (Competent) or <b>NYC</b> (Not Yet Competent) and note the learner's answer.
                </p>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn btn-ghost text-xs" onClick={() => markAll('C')}>All C</button>
                  <button type="button" className="btn btn-ghost text-xs inline-flex items-center gap-1" onClick={() => startEditing(questions)}>
                    <Icon name={IconName.Edit} className="w-3.5 h-3.5" /> Edit questions
                  </button>
                </div>
              </div>
              <ol className="space-y-3">
                {questions.map((q, i) => {
                  const a = answers[q.id];
                  return (
                    <li key={q.id} className="rounded-lg border border-default p-3 bg-surface space-y-2">
                      <div className="flex items-start gap-2">
                        <span className={`chip px-2 py-0.5 rounded text-xs font-bold flex-shrink-0 ${kaChipClass(q.ka)}`}>{q.ka}</span>
                        <div className="min-w-0 flex-1">
                          {q.kaText && <p className="text-xs text-muted">{q.kaText}</p>}
                          <p className="text-sm font-medium text-on-surface whitespace-pre-wrap">Q{i + 1}. {q.question}</p>
                        </div>
                        <div className="flex flex-shrink-0 rounded-md overflow-hidden border border-strong" role="radiogroup" aria-label={`${q.ka} result`}>
                          {(['C', 'NYC'] as OralQuestionResult[]).map(r => (
                            <button
                              key={r}
                              type="button"
                              role="radio"
                              aria-checked={a?.result === r}
                              onClick={() => setAnswer(q.id, { result: r })}
                              className={`px-3 py-1 text-xs font-bold transition-colors ${
                                a?.result === r
                                  ? (r === 'C' ? 'bg-success text-on-primary' : 'bg-danger text-on-primary')
                                  : 'bg-surface-elevated text-on-surface-secondary hover:bg-surface-hover'
                              }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      </div>
                      <GrowingTextarea
                        value={a?.comment ?? ''}
                        onChange={e => setAnswer(q.id, { comment: e.target.value })}
                        className="input w-full min-h-[56px] text-sm"
                        placeholder="Assessor's comment (the learner's answer, evidence observed)"
                        aria-label={`Comment for ${q.ka}`}
                      />
                    </li>
                  );
                })}
              </ol>
              <div>
                <label className="text-sm font-semibold text-on-surface" htmlFor="oq-overall">Overall comment</label>
                <div className="mt-1">
                  <GrowingTextarea
                    id="oq-overall"
                    value={overallComment}
                    onChange={e => setOverallComment(e.target.value)}
                    className="input w-full min-h-[64px] text-sm"
                    placeholder="Optional"
                  />
                </div>
              </div>
            </>
          )}
          {error && <p className="text-sm text-danger">{error}</p>}
        </div>

        {/* Footer */}
        {!loading && !loadError && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-default">
            {done ? (
              <>
                <span />
                <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
              </>
            ) : editing ? (
              <>
                <span className="text-xs text-muted">{draft.length} question{draft.length === 1 ? '' : 's'}</span>
                <div className="flex gap-2">
                  {questions.length > 0 && (
                    <button type="button" className="btn btn-secondary" onClick={() => { setEditing(false); setError(null); }} disabled={busy}>Cancel</button>
                  )}
                  <button type="button" className="btn btn-primary" onClick={saveQuestions} disabled={busy || draft.length === 0}>
                    {busy ? 'Saving…' : 'Save questions'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="text-sm text-on-surface-secondary">
                  {unmarked.length
                    ? `${questions.length - unmarked.length} of ${questions.length} marked`
                    : <>Result: <b className={preview === 'Competent' ? 'text-success' : 'text-warning'}>{preview}</b></>}
                </span>
                <div className="flex gap-2">
                  <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
                  <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
                    {busy ? 'Submitting…' : lastSubmitted ? 'Submit again' : 'Submit'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(body, document.body) : null;
};

/**
 * Class page panel: every learner of the class with their Oral Questioning status
 * and a Grade button that opens the form.
 */
export const OralQuestioningClassPanel: React.FC<{ courseRunId: string }> = ({ courseRunId }) => {
  const [learners, setLearners] = useState<{ name: string; email: string | null; enrolmentIds: string[]; graded: boolean }[] | null>(null);
  const [open, setOpen] = useState<OralLearnerRef | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    fetch(`/api/trainer/class-students?courseRunId=${encodeURIComponent(courseRunId)}`)
      .then(async r => {
        const json = await r.json().catch(() => null);
        if (!r.ok || !Array.isArray(json)) throw new Error(json?.message || 'Could not load the class list');
        return json as any[];
      })
      .then(list => setLearners(list.map(s => ({
        name: s.student_name,
        email: s.email,
        enrolmentIds: Array.isArray(s.enrolment_ids) && s.enrolment_ids.length ? s.enrolment_ids : [s.enrolment_id],
        graded: Array.isArray(s.submitted_assessments) && s.submitted_assessments.includes('oralQuestioning'),
      }))))
      .catch(e => setError(e.message));
  };
  useEffect(() => { if (courseRunId) load(); }, [courseRunId]);

  if (!courseRunId) return null;
  const graded = learners?.filter(l => l.graded).length ?? 0;

  return (
    <div className="mt-2 rounded-md border border-default bg-surface-elevated">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-default">
        <p className="text-sm font-semibold text-on-surface">Grade Oral Questioning online</p>
        {learners && <span className="text-xs text-muted">{graded} of {learners.length} graded</span>}
      </div>
      {error ? (
        <p className="px-3 py-2 text-sm text-danger">{error}</p>
      ) : !learners ? (
        <p className="px-3 py-2 text-sm text-muted">Loading learners…</p>
      ) : learners.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted">No learners in this class yet.</p>
      ) : (
        <ul className="divide-y divide-default max-h-80 overflow-y-auto">
          {learners.map(l => (
            <li key={l.enrolmentIds[0]} className="flex items-center gap-3 px-3 py-2">
              <Icon
                name={l.graded ? IconName.CheckCircle : IconName.Chat}
                className={`w-5 h-5 flex-shrink-0 ${l.graded ? 'text-success' : 'text-muted'}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-on-surface truncate">{l.name}</p>
                {l.email && <p className="text-xs text-muted truncate">{l.email}</p>}
              </div>
              <button
                type="button"
                className={`btn ${l.graded ? 'btn-outline' : 'btn-primary'} text-xs`}
                onClick={() => setOpen({ name: l.name, enrolmentIds: l.enrolmentIds })}
              >
                {l.graded ? 'View / edit' : 'Grade'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <OralQuestioningForm
          courseRunId={courseRunId}
          learner={open}
          onClose={() => setOpen(null)}
          onSubmitted={() => load()}
        />
      )}
    </div>
  );
};

export default OralQuestioningForm;
