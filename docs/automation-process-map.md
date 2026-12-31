# TMS automation inspection map

Use this map to start investigations, then establish actual account, country,
course scope, enabled state and freshness from source and live configuration.
Rows describe candidate implementations, not verified active ownership. Optional
operational-worker modules may be present in a development checkout before they
are deployed; check that each referenced module exists in the deployed revision.
Inspect external systems through their owners when the process or dependencies
point to them, including Google Apps Script and n8n.

| Business action | Native code to inspect | External automation search terms |
|---|---|---|
| Calendar creation and learner guests | `lib/calendar/googleCalendarWriter.ts` dispatches saved Admin Calendar changes to funded, booking and storefront handlers. | Add Orders to Calendar, detectNewOrders, Calendar.Events |
| Manual class sessions | `CreateNewClassView.tsx` checks `/api/admin/course-session-patterns` for same-course schedules. The shared SSG writer publishes the staff-reviewed sessions. The form reads them back through `/api/admin/class-sessions`. | TMS staff entry |
| Staff tentative corporate bookings | `pages/api/admin/tentative-classes.ts` saves the booking. A visible booking reaches Google through the shared watcher. | TMS staff entry |
| MMS application invitations (prepared 3 December update; cutover held) | `lib/calendar/mmsCalendarService.ts`, `mmsCalendarResolution.ts`, `basicClassCalendar.ts`; booking email is exposed by MMS `TmsRegistrationFeed.php` for Calendar-purpose reads | Add Orders to Calendar; `detectNewOrders`; old writer remains retained pending cutover. New rules prefer SSG timing, fall back to booking events and record enrichment issues without withholding guests. |
| Calendar editing, reschedules and cancellations | `lib/calendar/calendarDisplaySync.ts` applies saved day and guest changes. The shared writer also dispatches cancellations and reopening. | Calendar.Events.patch, Calendar.Events.update |
| Manual class status | `ClassStatusControl` → `PUT /api/admin/class-status` → `lib/class/classStatusService.ts` → `updateAdminClassRun`. Explicit cancellation options use the existing SSG enrolment and schedule email services. | Authenticated TMS staff only. Automated triggers, MMS and the scheduler remain separate. |
| Restore a cancelled TMS class | The writer routes a saved reopening to the original event through `restoreClassCalendarEvents` for funded runs. | TMS status transition |
| New registration for a cancelled class | `lib/class/reopenForRegistration.ts` sets the existing funded run to Pending on a new registration and invokes the same Google restore. The order and application workers continue normally. | TMS registration intake |
| Trainer assignment and Calendar invitations | `lib/calendar/adminCalendarProjection.ts` resolves the assigned trainer. `confirmTrainerOnCalendar.ts` checks the result. | `addGuest`, `removeGuest`, trainer, invite |
| Course confirmations and reminders | `lib/scheduler/scheduler.ts`, relevant `/api/external/` task route and configured email template | Course Confirmation Email; First Reminder; `sendEmail`, `GmailApp`, `MailApp` |
| Courseware and Meet details | `lib/calendar/courseInfoRefresh.ts` (description refresh creates/reuses one Meet per verified SSG run or MMS class ID), `lib/calendar/ensureClassCalendarEvent.ts`, `pages/api/external/auto-send-courseware-attendance.ts`, `lib/learner/coursewareEmailTemplate.ts`, `lib/learner/coursewareMasterTemplate.ts` | Add Orders to Calendar; Courseware Delivery Automation; Google Meet Details to Learners; `conferenceData`, `sendEmail` |
| Registration intake and enrolment | `lib/directApplicationAutomation.ts`, `lib/autoEnrolDirectApplications.ts`, `lib/autoEnrolCompanyApplications.ts`, `lib/mmsSync/`, `lib/registration/` | Auto Create Enrolment; Enrolment; Direct Applications Email Automation; `UrlFetchApp`, `SpreadsheetApp` |
| Grants and invoice instructions | relevant TPG/finance routes, scheduler configuration and business email templates | Actions Required for Grant Application; Grant Application; QuickBooks; `sendEmail`, `UrlFetchApp` |
| Enquiries and follow-up emails | relevant enquiry routes, email templates and scheduler configuration | AutoReplyEmailCourseLink; Google Forms Contact Us; Thank You Email |
| Singapore storefront Certificate Request (prepared 29 December 2026) | MMS `MMD_Courses_CertificateController`, `MMD_Certificate_Helper_Request` → TMS `pages/api/external/certificates/request.ts`, `lib/services/certificateRequest.ts` | Learner-initiated link emails. Separate from the daily PDF jobs and Orion's staff issue endpoint. |

