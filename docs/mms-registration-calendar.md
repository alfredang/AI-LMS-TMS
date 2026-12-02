# MMS registration Calendar consolidation

Implementation prepared locally on 2 December 2026. No production deployment,
Google trigger change, live Calendar mutation or real-recipient message was made.

## Behaviour

`mms_registration_calendar` is a default-disabled scheduler task at `*/30 * * * *`
in the scheduler's existing Asia/Singapore timezone. The existing three-hour
enrolment job also invokes the same pipeline as a recovery pass and retains its
SSG import responsibilities.

One invocation reads MMS registrations, commits validated source receipts and
cursors, resolves classes, writes basic events through `ensureClassCalendarEvent`,
then immediately runs `syncExistingCalendarCourseInfo`. The existing enrichment
and Meet rules are unchanged. `calendarUpdatedFooter` still only formats text.

There is one event-insert implementation in `lib/calendar/basicClassCalendar.ts`.
DA/CA entry points retain their public function signatures, application checks
and cancellation options, and delegate Calendar work to shared helpers. The
three-hour SSG attendee path also uses the shared engine instead of fuzzy titles.

The source feed uses no Gmail search or email parsing. An MMS receipt does not
create a learner account, formal enrolment, invoice or payment record.

## Safety and identity

- Funded bookings require one verified LMS run, compatible date-specific course
  code, and exact agreement with its teaching-day schedule. Code renewals use the
  existing course-code resolver.
- C bookings use exact product/date/time identity and a verified MMS class/event
  reference where available. Existing MMS-to-LMS links resolve to the same LMS
  class key. Native C callers without a verified MMS class link are held.
- LMS sessions on the same teaching date retain the existing one-event-per-day
  contract, spanning the earliest start and latest finish. No dates are invented
  from a range. Ambiguous or incomplete schedules remain review items.
- Group quantities, missing individual emails, unsupported P/TPG/K codes,
  conflicting identities and transferred bookings remain explicit review items.
  The Calendar feed purpose includes these legacy code patterns so they are not
  silently dropped. This does not implement their automatic class mapping.
- Bound events are reused. Adoption requires an unambiguous verified reference or
  course-code/time match. Existing RSVP, manual guests, notes and conferences are
  preserved. Operational managed blocks and another class writer's ownership
  are protected.
- Inserts reserve deterministic IDs before Google writes. Failed inventories,
  unknown outcomes and conditional conflicts do not trigger blind duplicate
  inserts or invitation resends.
- Owned basic fields can follow an authoritative change only when the remote
  fields still match their saved prior snapshot. Individual booking choices
  cannot change shared class delivery/venue settings. Independent edits are held.
  Native source fingerprints are checked under the class lock and after writes.
- Explicit cancellation removes only a recorded integration-added guest, after
  checking other MMS bookings and canonical native class membership. A missing
  source record, refund or unpaid balance is not an automatic withdrawal.
- Historical receipts are visible review items. A booking that changes class
  identity is held for review instead of rescheduling a shared class.

## Private configuration

Set `MMS_REGISTRATION_CALENDAR_ENABLED=true` only on the intended server. Its
private file defaults to `config/mms-calendar.private.json`; override with
`MMS_CALENDAR_CONFIG_FILE`. Git, Docker build contexts and standalone tracing
exclude this filename pattern. Do not put credentials in command arguments.

Illustrative structure only; do not commit a filled copy:

```json
{
  "baseUrl": "https://mms.example.com",
  "apiKey": "<independent read-only MMS feed credential>",
  "target": {
    "providerId": "<configured provider>",
    "siteKey": "<configured site>",
    "storeId": 1,
    "countryCode": "SG"
  },
  "since": "2026-12-01 00:00:00",
  "calendarId": "<exact intended Google Calendar ID>",
  "physicalVenue": "<verified normal venue>",
  "venueOverrides": { "C123": "<verified course-specific venue>" },
  "legacyWritersRetired": false,
  "notify": true,
  "mailerSpreadsheetId": "<existing spreadsheet ID, when retaining this output>",
  "mailerSheetName": "MailerLite Emails",
  "alertRecipients": ["<verified operations email>"]
}
```

`since` is a UTC sales-change timestamp, not the course start date. Set it from
the reviewed cutover/backfill scope. The incremental scan has fixed page bounds;
an independent, bounded daily item sweep catches changes to old/native facts.
Receipts are committed before their cursor advances.

`legacyWritersRetired=false` permits preview but blocks execution. Change it only
after recording the actual old-writer cutover for the exact Calendar scope.
The existing environment Calendar-write guard and provider sync toggle also apply.

## API and reports

