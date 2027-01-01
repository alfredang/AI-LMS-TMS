---
name: wsq-reschedule
description: Reschedule a WSQ / CASL / IBF (TGS-) learner to another class, end to end - the new date on the storefront, the course run and sessions on TPGateway, the learner on the new class (Admin Calendar, Google Calendar), the TPGateway enrolment moved or made again, the trainer invited, the empty old class cancelled and the learner told. Use when asked to "reschedule this learner", "move <learner> to <dates>", "create a new class for these dates and move the learner", or when a reschedule request is Pending or Failed (TGS-407, "No active enrollment found", enrolment cannot be moved).
---

# WSQ class reschedule

The flow does the work: `POST /api/external/reschedule-request` (`lib/rescheduleHelpers.ts`,
`lib/reschedule/`). Use it; do steps by hand only where it says so. Rules: CLAUDE.md, "Every WSQ
reschedule request starts the flow in the TMS". Chart: Agentic Workflows → Reschedule Subflow
(`CLASS_RESCHEDULE_PHASES`); change it with the code.

Non-WSQ (C-code) classes are rescheduled on the storefront (ai-mms), not here.

**Calls:** `x-api-key: $EXTERNAL_API_KEY_FOR_CLAWDBOT` (`.env.local`) on
`https://lms-tms.tertiaryinfotech.com`. Never print the key or an NRIC. This repo is public: no
learner names, emails or NRICs in tracked files.

**Fixed rules**
- One enrolment per course: the learner ends with exactly one active enrolment. The old one is
  cancelled only after TPGateway takes the new one, or first when SSG refuses the new one because of it.
- A learner marked present in the old class is never cancelled (`LEARNER_ATTENDED`).
- Google emails nobody (`sendUpdates: 'none'`); the TMS writes Google Calendar, never the other way.
- One course run per class: look before creating, and never publish a second run because the first
  refuses enrolments.

## 1. Gather

From the learner's message: who, which course, the dates agreed. Then, read-only:
- the learner's class and enrolment ID: `GET /api/external/reschedule-request?learnerEmail=<email>`
  (also lists the classes they can move to);
- the enrolment on SSG: `GET /api/enrolment/view?enrolmentId=ENR-…`, and who else is on the old class:
  `POST /api/enrolment/search {"courseRunId":"<old run>"}`. The TMS copy can be behind: trust SSG.

## 2. The new class

Skip what exists already.
1. **Storefront date** (the new class must be a date the website sells): `POST
   https://www.tertiarycourses.com.sg/agent/api_classes`, header `X-API-Key` =
   `training_provider.tertiary_courses_sg_api_key`. First `{"op":"add_date","dry_run":true,
   "course_sku":"TGS-…","start_date":"…","end_date":"…","actor":{"id":"claude-code","name":"Claude Code
   (staff request)","role":"admin"}}`, then the same without `dry_run` and with the `change_token` it
   returned. Check with `GET /courses/api_schedule?sku=TGS-…`.
2. **Course run on TPGateway**: `POST /api/external/wsq-submit-runs {"items":[{"course_code","start_date",
   "end_date"}]}` previews; add `"confirm":true` to publish; follow
   `GET /api/external/wsq-sync-status?job_id=…`. It refuses a date SSG already has.
3. **Sessions into the TMS**: `GET /api/external/run-sessions?run_id=<run>&refresh=true`.
4. Read it back: `GET /api/admin/ssg-get-course-run?courseRunId=<run>` (dates, registration window, vacancy).

A request typed on the website does all of this itself (`resolveTargetRun`).

## 3. Move the learner

`POST /api/external/reschedule-request`, first as is (dry run), then with `"dryRun": false`:

    {"request":{"sourceSite":"staff","sourceId":"<date>-<run>","learnerEmail":"…","currentRunId":"<old run>","targetRunId":"<new run>"}}