For each investigated process, record:

- External project/file/function and native file/route, with source hashes or Git revision.
- Connected account and documented owner; country, course category and input filters.
- What it reads and changes: Calendar events, recipients, spreadsheets, TMS/MMS records.
- Trigger/deployment configuration with its observation date, and execution evidence if available.
- Which implementation currently owns each action, any overlap and anything still unknown.

Update this map when an authorized change establishes or changes ownership.
Do not infer active trigger coverage from source alone.

### TMS Google Calendar writer, prepared 31 December 2026

**Source and policy**

This change is based on TMS main at 8bf46f40. It supersedes earlier Google
write triggers in this map. TMS continues to use the existing class statuses.
Both manual and automated saves can change the shared Admin Calendar display.
A class without registrations is normally hidden. A personal or company
booking can make it visible while its stored status stays Pending.

The Node server installs `database/migrations/admin_calendar_status_queue.sql`
at startup. The database triggers capture both ends of moves, including class
sessions, orders, tentative bookings, enrolment and application records,
trainer assignments, attendance, relevant contact fields, course details and
Singapore storefront snapshots. Installation does not export existing classes.

The scheduler process checks committed work every 15 seconds and checks for
newly created optional tables every minute. An immediate callback can deliver
the same work. Each key has a current revision and an advisory lock. The
writer verifies the revision before each Google mutation. Review failures
retry after 1, 4 and 16 minutes. Inspect attempts and last_result on exhausted
rows in `admin_calendar_status_queue`. Existing cron schedules stay unchanged.

`lib/calendar/adminCalendarProjection.ts` uses the Admin Calendar visibility
and booking matcher and gathers the assigned trainers and managed guest emails.
The server ignores personal view filters. `admin_calendar_applied` holds a digest,
managed guest addresses, class identity and day references for reconciliation.
Unchanged output requires no Google write. `lib/calendar/calendarDisplaySync.ts`
uses existing mappings and verified SSG teaching days. Unmatched bookings use
one provisional span. A withdrawal can remove the last visible class. The
original binding is retained for recovery where possible. Passing a date alone
never deletes an event. Incomplete reads and ambiguous moves require review.

Only `lib/calendar/googleCalendarWriter.ts` owns SDK writes. The separate ai-mms
checkout at 06bf1d84 also contains GoogleCalendarSync.php. No changes were made
to external automations, the paused cutover or ownership of other countries.

**Execution evidence, 31 December 2026**

Coolify showed 8bf46f40 deployed successfully at 13:42 SGT. The TMS scheduler
listed 55 tasks and no standalone Google Calendar sync. Enabled tasks included
auto_cancel_empty_classes (hourly at :05 from 07 to 21, last recorded 13:05 SGT),
setup_class_trainers (hourly at :25 from 07 to 22, last recorded 13:25 SGT) and
sync_course_run_sessions (daily at 02:30, last recorded 02:30 SGT). No separate
enabled Coolify task was found. These observations predate this change and do
not prove an event was written. Local n8n exports contained no matching Calendar
node or API call. Live n8n, MMS cron and Apps Script trigger ownership, including
Add Orders to Calendar, was not independently verified. Local verification used
disposable PostgreSQL and simulated Google responses. All 400 selected tests
passed. A separate two-connection check verified commit visibility, rollback,
the final status after multiple edits and exclusive processing of one key.
No live events were edited.

### TMS class restoration

Registration policy confirmed on 23 December 2026. A new registration reopens
the existing cancelled class as Pending. Admin Calendar follows the usual
class management rules after reactivation, so a class with a learner and an
assigned trainer can show Confirmed. Google Calendar restores the original
event when possible. If the original event is missing or no longer recoverable,
the existing automatic replacement process stays enabled. A failed verification
requires review and does not reverse the registration.

Source review on 23 December 2026 covered TMS `8f1e235e` plus the local changes,
MMS `06bf1d84` (`LmsOrderPush.php`), the local n8n exports and the earlier Add
Orders to Calendar investigation. TMS handles funded orders, standalone forms,
new active Direct Applications, new company uploads, new SSG enrolments and
local registrations. A new booking can reopen a current or future cancelled
run before the usual learner placement. The Admin Calendar still uses the
trainer and learner rule. MMS keeps C-code classes. External trigger state
was not verified. Schedules and the paused writer cutover are unchanged.

