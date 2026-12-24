import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySfcLines } from '../lib/quickbooks/sfcLineRule';

const course = { DetailType: 'SalesItemLineDetail', Amount: 2500, Description: 'Course Name: WSQ - X (TGS-1)', SalesItemLineDetail: { ItemRef: { name: 'WSQ - X' } } };
const grant = { DetailType: 'SalesItemLineDetail', Amount: -1250, Description: 'Less: WSQ funding (Baseline) Grant Ref #: GRN-1', SalesItemLineDetail: { ItemRef: { name: 'WSQ Funding (Baseline)' } } };
const sfc = { DetailType: 'SalesItemLineDetail', Amount: -500, Description: 'To Less Skillsfuture Credit : $500.00', SalesItemLineDetail: { ItemRef: { name: 'SkillsFuture Claim by Direct Application' } } };

test('a negative SFC amount line is a line, with its amount', () => {
  assert.deepEqual(classifySfcLines({ Line: [course, grant, sfc] }), { kind: 'line', amount: 500 });
});

test('a course line that mentions SkillsFuture is not an SFC line (it is positive)', () => {
  const courseSfc = { ...course, Description: 'SkillsFuture course: X' };
  assert.deepEqual(classifySfcLines({ Line: [courseSfc, grant] }), { kind: 'none', amount: 0 });
});

test('grant deduction lines are not SFC lines', () => {
  assert.deepEqual(classifySfcLines({ Line: [course, grant] }), { kind: 'none', amount: 0 });
});

test('SFC wording in a text-only line, with no amount line, is text_only', () => {
  const textLine = { DetailType: 'DescriptionOnly', Description: 'SkillsFuture Credit: claim ID pending' };
  assert.deepEqual(classifySfcLines({ Line: [course, textLine] }), { kind: 'text_only', amount: 0 });
});

test('an invoice with no lines is none', () => {
  assert.deepEqual(classifySfcLines({}), { kind: 'none', amount: 0 });
});

