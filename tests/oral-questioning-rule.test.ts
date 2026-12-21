import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normaliseKa, validateOralQuestions, validateOralGrading, oralOverallResult, sortOralQuestions,
} from '../lib/assessment/oralQuestioningRule';

// User request, 2026-12-21: the assessor grades Oral Questioning online, per K/A question,
// C or NYC with a comment; a submitted form ticks OQ on the grading roster.

let n = 0;
const newId = () => `new${++n}`;

test('K/A codes are normalised and anything else is refused', () => {
  assert.equal(normaliseKa('k 01'), 'K1');
  assert.equal(normaliseKa('A12'), 'A12');
  assert.equal(normaliseKa('LO1'), null);
  assert.equal(normaliseKa(''), null);
});

test('a question set needs a K/A and a question; ids are kept, sorted K before A', () => {
  const r = validateOralQuestions([
    { id: 'a1', ka: 'A1', question: 'Show it' },
    { ka: 'k2', question: ' Why? ' },
    { id: 'k1', ka: 'K1', kaText: 'Threats', question: 'What?' },
  ], newId);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.questions.map(q => q.ka), ['K1', 'K2', 'A1']);
  assert.equal(r.questions[0].id, 'k1');
  assert.equal(r.questions[1].question, 'Why?');
  assert.match(r.questions[1].id, /^new/);
  assert.equal(validateOralQuestions([], newId).ok, false);
  assert.equal(validateOralQuestions([{ ka: 'X1', question: 'q' }], newId).ok, false);
  assert.equal(validateOralQuestions([{ ka: 'K1', question: '  ' }], newId).ok, false);
});

test('duplicate ids get a new one so two questions never share a grading', () => {
  const r = validateOralQuestions([{ id: 'x', ka: 'K1', question: 'a' }, { id: 'x', ka: 'K2', question: 'b' }], newId);
  assert.ok(r.ok && r.questions[0].id !== r.questions[1].id);
});

test('a grading needs C or NYC on every question; Competent only when all are C', () => {
  const qs = sortOralQuestions([
    { id: 'q1', ka: 'K1', kaText: '', question: 'a' },
    { id: 'q2', ka: 'K2', kaText: '', question: 'b' },
  ]);
  assert.equal(validateOralGrading(qs, [{ questionId: 'q1', result: 'C' }], '').ok, false);
  const ok = validateOralGrading(qs, [
    { questionId: 'q1', result: 'c', comment: ' good ' },
    { questionId: 'q2', result: 'C' },
    { questionId: 'gone', result: 'NYC' },
  ], ' well done ');
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.result, 'Competent');
    assert.equal(ok.answers.length, 2);
    assert.equal(ok.answers[0].comment, 'good');
    assert.equal(ok.overallComment, 'well done');
  }
  assert.equal(oralOverallResult([{ result: 'C' }, { result: 'NYC' }]), 'Not Yet Competent');
  assert.equal(oralOverallResult([]), 'Not Yet Competent');
  assert.equal(validateOralGrading([], [], '').ok, false);
});
