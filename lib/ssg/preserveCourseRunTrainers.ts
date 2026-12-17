import type { PoolClient } from 'pg';
import { existingTrainerLink } from './courseRunWritePayload';

/** SSG masks trainer IDs on reads. Match the visible suffix and identity before reusing a local ID. */
export async function preserveCourseRunTrainers(value: unknown, db: Pick<PoolClient, 'query'>) {
  if (!Array.isArray(value)) throw new Error('SSG did not return the run’s trainer list to preserve.');
  return Promise.all(value.map(async (link) => {
    const trainer = link?.trainer;
    const visibleId = String(trainer?.idNumber ?? '').trim();
    const suffix = /^[*x]{2,}([a-z0-9]{4})$/i.exec(visibleId)?.[1];
    if (!suffix && /^[a-z0-9]{5,}$/i.test(visibleId) && !/^x+$/i.test(visibleId)) return existingTrainerLink(visibleId);
    const name = String(trainer?.name ?? '').trim();
    const email = String(trainer?.email ?? '').trim();
    if (!suffix || (!name && !email)) throw new Error('The SSG trainer identity cannot be verified for this edit.');

    const { rows } = await db.query<{ nric: string }>(
      `SELECT DISTINCT UPPER(BTRIM(tp.nric)) AS nric
         FROM trainer_profile tp JOIN app_user au ON au.id = tp.user_id
        WHERE RIGHT(UPPER(BTRIM(tp.nric)), LENGTH($1)) = UPPER($1)
          AND (LOWER(BTRIM(au.full_name)) = LOWER(NULLIF($2, ''))
            OR LOWER(BTRIM(au.email)) = LOWER(NULLIF($3, ''))
            OR LOWER(BTRIM(au.secondary_email)) = LOWER(NULLIF($3, '')))
          AND BTRIM(tp.nric) ~ '^[[:alnum:]]+$'`,
      [suffix, name, email],
    );
    if (rows.length !== 1) throw new Error('The SSG trainer could not be uniquely matched to a TMS trainer profile.');
    return existingTrainerLink(rows[0].nric);
  }));
}
