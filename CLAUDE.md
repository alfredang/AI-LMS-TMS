# CLAUDE.md

Guidance for Claude Code working in this repository.

## What this is

LMS/TMS for **Tertiary Infotech Academy** (Singapore IT training, UEN: 201509271W) — WSQ/IBF courses, trainers, learners, enrollments, SSG/TPGateway integration.

**Stack:** Next.js 16 (Pages Router) + React 18 + TypeScript 5 + Tailwind 3.4 + PostgreSQL 17 (raw SQL via `pg`, no ORM).

## Multi-tenant

Same codebase deployed for multiple tenants on **Coolify** (self-hosted, not Vercel). Tertiary uses a **Dockerfile** build pack; other tenants (Chariot, Intellisoft) use **Docker Compose**. Do not unify them.

**Tenant-specific behavior must never overwrite shared code.** Branch on tenant config (DB row, env var, or feature flag like `payroll_enabled` in `lib/payroll/featureFlag.ts`) — do not fork files, hardcode tenant names in shared logic, or tweak shared components for one tenant's UI. If a tenant needs different behavior, gate it; if it needs a different asset, load by tenant key.

## Workflow

**Scan `git status` at session start.** If pre-existing modified/untracked files relate to the current task, surface them and ask whether to include in the commit. Silently leaving them caused real prod drift (Payroll role broke on live because dependent files were never committed). Untracked files imported by tracked files will fail the live build.

**Test on localhost before pushing.** DB migrations: throwaway Postgres (`docker run --rm postgres:17-alpine`), load `database/01-schema.sql`, apply, diff, run twice for idempotency. UI: `npm run dev` and exercise it.

**"Live ≠ localhost":** check `git status` and `git log origin/main..HEAD` first — usually uncommitted/unpushed work, not a runtime bug.

**A push to `main` is a production deploy, and the build runs on the app + DB host.** For 5–10 minutes the live app can lose DB connections (OTP sign-in and self-registration fail with "timeout exceeded when trying to connect"). So: one change set = one push, never stack pushes, and do not deploy while a class session is running unless the user explicitly agrees. `.claude/hooks/guard-live-deploy.sh` blocks `git push` to main when a deploy is already queued/running or a session is in progress; its override (`LMS_DEPLOY_OK=1` prefix) is for the user's go-ahead only. When a class is live, prefer a data fix or wait for the break.

**"Who is in this class" has one rule — `classMemberSql()` in `lib/enrolment/classMembership.ts`; do not re-derive it per screen.** A learner joins a class through any of three sources, each enough on its own: self-registration (sign-in help form, SWDA Enrolment QR form, manual enrolment), digital attendance (marked present in the run), or an SWDA/TPGateway enrolment. Only *Admin Removed* / *Withdrawn* takes a learner off. *Cancelled* describes the TPGateway enrolment (staff cancel and re-create them mid-class), so a Cancelled row still counts when the learner attended or self-registered. The grading roster (`pages/api/trainer/class-students.ts`) and the learner's class list (`pages/api/courses/enrolled.ts`) use it; any new roster, class list, certificate or assessment query must too (call `ensureClassMembershipTables()` first). 2026-11-19: 18 of 32 learners vanished from grading and lost their class mid-session because each screen filtered `Cancelled` on its own.

**A Virtual or Hybrid class's Google Meet link must match its Google Calendar event (user rule, 2026-11-21).** The class's own calendar event (matched by the `course_run_calendar_event` mapping or `Course Run ID: <id>` in the description, never by title) is the only source of the Meet link: `course_run.virtual_meeting_link` is read from it, not typed or generated separately. `lib/calendar/meetLinkRule.ts` holds the check; `pages/api/trainer/update-virtual-meeting-link.ts` rejects a Google Meet link that is not the event's, and the calendar sync (`pages/api/external/sync-google-calendar.ts`) overwrites a differing link and reports `meet_link_not_on_calendar`. To give a class a Meet link, add the Meet to its calendar event and tag the title `[HYBRID]` or `[VIRTUAL]`; any new code that writes a Meet link must go through the same check. 2026-11-21: a duplicate run (1200356, no longer on SSG) held the Meet link while the real run (1361797) showed Physical with none.

