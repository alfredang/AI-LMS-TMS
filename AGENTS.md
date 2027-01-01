# Automation investigations

Use `docs/automation-process-map.md` to locate native TMS entry points. Check
deployed code, scheduler settings, TMS/MMS routing and any external automation
owners before changing order intake, Calendar, email, courseware, grant or
enquiry processes. Record source and dated execution evidence separately.
Preserve schedules, deployments and business-process ownership unless the user
explicitly requests a change.

Repository architecture and existing operational conventions are in `CLAUDE.md`.

# SSG course-run writes

All TMS course-run publishing, editing, trainer and session changes, and deletion
go through `lib/ssg/api/course-api.ts`. Pass an explicit patch for the fields the
operation intends to change. Session operations carry only their targeted session
changes. The writer reads and preserves the live run before edits, and applies
Company Settings capacity defaults to publishes. Keep existing zero capacity
values on edits. The lint and build check rejects new direct SSG write endpoints.

# Google Calendar writes (31 December 2026)

Google Calendar follows saved Admin Calendar visibility, class details and guest
changes. Keep the existing statuses. A newly visible booking creates or reuses
the class event even when the stored status stays Pending. Repeated saves,
staff page loads, view filters and the calendar date passing cannot authorize
writes. Staff may ask for one class at a time to be compared again (Check Google
Calendar on the class in the Admin Calendar, lib/calendar/calendarRecheck.ts): it
saves a row in admin_calendar_recheck, the trigger queues that class, and the same
worker writes only what differs. It is the only other way in; never call it from a
job, a loop or a page load. Preserve historical events. The paused MMS cutover remains held.

Use lib/calendar/googleCalendarWriter.ts for every TMS Google event mutation.
Save business changes in TMS. Database triggers queue affected classes and the
worker compares the shared Admin Calendar display and managed guest addresses
with the last successful result. Keep new data sources covered by the watcher
and its tests. Never enqueue work by hand or add a second client, REST writer,
sync job or manual bypass. A change that fails every try is emailed to staff
(lib/calendar/stuckCalendarAlert.ts); never remove the alert. Use calendarReader or getCalendarReadClient for reads.
Run npm run check:calendar-writer and npm run test:class-status before submitting.

# Calendar class identity and timing (user rule, 3 December 2026)

For funded classes, matching course code, course title and class start date identify
the same run. Storefront/TMS/SSG hour differences and a different booking end date
do not by themselves identify a different run or block intake. Use live verified
SSG teaching dates and times for Calendar, spanning the first to last session each
day. Missing SSG sessions must fall back to booking details with Class ID blank;
unknown hours use an all-day event and an ambiguous date range uses one provisional
span. Do not invent teaching days. Physical/Virtual/Hybrid arrangements belong to
TIA and need not agree with SSG. Group quantities use the supplied booking email.
The goal is to create/reuse the run event and add the applicant, recording issues
for humans without withholding the invitation. Use the durable matching event,
otherwise choose a stable canonical code/title/start-date match and flag duplicates.
Enrichment failures must not undo invitations or requeue completed bookings.
Prioritise new pending applications over old exceptions. Preserve guests, RSVP,
notes and Meet; independent class details remain for human rectification.
The separately paused writer cutover remains held.

## Admin Calendar and Upcoming Classes

Use `loadAdminClassDays` in `lib/class/adminClassDays.ts` for both admin screens.
Change membership, storefront matching and display status once in the shared
loader and `lib/class/adminClassDisplay.ts`. Keep Upcoming's date window,
one-row-per-class grouping and explicit filters separate from eligibility.
Its default view and count include all shared statuses. Apply search, counts
and pagination to the combined results. Keep the dashboard and rescheduling
picker on their existing real-run-only path.

An unmatched booking defaults to Pending. Show the schedule reason without
a separate Provisional status. The Class Status and Class Type filters each
allow multiple selections. Use the same selections in the header and advanced
filters. Allow Pending, Cancelled and Unconfirmed through the shared status
control for unmatched bookings. Block Confirmed in the UI and on the server
without a course run. After the status is saved in TMS, both bookings and
numbered classes follow `manualCalendarAction`. Cancel the verified Google
event, restore its original status on reopening, and sync other active
changes. Keep guest notifications off. An intake retry must respect a
cancelled booking until a run matches. Use `bookingStatusCalendar.ts` for
booking keys. Keep those keys out of run, SSG, order and email writers.
Keep storefront-managed classes read-only.
Never persist a display status. Update `tests/admin-class-display.test.ts`
and run `npm run check:class-status` and `npm run test:class-status` with
the disposable PostgreSQL fixture when changing the shared rule.

# Manual class status changes

For staff changes to an existing class, use `ClassStatusControl` and its shared
confirmation dialog. Only `useClassStatus` calls `PUT /api/admin/class-status`.
The route delegates to `lib/class/classStatusService.ts`. Display the status
actually saved by PostgreSQL. A general edit must never resubmit class status.
Cancellation starts with SSG learner cancellation and attendee email both off.
Reactivation restores the Google event without re-enrolling learners. Releasing
trainers is a separate explicit action on View Class by Date.

This rule applies only to manual status changes. Keep registration, trainer
assignment, withdrawals, moves, automatic cancellation and restoration,
scheduler jobs and database triggers on their existing paths. They must never
depend on an interactive confirmation or inherit its optional actions. Changes
to those automations require separate system owner approval.

Do not add alternate writers, duplicate UI or bypass the validation script.
Update shared rules and tests together. Run `npm run check:class-status` and
`npm run test:class-status`. The full integration suite uses the disposable
PostgreSQL service in `.github/workflows/class-status.yml`.