Execution evidence on 23 December 2026. Production returned version
`23-12-2026` without a commit. Order intake and Google sync were enabled.
The scheduler reported successful Direct Application, SSG sync and empty-class
runs at 07:02, 07:03 and 08:05 UTC. Read-only checks found 30 upcoming
cancelled funded runs, six with trainers. Two had Google cancellation records,
21 others had potential legacy matches and seven had neither. These counts
do not establish recovery of any live event. Disposable PostgreSQL and a
simulated Google Calendar exercised both storefront sponsorships, Direct
Applications, status changes, event restoration and replays. No live writes.

Source reviewed on 23 December 2026 at `a372a1e3`. The existing TMS empty-class
job can reinstate a class after a learner joins. The manual Reactivate action
used the Upcoming Classes status endpoint, and the old Google Calendar
reconciliation required a learner. The TMS and MMS source keeps funded classes
with TMS and C-code classes with MMS. The n8n workflow exports and the recorded
Add Orders to Calendar script investigation describe intake and email work.

Execution evidence on 23 December 2026. A local PostgreSQL fixture confirmed the
status write returns the previous and stored values, including when the
confirmation rule stores Pending. A Google Calendar fixture verified a recurring
event's status-only restoration and failed readback. The production version and
live scheduler settings were unreachable from this workspace.

### Individual learner moves from Class Details

Source review on 23 December 2026 used TMS revision `c7d838a9` and the local
changes. Staff initiate `/api/admin/move-class-learner`. The route uses
`lib/class/moveClassLearner.ts` for one learner's existing placement and
TPGateway reference, and `lib/calendar/moveLearnerCalendar.ts` for the Google
guest change after the Admin Calendar data commits. It uses the same class
event writer as Assign Student. C-code calendars remain with MMS. The local
n8n workflow exports and the prior Add Orders to Calendar investigation did
not establish a separate owner for staff moves. Live external triggers were
not verified. This change adds no schedule and leaves the writer cutover held.

Execution evidence on 23 December 2026. The Tertiary production version endpoint
returned `23-12-2026`, which does not identify a commit. The authenticated
scheduler listed no Calendar sync task and reported the enabled SSG enrolment
sync last ran at 04:03 UTC on 23 December. A local PostgreSQL fixture verified
individual and group moves, unchanged statuses, and rollback on a simulated
TPGateway refusal. Local browser and Calendar fixtures exercised the picker,
event reuse and creation, and failed guest confirmation. No production move
or external write was performed.

### Moving an unnamed corporate seat

Source review on 23 December 2026 covered TMS revision `217be2d2` and the
local changes. The same staff action moves one pending place. For a group,
`corporate_booking_seat` records the original sales item and form row.
`lib/orderIntake/companySeatRuns.ts` resolves the row when the company
submits names. The roster and Admin Calendar read those assignments. Google
Calendar uses the existing guest update and keeps a shared booking contact on
the source event while other seats still need it. TMS and MMS retain their
existing responsibilities. Schedules and the writer cutover are unchanged.

Execution evidence on 23 December 2026 included a local browser check of the
selected seat and PostgreSQL tests of single and group moves, return moves,
shared contacts, form submission mapping, tentative bookings and receipts.
Read-only production queries checked three upcoming runs with 2, 4 and 4
pending places. Simulating an empty assignment table returned identical
counts. The Admin Calendar query returned 21 rows in both cases for
1–3 January 2027. No production seats or Google events were changed.

### Staff changes to a class's Virtual status

Source review on 23 December 2026 covered TMS revision `217be2d2` and the
local edits. Upcoming Classes, View Class by Date and Edit Class save through
`/api/admin/upcoming-classes` or `/api/admin/update-course-run-local`.
`onAdminClassTypeSaved` handles transitions into and out of Virtual.
`syncClassCalendarTitle` in `lib/calendar/ensureClassCalendarEvent.ts` uses
the tenant's configured Google Calendar and the run's event mappings, with
an exact run label for an unmapped day. It patches only the title and
requests no guest notifications. C-code classes remain with MMS. The local
n8n exports and the prior Add Orders to Calendar review did not identify a
separate owner for staff type changes. Live external triggers were not verified.
Schedules and the paused writer cutover are unchanged.