**One class, one Google Meet link (user rule, 2026-12-02).** Every class, Physical, Virtual or Hybrid, has exactly one Google Meet, the same on every session day: day one's room, copied to the other days' calendar events, and shown as the class's Virtual Class Link. `planClassMeet` / `classMeetOf` in `lib/calendar/courseInfoRefresh.ts` hold the rule (attach when a day has no room, replace a later day's different room but never on the day itself, wait while day one's room is being created); the three-hourly calendar refresh applies it. Never request a Meet per session day, and any new code that creates a Meet for a class must reuse the class's existing room. 2026-12-02: per-event creation had given 115 of 199 multi-day classes a different link each day. Details: `docs/calendar-course-info.md`.

**Every Virtual or Hybrid class session on Google Meet records automatically (user rule, 2026-11-21).** The Meet room on the class's calendar event must have auto-recording ON; nobody should have to press Record. `lib/calendar/meetRecordingRule.ts` holds the rule and `lib/calendar/meetRecording.ts` sets it through the Meet REST API (`spaces.patch` of `config.artifactConfig.recordingConfig.autoRecordingGeneration`). The daily calendar sync turns it on for every upcoming Virtual/Hybrid run and every `[VIRTUAL]`/`[HYBRID]` event, reports `auto_recording_not_on` and emails staff (`MEET_RECORDING_RECIPIENTS`, else `FUNDING_REMINDER_RECIPIENTS`); `confirmTrainerOnCalendar` sets it when it creates a Meet. Any new code that creates or attaches a Meet room must call `ensureMeetAutoRecording`. It needs the `meetings.space.settings` scope on the stored Google token (in `GOOGLE_OAUTH_SCOPES`; an older token reports `scope_missing` until Google sign-in is renewed in Company Settings) and the Google Meet REST API enabled on the Cloud project. Only the room's owner (the app's Google account, which owns the calendar events) can change it, and Meet starts the recording when someone allowed to record joins. 2026-11-21: run 1361797 (Meet ckx-tyih-akn) ran a full day with no recording because nothing turned it on.

**Every assessment record stays in its class folder on Google Drive (user rule, 2026-12-01).** The only home is `<course folder> / Assessment Records / <class folder> / <learner folder>`; nothing the app recorded may sit in the root of the app account's My Drive. `lib/google-drive/assessmentFileHomeRule.ts` holds the rule and `lib/google-drive/assessmentFileHome.ts` applies it: the hourly job `restore_stray_assessment_files` (`POST /api/external/restore-stray-assessment-files`, `mode=recent&days=N` for a deeper check, `dryRun=true` to preview) moves a recorded file found outside every Assessment Records folder back to the learner's folder. Uploads already go to the right folder, so a file in the root is one somebody removed: trainers hold Editor access to the tree, and when an Editor removes a file they do not own, Drive cannot trash it and drops it in the owner's root. Do not "fix" this by filing the root files somewhere else by hand, and any new code that writes an assessment file must pass the learner folder as `parents` and stamp it with `assessmentHomeProperties()` (Drive `properties`: home folder, run, learner), which the root sweep uses for a file that has no database row: deleting a submission removes only its row, and the file stays in the learner folder. 2026-11-30: a trainer replaced a learner's two uploads with his marked copies (run 1224760) and the originals surfaced in My Drive root; 11 older strays had been tidied into `Unidentified` and `80 Finance`. 2026-12-01: two uploads learner Samuel had deleted and replaced (run 79665d52, TGS-2021010195) had no row, so after the trainer removed them the restore job did not know them.

**One class folder, under the course's current code, with an Assessment Summary Records folder (user rule, 2026-12-05).** A renewed course keeps its new TGS code in `course.new_course_code`; every Drive writer names the course folder by the current code (`currentCourseCodeSql()` in `lib/google-drive/classFolderRule.ts`), never `course_code` alone. Every class folder is created with its `Assessment Summary Records` folder (`createClassFolder` / `ensureClassSummaryRecordsFolder` in `lib/google-drive/assessmentRecordFolder.ts`), viewable by anyone with the link; it holds each learner's signed ASR and the combined PDF that is emailed to the trainer at 7 PM and downloaded from the TMS, and ASRs live only there: no copies or shortcuts in learner folders (user decision, 2026-12-06). Any new code that creates a class folder must use `createClassFolder`. `POST /api/external/class-summary-folders` (x-api-key, `dryRun`) backfills classes (`action: 'backfill'`) and moves a renewed course's old-code Assessment Records into its new-code course folder (`action: 'merge-course-folder'`; the courseware stays; with no new-code folder the old one is renamed; non-TGS renewal codes are skipped). **Never delete or trash an assessment record or an assessment folder (user rule, 2026-12-05)**: fixes only move items (ids, and so links, stay the same) and leave emptied folders in place. 2026-12-05: run 1426482 (TGS-2024048312 renewed as TGS-2026064177) had two class folders: the learner's WA/PP under the new code, the signed ASR under the old one, so trainer Ken Hiong could not find it.

**Manual attendance overrides the SSG tick; missing signatures come from the ASR (user rule, 2026-12-06).** A learner who takes SSG e-attendance is ticked present on Manual Attendance automatically, but only to cover a trainer who forgot to take it: `course_attendance.marked_via` records who set each mark (`checkin` = the learner's QR check-in, signed; `trainer` = E-Attendance or the staff app; `ssg` = the automated tick; NULL = placeholder or older), and the SSG writers (`upsertSsgAttendanceRecord`, the page's auto-save with `source: 'ssg'`, `sync-completed-classes`) use `SSG_MARK_UPSERT_SQL` in `lib/attendance/markSource.ts`, which never changes a manual mark, present or absent; `foldUidPlaceholders` keeps a manual mark over an SSG one. Any new code that writes `course_attendance` must set `marked_via` (manual) or use that upsert (automated). On the signed attendance sheet and the E-Attendance roster, a present learner with no check-in signature gets the signature from their signed Assessment Summary Record for the class, else their saved signature from assessment grading, and a held session the trainer did not sign gets the trainer's ASR signature, else the class trainer's saved assessor signature (`lib/attendance/fallbackSignatures.ts`, rule widened 2026-12-07); a check-in signature is never replaced (`lib/attendance/attendanceSheet.ts`, read at build time, so the hourly `sync_attendance_sheets` run after the 6 PM ASR signing updates the Drive copies).

**A class with nobody in it on its start date is Cancelled (user rule, 2026-12-07).** Job `auto_cancel_empty_classes` (hourly 7 AM–9 PM SGT, tenant opt-in: off by default, on for Tertiary) sets a class starting today to Cancelled when it has no class member (`classMemberSql`), present mark, self-registration request or SSG enrolment (`ssg_enrolment_record`), and removes its calendar events like a manual Cancel. Each cancel is recorded in `class_auto_cancel`; if a learner joins later (walk-in, attendance), the next run puts the class back to its previous status, because a Cancelled class blocks certificates and SOAs. A status set by hand (`forgetAutoCancel` in the upcoming/ongoing/completed class PUTs) is never changed back. Rule: `lib/class/emptyClassRule.ts`; job: `lib/class/autoCancelEmptyClasses.ts`; `POST /api/external/auto-cancel-empty-classes` (`dryRun`). It never touches SSG: the empty run stays on TPGateway. 2026-12-07: 14 empty runs (among them Advanced Prompt Engineering 1493439/1493440, published in a batch of 16 on 2026-11-21) showed as Confirmed on the trainer's dashboard with 0 learners.

**Course Feedback needs no sign-in, but every response is tied to its learner (user rule, 2026-12-08).** CF is tracked per learner (the CF tick on the grading roster), so `/feedback/<class>` fills the learner in from the attendance check-in this phone made (`lmsCheckinProfiles` in localStorage, written by `pages/checkin/[token].tsx`), and asks for name **and email** only when the phone has none; never a TMS sign-in. `pages/api/feedback-form/submit.ts` links the response to the class member (signed-in account, else `findRosterPerson` by check-in email/phone) and stores their `user_id` and email; the roster (`lib/feedback/feedbackMatch.ts`) matches account, email, exact name, then a name that fits one learner. 2026-12-07: learner Kelvin (run 1464483) submitted 5 times, but his 3 accounts under two names left CF unticked.

**Never close registration for an active course (user rule, 2026-11-20).** The SSG availability status (`course.course_availability_status`, `lib/ssg/courseAvailabilityRules.ts`) is information only: it must not hide a course, close its registration or drop it from a feed, here or on the storefront (ai-mms, which enforces the same rule with `scripts/audit/check-registration-open.sh`, an edit hook and its push gate). When SSG has no future run for an enabled website course, the storefront's answer to the daily availability sync lists it under `runs_needed`, and `lib/ssg/courseRunsNeeded.ts` publishes that course's website schedule to TPGateway through the WSQ schedule sync and emails staff (`COURSE_RUNS_NEEDED_RECIPIENTS`, else `FUNDING_REMINDER_RECIPIENTS`). The fix for "no course run on SSG" is always to add the run, never to close registration.

## Commands

```bash
npm run dev          # Next.js 16, Turbopack — ALWAYS start localhost on port 3003 (override the default 3000), e.g. `npx next dev -p 3003` with the same env vars as the dev script
npm run build        # Production — explicitly --webpack
npm run lint
npm run type-check   # see caveat
npm run check:design-tokens   # no new raw colour classes (also in lint/build)
npm run db:migrate
```

**`type-check` caveat:** `tsconfig.json` has `ignoreDeprecations: "6.0"` which tsc rejects (`TS5103`). Webpack build works. Don't remove the line without checking the TS 5.x deprecation suppressions.

## Architecture

- DB pool from `lib/db.ts` (max 5 conns, SSL in prod)
- Path aliases: `@components`, `@lib`, `@hooks`, `@contexts`, `@app-types`, `@styles`, `@utils`, `@/*`
- State: single `contexts/LmsContext.tsx` (~70 KB — scan, don't grep). Hooks in `/hooks/`.
- API routes: standard `NextApiRequest/Response` + method check + `pool.query()`.

### Authentication

- `bcryptjs` + **OTP** flow for first-time login / verification
- **DB-backed session tokens** (2026-08): login issues an opaque `lms_…` token; only its SHA-256 hash is stored in `user_session` (30-day expiry, revoked on logout/password change). Legacy `mock-jwt-token-*` values are rejected. Core: `lib/auth/session.ts`, `lib/auth/requireRole.ts`.
- **Every API route is wrapped in `withAuth()`/`withServiceAuth()`** (`lib/auth/withAuth.ts`) except an explicit public allowlist (login screen, OAuth callbacks, asset serving, webhook-token routes). `scripts/check-api-auth.js` (runs in `npm run lint`) fails if a new route ships without auth — add public routes to its allowlist deliberately.
- **Machine callers** (in-process scheduler, OpenClaw agents, other tenant systems) authenticate with `x-api-key: $EXTERNAL_API_KEY_FOR_CLAWDBOT` (or `SCHEDULER_SECRET`) on any route; `NEXT_PUBLIC_SCHEDULER_SECRET` is never accepted (client-bundle-exposed).
- **Client side**: `lib/clientAuthFetch.ts` (installed in `_app.tsx`) injects the Bearer header on every same-origin `/api/` fetch and clears auth + reloads on 401 — new fetch call sites need no auth code.

### Design system (one shared style set — no page-level colours)

- **Tokens** in `styles/globals.css` (`@layer base`): RGB-channel CSS variables, one light set (ai-mms back-office palette) and one dark set with the same names, all text ≥4.5:1. **Default preference is Light** for all users (user rule, 2026-12-08: learners on dark-mode phones got a dark Course Feedback form); System (follows the device) is an explicit choice; an explicit Light/Dark choice from Profile → Appearance or the header toggle is stored in localStorage `lmsThemePreference` (the old auto-written `trainingProviderTheme` key is dropped). Pre-paint in `pages/_document.tsx` mirrors `utils/colorUtils.ts`. `tailwind.config.js` maps them as `rgb(var(--c-x) / <alpha-value>)`, so every variant works.
- **Use**: `bg-background`, `bg-surface` / `bg-surface-elevated` / `hover:bg-surface-hover`, `text-on-surface` / `text-on-surface-secondary` / `text-muted`, `border-default` (cards) / `border-strong` (inputs), `text-primary` / `bg-primary` / `text-on-primary`, status `text-success|warning|danger|info` + `bg-*-bg`.
- **Shared classes** (`@layer components`): `.card` `.card-header` `.page-title` `.btn` + `.btn-primary|outline|secondary|ghost|danger` `.input` `.table` `.tabs`/`.tab`/`.tab-active` `.chip-*` `.pill-role-*` `.nav-item`/`.nav-item-active` `.view-as-pill` `.icon-btn-round`. Primitives in `components/ui/` (Button, Card, Tabs, Badge, Alert) are built on them.
- **Brand colour** (tenant `training_provider` colour scheme): `utils/colorUtils.ts` `applyPrimaryColor` keeps the hue and adjusts the shade per theme for contrast; re-applied on every theme switch. Never hardcode a tenant colour.
- **Guardrail**: `scripts/check-design-tokens.js` (in `npm run lint` and `npm run build`) fails if a file gains raw `gray/slate/white/black/[#hex]` colour classes (baseline `scripts/design-tokens-baseline.json`, which may only go down; `--update` after migrating a file). Deliberate exceptions (always-white document previews, the dark login panel) carry `// design-tokens-allow`.
- **Visual check**: `scripts/ui-theme-sweep.mjs` screenshots every role's key screens in light and dark against the local DB copy and counts axe-core colour-contrast violations (usage in its header).

### Roles

7 roles (`UserRole` in `types/index.ts`): Admin, TrainingProvider, Finance, Payroll, Trainer, Developer, Learner. Each has a layout in `layouts/` and either a standalone sidebar (`components/<role>/<Role>Sidebar.tsx`) or one inlined into the layout. Per-role page enums in `types/index.ts`.

## Integrations

- **SSG / TPGateway** (`lib/ssg/`, `types/ssg.ts`) — publishing, enrollment, grants, claims. `training_provider.ssg_app_count` (1–4) + `ssg_app_names` jsonb edited under Training Provider profile.
- **Google APIs** (`lib/google-auth/`, `google-calendar/`, `google-drive/`) — OAuth, calendar sync, Drive storage, Gmail for cert emails.
- **QuickBooks** (`lib/quickbooks/`, `/pages/api/quickbooks/`) — invoices, payments.
- **Tertiary Exams / AI Exam** (`lib/practiceExam/examsApi.ts`, `/pages/api/practice-exam/{course-run,course}.ts`, `components/trainer/PracticeExamPanel.tsx`, `components/developer/CoursePracticeExamSetting.tsx`) — class page → **Practice Exam** section (after Lesson): trainers register the class's learners **and its trainers** (name + email) via the exams `POST /api/v1/registrations`, which creates the account and records Course Run ID / Register Date / "Registered from TMS". A **Self-Register** button shows a QR code to the public `/practice-exam/[runId]` form (`pages/api/public/practice-exam-register.ts`, keyed by the class UUID, rate limited) where learners register themselves. A course is linked to its exam (`course.practice_exam_code`, e.g. TGS-2026061312 → CCAR-F) in the course editor → Course Settings → Practice Exam. Token (scope `assign:practice-exams`) + site URL live in Company Settings → Integrations → **AI Exam** (`training_provider.exams_api_token` / `exams_api_url`, staff-only in the profile API); `EXAMS_API_TOKEN` / `EXAMS_API_URL` env are the fallback. Off without a token.
- **Course funding tags** (`lib/ssg/myskillsfutureListing.ts`, DB-free parsers in `myskillsfutureListingParse.ts`) — cached per course in `course_msf_listing` for Learner → Browse Courses (`lib/learner/browseCourses.ts`): SSG funding tags in force (SFC, SFEC, MCES, Course Fee Grant, IBF STS …) from the SSG course API `supports` list, saved by the daily availability sync and backfilled by job `sync_myskillsfuture_listings` (6:45 AM); PSEA and Free AI Sub from MySkillsFuture search, weekly. **MySkillsFuture returns 403 to the production server's IP**, so those pages go through Firecrawl (`FIRECRAWL_API_KEY`); without the key PSEA falls back to `course.is_psea_eligible`. UTAP comes from `course.is_utap_eligible`, funding validity from `ssg_wsq_support_from/to` (IBF: `funding_validity`), and Apply on MySkillsFuture links from each SSG run's registration window.
- **Scheduler** (`lib/scheduler/scheduler.ts`) — `node-cron`, `Asia/Singapore`, config in `scheduler_config`. Singleton via `globalThis.__lmsScheduler`, initialized in `instrumentation.ts`.

## Database

- ~40 tables. Full schema: `database/01-schema.sql`.
- **Trainer assignment has two representations that must stay consistent:** `course_run_trainer` junction (canonical, many-to-many) and legacy scalars `assigned_trainer_id` / `tpg_assigned_trainer_id` on `course_run`. Writes update both.

## Production ops (prod host = same box as the DB)

**Architecture invariant:** only the LMS app connects to the database; **every other system (OpenClaw agents — Kael/Jarvis/Orion — Hermes, other tenant apps) exchanges data via the HTTPS API (443), never the DB directly.** Keep it that way — it's what makes DB network-hardening safe.

### DB connectivity outage runbook ("Checking your session…" hangs forever)
Symptom: homepage HTML loads, but `/api/health` hangs ~15s and the app logs `Connection terminated due to connection timeout` on every query. **The DB is fine; the app can't reach it.**
- **Root cause seen 2026-07-01:** a UFW `DENY` on the DB ports (6433/5432/5439) blocked the app **container's hairpin path** to the DB. Key gotcha: **UFW does NOT filter Docker-published ports from the internet** (Docker's DNAT bypasses UFW's INPUT), **but it DOES break the container→host-public-IP hairpin** (that path goes through INPUT). So a UFW DENY on a DB port secures nothing yet causes an outage.
- **Fix:** `ufw insert 1 allow from 10.0.0.0/8 to any port 6433 proto tcp` (+ 5432/5439). **Never put a plain `DENY` on the DB ports.**
- Or run `/loop`-style `/lms-fix-db`. Health canary: `/api/health` — but it currently returns HTTP **200 even when the DB is down**, so parse the JSON `database` field, not the status code.

### DB network security (the correct layer)
- Internet access to the DB is blocked at the **Docker layer** via `DOCKER-USER` (script `/usr/local/sbin/lms-db-firewall.sh`, persisted by `lms-db-firewall.service`), allowing internal `10/172.16` + an admin IP allowlist (`/etc/lms-db-allowed-ips.txt`). UFW cannot do this (bypassed by Docker).
- **Admin/DBA DB access is via SSH tunnel** (works from any IP; roaming-safe): `./scratch/db-tunnel.sh` → connect tools to `127.0.0.1:15432`. Do not re-expose the DB to the internet.
- **Never hardcode a DB connection string with a password** in any file — use `DATABASE_URL` from `.env.local` (gitignored). A live cred leaked via tracked `scratch/*` before; `scratch/` is now gitignored and a `PreToolUse` hook blocks the pattern.

## API security policy (forward-looking — apply to all new work)

- **Every data-mutating `pages/api/**` route MUST authenticate and authorize the caller** (`requireRole`/`getAuthedUser`) before any INSERT/UPDATE/DELETE/ALTER. No exceptions for admin/finance/ssg routes.
- Never `console.log` passwords, hashes, or tokens. Never ship an auth secret with a fallback default.
- Parameterize SQL with `$n`; only interpolate identifiers from server-defined allowlists.
- Detailed live findings + the phased remediation plan are in the **gitignored** `.claude/security-findings.md` (this repo is public — do not paste them into tracked files).

## Project tooling (`.claude/`)

- **Skills:** `/lms-health-check` (health/liveness/perf + known auto-fix), `/lms-security-scan` (TLS, headers, DB exposure, firewall integrity, secret hygiene), `/daily-log` (every session: log production issues diagnosed/fixed to `.claude/daily-logs/YYYY-MM-DD.md`, gitignored; retrieve on request — "today's log", "what did we fix on <date>").
- **Agents:** `lms-monitor` (scheduled health/perf/log monitor + DB auto-fix), `lms-security-scanner` (posture scan). Both sanitized; infra specifics come from env in the gitignored `.claude/settings.local.json`.
- **Commands:** `/lms-status` (quick snapshot), `/lms-fix-db` (outage runbook).
- **Hooks:** `PreToolUse(Bash)` guards — `.claude/hooks/guard-prod-db.sh` blocks `DROP/TRUNCATE` and writing inline DB creds to files; `.claude/hooks/guard-live-deploy.sh` blocks a push to `main` while a deploy is running or a class is in session (needs `LMS_SSH_TARGET`, `LMS_DB_CONTAINER`, `LMS_COOLIFY_APP_UUID` in the ops env). Both parse the hook input with `/usr/bin/python3` (node is not on PATH in the hook shell).
- **Ops env** (host/container/domain) lives in gitignored `.claude/settings.local.json`; sanitized tooling is pushed, secrets/infra are not.
