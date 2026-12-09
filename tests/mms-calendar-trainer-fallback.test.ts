import test from 'node:test';
import assert from 'node:assert/strict';

const Module = require('node:module');
const originalLoad = Module._load;
const originalFetch = globalThis.fetch;
const attendees = [{ email: 'trainer@example.com' }];
const eventReads: string[] = [];
Module._load = function (name: string, parent: unknown, ...rest: unknown[]) {
    const resolved = Module._resolveFilename(name, parent);
    if (String(resolved).endsWith('calendarClient.ts')) return { getCalendarReadClient: async () => ({ calendarId: 'test-calendar', calendar: { events: { get: async ({ eventId }: { eventId: string }) => {
        eventReads.push(eventId);
        return { data: { status: 'confirmed', attendees } };
    } } } }) };
    return originalLoad.call(this, name, parent, ...rest);
};
const { calendarTrainerFallback, saveCalendarTrainer } = require('../lib/mmsSync/calendarTrainerFallback');
Module._load = originalLoad;

const source = { masterlist_class_id: '00000000-0000-0000-0000-000000000001', masterlist_class_ids: [], tms_run_uuid: null };
let tmsMatches: unknown[] = [];
let mmsMatches: unknown[] = [];
const db = { query: async (sql: string) => ({ rows: sql.includes('SELECT DISTINCT calendar_event_id')
    ? [{ calendar_event_id: 'exact-event_2099-12-10' }] : tmsMatches }) };

test('Calendar fallback uses exact event and either registered trainer list', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ success: true, trainers: mmsMatches }), { status: 200 });
    try {
        tmsMatches = [];
        mmsMatches = [{ email: 'trainer@example.com', name: 'MMS Trainer' }];
        assert.deepEqual((await calendarTrainerFallback(db, source, 'https://mms.example/import', 'synthetic')).trainer,
            { email: 'trainer@example.com', name: 'MMS Trainer' });
        assert.deepEqual(eventReads, ['exact-event']);

        tmsMatches = [{ match_email: 'trainer@example.com', email: 'trainer@example.com', name: 'TMS Trainer' }];
        mmsMatches = [];
        assert.equal((await calendarTrainerFallback(db, source, 'https://mms.example/import', 'synthetic')).trainer?.name, 'TMS Trainer');

        attendees.push({ email: 'second@example.com' });
        mmsMatches = [{ email: 'second@example.com', name: 'Second Trainer' }];
        assert.match((await calendarTrainerFallback(db, source, 'https://mms.example/import', 'synthetic')).warning, /Multiple registered trainers/);
    } finally { globalThis.fetch = originalFetch; attendees.splice(1); }
});

test('Calendar fallback fills blank Master List rows without replacing them', async () => {
    const statements: string[] = [];
    const connection = { query: async (sql: string) => {
        statements.push(sql);
        return { rows: sql.startsWith('SELECT trainer,trainer_email') ? [{ trainer: null, trainer_email: null }] : [] };
    }, release() {} };
    const changed = await saveCalendarTrainer({ connect: async () => connection }, source,
        { email: 'trainer@example.com', name: 'Trainer' });
    assert.equal(changed, true);
    assert.ok(statements.some(sql => sql.startsWith('UPDATE masterlist_table SET trainer=')));
    assert.ok(statements.includes('COMMIT'));
});
