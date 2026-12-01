import test from 'node:test';
import assert from 'node:assert/strict';
import { quizShortLabels, rankLearners } from '../components/trainer/ClassQuizResultsSection';

const cell = (bestScore: number, bestTotal: number, attempts = 1) => ({ bestScore, bestTotal, lastScore: bestScore, lastTotal: bestTotal, attempts, lastAt: '2026-12-01T08:00:00Z' });

test('short labels come from the topic number', () => {
  assert.deepEqual(quizShortLabels([
    { title: 'Topic 1 quiz: Create your first agentic loop', topic: '' },
    { title: 'Topic 2 quiz: Ground the responses', topic: '' },
  ]), ['T1', 'T2']);
  assert.deepEqual(quizShortLabels([{ title: 'Knowledge check', topic: 'Topic 3: Guardrails' }]), ['T3']);
});

test('short labels fall back to Q<n> without a topic number or on a clash', () => {
  assert.deepEqual(quizShortLabels([{ title: 'Quiz', topic: '' }, { title: 'Recap', topic: '' }]), ['Q1', 'Q2']);
  assert.deepEqual(quizShortLabels([{ title: 'Topic 1 quiz A', topic: '' }, { title: 'Topic 1 quiz B', topic: '' }]), ['Q1', 'Q2']);
});

test('leaderboard: best total first, ties share a rank, no attempt is unranked and last', () => {
  const ids = ['a', 'b'];
  const ranked = rankLearners([
    { name: 'Zed', results: {} },
    { name: 'Dina', results: { a: cell(6, 8) } },
    { name: 'Tan', results: { a: cell(8, 8, 2), b: cell(7, 7) } },
    { name: 'Amy', results: { a: cell(6, 8) } },
  ], ids);
  assert.deepEqual(ranked.map(r => [r.learner.name, r.rank, r.score]), [['Tan', 1, 15], ['Amy', 2, 6], ['Dina', 2, 6], ['Zed', null, 0]]);
});
