/**
 * Course quiz rules (a Quiz asset on a subtopic, stored in course.resource_links).
 *
 * The answer key stays on the server until the learner submits: every response a
 * learner can read carries the questions and options only (`stripQuizAnswers`), and
 * submit-quiz marks the answers here (`markQuiz`) and returns, per question, whether
 * it was right, the correct option and the trainer's explanation.
 *
 * Pure module (no DB import) so it can be unit-tested.
 */
import type { AuthedUser } from '../auth/requireRole';

export interface QuizQuestionDef {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  /** Optional note shown under the question after the learner submits. */
  explanation?: string;
}

/** A question as a learner sees it before submitting: no answer key, no explanation. */
export interface LearnerQuizQuestion {
  id: string;
  question: string;
  options: string[];
}

export interface QuizMark {
  questionId: string;
  correct: boolean;
  correctIndex: number;
  selectedIndex: number | null;
  /** Text of the correct option. */
  correctOption: string;
  explanation: string;
}

export function toLearnerQuestion(q: any): LearnerQuizQuestion {
  return {
    id: String(q?.id ?? ''),
    question: String(q?.question || ''),
    options: Array.isArray(q?.options) ? q.options.map((o: unknown) => String(o)) : [],
  };
}

/** resource_links with the answer key and explanations removed from every quiz. */
export function stripQuizAnswers<T>(resourceLinks: T): T {
  if (!Array.isArray(resourceLinks)) return resourceLinks;
  return resourceLinks.map((rl: any) =>
    rl && rl.type === 'quiz' && Array.isArray(rl.questions)
      ? { ...rl, questions: rl.questions.map(toLearnerQuestion) }
      : rl
  ) as unknown as T;
}

/**
 * May this caller read a quiz's answer key (course editor, trainer and staff views)?
 * Everyone except a user whose only role is Learner.
 */
export function canSeeQuizAnswers(user: AuthedUser | undefined | null): boolean {
  if (!user) return false;
  if (user.isService) return true;
  for (const r of user.roles) if (r !== 'learner') return true;
  return false;
}

/** resource_links as this caller may read them: the answer key only for non-learners. */
export function quizLinksFor<T>(user: AuthedUser | undefined | null, resourceLinks: T): T {
  return canSeeQuizAnswers(user) ? resourceLinks : stripQuizAnswers(resourceLinks);
}

/** Marks a submission. `answers` maps question id to the chosen option index. */
export function markQuiz(
  questions: QuizQuestionDef[],
  answers: Record<string, unknown>
): { score: number; total: number; breakdown: QuizMark[] } {
  let score = 0;
  const breakdown = questions.map((q) => {
    const raw = answers?.[q.id];
    const selectedIndex = typeof raw === 'number' && Number.isInteger(raw) ? raw : null;
    const correctIndex = Number(q.correctIndex);
    const correct = selectedIndex !== null && selectedIndex === correctIndex;
    if (correct) score++;
    const options = Array.isArray(q.options) ? q.options : [];
    return {
      questionId: String(q.id),
      correct,
      correctIndex,
      selectedIndex,
      correctOption: String(options[correctIndex] ?? ''),
      explanation: typeof q.explanation === 'string' ? q.explanation.trim() : '',
    };
  });
  return { score, total: questions.length, breakdown };
}

/** The quiz with this id on a course's resource_links, or null. */
export function findQuiz(resourceLinks: unknown, quizId: string): any | null {
  const links = Array.isArray(resourceLinks) ? resourceLinks : [];
  return links.find((rl: any) => rl?.id === quizId && rl?.type === 'quiz') || null;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