| Answer | Meaning | Do |
|---|---|---|
| `moved: true` | Enrolment moved, or made again; class, calendars, trainer, old class done | Step 4 |
| `pending: true, held: true` | The new run takes no enrolments yet. The learner is already on the new class, both calendars, trainer invited | Repeat the same call every 10 to 60 minutes until `moved` |
| `pending: true` | As above, but the old enrolment is still active: the learner stays on the old class | Repeat the same call |
| 422 with `blockers` | Refused; the message says why | See below; fix, then repeat the call |

Repeating is safe: it never makes a second place or a second enrolment. The website repeats its own
requests every hour (24 times); a request made here is repeated by whoever made it.

**What TPGateway answers**
- `TGS-407 Course run not found`: a run published today. It reads back fine in step 2.4 but refuses
  enrolments for some hours (run 1569808, published in the afternoon, opened between 3:15 and 3:25 AM
  the next day). Not an error in the request: wait. Still refused after a day: raise it with SSG.
- `Enrolment cannot be created prior to the enrolment start date`: the run is open, but the enrolment
  carries the date it was published. Send today's date (Singapore); the flow does, and asks again.
- `TGS-403 Please verify particulars`: name, date of birth or ID does not match. The flow already sends
  the particulars SSG accepted on the old enrolment; ask the learner.
- `Invalid Employer UEN`, or any refusal to move: the flow makes a new enrolment by itself.
- Already enrolled / duplicate: the flow cancels the old enrolment, then makes the new one.
- "with NO TPGateway enrolment: staff to enrol them": act now. The old enrolment is gone and the new one
  was refused; fix the reason and repeat the call.

The old class AND enrolment both Cancelled is normal (class called off, learner agreed to new dates):
the flow makes a new enrolment. A learner who withdrew, or whose enrolment alone was cancelled, is
refused: ask the user first.

## 4. Verify, all of it

- SSG: `POST /api/enrolment/search {"courseRunId":"<new run>"}` shows the learner Confirmed with a new or
  the same ENR number; the old enrolment is Cancelled or moved.
- TMS: the class is on the Admin Calendar on its dates with the learner.
- Google Calendar: `GET /api/external/calendar-attendees?run_id=<new run>`: one event per class day, the
  learner a guest. Missing: `POST /api/external/ensure-run-calendar {"run_id"}`.
- Trainer: `trainer_invitation` has a row for the class. Approved trainers are invited in
  stages (default, starred, unstarred, default last; reserved trainers by hand only: add `"confirmBackup":true`); for one the user names, use `POST /api/admin/send-trainer-invitation
  {"courseRunUuid","overrideTrainerName"}` (sends a real email and WhatsApp, no dry run). An acceptance
  within a minute can be a mail scanner opening the link: tell the user.
- Old class with nobody left: Cancelled and off Google Calendar (the flow does it). To take it off the
  Admin Calendar as well, when the user asks: check it has no active learner and no attendance, then
  `POST /api/admin/delete-course-run {"courseRunId":"<old run>"}`.

## 5. Tell the learner and Finance

- The learner, only once enrolled (`moved: true`), as a reply in their own thread: course, run ID, dates
  with weekdays, class hours 9:30 AM to 6:30 PM, arrive 9:00 to 9:30 AM, the venue. A website request is
  answered by the storefront's own email: do not send a second one.
- Name the trainer only after they accept.
- Finance, when the enrolment was made again: the new enrolment has its own grant and invoice, so what the
  learner paid under the old enrolment ID has to be carried over. Say the amount and both IDs.

## Changing the flow

Test on a throwaway database with a mock TPGateway: set `training_provider.ssg_api_base_url` to the mock
as well as `SSG_API_URL`, because that column's default is the real SSG host; the mock answers
`text/plain`. Rules are held by `tests/reschedule-request-rule.test.ts` and `tests/reschedule-target-rule.test.ts`.

First used 2026-12-21: run 1422856 (called off, enrolment cancelled) to run 1569808 (new).
