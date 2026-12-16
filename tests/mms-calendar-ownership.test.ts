import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarOwnedCourse, calendarEventOwnedByMms, skipMmsEventInMasterList } from '../lib/mmsSync/calendarOwnership';
import { buildSnapshot } from '../lib/mmsSync/source';
import { reconcileMmsRegistrations } from '../lib/mmsSync/reverseRegistration';

test('Calendar cutover is explicit, course scoped and excludes funded courses', () => {
    const previous = process.env.MMS_CALENDAR_OWNED_COURSES;
    try {
        delete process.env.MMS_CALENDAR_OWNED_COURSES;
        assert.equal(calendarOwnedCourse('C1063'), false);
        process.env.MMS_CALENDAR_OWNED_COURSES = 'C1063';
        assert.equal(calendarOwnedCourse(' c1063 '), true);
        assert.equal(calendarOwnedCourse('C1064'), false);
        assert.equal(calendarEventOwnedByMms('Course Code: C1063\nMMS Class ID: C004128'), true);
        assert.equal(calendarEventOwnedByMms('C1063'), true);
        assert.equal(calendarEventOwnedByMms('MMS Class ID: C004128'), false);
        assert.equal(calendarEventOwnedByMms('Course Code: C1063\nCourse Code: C1064'), false);
        process.env.MMS_CALENDAR_OWNED_COURSES = 'C*';
        assert.equal(calendarOwnedCourse('C1064'), true);
        assert.equal(calendarOwnedCourse('TGS-123'), false);
        assert.equal(calendarOwnedCourse('M1063'), false);
    } finally {
        if (previous === undefined) delete process.env.MMS_CALENDAR_OWNED_COURSES;
        else process.env.MMS_CALENDAR_OWNED_COURSES = previous;
    }
});

test('Calendar ownership prevents snapshot reads and reverse registration writes', async () => {
    const previous = process.env.MMS_CALENDAR_OWNED_COURSES;
    process.env.MMS_CALENDAR_OWNED_COURSES = 'C1063';
    const db = { query() { throw new Error('TMS database must not be read for this class'); }, connect() { throw new Error('TMS database must not be written for this class'); } } as any;
    const source = { course_code: 'C1063', masterlist_class_id: 'test' } as any;
    try {
        await assert.rejects(buildSnapshot(db, source), /snapshot delivery is discontinued/);
        assert.deepEqual(await reconcileMmsRegistrations(db, source, [{ email: 'native@example.com' }]), { added: 0, existing: 0, pending: 0 });
    } finally {
        if (previous === undefined) delete process.env.MMS_CALENDAR_OWNED_COURSES;
        else process.env.MMS_CALENDAR_OWNED_COURSES = previous;
    }
});

test('the Master List skips new C-course Google events outside the legacy course list', () => {
    const previousScope = process.env.MMS_CALENDAR_OWNED_COURSES;
    const previousOverride = process.env.MMS_CALENDAR_HANDLE_NON_WSQ;
    try {
        process.env.MMS_CALENDAR_OWNED_COURSES = 'C1063';
        delete process.env.MMS_CALENDAR_HANDLE_NON_WSQ;
        assert.equal(skipMmsEventInMasterList('Course Code: C1871\nClass ID (Course Run ID): C004196'), true);
        assert.equal(skipMmsEventInMasterList('Course Code: TGS-2023036653'), false);
        process.env.MMS_CALENDAR_HANDLE_NON_WSQ = 'true';
        assert.equal(skipMmsEventInMasterList('Course Code: C1871'), false);
        assert.equal(skipMmsEventInMasterList('Course Code: C1063'), true);
    } finally {
        if (previousScope === undefined) delete process.env.MMS_CALENDAR_OWNED_COURSES;
        else process.env.MMS_CALENDAR_OWNED_COURSES = previousScope;
        if (previousOverride === undefined) delete process.env.MMS_CALENDAR_HANDLE_NON_WSQ;
        else process.env.MMS_CALENDAR_HANDLE_NON_WSQ = previousOverride;
    }
});
