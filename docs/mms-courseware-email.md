# MMS class roster courseware emails

The existing Courseware and Attendance Taking template can send its non-funded version from MMS Classes. The existing daily 7:00 AM Asia/Singapore task remains the sender. The MMS read feed supplies classes starting that day and their individual learner emails, including native MMS and Pending classes. A linked LMS enrolment, Master List mapping, trainer assignment or imported-class readiness is not required for this path.

The funded sender and other tenant deployments retain their existing rules. This feature defaults off.

## Deployment order

1. Deploy the MMS `courses/api_tms_courseware` read endpoint first. It uses the existing handover key, configured Singapore website and participant origin. It never creates accounts, changes rosters or sends mail.
2. Deploy the LMS changes. The additive `add_mms_courseware_delivery.sql` migration is also applied idempotently by the courseware routes/job. It creates the delivery ledger, resend audit, log source fields and provider flags.
3. Open Training Provider > Templates > Courseware and Attendance Taking. The Non-funded course email delivery card shows connection status and provides a date-based MMS recipient/email preview. Preview uses the saved template, including its existing non-funded conditional sections; save edits before previewing real recipients.
4. Resolve overlap with the old Google Calendar Courseware Delivery Automation V2 sender before enabling. Live API inspection on 1 December 2026 found an enabled 7:00 AM trigger in the dated 5 November inventory. The helper is not connected (`canApply=false`, `checkedAt=null`), so that inventory does not establish its current live state and cannot retire the trigger through the current TMS connection. Confirm and retire only that overlapping sender through its existing owner workflow. Other Google jobs and MMS access announcements are separate processes.
5. Enable MMS delivery on the template page. The settings API verifies the actual feed/credential with a read and checks the saved template and Google sender configuration before changing the provider flag. Enabling does not send an email immediately.
6. Review the first 7:00 AM results under Logging > Auto Send Courseware & Attendance Log. MMS rows show the MMS human class ID and actual course code.

Do not use the operator's production session token as the scheduled integration credential. The application reads its private MMS connection internally. No Google source or trigger is changed by this feature.

## Sending and recovery

Upcoming means start date after today in MMS. On the class date it becomes Ongoing, so the feed filters the underlying class start date, not the Upcoming UI bucket. A class is selected only on its first day, including evening classes.

Blank or invalid roster email addresses and empty rosters are recorded as skips. Missing optional times/trainers do not block the class. Missing materials produce login guidance and a visible note instead of a readiness claim. Material availability describes stored links, not verified third-party Drive permissions. Native classes use the established learner login entry; the feed does not invent imported-class deep links.

Each provider/site/MMS run/normalized email/purpose has one delivery ledger row. Atomic claims prevent concurrent duplicate attempts. Definite provider rejections can be retried with Send today's unsent emails, with a maximum of three attempts. Network timeouts, unknown outcomes and abandoned sending attempts require review, since Gmail may have accepted the message. No automatic resend is made in those cases.

Preview a date to inspect roster and delivery status. Send today's unsent emails re-reads the source before dispatch and does not resend successful or review-held entries. Resend email targets one current learner on a class starting today and preserves the previous status/message ID in `mms_courseware_resend` with the operator identity. Check Gmail before deliberately resending an uncertain attempt.

Automatic late-learner catch-up and later-day reminders are not added. An operator can preview and send unsent emails after a same-day roster correction. A moved or removed recipient/class is excluded by the pre-dispatch refresh.

## Pausing

Disable MMS delivery to pause these emails. MMS source ownership remains recorded, so pausing does not reactivate the legacy LMS C-code enrolment sender. Funded processing continues. Changing source ownership back to the legacy process is a separate operational cutover that must account for already delivered messages.

## API

- `GET /api/admin/mms-courseware`: enabled/configured status and current Singapore date.
- `GET /api/admin/mms-courseware?date=YYYY-MM-DD`: recipients, delivery status and rendered saved-template previews; no mail.
- `POST /api/admin/mms-courseware` with `action=settings` and boolean `enabled`: verifies then enables, or pauses.
- `POST` with `action=send_unsent`: processes only today's MMS recipients without a successful/review-held delivery.
- `POST` with `action=resend`, numeric `runId` and `email`: explicit audited resend for one current recipient.

These routes require an Admin, Training Provider or Developer session, or the application's existing trusted service authentication. Responses are private/no-store. MMS errors never fall back to Calendar guests or LMS enrolments.

## Validation

`tests/mms-courseware.test.ts` covers Singapore date boundaries, authenticated and bounded pagination, scope/URL validation, roster email normalization, real PostgreSQL atomic claims, interrupted delivery, retry limits, explicit resend auditing, source pausing and the funded branch. `tests/courseware-email-template.test.ts` retains the funded/non-funded rendering regressions. The optional HTTP test uses the real MMS endpoint over the isolated network.

From the sibling MMS checkout, set `LMS_COURSEWARE_NODE_MODULES` to an existing local LMS `node_modules` directory, then use `scripts/tests/docker-compose.courseware.yml`. The containers use synthetic-only settings, an internal network, and no production credentials. Run the MMS fixture migration preparation, the real migration runner twice, and `scripts/tests/tms-courseware-feed.php`; then run the `tms-tests` service with `--require /fixture/tests/register-mms-test-typescript.cjs --test tests/mms-courseware.test.ts tests/courseware-email-template.test.ts`.

`node tests/mms-courseware-ui.cjs` runs the controls on localhost:3003 with synthetic API responses and a headless browser. It checks previewing, source toggling, send eligibility, sandboxed preview HTML and mobile layout without invoking a real sender.
