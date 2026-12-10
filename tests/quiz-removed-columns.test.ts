/**
 * A quiz score is never lost (user rule, 2026-12-10): Quiz Results keeps a column for a quiz this
 * class attempted even after the quiz left the course (TGS-2024043854: the bonus Topic 4 quiz).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { removedQuizColumns } from '../lib/quiz/quizRules';

const row = (quiz_id: string, best_total: number, last_at: string) => ({ quiz_id, best_total, last_total: best_total, last_at });

test('attempts on quizzes still on the course add no column', () => {
  assert.deepEqual(removedQuizColumns(['quiz-t1', 'quiz-t2'], [row('quiz-t1', 5, '2026-12-10T01:00:00Z')]), []);
});

test('a removed quiz keeps its column, titled from its id, sized by its attempts', () => {
  const cols = removedQuizColumns(['quiz-t1'], [
    row('quiz-t4', 5, '2026-12-10T05:00:00Z'),
    row('quiz-t4', 5, '2026-12-10T02:00:00Z'),
    row('rl-old-9', 8, '2026-12-09T02:00:00Z'),
    row('quiz-t1', 5, '2026-12-10T01:00:00Z'),
  ]);
  assert.deepEqual(cols, [
    { id: 'rl-old-9', title: 'Quiz rl-old-9', topic: '', questionCount: 8, removed: true },
    { id: 'quiz-t4', title: 'Topic 4 quiz', topic: '', questionCount: 5, removed: true },
  ]);
});
