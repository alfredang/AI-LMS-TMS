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
