import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pool from '../db';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import type { CalendarClient } from './calendarClient';
import { basicHash, emptyBasicResult, ensureBasicClassCalendar, type BasicCalendarClass, type BasicBinding, type BasicCalendarWriteOptions, type BasicSession } from './basicClassCalendar';
import { fetchSsgSessions } from '../ssg/syncRunSessions';
import { ssgCalendarSessions, calendarCourseTitle } from './ssgCalendarSchedule';

let schema: Promise<unknown> | undefined;
export function ensureMmsCalendarSchema() {
  return schema ||= readFile(path.join(process.cwd(), 'database/migrations/create_mms_calendar_intake.sql'), 'utf8')
    .then(sql => pool.query(sql)).catch(error => { schema = undefined; throw error; });
}

export async function writeBasicCalendar(input: BasicCalendarClass, client: CalendarClient,
  options: BasicCalendarWriteOptions = {}) {
  if (!options.dryRun) await ensureMmsCalendarSchema();
  // Same lock used by the legacy attendee/description helpers for native runs.
  const lock = `class-cal:${input.lmsRunId || input.key}`;
  const db = await pool.connect();
  const warnings:string[]=[];
  try {
    await db.query('SELECT pg_advisory_lock(hashtext($1))', [lock]);
    // A later intake retry must not recreate an event after a manual booking cancellation.
    // Native runs retain their own lifecycle once matched.
    if (input.registrationFirst && !input.lmsRunId && input.courseCode.startsWith('TGS-')) {
      const { bookingStatuses } = await import('../class/bookingClassStatus');
      if ((await bookingStatuses([input.key], db)).get(input.key) === 'Cancelled') {
        return { ...emptyBasicResult(), suppressedSessionKeys: input.sessions.map(s => s.key) };
      }
    }
    // Two course runs of one course can start on the same day (a day class and an evening class), and the
    // class key is course + start date. A run whose key is held by another run's events files its own
    // under a key of its own, so neither run reads or replaces the other's event.
    if (!input.registrationFirst && input.lmsRunId && input.courseRunId && (await db.query(`SELECT 1 FROM calendar_class_event b
        JOIN course_run_calendar_event m ON m.google_event_id=b.event_id
        WHERE b.calendar_id=$1 AND b.class_key=$2 AND m.course_run_id<>$3 LIMIT 1`,
        [client.calendarId, input.key, input.lmsRunId])).rowCount) {
      input = { ...input, key: `${input.key}:run:${input.courseRunId}` };
    }
    const cancelled = await db.query(`SELECT 1 FROM calendar_class_event
      WHERE calendar_id=$1 AND class_key=$2 AND manual_cancelled_at IS NOT NULL LIMIT 1`, [client.calendarId, input.key]);
    if (cancelled.rowCount) return { ...emptyBasicResult(), suppressedSessionKeys: input.sessions.map(session => session.key) };
    const checkSource=async()=>{
      if (input.registrationFirst && input.lmsRunId && (options.restoring || input.tentativeBooking)) {
        return !!(await db.query(`SELECT 1 FROM course_run
          WHERE id = $1 AND is_deleted IS NOT TRUE AND class_status IS DISTINCT FROM 'Cancelled'
            AND ($2::date IS NULL OR start_date = $2::date)`, [input.lmsRunId, input.tentativeBooking ? input.classStartDate : null])).rowCount;
      }
      if (!input.lmsRunId || input.registrationFirst) return true;
      const fresh=await loadBasicLmsClass(input.lmsRunId);
      return !!input.sourceFingerprint && fresh?.sourceFingerprint===input.sourceFingerprint;
    };
    if (!await checkSource()) throw new Error('class_source_changed');
    if (options.missingDates) {
      const days = await db.query<{ date: string }>(
        `SELECT DISTINCT start_date AS date FROM course_session
         WHERE course_run_id = $1 AND deleted IS NOT TRUE AND start_date = ANY($2::text[])`,
        [input.lmsRunId, [...options.missingDates].map(date => date.replace(/-/g, ''))],
      );
      const stillScheduled = new Set(days.rows.map(row => `${row.date.slice(0, 4)}-${row.date.slice(4, 6)}-${row.date.slice(6, 8)}`));
      options = { ...options, missingDates: stillScheduled };
    }
    const result = await ensureBasicClassCalendar(input, {
      calendarId: client.calendarId, events: client.calendar.events,
      binding: async session => {
        // Dry-run requires the migration to have been applied by deployment; it performs no DDL.
        const bound = (await db.query(`SELECT b.event_id,b.owned,b.schedule_hash,b.basic_snapshot,b.class_key,b.manual_cancelled_at,
          (SELECT base_event_id FROM course_run_calendar_event WHERE google_event_id=b.event_id) AS base_event_id
          FROM calendar_class_event b WHERE calendar_id=$1 AND class_key=$2 AND session_key=$3`,
          [client.calendarId, input.key, session.key])).rows[0];
        if (bound) return { eventId: bound.event_id, owned: bound.owned, scheduleHash: bound.schedule_hash, snapshot: bound.basic_snapshot || undefined,
          owner:basicHash([client.calendarId,bound.class_key]),manuallyCancelled:!!bound.manual_cancelled_at,seriesId:bound.base_event_id || undefined };
        if (!input.lmsRunId) return null;
        // A day whose own record is missing is still the class's when another day of the run has one.
        const old = (await db.query(`SELECT ce.google_event_id,ce.base_event_id,be.owned,
          COALESCE(be.class_key,(SELECT b2.class_key FROM course_run_calendar_event m2
            JOIN calendar_class_event b2 ON b2.calendar_id=$3 AND b2.event_id=m2.google_event_id
            WHERE m2.course_run_id=ce.course_run_id AND m2.base_event_id=ce.base_event_id ORDER BY b2.updated_at DESC LIMIT 1)) AS class_key,be.schedule_hash,be.basic_snapshot,be.manual_cancelled_at FROM course_run_calendar_event ce
          LEFT JOIN calendar_class_event be ON be.calendar_id=$3 AND be.event_id=ce.google_event_id
          WHERE ce.course_run_id=$1 AND ce.event_date=$2::date`, [input.lmsRunId, input.movedDays?.[session.date] || session.date,client.calendarId])).rows[0];
        return old ? { eventId: old.google_event_id, owned:!!old.owned, scheduleHash:old.schedule_hash || '',snapshot:old.basic_snapshot || undefined,
          owner:old.class_key?basicHash([client.calendarId,old.class_key]):undefined,manuallyCancelled:!!old.manual_cancelled_at,seriesId:old.base_event_id || undefined } : null;
      },
      known: async eventId => {
        const row = (await db.query(`SELECT b.class_key,b.owned,b.schedule_hash,b.basic_snapshot,b.manual_cancelled_at
          FROM calendar_class_event b WHERE b.calendar_id=$1 AND b.event_id=$2
            AND NOT EXISTS (SELECT 1 FROM course_run_calendar_event m WHERE m.google_event_id=b.event_id AND m.course_run_id::text<>$3)`,
          [client.calendarId, eventId, input.lmsRunId || ''])).rows[0];
        return row ? { eventId, owned: !!row.owned, scheduleHash: row.schedule_hash || '', snapshot: row.basic_snapshot || undefined,
          owner: basicHash([client.calendarId, row.class_key]), manuallyCancelled: !!row.manual_cancelled_at } : null;
      },
      separate: async events => {
        const start = input.classStartDate || input.sessions.map(s => s.date).sort()[0];
        const { rows } = await db.query<{ run: string; same_start: boolean; events: string[] }>(`SELECT cr.course_run_id AS run,
            cr.start_date::date=$2::date AS same_start,
            ARRAY(SELECT m.google_event_id FROM course_run_calendar_event m WHERE m.course_run_id=cr.id) AS events
          FROM course_run cr WHERE cr.course_run_id=ANY($1::text[]) AND cr.is_deleted IS NOT TRUE
            AND cr.start_date IS NOT NULL AND cr.class_status::text IS DISTINCT FROM 'Cancelled'`,
          [[...new Set(events.flatMap(event => event.runs))], start]);
        const separate = (id: string, run: string) => rows.some(row => row.run === run && (!row.same_start || row.events.includes(id)));
        return new Set(events.filter(event => event.runs.every(run => separate(event.id, run))).map(event => event.id));
      },
      save: async (session: BasicSession, binding: BasicBinding) => {
        await db.query('BEGIN');
        try {
          const oldDay = input.movedDays?.[session.date];
          if (oldDay && input.lmsRunId) {
            await db.query(`UPDATE course_run_calendar_event SET event_date=$2,updated_at=now()
              WHERE course_run_id=$1 AND event_date=$3 AND google_event_id=$4`,
              [input.lmsRunId,session.date,oldDay,binding.eventId]);
            await db.query(`UPDATE calendar_class_event SET session_key=$2,updated_at=now()
              WHERE calendar_id=$1 AND session_key=$3 AND event_id=$4`,
              [client.calendarId,session.key,oldDay,binding.eventId]);
          }
          const prior=(await db.query('SELECT class_key,session_key FROM calendar_class_event WHERE calendar_id=$1 AND event_id=$2 FOR UPDATE',[client.calendarId,binding.eventId])).rows[0];
          if(!prior || prior.class_key===input.key && prior.session_key===session.key) {
          await db.query(`INSERT INTO calendar_class_event(calendar_id,class_key,session_key,event_id,owned,schedule_hash,basic_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
            ON CONFLICT(calendar_id,class_key,session_key) DO UPDATE SET event_id=EXCLUDED.event_id,owned=EXCLUDED.owned,schedule_hash=EXCLUDED.schedule_hash,basic_snapshot=EXCLUDED.basic_snapshot,updated_at=now()`,
          [client.calendarId, input.key, session.key, binding.eventId, binding.owned, binding.scheduleHash, JSON.stringify(binding.snapshot || null)]);
          } else {
            warnings.push('existing_binding_retained');
            // Retain the old class key/owner, but advance a verified snapshot so
            // subsequent native updates do not mistake our own time correction for a manual edit.
            if(binding.snapshot && binding.owner===basicHash([client.calendarId,prior.class_key])) {
              await db.query('UPDATE calendar_class_event SET schedule_hash=$3,basic_snapshot=$4::jsonb,updated_at=now() WHERE calendar_id=$1 AND event_id=$2',
                [client.calendarId,binding.eventId,binding.scheduleHash,JSON.stringify(binding.snapshot)]);
            }
          }
          if (input.lmsRunId) {
            const sameDay = input.sessions.filter(s => s.date === session.date);
            if (sameDay.length !== 1) throw new Error('multiple_sessions_require_mapping_review');
            const existing = (await db.query('SELECT google_event_id FROM course_run_calendar_event WHERE course_run_id=$1 AND event_date=$2::date FOR UPDATE', [input.lmsRunId, session.date])).rows[0];
            if (existing && existing.google_event_id !== binding.eventId) {
              if (binding.replacesEventId && existing.google_event_id === binding.replacesEventId) {
                await db.query(`UPDATE course_run_calendar_event SET google_event_id=$3,base_event_id=$4,updated_at=NOW()
                  WHERE course_run_id=$1 AND event_date=$2::date`, [input.lmsRunId, session.date, binding.eventId, binding.seriesId || null]);
              } else {
                if(!input.registrationFirst)throw new Error('native_calendar_mapping_conflict');
                warnings.push('native_mapping_for_human_review');
              }
            }
            await db.query(`INSERT INTO course_run_calendar_event(course_run_id,event_date,google_event_id,base_event_id)
              VALUES($1,$2::date,$3,$4) ON CONFLICT DO NOTHING`, [input.lmsRunId, session.date, binding.eventId, binding.seriesId || (binding.eventId.includes('_') ? binding.eventId.split('_')[0] : null)]);
          }
          await db.query('COMMIT');
        } catch (error) { await db.query('ROLLBACK'); throw error; }
      },
    }, options);
    if (!await checkSource()) { result.errors++; result.reasons.push('class_source_changed_after_write'); }
    result.warnings=[...new Set([...result.warnings,...warnings])];
    return result;
  } finally { await db.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]).catch(() => {}); db.release(); }
}

