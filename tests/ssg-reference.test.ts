import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceRequest, SsgReferenceError } from '../lib/ssg/api/reference-api';

test('uses the production-tested version handling and an allowlisted query for each API', () => {
  const skills = referenceRequest({ operation: 'skills', tscCode: 'WST-SPI-5002-1.1', page: '2', xOrigin: 'ignored' });
  assert.equal(skills.path, '/sfw/skillsFramework/skills');
  assert.equal(skills.version, 'v1.0');
  assert.deepEqual(Object.fromEntries(skills.params), { page: '2', pageSize: '20', tscCode: 'WST-SPI-5002-1.1' });

  const top = referenceRequest({ operation: 'top-courses', ssic: '01111', fromDate: '2024-02-29', toDate: '2024-03-31' });
  assert.equal(top.path, '/tt/talentTrack/topCourses/01111');
  assert.equal(top.version, undefined);
  assert.deepEqual(Object.fromEntries(top.params), { page: '1', pageSize: '20', fromDate: '2024-02-29', toDate: '2024-03-31' });
});

test('rejects invalid date ranges, SSIC path values, and duplicate paging values before any call', () => {
  const query = { operation: 'top-courses', ssic: '62011', fromDate: '2026-01-01', toDate: '2026-11-30' };
  for (const invalid of [
    { ...query, ssic: '62011/other' },
    { ...query, fromDate: '2026-02-29' },
    { ...query, toDate: '2025-12-01' },
    { ...query, page: ['2', '3'] },
    { ...query, pageSize: '101' },
  ]) {
    assert.throws(() => referenceRequest(invalid), (error: unknown) => error instanceof SsgReferenceError && error.httpStatus === 400);
  }
});
