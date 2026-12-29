import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adminCalendarClassShownSql, calendarClassRanSql, calendarWsqCourseSql, isStorefrontCourseCode,
  STOREFRONT_COURSE_CODE_PATTERN,
} from '../lib/calendar/myCalendarRule';

// User rule, 2026-12-15: ai-lms-tms schedules and manages funded TGS classes (WSQ, CASL, IBF);
// a non-WSQ C-code class never comes from course_run. Since 2026-12-28 the storefront's C-code classes are on
// the Admin Calendar from their own table (lib/storefrontClass, tests/storefront-class-rule.test.ts).

test('a C-code course is a storefront course; TGS and other codes are not', () => {
  for (const code of ['C209', 'c1063', ' C004 ']) assert.equal(isStorefrontCourseCode(code), true, code);
  for (const code of ['TGS-2024043854', 'CASL-1', 'CRS-N-0001', 'IBF123', '', null, undefined]) {
    assert.equal(isStorefrontCourseCode(code), false, String(code));
  }
});

test('the calendar course rule refuses a C-code whatever the course type says', () => {
  const sql = calendarWsqCourseSql('cr');
  assert.match(sql, /IN \('WSQ', 'CASL', 'IBF'\)/);
  assert.match(sql, /ILIKE 'TGS-%'/);
  // The C-code test is ANDed after the type/TGS test, on the current (renewed) course code.
  const refusal = `!~* '${STOREFRONT_COURSE_CODE_PATTERN}'`;
  assert.ok(sql.includes(refusal), 'C-code refusal missing');
  assert.ok(sql.indexOf(refusal) > sql.indexOf("ILIKE 'TGS-%')"), 'refusal must follow the type test');
  assert.match(sql, /AND btrim\(COALESCE\(COALESCE\(NULLIF\(btrim\(cal_w\.new_course_code\), ''\), cal_w\.course_code\), ''\)\) !~\*/);
});

test('all three calendars go through the rule', () => {
  const rule = calendarWsqCourseSql('cr');
  assert.ok(adminCalendarClassShownSql('cr').includes(rule));
  assert.ok(calendarClassRanSql('cr').includes(rule));
});
