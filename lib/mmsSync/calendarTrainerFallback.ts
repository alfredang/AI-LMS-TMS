import type { Pool } from 'pg';
import { getCalendarReadClient } from '../calendar/calendarClient';
import type { SourceRecord } from './source';

type Trainer = { email: string; name: string };
type Resolution = { trainer?: Trainer; warning?: string };
const normalizedEmail = (value: unknown) => String(value || '').trim().toLowerCase();

/** Use only an exact saved Master List event and one unambiguous trainer attendee. */
export async function calendarTrainerFallback(db: Pool, source: SourceRecord, mmsUrl: string, apiKey: string): Promise<Resolution> {
    const ids = source.masterlist_class_ids?.length ? source.masterlist_class_ids : [source.masterlist_class_id];
    const rows = (await db.query(`SELECT DISTINCT calendar_event_id FROM masterlist_table
        WHERE class_id=ANY($1::uuid[]) AND calendar_event_id IS NOT NULL AND COALESCE(calendar_orphaned,false)=false`, [ids])).rows;
    const eventIds = [...new Set(rows.map(row => String(row.calendar_event_id).replace(/_\d{4}-\d{2}-\d{2}$/, '')))];
    if (!eventIds.length) return { warning: 'No linked Google Calendar event is saved for trainer fallback.' };
    if (eventIds.length > 25) return { warning: 'Too many linked Calendar events to choose a trainer automatically.' };
    const client = await getCalendarReadClient();
    if (!client) return { warning: 'Google Calendar is unavailable for trainer fallback.' };

    const attendeeEmails = new Set<string>();
    for (const eventId of eventIds) {
        const event = (await client.calendar.events.get({ calendarId: client.calendarId, eventId })).data;
        if (event.status === 'cancelled') continue;
        for (const attendee of event.attendees || []) {
            if (attendee.resource || attendee.organizer || attendee.self || attendee.responseStatus === 'declined') continue;
            const email = normalizedEmail(attendee.email);
            if (email) attendeeEmails.add(email);
        }
    }
    if (!attendeeEmails.size) return { warning: 'No eligible attendees found on the linked Calendar event.' };
    const emails = [...attendeeEmails];
    if (emails.length > 100) return { warning: 'Too many Calendar attendees to choose a trainer automatically.' };

    const [tms, response] = await Promise.all([
        db.query<{ match_email: string; email: string; name: string }>(`SELECT DISTINCT lower(btrim(cand.em)) match_email,au.email,au.full_name name
            FROM app_user au LEFT JOIN user_role_map role ON role.user_id=au.id AND role.role='Trainer'
            LEFT JOIN trainer_profile profile ON profile.user_id=au.id
            JOIN LATERAL (SELECT au.email em UNION SELECT au.secondary_email UNION SELECT unnest(au.additional_emails)) cand ON cand.em IS NOT NULL
            WHERE (role.user_id IS NOT NULL OR profile.user_id IS NOT NULL) AND lower(btrim(cand.em))=ANY($1::text[])
              AND COALESCE(au.account_status,'active') !~* 'inactive|suspend|block|disabl|deactiv'`, [emails]),
        fetch(mmsUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
            body: JSON.stringify({ operation: 'match_trainers', emails }), signal: AbortSignal.timeout(30000) }),
    ]);
    if (!response.ok) return { warning: `MMS trainer-list lookup failed (HTTP ${response.status}).` };
    const mms = await response.json();
    if (!mms.success || !Array.isArray(mms.trainers)) return { warning: 'MMS trainer-list lookup returned an invalid response.' };

    const candidates = new Map<string, Trainer>();
    for (const row of tms.rows) {
        const match = normalizedEmail(row.match_email);
        if (attendeeEmails.has(match)) candidates.set(match, { email: normalizedEmail(row.email), name: String(row.name || '').trim() });
    }
    for (const row of mms.trainers) {
        const email = normalizedEmail(row.email);
        if (attendeeEmails.has(email)) candidates.set(email, { email, name: String(row.name || '').trim() });
    }
    if (candidates.size !== 1) return { warning: candidates.size ? 'Multiple registered trainers are on the linked Calendar event; assign one manually.' : 'No Calendar attendee matches an active TMS or MMS trainer account.' };
    return { trainer: [...candidates.values()][0] };
}

/** Fill the saved source in place without replacing row IDs or other Master List fields. */
export async function saveCalendarTrainer(db: Pool, source: SourceRecord, trainer: Trainer): Promise<boolean> {
    const ids = source.masterlist_class_ids?.length ? source.masterlist_class_ids : [source.masterlist_class_id];
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const rows = (await client.query('SELECT trainer,trainer_email FROM masterlist_table WHERE class_id=ANY($1::uuid[]) FOR UPDATE', [ids])).rows;
        if (!rows.length || rows.some(row => String(row.trainer || '').trim() || String(row.trainer_email || '').trim())) {
            await client.query('ROLLBACK');
            return false;
        }
        if (source.tms_run_uuid) {
            const run = (await client.query('SELECT assigned_trainer_id,assigned_trainer_name,assigned_trainer_email FROM course_run WHERE id=$1 FOR UPDATE', [source.tms_run_uuid])).rows[0];
            const assigned = (await client.query('SELECT 1 FROM course_run_trainer WHERE course_run_id=$1 LIMIT 1', [source.tms_run_uuid])).rows.length > 0;
            if (!run || assigned || run.assigned_trainer_id || String(run.assigned_trainer_name || '').trim() || String(run.assigned_trainer_email || '').trim()) {
                await client.query('ROLLBACK');
                return false;
            }
            const user = (await client.query('SELECT id,full_name,email FROM app_user WHERE lower(btrim(email))=$1 LIMIT 1', [trainer.email])).rows[0];
            const name = user?.full_name || trainer.name || trainer.email;
            const email = user?.email || trainer.email;
            await client.query('INSERT INTO course_run_trainer(course_run_id,trainer_id,trainer_name,trainer_email) VALUES($1,$2,$3,$4)', [source.tms_run_uuid, user?.id || null, name, email]);
            await client.query('UPDATE course_run SET assigned_trainer_id=$2,assigned_trainer_name=$3,assigned_trainer_email=$4,updated_at=now() WHERE id=$1', [source.tms_run_uuid, user?.id || null, name, email]);
        }
        await client.query('UPDATE masterlist_table SET trainer=$2,trainer_email=$3,updated_at=now() WHERE class_id=ANY($1::uuid[])', [ids, trainer.name || trainer.email, trainer.email]);
        await client.query('COMMIT');
        return true;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
}
