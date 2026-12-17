import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classHasTrainerFallbackSql, classHasTrainerFunctionSql, classHasTrainerSql, HAS_TRAINER_FUNCTION_PROBE_SQL,
  resolveClassHasTrainerSql,
} from '../lib/trainers/trainerInvitationTriggerRule';

// Audit 2026-12-18: "has a trainer" meant two things. The database (public.course_run_has_trainer,
// confirmed_class_needs_trainer.sql) and the Admin Calendar count a trainer on the TMS or TPGateway;
// the invitation code looked only at course_run_trainer, so a class whose only trainer was on
// TPGateway (or the legacy column) was Confirmed and still had trainers invited to it.

const resetProbe = () => {
  const c = (globalThis as any).__classHasTrainerFnProbe;
  if (c) { delete c.present; delete c.at; }
};

test('the has-trainer SQL is the database function, with an inline twin of the same three sources', () => {
  assert.equal(classHasTrainerFunctionSql('cr'), 'public.course_run_has_trainer(cr.id)');
  assert.equal(classHasTrainerSql('cr'), 'public.course_run_has_trainer(cr.id)');
  const fb = classHasTrainerSql('cr', { dbFunction: false });
  assert.equal(fb, classHasTrainerFallbackSql('cr'));
  assert.match(fb, /EXISTS \(SELECT 1 FROM course_run_trainer crt_has WHERE crt_has\.course_run_id = cr\.id\)/);
  assert.match(fb, /cr\.assigned_trainer_id IS NOT NULL/);
  assert.match(fb, /NULLIF\(BTRIM\(COALESCE\(cr\.assigned_trainer_name, ''\)\), ''\) IS NOT NULL/);
  assert.match(fb, /cr\.tpg_assigned_trainer_id IS NOT NULL/);
  assert.match(fb, /NULLIF\(BTRIM\(COALESCE\(cr\.tpg_assigned_trainer_name, ''\)\), ''\) IS NOT NULL/);
  // The fallback mirrors the migration's function body.
  const mig = fs.readFileSync('database/migrations/confirmed_class_needs_trainer.sql', 'utf8');
  for (const col of ['assigned_trainer_id', 'assigned_trainer_name', 'tpg_assigned_trainer_id', 'tpg_assigned_trainer_name']) {
    assert.match(mig, new RegExp(`cr\\.${col}`));
  }
  assert.throws(() => classHasTrainerSql('cr; DROP'), /Invalid SQL alias/);
  assert.throws(() => classHasTrainerFallbackSql('1x'), /Invalid SQL alias/);
});

test('resolveClassHasTrainerSql uses the function when present, else the fallback, never throws', async () => {
  const fake = (present: boolean | Error) => {
    const calls: string[] = [];
    return {
      calls,
      query: async (sql: string) => {
        calls.push(sql);
        if (present instanceof Error) throw present;
        return { rows: [{ present }] };
      },
    };
  };
  resetProbe();
  const absent = fake(false);
  assert.equal(await resolveClassHasTrainerSql(absent, 'cr'), classHasTrainerFallbackSql('cr'));
  assert.deepEqual(absent.calls, [HAS_TRAINER_FUNCTION_PROBE_SQL]);
  // A missing function is re-probed later, not on every call.
  assert.equal(await resolveClassHasTrainerSql(absent, 'cr'), classHasTrainerFallbackSql('cr'));
  assert.equal(absent.calls.length, 1);

  resetProbe();
  const broken = fake(new Error('boom'));
  assert.equal(await resolveClassHasTrainerSql(broken, 'cr'), classHasTrainerFallbackSql('cr'));

  resetProbe();
  const present = fake(true);
  assert.equal(await resolveClassHasTrainerSql(present, 'x'), 'public.course_run_has_trainer(x.id)');
  // Found once, kept for good.
  assert.equal(await resolveClassHasTrainerSql(fake(false), 'cr'), 'public.course_run_has_trainer(cr.id)');
  assert.equal(present.calls.length, 1);
  resetProbe();
});

// Source checks: these modules load lib/db.ts, which reads .env.local and touches the database.
const files = {
  trigger: 'lib/trainers/trainerInvitationTrigger.ts',
  sweep: 'pages/api/external/auto-send-trainer-invitations.ts',
  remind: 'pages/api/external/auto-remind-trainer-invitations.ts',
  expire: 'lib/trainers/expireTrainerInvitations.ts',
  sender: 'lib/trainerInvitationSender.ts',
} as const;
const src = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f, 'utf8')])) as Record<keyof typeof files, string>;

test('every invitation path asks the database definition, never course_run_trainer alone', () => {
  for (const [name, s] of Object.entries(src)) {
    assert.match(s, /resolveClassHasTrainerSql\(pool, 'cr'\)/, `${name} resolves the has-trainer SQL`);
    // The old local-only test, in either of its spellings.
    assert.doesNotMatch(s, /NOT EXISTS \(\s*SELECT 1 FROM course_run_trainer crt WHERE crt\.course_run_id = (cr|ti)\.(course_run_)?id\s*\)/, `${name} has no local-only NOT EXISTS`);
    assert.doesNotMatch(s, /EXISTS \(SELECT 1 FROM course_run_trainer crt WHERE crt\.course_run_id = cr\.id\) AS has_trainer/, `${name} has no local-only has_trainer`);
  }
  assert.match(src.trigger, /\$\{hasTrainerSql\} AS has_trainer/);
  assert.match(src.sweep, /AND NOT \$\{hasTrainerSql\}\s*\n\s*-- One invitation out at a time/);
  assert.match(src.sweep, /eligibleRunsSql\('cr\.id', await resolveClassHasTrainerSql\(pool, 'cr'\)\)/);
  assert.match(src.remind, /AND NOT \$\{hasTrainerSql\}\s*\n\s*ORDER BY cr\.start_date ASC, ti\.created_at DESC/);
  assert.equal((src.remind.match(/dueRemindersSql\(await resolveClassHasTrainerSql\(pool, 'cr'\)\)/g) || []).length, 2);
  assert.equal((src.expire.match(/AND NOT \$\{hasTrainerSql\}/g) || []).length, 2);
  // The sender's guard and the exhausted alert (E1) count a TPGateway-only trainer too.
  assert.match(src.sender, /if \(localSet\.size > 0 \|\| learnerRes\.rows\[0\]\?\.has_trainer === true\)/);
  assert.match(src.sender, /run\.has_trainer !== true &&\s*Number\(run\.inv_open\) === 0/);
  assert.doesNotMatch(src.sender, /local_cnt/);
});