Execution evidence on 23 December 2026. Production reported version
`23-12-2026` without a commit hash. The scheduler returned 53 tasks and no
Calendar sync job. The enabled trainer setup task last ran at 05:25 UTC.
Local PostgreSQL checks covered both save routes and all four types. A
localhost browser check covered the dropdown, failed saves, warnings and
Admin Calendar display. Simulated Google events verified the per-day title
changes, version checks and readback. No live event or class was edited.

### Manual sessions and staff corporate bookings

Source review on 28 December 2026 covered TMS revision `af02585e` and local changes.
The deployed form had sessions switched off by default. Staff bookings for
existing runs submitted the run ID and relied on the server to load sessions.
Both new and existing runs now use the saved contact after the booking commits.
Missing SSG times produce a single provisional booking span with a blank Class ID.
The existing session job checks new pending bookings even when the local schedule
has since been filled. A contact remains a Calendar guest without a learner record.
MMS C-code routing, the paused cutover and schedules are unchanged. The local
n8n exports and prior Add Orders to Calendar review showed no separate owner
for this staff flow. Live external triggers were not verified.

Execution evidence on 28 December 2026. Production reported version
`26-12-2026` without a commit hash. The enabled daily session job last succeeded
at 02:30 Singapore time. The scheduler listed no standalone Calendar job.
Local PostgreSQL and browser tests used simulated SSG and Google responses
to check the class form, booking saves, repeated requests, shared Meet links
and conversion of a provisional event to verified teaching days. The manual
repair of the original booking preceded these tests.

### Singapore Certificate Request

#### Learner Support → Cert request

**Source.** MMS records each storefront request in its own execution history.
For WSQ and combined requests, the TMS service endpoint records the funded
work in `workflow_execution` through `lib/sop/certificateRequestExecution.ts`.
The trigger is the form submission. No scheduler, n8n workflow or daily
certificate job starts this process. The two systems report their own work.
MMS sees acceptance before TMS finishes preparing PDFs and sending email.
The TMS Execution tab shows eligible record counts, reuse, recovery, creation,
skips, failures and Gmail acceptance. It retains no learner details or links.
History is read-only, with the latest 200 runs from the last 90 days.

**Observed 30 December 2026, Singapore time.** MMS commit `eeb7d3b0`
completed its production rollout at 18:38. The storefront responded with 200,
both protected workflow URLs showed the admin login, and the execution table
was present. The TMS daily certificate job last succeeded at 18:30. The new
TMS monitor was tested locally with isolated Postgres and simulated mail and
Drive responses. No live learner requests were submitted during verification.

#### Storefront routing

**30 December 2026 change, prepared locally.** The Singapore storefront
(`MMD_Courses_CertificateController`) routes a TGS code to TMS and a C code
to MMS. The form accepts C123 or C-123. With no code, each selected system
handles its own course type. A non-funded-only request runs without TMS.
For both types, TMS coordinates the single no-record reply and the existing
ambiguity checks. Each sender uses its own registered address and login URL.

TMS `certificateRequestRules.ts` excludes historical C enrolments even for
dual requests. Only funded certificates use TMS recovery, generation and Drive.
MMS `MMD_Certificate_Helper_Request` reuses C-course tokens and checks ended
classes with positive attendance through `getEligibleLearners` before creating
a missing PDF. It stores the PDF in MMS and sends one link email without a
second attachment email. Bookings alone do not qualify. SG migration 2053
upgrades the transactional template and adds local request limits. Deploy TMS
first for compatibility with the previous form. The daily jobs are unchanged.

**Observed on 30 December 2026 before release.** The live SG page showed
the earlier button and TMS returned the previous request subject. The TMS
certificate scheduler last succeeded on 29 December at 18:41 SGT. The
29 December release record identifies TMS `9dcb473e` and MMS `3b612e13`.
Local tests used isolated PostgreSQL 17 and MySQL 5.7 with sample data,
simulated Google and mail services, and a mocked browser submission.

#### Previous release

Source reviewed 29 December 2026. TMS `af02585e` and MMS `06bf1d84` with
local changes, prepared for release on TMS `1446a9e9` and MMS `3694c090`. Deploy TMS
first. MMS migration `2050-sg-certificate-request.sql` adds the Singapore
CMS page and the Enquiries → Learner Support link. Verify the normal storefront
catalog_url and catalog_category_flat reindex after deployment. The form
uses the existing MMS-to-TMS HTTPS service connection for every request,
including historical non-funded courses. Both checkboxes start selected.

