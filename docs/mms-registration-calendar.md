# MMS registration Calendar consolidation

> **2026-12-21:** the scheduler task `mms_registration_calendar` and the three-hour enrolment job are removed (no scheduled Google Calendar sync). The pipeline below runs only when `POST /api/external/mms-registration-calendar` is called.

Initial implementation deployed on 2 December 2026. The replacement task remains
disabled and the legacy writer retained pending acceptance. The 3 December
applicant-invitation update below is prepared locally and has not been deployed.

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

Generated titles use `[VIRTUAL]` only for Virtual sessions. Physical and Hybrid
sessions have no delivery label; their stored modes remain Physical and Hybrid.
The existing `WSQ -` prefix for TGS courses and `Day N -` numbering for multi-day
classes remain. For example, a Hybrid funded class uses `Day 1 - WSQ - Power Query`,
while a Virtual one uses `Day 1 - [VIRTUAL] WSQ - Power Query`.

The source feed uses no Gmail search or email parsing. An MMS receipt does not
create a learner account, formal enrolment, invoice or payment record.

## Safety and identity

- The priority is to create/reuse the course-run event and add the supplied
  application email. Schedule, mode, mapping and enrichment issues are warnings
  for human follow-up; they do not reject a received booking.
- Code, normalised course title and start date determine the durable class key,
  independently of hours, booking end date, delivery mode and enrichment IDs.
  Native and booking paths use the same key; old mappings/ownership are retained.
- Funded timing prefers live SSG sessions, spanning the first to last session per
  teaching day. When SSG is missing/unavailable or the run is not mapped, use
  booking details and leave Class ID blank. Do not upsert SSG or TMS source data.
  Exact booking day lists create one event per day; an uncertain range creates
  one provisional span. Missing hours create an all-day event. Details and review
  warnings remain recorded for staff. A usable start date and email are required.
- Physical/Virtual/Hybrid arrangements belong to TIA and need not tally with SSG.
  Preserve existing event delivery/venue settings. New events use available TIA
  class/booking details; an unknown mode is left unspecified, not invented.
- Group quantities invite the supplied booking address. The MMS Calendar feed
  exposes that address, while other consumers retain the old individual-only
  contract. P/TPG/K and other supported legacy feed codes can create provisional
  events. A transfer uses its current assignment; old-event removal is left for
  human rectification instead of blocking the new invitation.
- Reuse a valid durable mapping first. Otherwise choose the oldest-created
  matching code/title/class-start event, with event ID as a stable tie-breaker.
  Flag duplicate events without deleting them or withholding the invitation.
  Recurring matches read the actual parent start date. A mismatching mapping is
  flagged and the correct class event sought/created; run-label discrepancies on
  an otherwise matching event do not block adding a guest.
- Guest-only updates may attach an applicant to an existing matching event owned
  by another writer. They preserve its basic fields, notes and conferences. The
  paused operational-reconciliation project is not resumed.
- Inserts reserve deterministic IDs before Google writes. Failed inventories,
  unknown outcomes and conditional conflicts do not trigger blind duplicate
  inserts or invitation resends.
- SSG time corrections can update existing matching events; guest additions do
  not depend on reconciling independent class details. Native-only operations
  retain their source-fingerprint checks. Invitation processing uses the observed
  source snapshot without making another SSG outage a barrier to adding a guest.
  Conditional Google versions, complete guest inventory and readback remain required.
- Explicit cancellation removes only a recorded integration-added guest, after
  checking other MMS bookings and canonical native class membership. A missing
  source record, refund or unpaid balance is not an automatic withdrawal.
- Completed invitations with warnings are stored as applied and exposed in the
  status review list; they are not endlessly retried. New pending applications
  are selected before old errors/reviews, with current/future dates and recent
  source changes prioritised. Old correctable failures rotate by last attempt.
- Enrichment errors (including C1407) and conference conflicts are recorded in
  the run report as human-review outcomes, not basic invitation errors. Even a
  thrown enrichment failure cannot roll back applied invitations. Auxiliary
  spreadsheet failures remain separately pending.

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

`since` is the UTC sales-change cursor's starting point. The incremental scan
still has fixed page bounds. Receipts commit before their cursor advances.

The separate catch-up sweep requests the MMS Calendar feed's `upcoming` scan.
MMS filters its indexed booking dates before paging. It includes class starts
today or later in Asia/Singapore, using a verified current transfer assignment
when present. TMS checks the effective date again before queuing the page.
The sweep reads one page of at most 100 items per run and uses its own cursor.
The run report includes its status and page count under `catchUp`.

Deploy the MMS feed and booking-date migration first. Its worker backfills
existing bookings once and refreshes dates when order or assignment records
change. Check that an authenticated read-only `upcoming` request returns HTTP 200
before deploying TMS. While the index is unavailable, TMS reports catch-up for
review and continues the regular new/changed-booking feed. The old full-sweep
cursor is left unused.

`legacyWritersRetired=false` permits preview but blocks execution. Change it only
after recording the actual old-writer cutover for the exact Calendar scope.
The existing environment Calendar-write guard and provider sync toggle also apply.

For a staff-cancelled class, mark its exact mapped event IDs before removing the
events. The authenticated staff `PUT {"eventIds":[...]}` on the Calendar intake
endpoint records the cancellation on the event bindings and changes the
associated processed registrations to `cancelled`. Calendar intake skips the
cancelled class even if MMS sends an updated booking or the schedule gains
additional sessions. Each class is scoped by its booking identity and start date.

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

The feed tolerates absent optional transfer/registration tables. Current transfer
assignments supply retained session metadata when present; source warnings remain
visible without withholding a usable booking invitation.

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
5. Preview against real source/event data. Verify that each usable application
   gets a canonical event/guest operation even when enrichment needs review.
   Record duplicate/conflicting event details for human rectification, confirm
   fallback schedules and ensure existing guests, notes and Meet are preserved.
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

The 3 December identity/timing update still requires release and production preview.
The previous decision to keep old writers active until acceptance remains in force.
