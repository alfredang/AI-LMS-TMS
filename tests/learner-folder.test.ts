import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import { learnerFolderName } from '../lib/assessment/learnerFolderName';

const user = (...roles: string[]) => ({ id: 'u1', roles: new Set(roles) });

test('a learner uploads to their own folder; staff and the class trainer name the learner', async (t) => {
  let assigned = false;
  t.mock.method(pool, 'query', (async (sql: string) => {
    const rows = /SELECT full_name/.test(sql) ? [{ full_name: 'Tan Mei Ling' }] : /WITH me AS/.test(sql) ? (assigned ? [{}] : []) : /FROM course_run/.test(sql) ? [{ id: 'run' }] : [];
    return { rows, rowCount: rows.length };
  }) as any);
  assert.equal(await learnerFolderName(user('learner'), 'TAN MEI LING', '1'), 'TAN MEI LING');
  assert.equal(await learnerFolderName(user('learner'), 'Lim Ah Kow', '1'), 'Tan Mei Ling');
  assert.equal(await learnerFolderName(user('learner'), undefined, '1'), 'Tan Mei Ling');
  assert.equal(await learnerFolderName(user('trainer'), 'Lim Ah Kow', '1'), 'Tan Mei Ling');
  assigned = true;
  assert.equal(await learnerFolderName(user('trainer'), 'Lim Ah Kow', '1'), 'Lim Ah Kow');
  assert.equal(await learnerFolderName(user('admin'), 'Lim Ah Kow', '1'), 'Lim Ah Kow');
});