TMS coordinates the reply, limits repeat submissions and requires
one account match before filtering by course code. It sends links only to the
active account's primary email. Competent or Passed results qualify, excluding
cancelled, withdrawn, removed and deleted records. New PDFs also require the
standard attendance check. A Drive failure for one enrolment leaves the other
links available. A process interruption after acceptance requires resubmission.
Edit the separate Certificate Request message in Congratulations and Certificate
Email. No change to Orion, n8n, Calendar or the daily certificate schedules.

Selecting Non-funded Courses also checks the MMS roster and issued C-course
certificates. MMS migration `2051-sg-certificate-request-emails.sql` adds
the transactional templates Certificate Request - Non-funded Courses and
Certificate Request - No Competent Record. MMS sends its own token links,
never TMS links. Both systems can send positive replies. When neither finds a
matching result, TMS sends one status email, or delegates it to MMS for an
MMS-only learner. Unknown or ambiguous identities receive no email. A failed
lookup or a missing Drive file does not establish a missing competency result.

Execution evidence on 29 December 2026. The live SG site reported a 28 December
build and showed Learner Support without this request. TMS reported version
29-12-2026. Its daily 18:30 SGT certificate job last succeeded on 28 December
at 18:33 SGT. Local MariaDB tested the SG migration twice and a non-SG no-op.
Local PostgreSQL tested 21 enrolments with simulated Google services, including
three regenerated files and a recovered upload. Additional tests verified
historical C courses, both senders, no-record routing, MMS template rendering,
checkbox validation and the generic browser receipt. PHP and browser fixtures
used sample data. The release check used isolated MySQL 5.7 and Magento.
Both migrations passed through apply.php. The CMS page rendered its own layout
with both checkboxes, without changing CMS permissions. The Magento helper
matched the sample C course by email and name and rendered both templates.
Local checks made no live Google writes and sent no learner messages.

### Read-only checks on 31 December 2026 (Singapore time)

Coolify reported TMS revision `46f520d1` deployed at 00:35 SGT. The TMS
scheduler API showed enabled jobs for empty-class cancellation (last run
10:05 SGT), trainer setup (10:25 SGT) and enrolment cancellation reconciliation
(05:13 SGT). These checks preceded the manual workflow changes. They are
evidence of the existing deployment only. No production class was modified.

## Admin Calendar and Upcoming Classes

### Source

Both admin GET handlers call `loadAdminClassDays` in
`lib/class/adminClassDays.ts`. The loader combines TMS session days, tentative
reservations, funded order intake and non-WSQ storefront snapshots. The shared
projection in `lib/class/adminClassDisplay.ts` determines visibility and
display status. Upcoming groups days by class before filtering and paging.
Provisional reasons describe the local schedule match. Any WSQ support and
renewal fields are contextual course data. This read path does not publish
runs, change intake, enrol learners, invite guests or schedule jobs.

### Verification on 31 December 2026

A local regression fixture mirrors the January 1–4 Quantum Computing booking.
Both handlers showed one provisional booking before a matching run existed.
After matching, the calendar showed two teaching days and Upcoming showed one
run. The fixture used disposable PostgreSQL for booking and course data and
simulated schedule and roster query results. No live records were changed.

### Manual status for unmatched bookings

Both screens use the shared class-status endpoint. A booking without a matched
run defaults to Pending. Staff can mark it Cancelled or Unconfirmed and return
it to Pending. The service checks the match again and records the choice in
`public.admin_booking_status` on the first edit, keyed by course code, normalized
title and start date. A matched class always uses its own run status.

After the TMS commit, `lib/calendar/manualStatusCalendar.ts` selects the same
Google Calendar action for both paths. `bookingStatusCalendar.ts` checks the
existing funded booking and its event binding. Cancellation retains the
event ID and previous Google status. Reopening tries a status-only patch
first. Expired events and active guest updates use the normal booking writer.
Intake retries respect a manual cancellation. Sync failures are visible to
staff without reversing the TMS save. No SSG, order, scheduler, email or
storefront ownership change is involved.

### Verification on 31 December 2026

At 13:26 SGT Coolify reported revision `48f14e97` live. The scheduler returned
55 tasks, including enabled empty-class, trainer setup and enrolment cancellation
jobs. The order intake code still routes funded TGS bookings through the TMS
basic Calendar writer. The status change was tested with local PostgreSQL and
simulated Google events. No production booking or Google event was edited.