/** Every code the course has had. The history table is optional: a tenant may never have created it. */
async function courseCodes(row: { course_id?: string; first_code?: string; renewed_code?: string }): Promise<string[]> {
  const kept = (await pool.query(`SELECT to_regclass('public.course_code_history') IS NOT NULL AS kept`)).rows[0]?.kept === true;
  const earlier = kept && row.course_id
    ? (await pool.query<{ code: string }>('SELECT code FROM course_code_history WHERE course_id=$1', [row.course_id])).rows.map(h => h.code) : [];
  return [...new Set([row.first_code, row.renewed_code, ...earlier].map(code => (code || '').trim().toUpperCase()).filter(Boolean))];
}

/** Funded Calendar timing comes from live SSG, independently of local/storefront hours. */
export async function loadBasicLmsClass(runId: string): Promise<BasicCalendarClass | null> {
  const row = (await pool.query(`SELECT cr.id,cr.course_run_id,c.title,${RUN_COURSE_CODE_SQL} AS course_code,to_jsonb(cr) meta,
      c.id AS course_id,to_jsonb(c)->>'course_code' AS first_code,to_jsonb(c)->>'new_course_code' AS renewed_code
    FROM course_run cr JOIN course c ON c.id=cr.course_id
    WHERE (cr.id::text=$1 OR cr.course_run_id=$1) AND cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text,'')<>'Cancelled'`, [runId])).rows[0];
  if (!row) return null;
  let mmsClassId: string | undefined;
  if (/^C\d+$/.test(row.course_code || '')) {
    const linked = (await pool.query("SELECT to_regclass('public.mms_sync_source') AS present")).rows[0]?.present;
    const matches = linked ? (await pool.query(`SELECT target_result->>'class_id' AS class_id FROM mms_sync_source
      WHERE tms_run_uuid=$1 AND course_code=$2 AND target_result->>'class_id' IS NOT NULL`, [row.id,row.course_code])).rows : [];
    const ids = [...new Set(matches.map(r=>r.class_id as string))];
    if (ids.length !== 1 || !/^(?:C|[A-Z]{2})\d{6,}$/.test(ids[0])) throw new Error('mms_class_mapping_required');
    mmsClassId = ids[0];
  }
  const usesSsgSchedule = /^TGS-\d+$/.test(row.course_code || '');
  const mode = /hybrid/i.test(row.meta.class_type || '') ? 'Hybrid' : /virtual|online/i.test(row.meta.class_type || '') ? 'Virtual' : 'Physical';
  let sessions: BasicSession[];
  if (usesSsgSchedule) {
    if (!/^\d+$/.test(row.course_run_id || '')) throw new Error('ssg_run_identity_required');
    let source;
    try { source = await fetchSsgSessions(row.course_run_id, row.course_code); }
    catch { throw new Error('ssg_sessions_unavailable'); }
    if (!source.ok) throw new Error('ssg_sessions_unavailable');
    sessions = ssgCalendarSessions(source.sessions, mode, row.meta.venue_building || '');
    const start = String(row.meta.start_date || '').slice(0,10);
    if (sessions[0].date !== start) throw new Error('ssg_run_start_date_conflict');
  } else {
    const rows = (await pool.query(`SELECT start_date::text date,start_time,end_time FROM course_session
      WHERE course_run_id=$1 AND deleted IS NOT TRUE ORDER BY start_date,start_time`, [row.id])).rows;
    const days = new Map<string, BasicSession>();
    for (const session of rows) {
      const raw = String(session.date || '').replace(/-/g, '');
      const date = /^\d{8}$/.test(raw) ? `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)}` : '';
      const startTime = String(session.start_time || '').slice(0,5), endTime = String(session.end_time || '').slice(0,5);
      if (!date || !startTime || !endTime) throw new Error('session_schedule_requires_review');
      const old = days.get(date);
      days.set(date, { key: date, date, startTime: old && old.startTime < startTime ? old.startTime : startTime,
        endTime: old && old.endTime > endTime ? old.endTime : endTime, mode, venue: row.meta.venue_building || '' });
    }
    if (!days.size) throw new Error('session_schedule_requires_review');
    sessions = [...days.values()];
  }
  return { key: `class:${basicHash([row.course_code.toUpperCase(),calendarCourseTitle(row.title),String(row.meta.start_date || '').slice(0,10)])}`, lmsRunId: row.id, courseRunId: row.course_code.startsWith('TGS-') && /^\d+$/.test(row.course_run_id || '') ? row.course_run_id : undefined, mmsClassId,
    courseCode: row.course_code, courseCodeAliases: await courseCodes(row),
    title: row.title, canUpdateBasicFields:true, usesSsgSchedule,
    sourceFingerprint:basicHash([row.id,row.course_code,row.title,row.course_run_id,mmsClassId,sessions]),sessions };
}