Authenticated Admin/Developer sessions or the existing authorized service-key
mechanism may call `/api/external/mms-registration-calendar`:

- `GET`: latest run reports and up to 100 review/error items; performs no schema
  creation, source collection, Calendar operation or mail delivery.
- `POST {"dryRun":true}`: preview. Omitted `dryRun` also means preview.
- `POST {"dryRun":false}`: execution, subject to all independent server gates.

Apply `database/migrations/create_mms_calendar_intake.sql` as part of deployment
before previewing. Preview requires the receipt/binding tables to exist; it never
creates them or advances progress.

Reports distinguish event counts, attendee changes, reviews/errors, existing
enrichment outcomes and auxiliary delivery outcomes. Detailed integration data
stays in the server ledger; the status endpoint does not export raw receipts or
credentials. Failed combined jobs are recorded as failed by the scheduler.

## Auxiliary outputs

Successful received registrations queue unique emails in
`mms_calendar_email_output`. With the existing spreadsheet configured, a separate
delivery helper reads the sheet, appends only absent addresses, and verifies the
result. An uncertain append is subsequently read/reviewed, never blindly resent.
Without spreadsheet configuration the durable queue remains pending; this is
not a direct MailerLite API integration.

Optional native alerts use the established email service with transport retry
disabled and a stable incident/message identity. A send attempt is recorded
before transport; uncertain outcomes are held. Configure the existing operations
recipients explicitly or agree retirement of the legacy email alerts. No email
is used as an intake source.

## MMS package

The isolated MMS branch contains the read-only feed/model/controller, its fixed
exception/contract dependencies, the default-off configuration migration and a
Calendar-specific writer fence. It is independent of the paused registration
creation/transfer project and does not deploy those write endpoints.

Required MMS configuration:

- `MMS_COUNTRY_CODE=SG`, `MMS_REGISTRATION_FEED_ENABLED=1`.
- `mmd/tms_registration/feed_enabled`, independent `feed_api_key`, matching
  `provider_id`, `site_key` and `store_id`. The feed key must differ from a live
  registration write key.
- At the reviewed writer cutover: `mmd/gcal_sync/lms_owns_calendar=1` and
  `mmd/gcal_sync/lms_owned_calendar_id=<exact target ID>`. The fence applies to
  direct/manual calls as well as cron. A different Calendar keeps its owner;
  an activated fence with no Calendar ID is held.

The feed tolerates absent optional transfer/registration tables. It uses those
facts when present, and holds transferred/conflicting registrations for review.

## Cutover and rollback checklist

1. Review the isolated branches and include every new dependency. Reconcile
   existing unrelated work instead of replacing either main checkout.
2. Verify deployed code, current source coverage, actual Google triggers,
   native scheduler state, MMS class writer and any other same-scope writers.
   The Google source registry alone does not prove trigger ownership.
3. Deploy the additive read/feed and receipt/binding schema with all new writers
   disabled. The consolidated DA/CA/native helpers take effect on application
   deployment, so use the existing `ENABLE_CALENDAR_WRITES=false` guard during
   read-only validation and record its previous value. The new intake task and
   its independent execution gate stay off. Verify actual Magento routing and model instantiation on staging;
   local SQL/controller fixtures are not a complete Magento boot test.
4. Provision server-side credentials and explicit provider/store/Calendar scope.
   Validate venues, group handling, all legacy course-code categories, existing
   event adoption, auxiliary outputs and alert recipients. Retain course-specific
   venues through explicit overrides where the source has no selected venue.
   Confirm the owner of virtual C-course rooms: the unchanged enrichment process
   creates Meet only for verified numeric Course Run IDs.
5. Preview against real source/event data. Resolve duplicate/conflicting event
   matches and document review dispositions. Compare actual session times.
6. Record and disable the old `detectNewOrders` and historical sweep writers for
   the pilot scope, and activate the matching MMS writer fence. Do not remove
   source or archive the project yet. Trigger changes require their own access.
7. Set the verified ownership flag in the new private configuration and enable
   the 30-minute task, restoring the recorded native Calendar-write setting only
   after old-writer ownership is switched. Monitor reports, guest/RSVP preservation, first invitations,
   enrichment, pending Meet requests and uncertain auxiliary deliveries.
8. Archive the old Google project and remove unused helpers only when complete
   coverage and all ancillary-output dispositions are established.

Rollback: disable the new task and its execution gate first; reconcile any
uncertain Google/mail/sheet effects, retain all mappings/receipts and existing
events, then restore only the recorded previous writer configuration for that
scope. Do not blindly replay invitations or turn on every old writer.

Production publication, deployment and trigger operations have not been done.
