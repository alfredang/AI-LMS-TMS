import test from 'node:test';
import assert from 'node:assert/strict';
import { googleToTmsSyncAllowed, isFundedCourseCode, lmsHandlesStorefrontOrder } from '../lib/calendar/oneWayCalendarRule';

test('Google Calendar is one way by default: nothing is pulled into the TMS', () => {
  assert.equal(googleToTmsSyncAllowed({}), false);
  assert.equal(googleToTmsSyncAllowed({ CALENDAR_PULL_FROM_GOOGLE: 'false' }), false);
  assert.equal(googleToTmsSyncAllowed({ CALENDAR_PULL_FROM_GOOGLE: ' TRUE ' }), true);
});

test('WSQ, CASL and IBF courses carry a TGS code; a C code is non-WSQ', () => {
  assert.equal(isFundedCourseCode('TGS-2026067702'), true);
  assert.equal(isFundedCourseCode(' tgs-2024042306 '), true);
  assert.equal(isFundedCourseCode('C1468'), false);
  assert.equal(isFundedCourseCode(''), false);
  assert.equal(isFundedCourseCode(null), false);
});

test('a non-WSQ storefront order is left to the storefront unless a tenant hands it back', () => {
  assert.equal(lmsHandlesStorefrontOrder('C1468', {}), false);
  assert.equal(lmsHandlesStorefrontOrder('TGS-2026067702', {}), true);
  assert.equal(lmsHandlesStorefrontOrder('C1468', { MMS_CALENDAR_HANDLE_NON_WSQ: 'true' }), true);
  assert.equal(lmsHandlesStorefrontOrder('TGS-2026067702', { MMS_CALENDAR_HANDLE_NON_WSQ: 'false' }), true);
});
