# AI-LMS-TMS

<p align="center">
  <strong>A comprehensive Learning Management System (LMS) and Training Management System (TMS) with AI capabilities, designed for Singapore's SkillsFuture training ecosystem.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=next.js" alt="Next.js" />
  <img src="https://img.shields.io/badge/TypeScript-5-blue?logo=typescript" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react" alt="React" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-336791?logo=postgresql" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-3.4-38B2AC?logo=tailwind-css" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Google_AI-Gemini-4285F4?logo=google" alt="Google AI" />
</p>

<p align="center">
  <a href="https://lms-tms.tertiaryinfotech.com/"><img src="https://img.shields.io/badge/Demo-Live%20Site-success?style=for-the-badge" alt="Live Demo" /></a>
  <a href="https://alfredang.github.io/AI-LMS-TMS/"><img src="https://img.shields.io/badge/Docs-GitHub%20Pages-blue?style=for-the-badge&logo=github" alt="Documentation" /></a>
</p>

---

<p align="center">
  <img src="public/screenshots/login-screen-v3.png" alt="AI-LMS-TMS Login Screen" width="800" />
</p>

---

## AI OAuth provider selection

[AI Provider settings](https://lms-tms.tertiaryinfotech.com/ai-provider) lets an
Admin or Training Provider connect OpenAI and Claude OAuth, test the connections,
and select the provider used by chat, courseware, assessments, audits, SEO and
supporting-document processing. OpenAI uses the Codex SDK with `gpt-5.6-sol`;
Claude uses the Claude SDK with `claude-opus-5`. Optional Claude fallback retries
failed OpenAI requests. Credentials are encrypted on the server.
See [setup and verification](docs/ai-provider.md).

![AI provider settings](screenshot.png)

## Overview

AI-LMS-TMS is a **full-stack, enterprise-grade web application** that manages the complete training lifecycle - from course creation and scheduling to learner enrollment, progress tracking, assessments, and certification. Built with modern technologies and deep integration with Singapore's SkillsFuture ecosystem, it provides a seamless experience for training providers, trainers, and learners.

### Why AI-LMS-TMS?

- **AI-Powered Learning**: AI chatbot powered by an external OpenClaw or Hermes agent, reached over WhatsApp/Telegram, plus a SEO metadata generator and GenAI authoring tools
- **SSG Integration**: Full SkillsFuture Singapore API support for course runs, enrolments, assessments, grants, and claims
- **Multi-Role System**: 7 roles with dedicated dashboards — Learner, Trainer, Admin, Developer, Finance, Payroll, Training Provider
- **Multi-Tenant**: Same codebase deployed for multiple tenants on Coolify — Tertiary builds via **Dockerfile**, other tenants (Chariot, Intellisoft) build via **Docker Compose**
- **Financial Operations**: QuickBooks integration, personal/company invoice workflows, grant calculators, claim tracking, billing history
- **Singapore-Ready**: NRIC/FIN validation, UEN verification, WSQ/CASL/IBF course support, funding calculations
- **Data Sanitisation**: a learner's NRIC and phone number keep only their last 4 (`****567D`, `****4567`) once their class ended more than 6 months ago; nothing registered in the last 6 months is masked. Its Execution tab shows how many records each weekly run sanitised
- **Automation**: Task Scheduler, webhooks, n8n workflows for trainer invitations, certificate generation, enrollment sync, and more
- **Support System**: Built-in ticket system for learner, trainer, and admin support
- **Agentic Workflows** (formerly SOP / Workflow Guides): Every system workflow as an animated flow chart drawn from the code, with an Execution tab listing each run or record and its steps (Enrollment & Grant, Class Delivery, Finance, Marketing, General incl. Support Ticketing, Security)
- **External API**: 200+ REST endpoints including external integrations for third-party bots
- **Modern Stack**: Next.js 16, TypeScript, Tailwind CSS, PostgreSQL, Docker, deployed on Coolify

---

## Table of Contents

- [Features](#features)
- [User Roles](#user-roles)
- [Technology Stack](#technology-stack)
- [API Documentation](#api-documentation)
- [Project Structure](#project-structure)
- [Database Schema](#database-schema)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Deployment](#deployment)

## Design System & Themes

One shared style set serves every role (Admin, Training Provider, Finance, Payroll, Trainer, Developer, Learner):

- **Light theme by default** for every user and role (so learners on dark-mode phones get a light Course Feedback form). **System** (follow the device) is an explicit choice. A Light/Dark/System choice on Profile → Appearance or with the header sun/moon button is saved in the browser (`lmsThemePreference`) **and on the account** (`app_user.theme_preference`, shared with the mobile apps, via `PUT /api/profile/theme`), so sign-in applies the account's choice on any device (`lib/auth/accountThemePreference.ts`). The light theme matches the ai-mms back office (blue-tinted page, white bordered cards, navy text, solid-blue active menu item). Every text colour passes WCAG AA (4.5:1) in both themes.
- **Header profile area** in the ai-mms style: profile photo (`components/common/UserAvatar.tsx`, initials when there is no photo; Drive-hosted photos are fetched with the session token via `hooks/useAuthedImageSrc.ts`), a white dropdown with My Profile / Help and Support / Logout, and a readable date and time.
- **Tokens** (`styles/globals.css`) mapped into Tailwind (`tailwind.config.js`) — pages use semantic classes (`bg-surface`, `text-on-surface`, `text-muted`, `border-default`, `text-primary`, status colours) and shared component classes (`.card`, `.btn-*`, `.input`, `.table`, `.tabs`, `.chip-*`, `.nav-item`), never raw grey/hex colours.
- **Tenant brand colour** is applied per theme with an automatic contrast adjustment (`utils/colorUtils.ts`).
- **Mobile app badges in the header** (`components/common/AppStoreBadges.tsx`): outlined **App Store / Google Play** pills in the top nav for Learner (beside My Classes), Trainer (beside My Classes, Timer, Whiteboard and Poll, the last opening [Live Poll](https://alfredang.github.io/livepoll/); from the `xl` breakpoint), Developer (beside Course Management), Admin (beside Class Management, in place of the search bar) and Finance (beside TPG Management, in place of the search bar); for Admin and Finance the function search stays on ⌘K. The login screen shows the stores' black badges. Links are per tenant (`lib/mobileAppLinks.ts`: `MOBILE_APP_IOS_URL` / `MOBILE_APP_ANDROID_URL`, else `training_provider.app_support.iosUrl` / `androidUrl`); each badge appears only when its store link is set.
- **Calendars**: the Learner, Trainer and Admin calendars share one design system, `components/calendar/ClassCalendarKit.tsx` (FullCalendar themed from the design tokens; shared header, Prev / Today / Next + Day / Week / Month / List toolbar (the Admin Calendar adds Year, built on `@fullcalendar/multimonth`, showing a count of class days per date), en-GB dates, Monday first (also in the embedded Google Calendar), 24-hour times, one status-coloured chip per class day in one format: `<run ID> <course title>  Day k/n`, then `Trainer: <names>` and `No of Learners: <n>`). Singapore public holidays show on all three as a tinted day with the holiday's name (`lib/calendar/publicHolidays.ts`, from MOM's list; add the next year each mid-year). A trainer teaches one class at a time: on the Trainer and Admin calendars a class day whose trainer has another class at overlapping times that day is marked with a red dashed border and the note "⚠ Same trainer also on run <id> at this time" (`lib/trainers/trainerClashOverlap.ts`; a day class and an evening class do not clash). A learner can open their class on the Learner Calendar to see its facts, trainer names and sessions (`/api/calendar/class-info`, learner view: no other learners, no trainer emails). All three calendars show WSQ courses only (CASL and IBF included): this TMS schedules and manages the funded TGS classes, and a non-WSQ class (course code C + digit) is scheduled and managed on the storefront's own admin calendar and never shows here (`calendarWsqCourseSql`). They also never show a class with no learner (no SSG enrolment for a TGS class); a past class shows only when it ran (a learner marked present), and on the Admin Calendar a past class is Confirmed (trainer assigned) or Cancelled (a past class with learners but no trainer shows red Cancelled, display only). Each started session in a class popup shows the Trainer check-in and, per learner, ticks for Present, SSG e-Attendance and Manual Attendance (a learner sees only their own).
- **Checks**: `npm run check:design-tokens` blocks new raw colour classes (runs in lint and build); `scripts/ui-theme-sweep.mjs` screenshots each role in light and dark and counts colour-contrast violations.

## Features

### Learner Features
- **Browse Courses** (sidebar, in place of My Profile, which stays in the header's profile menu) — laid out like the ai-mms Browse Courses page: KPI cards (Upcoming Courses, Courses Attended, Favorite Courses), tabs (All Courses / Favourites / Upcoming / Attended and All / WSQ / CASL / IBF), keyword search (title, code, TSC, domain, run ID, funding) and sort (newest course code first by default). Each active WSQ, CASL and IBF course is a card row with its banner thumbnail, title, *code • hours • Next: date (weekday)*, the **storefront's funding pills in the storefront's colours** (course type, SFC, PSEA, UTAP, IBF, SFEC, Absentee Payroll, MCES, Free AI Subscription; `.fund-pill--*` in `styles/globals.css` mirror ai-mms `custom.css`), a one-tap **Favourite / Favourited** button and **Details**. Details show the course code, duration, type, **funding validity** (amber within 3 months of the end, red once expired) and the learner's status, the **upcoming schedules as date chips, three at a time** (*Show 3 more* / *Show all*; a chip links to the class's MySkillsFuture application inside its SSG registration window, its tooltip gives the run ID, class type and registration closing date, and an enrolled class shows a green *Enrolled* chip), and one row of same-height actions: **Register on Course Page**, **Direct Application** (MySkillsFuture) and **Grant Calculator** (opens with the course title and code filled in and the learner's date of birth from their profile; when it is missing the learner enters it). Starred courses also show in the **mobile apps** (`GET/POST /api/mobile/favourites`). A course counts as upcoming while the learner has a class in it that has not ended (today's and in-progress classes included) and attended once its last day arrives (membership follows `classMemberSql()`). Active = a WSQ/CASL/IBF course with an upcoming run, or one the SSG availability sync has classified whose approval is not rejected or expired. Badges: SSG funding tags from the SSG course API, PSEA / Free AI Sub from MySkillsFuture search (see *Sync Course Funding Tags*), UTAP from `course.is_utap_eligible`; each source falls back to the course's own funding flags until it has been read. Code in `lib/learner/browseCourses.ts`, `lib/learner/fundingBadges.ts`, `pages/api/learner/browse-courses.ts`, `pages/api/learner/course-favourites.ts` (table `learner_course_favourite`), `pages/api/mobile/favourites.ts` and `components/learner/BrowseCoursesView.tsx`
- Course browsing and enrollment
- Courseware access — Learner Guide, Learner Slides, Activities/Lab, Lab Simulator, Practice Exam and SkillsFuture link cards, unlocked from 8:30 AM SGT on the course start date (a card shows only when the course has that link)
- Progress tracking through learning units and subtopics
- Assessment submission and grade viewing — the course page re-reads the trainer's publish state every minute while visible and on tab focus, so a Written/Practical exam published mid-class appears without a reload. Learners upload answer files through one drop box (`components/learner/AssessmentUploadZone.tsx`) that starts uploading the moment files are chosen — no separate Upload button — by click / **Choose files**, drag-and-drop, paste (Ctrl/Cmd+V) or **Take photo** on phones. It shows per-file progress and a green "uploaded successfully" alert, rejects empty or over-100 MB files up front, retries a failed file once automatically, records each file as soon as it lands (so a later failure never loses earlier ones), and offers **Retry** for just the files that failed without re-uploading to Drive
- AI chatbot for personalized course assistance (external OpenClaw/Hermes agent via WhatsApp/Telegram)
- Certificate download after completion — issued only once the class has ended (from 6:00 PM SGT on the last day, or earlier if the trainer marks the learner Competent) and the minimum attendance is met; admins/trainers can still issue manually. The certificate of a WSQ, CASL or IBF course carries the learner's name in capitals exactly as on the NRIC, taken from their enrolment (the SSG enrolment for the class, else the SWDA / IBF Personal Form), whoever generates it; other courses use the TMS account name (`lib/learner/registeredLearner.ts`)
- Job search integration
- **Learner Calendar** — the learner's own **Confirmed** classes, past, current and upcoming (Month / Week / Day / List); clicking a class shows the course code and title, course run ID, time, mode of training, venue, Google Meet link, the trainer and the class's sessions (day, date, time, mode), with a **Go to Class** button that opens the class page (`lib/calendar/myCalendarRule.ts`, class membership by `classMemberSql`)
- **Header quick nav** — My Classes and the mobile app's **App Store / Google Play** badges in the top header (Learner Calendar, Ed Tools and Billing History stay in the sidebar)
- **Tools** — the full trainer tools catalogue mirrored in the learner sidebar (Ed Tools, Project Mgt, Six Sigma, Cyber Security, Networking, Finance, HR, Data Analytics, ML, Statistical, DOE, SPC, Sustainability, K8s, Blockchain, Quantum, Design, GenAI, Agentic AI, Virtual Tools), shared via `components/toolsData.ts`; clicking a tools group opens the same tool card page as the trainer role (GenAI Tools stays link-only for learners)

### Trainer Features
- **My Classes** — View assigned classes (upcoming, ongoing, completed). Current and upcoming classes show only when **Confirmed** (at least one enrolled learner and one confirmed trainer; a Pending class is hidden), and past classes only when they were completed with real enrolments — the same rule on the web (list and count cards) and in the mobile app (`trainerClassVisible` in `lib/class/confirmedClassRule.ts`). Trainer mode is scoped server-side to classes the trainer is assigned to (`course_run_trainer` or the legacy assigned-trainer columns, matched by user id or any of the trainer's emails) — listing, opening, publishing assessments and grading all return `403` for unassigned classes. An open class is in the page link (`courseId` + `runId`, the class run), so refreshing the page or using browser Back/Forward stays on that class instead of returning to My Classes; trainers' classes are looked up from their assigned classes, learners' from their enrolments (`findCourseForUrl` in `contexts/LmsContext.tsx`)
- **Trainer + Learner dual role** — trainers who enrol in the provider's own courses sign in and pick **Learner** mode (their enrolled classes, lessons, assessment submissions) or **Trainer** mode (only their assigned classes), switchable from the header's *View As* menu. Gated per tenant by `training_provider.trainer_learner_dual_role` (default off); enabling it backfills the Learner role onto every trainer and a `user_role_map` trigger grants it to every new trainer. A trainer enrolled as a learner usually has no `learner_profile` row, so learner screens find class members through `classMemberSql()` on the enrolment, never through `learner_profile` (the Lesson list once came back empty for them). A trainer can never grade their own enrolment
- **Trainer Calendar** — the trainer's own **Confirmed** classes, past, current and upcoming (Month / Week / Day / List); clicking a class opens a class popup with the course run ID, title, code, class dates, mode of training, venue, Google Meet link, trainers and a learner table (enrolment ID, status, contact, email), the class's sessions, and a **Go to Class** button that opens the class page (`lib/calendar/myCalendarRule.ts`; data from the trainer-scoped `GET /api/calendar/class-info`, assigned trainers only); the day popup shows the same sessions and learners for each class that day. Two of the trainer's classes that overlap in time are marked with a red dashed chip and a ⚠ Clash note
- **E-Attendance** — Digital attendance tracking, laid out class-first then session. Opened from a class page, the **Class** header is fixed — the course title with Course Run ID, Code, Start, End and Trainer pills, and **Back to Class** / **Refresh Sessions** at its top right — instead of a dropdown (the class picker, grouped into *Current & upcoming* and *Past classes*, appears only when E-Attendance is opened from the sidebar with no class; admins look a class up by Course Run ID; the open class and session tab are kept in the page link (`attendanceRunId`, `attendanceSessionId`), so a refresh reopens the same class on the same session, and **Change class** clears them; until a class is open the page shows one "Select a class" reminder under the picker and the sections below stay empty, with no table drawn). The class pills run the full width of the header card, so Trainer sits on the same row as the dates. The header also carries the SSG QR Attendance and E-Attendance List links, which belong to the class, not a session. Then **SWDA Enrolment** (every SSG enrolment for the run, all pages of the SSG search, plus learners who submitted the SWDA Enrolment form and are not on SSG yet as *Pending* rows, refreshed every 30 s; the header counts Confirmed, Pending and Cancelled, the table shows each learner's **Date of Birth**, and **Download Excel** saves the whole table as `SWDA-Enrolment-<run>-<date>.xlsx` with everything needed to enrol on TPGateway — course title, code and run, name, NRIC, date of birth, nationality, contact, email, sponsorship, employer name, UEN and contact person/email/number — with full NRIC/FIN in the file (the table on screen stays masked for trainers). Beside it, **Download SWDA Template** gives the learners not on SWDA yet filled into SWDA's own **Enrolment Upload Template V1.2** (`public/ssg_templates/Enrolment_Upload_Template_V1.2.xlsx`, upload tab only, dropdowns kept, dates as DD-MM-YYYY text; save it as CSV for TPGateway → Enrolments → **Bulk Upload**), for staff and the class's trainer; the page lists any row still missing a mandatory cell (mapping in `lib/ssg/enrolmentUploadTemplate.ts`)), then **Manual Attendance Taking**, laid out like ai-mms in one compact card: the **session tabs** on top — one per session, e.g. *Day 1 · Tue 17 Nov · AM (11✓)*, with the time range in place of AM/PM when a half-day has more than one session; the session running now opens first — with **Take Attendance** at the top right showing that session's check-in QR code (copy link, full screen), then the trainer signature row and the signed-sheet downloads, then Present / Absent / Total counts beside the action buttons, then the roster with a Signature column. Below it, **SSG E-Attendance Check** for the selected session has **Refresh E-Attendance** (re-reads the session's SSG sign-ins, uncached, together with the class's SSG enrolments, so *Confirmed Enrolments* counts learners enrolled on TPGateway after the page was opened; every e-attendance load, including **Refresh Sessions** and a session tab, does the same and keeps the current list on screen until SSG answers; the TPG attendance API lags SSG's own E-Attendance List by tens of minutes, so for the session running now the server also reads SSG's live list — `myskillsfuture.gov.sg/api/take-attendance/<Digital Attendance ID>` and its public `get-attendance` feed — matches each name to the learner's NRIC from the run's enrolments and adds those sign-ins as present (a sign-in whose name matches no enrolment is still counted in *E-Attendance Taken*, so it always equals SSG's list of trainees, and is named under *Signed in on SSG but not a confirmed enrolment of this class*, `traineeSignIns` in `lib/attendance/sessionKpis.ts`); when two sessions are open at once around a session boundary SSG shows a session picker instead, and each of its choices (`?courseSelection=<n>`) is read; the same merge runs in *Sync from SSG* and the auto-sync on a run's last day, `lib/ssg/liveAttendance.ts`) and three KPIs — *E-Attendance Taken*, *Confirmed Enrolments* (Confirmed SSG enrolments only) and *Manual Attendance* — that should be equal: green when they match, amber with the missing names when not. They count learners only: SSG lists the trainer's own sign-in too, so the E-Attendance table numbers and counts the learners in its header and lists the trainer after them, marked *+ 1 trainer* and not counted, and the KPI card names that sign-in; **Course Session Attendance** (SSG QR records) follows. Manual Attendance lists each learner with email and phone, Present/Absent and Reason of Absence, with **Mark Present / Mark Absent** for ticked rows, **All Present** and **+ Add Learner**; learners signed in on SSG e-attendance are ticked present automatically (trainer/assessor sign-ins are not copied) — but only where nobody took manual attendance: a manual mark (the learner's QR check-in or the trainer's Present/Absent) always wins over the SSG tick, which exists for when the trainer forgot (`course_attendance.marked_via`: `checkin`, `trainer`, `ssg`; `lib/attendance/markSource.ts`). The tick does not wait for the trainer to open a session: the hourly `sync_ssg_attendance_live` job (`:20`, 9 AM–8 PM SGT) copies the SSG e-attendance of every started session of every class in progress, the 6 PM `auto_sync_attendance` job covers classes in progress or ended in the last 7 days, and downloading the signed sheet syncs the class first (`lib/ssg/syncRunSsgAttendance.ts`, `lib/attendance/ssgTickRule.ts`). Each learner is listed once: a learner who joined with no NRIC on file (self-enrolled, checked in by QR, or added by hand) has a placeholder row keyed to their account, and once their NRIC is known that row is folded into their NRIC row — present if either says present — so they are not also shown as an absent "Manual" learner (`lib/attendance/foldPlaceholders.ts`, run when the list loads, on save and in the SSG attendance sync). **Save Attendance** saves only the rows changed since the last save, so it never overwrites a learner's QR check-in, and the table picks up new check-ins every few seconds while the QR is shown
- **Take Attendance QR (class check-in)** — two kinds of QR open the public `/checkin/<token>` page (no login): one per session (`course_session.checkin_token`), and one per class, the **Manual Attendance QR** in the top card of E-Attendance (`course_run_checkin`), which picks the session by the clock — the session running now from 30 minutes before it starts, else AM 8am–12pm / PM 12pm–6pm on a class day — and its **Take Attendance** dialog shows the **Manual Attendance** QR with no explanation text; the **zoom** icon at its top right opens it full screen as on ai-mms (light backdrop: course title, course code, session, a large QR, the Course Run ID box and the link). Learners do two things: **1. SSG e-attendance** (Singpass sign-in) and **2. Manual attendance** (signature and check-in). **Show SSG QR side by side** opens SSG's own e-attendance page for the class in a browser window on the left half of the screen (the trainer chooses Trainer there for SSG's live QR, which changes every 15 seconds and so cannot be copied, and SSG's page refuses to load in a frame) and shows the Manual Attendance QR full size on the right half, the halves labelled *1. SSG E-Attendance* and *2. Manual Attendance* (subtitled *Learners Sign and Register to TMS*), so one projected screen serves both; if the browser blocks the window, the left half says so and offers *Open SSG window again*. Closing the full-screen view (X, a click outside the QR, or Esc) also closes the SSG window it opened. The class's first session is titled **Register on TMS and Take Attendance** (SSG e-attendance, manual attendance and TMS registration in one go); later sessions **Take Attendance**, on the dialog and on the check-in page. The page follows the ai-mms check-in layout and stays light in phone dark mode: the Course Run ID in a large box at the top, a **Learner / Trainer** switch, Name, Email and Contact (optional), Course Title, Course Code, Course Run ID, Session, Date and Time already filled in (read-only), and a **finger signature** pad (required). From the second scan on the same phone (the PM session, the next day), the remembered name and email are shown filled in, so the learner only signs and taps Check In (*Not you? Change details* opens the full form); a phone remembered by its number alone is found by that number. A browser signed in to the LMS opens filled in from that account (the API returns `me`, the viewer's own details only: on Trainer Check In for the class's trainer, on the learners' form for a learner-only account). A learner already on the class (SSG enrolment, local enrolment or enrolment request) is found by email, or by a name that fits exactly one learner under any name the class knows them by (SSG, TMS account, enrolment request; words in any order: `findRosterPersonByName`), so a learner who types a different email checks in to the TMS account they already have instead of creating a second one, and from their second session by **phone number alone**; anyone else is registered on the class on their first check-in (account + Confirmed enrolment) and can sign in with an email code. The phone remembers the name and email for later sessions (localStorage only, never sent elsewhere); a remembered **Trainer** role belongs to that class only (`lib/attendance/checkinProfileRule.ts`), so a person who teaches one class and attends another as a learner on the same phone gets the learners' form there, and a class's own trainer who submits the learners' form is switched to Trainer (API code `IS_TRAINER`) with their signature kept. A check-in marks that session present in `course_attendance` — on the learner's NRIC row when known, else `_uid_<user id>` — and is refused before the session's date and after the class ends + 1 day; the trainer's email is refused as a learner. The **Trainer** option retitles the page **Trainer Check In** and signs for the session as the class's trainer (it accepts only an assigned trainer's email). The trainer takes manual attendance with the **Trainer Check In** button beside each **Take Attendance** button (trainer view of E-Attendance only, not Admin → Check Attendance): like Take Attendance it shows a QR (titled **Trainer Check In**) that the trainer scans with their own phone to sign the session. The trainer takes both attendances, so on a screen 1024px or wider it opens side by side like the learners' view: SSG's e-attendance page on the left, the trainer's QR on the right (without the link printed, which names the trainer, and with **Open on this computer**); a narrower screen shows the dialog with **Show SSG QR side by side**. Its link is the class's (or the session's) form with `?as=trainer&k=<ticket>`: the ticket (`lib/attendance/trainerTicket.ts`, HMAC-signed, bound to the class, 12 hours, issued only to one of the class's trainers by the link APIs' `?as=trainer`) fills in the trainer's name and email on a phone that is not signed in to the TMS, and the phone remembers them for later sessions. *Open on this computer* opens the same form here, where the TMS sign-in fills it in. The learners' QR codes carry no ticket. A present learner or a held session with no check-in signature takes the signature from the class's Assessment Summary Records, else from assessment grading (the learner's saved signature, the trainer's saved assessor signature), on the E-Attendance page (*from ASR* / *from Assessment*) and on the signed attendance sheet (`lib/attendance/fallbackSignatures.ts`). It is LMS attendance only: learners still take SSG e-attendance with the SSG QR. Rate limited per IP, with a honeypot. Code in `lib/attendance/checkin.ts`, `lib/attendance/sessionLabel.ts`, `lib/attendance/trainerTicket.ts`, `pages/api/public/attendance-checkin.ts`, `pages/api/trainer/session-checkin-link.ts` / `class-checkin-link.ts` (assigned trainers and staff only), `components/attendance/SignaturePad.tsx` and `pages/checkin/[token].tsx`
- **Signed attendance sheets** — signatures are stored per session in `course_attendance_signature` (one per learner, one per trainer; a later signature replaces the earlier; `lib/attendance/signatures.ts`). On E-Attendance, Manual Attendance shows each learner's signature, the session's trainer signature with **Sign as Trainer**, and downloads in the ai-mms format for trainers and staff: **Signed sheet (PDF)** for the session or all sessions (the download first copies the class's SSG e-attendance, so a learner SSG has is not printed Absent) (A4 landscape, one page per class day, signatures in the AM/PM columns, trainer signature row) and **Excel** (summary sheet plus one sheet per session) (`lib/attendance/attendanceSheet.ts`, `pages/api/trainer/attendance-sheet.ts`). Signatures missing at check-in are filled from the class's signed **Assessment Summary Records**: a present learner without a check-in signature (typically ticked from SSG) gets their ASR signature, and a held session the trainer did not sign gets the trainer's ASR signature; a check-in signature is never replaced (the roster labels these *from ASR*; the Excel *Signed* column says *Yes (ASR)* and *Marked by* names the source). The sheet lists each learner once: a learner with two accounts on the class (the SSG-enrolled one and a self-registered one, often with a mistyped email) is one row, matched by name or email within the class, present when either account is, with the ASR signed from either account (`lib/attendance/samePerson.ts`); the trainer's own SSG e-attendance shows in the trainer signature row, never as a learner. **Save to Drive** — and the hourly `sync_attendance_sheets` job (`:40`, classes running or ended in the last 3 days, `POST /api/external/sync-attendance-sheets`) — writes a PDF per started session, the combined PDF and the workbook into the class's **Assessment Summary Records** folder (created if missing), updating files in place, skipping unchanged ones and never deleting; the 18:40 and 19:40 runs pick up the ASRs signed at the end of class (`lib/attendance/attendanceSheetDrive.ts`)
- **Enrolment Requests (enrolment QR code)** — for learners who join a class and take e-attendance before they are enrolled on TPGateway. The class page's **SWDA Enrolment** section (after E-Attendance; collapsed, with a zoom icon for a full-screen QR) shows a centred **enrolment QR code** (copy link, full-screen view for projecting, and **View Enrolments**, which opens this class's SWDA Enrolment list on E-Attendance scrolled to the table — trainers in the app; in any other view, anyone holding the Admin role is switched to Admin → Check Attendance for the run, `/?adminPage=checkAttendance&courseRunId=<run>&section=swda-enrolment`) with the class's **Enrolment Requests** list under it that is separate from the SSG attendance QR code and never affects e-attendance. A learner scans it, opens the public `/enrol/<course_run_uuid>` page (no login), a single white page in the same format as the class check-in: Trainee Name (as in NRIC), NRIC/FIN, Date of Birth, **Nationality** (dropdown: Singapore Citizen, Singapore PR or Foreigner — `lib/learner/nationality.ts`), Email, Contact Number and Sponsorship, with the Course Code, Course Run ID and Date filled in read-only. Sponsorship is Self or Company Sponsored; for company-sponsored only the **Company Name** is required, and the UEN and contact person, email and number are optional (staff add what is missing with **Edit company** on the request; **Enrol on TPGateway** asks for them first). On submit, if the NRIC or exact name matches an SWDA enrolment for the class the page says they are already enrolled (with the **Enrolment ID** for an NRIC match) and nothing goes to staff. Either way the learner is registered on the class (account + Confirmed local enrolment, linked to the request), and the result screen shows the exact email that opens the class with **Sign in to my class** (`/?signin=<email>` fills in the login page and sends the one-time code) and **Wrong email? Change it**. Submitting again with another email moves an unused registration to that email, so the learner never signs in to an empty account; a registration that is already in use stays put and the page shows (masked) which email to sign in with. For a corporate class, **Set company for all** writes one company name, UEN and contact to every pending company-sponsored request (learners type these differently; blank fields keep each learner's own value). Submissions list as **Pending** for staff and the class's assigned trainers, who **Enrol on TPGateway** one at a time or **Enrol all pending** in one go (duplicate-safe: an existing SSG enrolment is adopted, not recreated), record a ref obtained elsewhere (**Enter Ref**), or dismiss. Enrolling finds or creates the learner's account and class enrolment by email, and refuses an email that already belongs to a learner with a different NRIC. The QR is offered for SSG-funded classes only (not Non-WSQ), from 14 days before the class starts to 30 days after it ends; the public route is rate limited and never returns stored personal details. Table `enrolment_detail_request` (`database/migrations/add_enrolment_detail_request.sql` + `add_enrolment_detail_request_nationality.sql`, also created at first use); code in `lib/learner/enrolmentDetailRequest.ts`, `pages/api/public/enrolment-request.ts`, `pages/api/enrolments/detail-requests.ts`, `pages/enrol/[runId].tsx` `components/trainer/EnrolmentRequestsPanel.tsx` and `components/trainer/SwdaEnrolmentSection.tsx`
- **Class WhatsApp Group** — the class page has a **WhatsApp Group** section (class trainers and staff) where the trainer pastes the group's invite link (`https://chat.whatsapp.com/<code>`, checked and stripped of WhatsApp's tracking query); the section shows it with a QR code. After a learner signs and checks in to the class's **first session** on the `/checkin/<token>` form, the confirmation shows **Join WhatsApp Group** with the link and its QR, so learners can join the group; check-ins to other sessions (Day 1 PM, Day 2 …) do not show it, and the check-in form itself never shows the link. With no group set, neither place shows anything. The learner's own class page always shows a **WhatsApp Group** section, past classes included: the Join button, QR and link when the class has a group, otherwise a note that the trainer has not added one yet; the link goes to class members only (`classMemberSql`; the GET of `/api/trainer/class-whatsapp-group` is open to the class's learners, changing the link stays with its trainers and staff). When the group is set, the full-screen view of the learners' Manual Attendance QR on E-Attendance (on its own and on the right half beside SSG) shows **Scan to Check In** with a **Join Class WhatsApp Group** QR beside it, on the class's **first session only** (learners join once, at the start; not on later sessions or Trainer Check In); the link is read again each time the QR opens. Stored in `course_run.whatsapp_group_link` (added at first use). Code in `lib/class/whatsappGroup.ts`, `pages/api/trainer/class-whatsapp-group.ts`, `components/trainer/WhatsappGroupPanel.tsx` and `components/trainer/TrainerAttendanceDashboard.tsx`
- **Practice Exam (AI Exam / Tertiary Exams)** — for courses with a practice exam on the exams site (e.g. TGS-2026061312 Claude Certified Architect Foundation → CCAR-F), the class page shows a **Practice Exam** section right after **Lesson**. A course is linked to its exam in the course editor under **Course Settings → Practice Exam** (toggle + pick from the live exams catalogue; `course.practice_exam_code`, applies to every class of the course). The class's assigned trainers then **Register** its learners — and the class's trainers themselves — (name + email) in one click or one at a time. The exams site creates an account for a new email, assigns the practice exam, emails each person a link to that practice exam with the steps to sign in by email code (OTP) — once, when first registered for the class — and records the **Course Run ID**, **Register Date** and the remark **Registered from TMS**. The section starts collapsed, with the exam code, the registered count and the Register button in its header; expanding it (or clicking Register) lists each person with their register date and whether they have signed in. Registering again is safe. A **Self-Register** button opens a full-screen QR code for the class: a learner scans it, enters their name and email on the public `/practice-exam/<class id>` form (`pages/practice-exam/[runId].tsx`, `pages/api/public/practice-exam-register.ts`; open from 14 days before the class to 30 days after, rate limited) and is registered with the remark **Self-registered from TMS**; anyone who used an email not on the class list appears in the section with a **Self-registered** tag. Learners come from the class's local enrolments (cancelled/withdrawn excluded). The API token and site URL are saved under **Company Settings → Integrations → AI Exam** (`EXAMS_API_TOKEN` / `EXAMS_API_URL` env vars are the fallback); the feature is off without a token. Code in `lib/practiceExam/examsApi.ts`, `pages/api/practice-exam/{course-run,course}.ts`, `components/trainer/PracticeExamPanel.tsx` and `components/developer/CoursePracticeExamSetting.tsx`; columns via `database/migrations/add_course_practice_exam_code.sql` and `add_training_provider_exams_api.sql` (also added at first use)
- **Assessment Grading** — Rubric-based grading with Assessment Summary Record support; each learner row shows per-method submission status (WA Written, PP Practical, CS Case Study, RP Role Play, OQ Oral Questioning) ticked when the learner has submitted, a read-only **CF (Course Feedback)** box ticked automatically once the learner submits the class's Course Feedback form (web QR form or phone app; the QR form often carries only a typed name, so a response counts for a learner when it gives their account, one of their emails, or a name that fits exactly one learner in the class, e.g. "Beng Nah Seah" for SEAH BENG NAH: `lib/feedback/feedbackMatch.ts`), a manually-ticked **TQ (TRAQOM survey)** box — SSG publishes no per-learner survey completion feed, so the trainer confirms it — with per-method and TRAQOM completion counts (e.g. WA 3/7, TRAQOM 5/7) and a refresh button in the roster header, plus Mark All Competent and bulk certificate sending. Each row shows, in this order and towards the middle of the row so long names and emails have room: the assessment methods (WA, PP, …), CF, TQ, **ASR** (the learner signed their Assessment Summary Record), **AS (Assessor Sign)** and an **Assessor Sign** button; the legend above the roster follows the same order. One assessor sign-off (`lib/assessment/assessorSignOff.ts`): the button, or ticking AS, puts the trainer's signature on the learner's Assessment Summary Record **and** every submitted assessment — signing either one anywhere (roster, the record card, the trainer's phone) signs the other — and unticking AS removes both. A learner who holds several enrolment rows in the same run (a manual LMS signup plus the SSG-synced record) appears **once**, listing every email they enrolled under; the SSG row is primary (NRIC, certificate), submissions are unioned across rows, and competency/TRAQOM toggles update every row. Learners removed from the class (enrolment status *Admin Removed*, *Cancelled* or *Withdrawn* — e.g. no-shows) are left off the roster and its counts, unless the row already holds a grade or certificate — or the enrolment is only *Cancelled* on TPGateway while the learner was marked present in the class (staff cancel and re-create enrolments mid-class, e.g. to change the sponsorship), in which case the learner stays gradable. Beside TQ sits the **AS (Assessor Sign)** box: the trainer records their assessor block once — name, NRIC, date and a mouse/touch-drawn signature (Trainer Profile → Assessor Signature, or the dialog on the roster) — and ticking AS stamps it into the "Assessor Name / NRIC / Date / Signature" block of every PDF, Word (DOCX) or OpenDocument (ODT) file the learner submitted, uploading the stamped copy next to the original in Google Drive; unticking restores the originals. Only the assessment paper is signed: images, video, audio and any other upload (xlsx, zip, ipynb, design files …) are evidence, never stamped, never reported as unsupported, and never holding back the AS tick, which counts the papers only (`lib/assessment/assessmentDocumentRule.ts`). A **Mac Pages (.pages)** submission is converted to PDF automatically and signed as `<name> (signed).pdf` (the .pages file stays the original): headless LibreOffice does the conversion, and `lib/assessment/pagesToPdf.ts` repairs the import first — answer boxes grow to fit instead of clipping, pasted screenshots (including HEIC) are put back in the boxes they were pasted into, in document order read from the Pages file itself (`lib/assessment/pagesIwa.ts`), and Mac font names are mapped to metric-compatible Linux fonts so the layout holds. The roster header carries, in the same order, per-method, Course Feedback (CF), TRAQOM, ASR, Assessor Sign and Competent counts plus a prominent Refresh, a **Watch Demo** link opens a 70-second narrated walkthrough of the sign-off flow (`public/videos/assessor-sign-off-demo.mp4`, learner details and NRIC masked), and each learner's email links to their **Assessment Records** folder in Drive (Course → Assessment Records → Session → Learner; the folder id is stored on upload and back-filled from the file's Drive parent for older submissions). Opening Assessment Grading auto-collapses the trainer's left sidebar to its icon rail so the wide roster has room; it re-expands on leaving the page (unless the trainer toggled it meanwhile). The selected class is kept in the page link (`gradingRunId`), so refreshing Assessment Grading reopens the same class's roster; the param is dropped on leaving the page
- **Duplicate learner accounts** — a learner who checks in, fills the Course Feedback form or self-registers with a personal or mistyped email gets a second account beside their SSG-enrolled one, and the grading roster shows them twice. Two accounts in one class are the same person when they share an NRIC (a masked `Sxxxx907Z` matches on its last 4), the same name words in any order (`TAN CHOON KIAN, JIMMY` / `TAN CHOON KIAN JIMMY`), the same email before the @ (`terrez_tam@ite.edu.sh` / `…@ite.edu.sg`) with a shared name, or one name inside the other when it fits only one learner (`Ellya Abdullah` / `Ellya Hafsah Binte Abdullah`); two different full NRICs never match (`lib/account/samePersonRule.ts`). The roster flags them with a **Same learner as #N? Merge** chip, and a trainer can also tick 2–3 rows and click **Merge Selected**, or click **Auto Merge (N found)**: the system checks the whole class, lists each duplicate with the account it keeps and why they match (a pair only staff can settle shows its reason and cannot be ticked), and merges the ones the trainer leaves ticked (`POST /api/trainer/auto-merge-learners`: a dry-run scan, then `confirm` pairs, merged only when the scan still pairs them); the dialog shows which account stays (the SSG-enrolled one) before anything changes (`POST /api/trainer/merge-learners`, `dryRun` for the plan). The hourly job **Merge Duplicate Learner Accounts** (`auto_merge_duplicate_learners`, `POST /api/external/auto-merge-duplicate-learners` with `dryRun` / `courseRunId`; tenant opt-in) merges them automatically in classes running now, starting tomorrow or ended in the last 14 days. A merge (`lib/account/mergeAccounts.ts`, one transaction) moves enrolments, attendance (a manual mark over an SSG tick), check-in signatures, assessments, ASR, grading, Course Feedback, TRAQOM and profile gaps to the kept account, adds the other emails to it so the learner still signs in and checks in with either, deletes the emptied account and logs a JSON backup in `account_merge`. It stops instead when both accounts hold a signed ASR or different grades for the class, or two active SSG enrolments, and never merges staff or trainer accounts
- **Critical Reminders** — a red-bordered block pinned under the course page's left menu. In Trainer mode (after the menu, which lists one entry per section in page order — the courseware documents all sit under *Courseware Link*) it lists the four duties and rules that gate payout: TRAQOM is mandatory (a learner who misses the survey delays the trainer payout), mark each learner Competent in Assessment Grading once all assessments are in, digitally sign each learner's assessment there, and no trainer payment is made for learners who give an overall course review rating of 2 out of 5 or below; the grading items jump straight to the Assessment Grading section. In Learner mode (after *Certificate*) it lists the learner's own must-dos: TRAQOM is mandatory (learners must complete it to be marked COMPETENT), download the assessment questions as a Word document, and answer every question then submit the assessment online, watching for the green "submitted successfully" notification; each item jumps to the TRAQOM Survey or Assessment section
- **Assessment Summary Record e-signing** — the Assessment Summary Record card on the course page is signed inside the LMS instead of printed and scanned. The learner records their name, NRIC and a drawn signature once (Learner Signature dialog, `/api/learner/signature`) and clicks **Sign Assessment Summary Record**; the trainer reuses their assessor block (the same one the grading roster stamps) and signs each learner from a roster of the class — or **Sign All** — with per-learner Learner/Trainer signed dates and a link to the PDF. Every signature regenerates the PDF from the course's ASR template (`assessment_summary_record_url` — PDF, Google Doc or Word) with all blocks signed so far: the Candidate and Assessor **name, NRIC (last 3 digits + letter, as the form asks), signature and date** are drawn into the sign-off table on the last page, whose cells are located from the label text so any course's template works, the **COMPETENT** box above it is ticked for every learner (the box is found from the template's drawing, `SUMMARY_RECORD_OUTCOME` in `lib/assessment/summaryRecord.ts`), and the file is placed in the learner's Assessment Records folder in Drive (replaced in place, so the link stays stable). Unsigning removes that party's block and regenerates; a manually signed scan can still be uploaded as a fallback. The signature is saved even when the PDF can't be built (e.g. the course's ASR template link points to a Drive file that was deleted — Drive reports that as *File not found*): the card shows an amber warning asking for the template link on the course to be updated, and once it's fixed the trainer's **Generate PDFs (n)** button (`POST /api/assessments/summary-record` `{ action: 'regenerate' }`) rebuilds every missing or out-of-date PDF in the class (`all: true` rebuilds every signed record, e.g. after the stamped layout changed). A **Watch Demo** link on the trainer's card opens a 100-second narrated, captioned walkthrough of the online sign-off (`public/videos/asr-sign-off-demo.mp4` + `.vtt`, NRIC and learner details masked) — every learner and trainer signs online, for **every class** (Physical, Virtual or Hybrid). Tables: `learner_signature`, `assessment_summary_record` (`database/migrations/add_assessment_summary_signature.sql`)
- **Sign the Assessment Summary Record on a phone** — beside the signature dialogs, a QR code lets the learner or the trainer sign on their phone instead of with a mouse (someone already on their phone taps the QR code, or *On your phone already? Tap here to sign*, to open the same page there): the phone opens `/sign/<token>` with no sign-in (the 30-minute ticket stands for that person; only its hash is stored, `sign_on_phone_ticket`), and the computer picks the signature up. With a class, a learner's phone signs their own Candidate block and an assessor's phone signs the Assessor block of every learner still unsigned. The trainer can also show one class QR code (`/asr/<class id>`): each learner signs in on their phone with the usual email code and signs their own record. Rule: `lib/assessment/signOnPhoneRule.ts`
- **Assessment Summary Records to the assessor** — **Download ASR (n)** on the trainer's ASR card, beside **ASR Folder Link** (the class's *Assessment Summary Records* folder on Drive, `GET /api/assessments/summary-record?folder=1`; the folder is added to an older class folder that lacks it), `GET /api/assessments/summary-record-download` merges every signed ASR of the class into one PDF, also saved in that Assessment Summary Records folder next to each learner's own signed copy. At 7 PM SGT on a class's last day the scheduler task *Email Assessment Summary Records to Assessor* (`auto_send_asr_to_assessor`) rebuilds every signed record of the class and emails the combined PDF to the assessor (the class trainers and whoever signed the Assessor block) with the course title, course code, course run ID and assessment date, copied to the task's CC Recipients (blank = the company mailbox). Every link in the email opens for its recipients, whatever Google account they use: each learner's signed PDF and the combined PDF are viewable by anyone with the link, and the class's Assessment Records folder is shared read-only with every To and Cc address (no Google notification email; `lib/assessment/summaryRecordSharing.ts`). Each class is emailed once (`assessment_summary_record_bundle`). Rule: `lib/assessment/summaryRecordEmailRule.ts`
- **Class venue on Class Details** — a Physical class shows its own TPGateway venue when it is at another postal code (a client's premises); a class with no venue or at the tenant's own postal code shows the tenant's default class venue (tenant config keyed by UEN, else the company address), never N/A. Every role gets it: learners from `GET /api/courses/detail`, trainers from `GET /api/courses/trainer-detail` (carried through `LmsContext`), staff from the run detail when the course-level detail has no run. Rule: `lib/class/classVenueRule.ts`
- **Assessment records stay in their class folder** — every recorded assessment file lives in *Course → Assessment Records → Class → Learner* on Google Drive. When a trainer (Editor on that tree) removes a learner's upload from the folder, Drive cannot trash a file the trainer does not own and drops it in the root of the app account's My Drive. The hourly job **Restore Stray Assessment Files** (`restore_stray_assessment_files`, `POST /api/external/restore-stray-assessment-files`; `mode=recent&days=N` for a deeper check, `dryRun=true` to preview) moves any such file back to the learner's folder. Every assessment file the app writes (learner uploads from web and app, signed copies, the Assessment Summary Record PDF, uploaded summary records) is stamped with its home in Drive `properties` (learner folder, class, learner name), so the job also restores a file whose submission row is gone: deleting a submission removes only the row and leaves the file in the learner folder. Signed copies are always created in the learner folder, never in My Drive root. On the web, learners can delete only their own unsigned uploads (as in the apps); staff can delete any. Rule in `lib/google-drive/assessmentFileHomeRule.ts`, applied by `lib/google-drive/assessmentFileHome.ts`
- **Collapsed course page in Trainer mode** — the Lesson topics (Topic 1…n) and the Assessment Summary Record card mount collapsed for trainers, so the course page opens as a compact list of headings that expand on click; learner, admin, developer and training-provider views keep them open by default. The Announcements and **Virtual Class Link** (Google Meet / Zoom / Teams — the provider is named on its Join button) cards start collapsed for every role. A learning unit titled just "Lab" or "Labs" only points at lab material, which learners already open from Courseware → Activities/Lab, so for every course type it is hidden from the Lesson section and left out of learner progress (`lib/courseLessonUnits.ts`); the row itself stays and is still editable in the course editor
- **Course page layout** — in Trainer mode the course page fills the width beside the left menu, with Course Details as a one-third column (320px minimum). On phones the trainer menu starts as its icon rail and folds back to it after each tap, so the page keeps the screen width; Course Details is in the Course Menu drawer there. The side panel holds two cards: **Course Details** (course title, course ref code, TSC title and code, funding validity start and end dates, training/assessment/total hours) and, for trainers and learners, **Class Details** (trainer or trainers — from `course_run_trainer`, falling back to the run's assigned trainer, then the trainer on TPGateway; trainers get it from `GET /api/courses/trainer-detail` carried through `LmsContext`, learners from `GET /api/courses/detail` — class start and end dates, Course Run ID, Digital Attendance ID, class type and class status). Admin, Training Provider and Developer views see the course, not a class, so they get Course Details only
- **Announcements & class materials** — sits right after E-Attendance on the class page (and in the left menu), collapsed by default with a post count in its header. An assigned trainer of the class (or staff) gets an always-open composer: type a message (web links go in the message itself), attach a document with the button or by drag-and-drop (max 50 MB), then **Post** (or Cmd/Ctrl+Enter). Web addresses in the message become clickable, so a reference list fits in one post. Posts list in chronological order (oldest first, toggle to newest first) with the date, time and poster on each, and every learner of that class sees them on their LMS class page. Posting and deleting are limited to staff and the class's assigned trainers (`requireCourseRunTrainer`). Attached documents go to the company's chosen document store (`lib/documentStorage.ts`: Microsoft OneDrive when Company Setting → Integration has OneDrive on and Google Drive off, otherwise Google Drive). OneDrive is not wired up yet, so those companies are asked to share a OneDrive link instead. On Google Drive the document is uploaded into the class's session folder under *Course → Assessment Records* (the same folder as the class photos, via `ensureSessionAssessmentFolder` in `lib/google-drive/assessmentRecordFolder.ts`) and shared view-only by link so learners can open them — never onto the app server's disk; if Drive is unavailable the post is refused with a message rather than stored locally. Deleting a post withdraws the link-sharing but keeps the document in Drive as a class record. Older posts from before this change still serve their files from `/uploads/announcements/`
- **Course Feedback & TRAQOM Survey card** — the class page (Learner and Trainer modes) shows two QR codes side by side: the SSG TRAQOM survey and the in-house **Course Feedback** form at `/feedback/<course_run_uuid>`, which pre-fills the course title, code, trainer name and class start/end dates from that run. The learner never types their name or email: the class ticket their attendance check-in saved on the phone (or their TMS sign-in) gives the form their TMS account's name and sign-in email, filled in for them and still editable in case anything is wrong, and the response is linked to that account (`lib/feedback/classLearnerIdentity.ts`); a phone with no ticket falls back to the details its check-in remembers. The QR is derived from the loaded class detail (the same source as the title and dates on the page), so it always points at the class in session; the Attendance and Grading pages' **Back to Class** reload the whole class rather than only swapping the selection. A Training Provider can override the QR with an external feedback URL from the Training Provider profile. The TRAQOM QR and Open Link go through the public page `/traqom/<class UUID>` (`pages/traqom/[runId].tsx`, `POST /api/public/traqom-scan`, rate limited), which ticks **TQ** on the trainer's grading roster for the learner who scanned it and then redirects to the SSG survey. The learner is found without typing anything when possible: a signed ticket naming their TMS account for the class (`lib/traqom/scanTicket.ts`), which the phone app's link carries and which every learner check-in on the phone also saves (`lmsTraqomTickets`), so TQ is ticked on the account they sign in to the TMS with however they typed their email; their LMS session on the phone; an email saved from an earlier scan, or the digital-attendance check-in made on the same phone (`lmsCheckinProfiles`, the source the Course Feedback form also fills in from), matched to the class roster by email or by a phone number that fits one learner (`findRosterPerson`); else by a name that fits exactly one learner on the class; the page never asks for a name or email: a learner none of these finds still goes straight to the survey (after 6 s at the latest), and the trainer can tick TQ by hand; SSG publishes no per-learner completion, so the trainer can still tick or untick TQ by hand (`lib/traqom/scan.ts`). The learner phone app's TRAQOM link carries a signed 30-day ticket naming the signed-in learner (`?k=`, `lib/traqom/scanTicket.ts`), so opening it in the phone's browser ticks TQ without asking for an email; trainers get the plain link. A single **zoom** icon in the section header (or a click on either QR) opens both codes side by side in a full-window view sized to the screen, so a trainer can project them to the class without browser zoom; the X icon, Esc or a click on the backdrop returns to the class page.
- **Post Course Feedback Summary (class reviews)** — a collapsible **Post Course Feedback Summary** section after the Assessment Summary Record on the class page (Trainer and staff views; also in the left menu). Opening it loads the class's Course Feedback summary: Class, Course Code, Dates, Trainer and Responses pills and the average for each rating question plus the overall average. **View all feedback** (in the section header, and under the summary) opens the **Course Feedback** page — for trainers inside the app beside the trainer menu, with **Back to Class** at the top right like E-Attendance (`components/trainer/TrainerClassFeedbackPage.tsx`, trainer page `classFeedback`); from staff views as `/class-feedback/<course_run_uuid>` in a new tab — laid out like the ai-mms class reviews page: a **Course Feedback** header card (course title, the class pills and Back to Class), a card with the average for each rating question and the overall average, then one table with a row per learner — Q1…Qn (hover a heading for the question), a column for each written question (blank answers shown as —) and the submitted time — with **Refresh**, **Export CSV** and **Print** above the table. The class's assigned trainers see *Learner 1, 2, …* and no identity answers; staff see names and emails. The course details the form fills in itself are not repeated. Questions come from the form the responses were given on (else the provider's template, else the built-in default); each response's answers are labelled by its own form. Code in `pages/api/trainer/class-feedback.ts` (assigned trainers and staff only), `components/trainer/ClassFeedbackSection.tsx`, `components/trainer/ClassFeedbackView.tsx` (shared page body) and `pages/class-feedback/[runId].tsx`
- **Training Hours** — the trainer's completed classes in a date range with Course Run ID, start and end dates, course title, course code, **Pax** (learners marked present in e-attendance), **Duration** (class days), and training, assessment and total hours, with totals and a CSV export. A class counts only when it really ran: ended, not Cancelled or deleted, with an enrolled learner (`classMemberSql()`) and real e-attendance (`trainingHoursClassSql` in `lib/trainer/trainingHoursRule.ts`, also used by the mobile apps' `GET /api/mobile/hours`)
- **Past Attendance** / **Past Assessment** — Historical records; Past Attendance shows each class's pax (SSG-Confirmed learners who took e-attendance, `lib/class/actualPaxRule.ts`) beside Enrolled, E-Attendance and Manual Att. counts
- **Trainer Guides** — **Physical**, **Virtual** and **Hybrid Class Guide** and the **Assessment Guide**, each a numbered step-by-step flow coloured by who does the step (trainer, learner, both, system): SSG attendance with Singpass and the signed Manual Attendance each session, the class Google Meet with cameras on and a class photo (virtual/hybrid), the lesson, Course Feedback and TRAQOM, then the assessment briefing, grading, signing, the signed Assessment Summary Record and the final attendance sheet. Shared layout in `components/trainer/GuideFlow.tsx`; pages `LessonDeliveryGuidePage.tsx` (variant `physical` / `virtual` / `hybrid`) and `AssessmentGuidePage.tsx`
- **Trainer Payout History** — View past payouts and tier breakdown

#### Trainer Tools

- **Ed Tools** — Interactive classroom tools:
  - [Ice Breaker](https://alfredang.github.io/ice-breaker/), [Pinboard](https://alfredang.github.io/pinboard/), [Break Timer](https://alfredang.github.io/musical-timer-countdown/), [Word Cloud](https://alfredang.github.io/wordcloud/), [Flash Cards](https://alfredang.github.io/flashcard/), [Live Q&A](https://alfredang.github.io/live-qna/), [Whiteboard](https://alfredang.github.io/whiteboard/), [QR Code Generator](https://alfredang.github.io/qrcodegenerator/), [Padlet](https://alfredang.github.io/padlet/), [Collaborative Note](https://alfredang.github.io/collabnote/), [Collaborative Flow](https://alfredang.github.io/collabflow/), [Collaborative Kanban](https://alfredang.github.io/kanban/), [Live Poll](https://alfredang.github.io/livepoll/), [MindMaps](https://alfredang.github.io/mindmapping/), [Spinning Wheel](https://alfredang.github.io/spinning-wheel/)
- **Project Mgt Tools** — [RACI Matrix](https://alfredang.github.io/raci/), [Digital/AI Transformation](https://alfredang.github.io/digitaltransformation/), [Agile/Scrum](https://alfredang.github.io/scrum/), [Design Thinking Studio](https://alfredang.github.io/designthinking/), [BMC Studio](https://alfredang.github.io/bcm/)
- **Six Sigma Tools** — [5 Whys](https://alfredang.github.io/5whys/), [Fishbone Diagram](https://alfredang.github.io/fishbone/), [Pareto Chart](https://alfredang.github.io/paretochart/), [System Thinking](https://alfredang.github.io/systemloop/), [SIPOC](https://alfredang.github.io/sipoc/)
- **Cyber Security Tools** — [Cyber Labs](https://alfredang.github.io/cybersecuritysimulator/), [Ethical Hacking Labs](https://alfredang.github.io/ethnicalhacking/), [Pentest Labs](https://pentest-fauxbank.vercel.app/), [Cryptography](https://alfredang.github.io/cryptography-toolkit/)
- **Finance Tools** — [Tax Calculator](https://alfredang.github.io/novataxsg/), [Financial Planning & Analysis](https://alfredang.github.io/novafinance/), [Financial Ratio Calculators](https://alfredang.github.io/novafinancialratiocalculator/), [Financial Trend Analysis](https://alfredang.github.io/financialtrend/), [Credit Loan Analysis](https://creditloananalysis.streamlit.app/)
- **HR Tools** — [HR Recruitment](https://alfredang.github.io/hr-recruitment/), [AI Interviewing](https://alfredang.github.io/AIInterviewing/), [AI Job Coaching](https://alfredang.github.io/AICoaching/), [MBTI](https://alfredang.github.io/mbti/#landing)
- **Data Analytics Tools** — [Pivot Visualization](https://alfredang.github.io/novapivot/), [Anomaly Detection](https://alfredang.github.io/anamolydetection2/), [Factor Analysis](https://multifactoranalysis.streamlit.app/), [Mock Data Generator](https://alfredang.github.io/mockdatagen/)
- **ML Tools** — [Classification](https://ml-classification-888.streamlit.app/), [Clustering](https://mlclustering-888.streamlit.app/)
- **Statistical Tools** — Probability, Descriptive, Correlation, Regression, Hypothesis, Confidence Interval, Bayesian Inference ([NovaStats](https://alfredang.github.io/novastats/))
- **DOE Tools** — Full Factorial, Fractional Factorial, Taguchi, Central Composite, Box-Behnken, Plackett-Burman, Latin Square, Response Surface ([NovaDOE](https://alfredang.github.io/novadoe/))
- **SPC Tools** — c, u, np, p, X-mR, X̄-R, X̄-s charts, Distribution, Process Capability ([NovaSPC](https://alfredang.github.io/novaspc/))
- **Sustainability Tools** — [Carbon Footprint Calculator](https://alfredang.github.io/sgcarboncalculator/)
- **Networking Tools** — [IP Calculator](https://alfredang.github.io/ipcalculator/), [PCAP Analyzer](https://alfredang.github.io/pcapanalyzer/), [Regex Generator](https://alfredang.github.io/regexgenerator/)
- **K8s Tools** — [Ubuntu Playground](https://killercoda.com/playgrounds/scenario/ubuntu), [Kubernetes Playground](https://killercoda.com/playgrounds/scenario/kubernetes)
- **Blockchain Tools** — [Certify NFT](https://alfredang.github.io/certifynft/), [Supply Verify](https://alfredang.github.io/supplyverify/), [Hashing Tool](https://alfredang.github.io/hashgenerator/)
- **Quantum Tools** — [Quantum Labs](https://alfredang.github.io/quantumlabs/), [IBM Composer](https://quantum.cloud.ibm.com/composer), [Quantum Programming Studio](https://quantum-circuit.com/)
- **Design Tools** — [Logo Maker](https://alfredang.github.io/logomaker/), [AR/VR Playground](https://alfredang.github.io/arvr-playground/)
- **GenAI Tools** — Curated links across:
  - **Text**: ChatGPT, Gemini, Claude, Grok, DeepSeek, Kimi, Qwen, Perplexity
  - **Image**: Firefly, Nano Banana, Microsoft Designer, Leonardo, Face Swap
  - **Video**: Kling, Invideo, Veed, Descript, Pictory
  - **Music**: Suno
  - **Presentation**: Gamma, NotebookLM, Napkin
  - **UI Design**: Figma, Stitch
- **Agentic AI Tools** —
  - **No Code Platforms**: AgentX, Opal, Relevance AI, Promptly AI
  - **Low Code Platforms**: n8n, Langflow, Flowise
  - **Voice Agents**: ElevenLabs, Retell AI, Vapi
  - **Video Agents**: HeyGen, Synthesia
- **Virtual Tools** — Google Meet, Microsoft Teams, Zoom (integrated for virtual class delivery — meeting links auto-generated and attached to course runs)
- **Meet link matches the calendar** — for a Virtual or Hybrid class the Google Meet link shown on the class is the one on the class's own Google Calendar event; a hand-typed Meet link that differs is rejected with the correct link shown, the calendar sync reports any class whose calendar event differs from the class without changing the class (Google Calendar is one way: the TMS writes it and never reads it back, `lib/calendar/oneWayCalendarRule.ts`), and deleted course runs no longer appear in a trainer's class list

### Admin Features
- **Admin Dashboard** — KPI cards: Ongoing Classes, Upcoming Classes, Completed Classes, Assigned Trainers (Local), Missing Trainers (Local/TPG)
- **Agentic Workflows** (formerly SOP / Workflow Guides) — Interactive documentation organized by category (Enrollment & Grant, Class Delivery, Finance, General) with 10+ workflow guides including SSG Process Steps
- **Support Tickets** — Ticket management system for handling learner, trainer, and user support requests. The ticket APIs (`pages/api/tickets/`) take the user from the session, never from the request: learners and trainers see and reply to only their own tickets, only Admin, Training Provider and Developer can see every ticket or change a status, ticket emails carry the tenant's name and escape every value the user typed
- **Sign-in Requests** — Login-page self-registrations (auto-enrolled, needs attention, resolved, dismissed); correct a Course Run ID and *Enrol & notify* in one click
- **Calendar & Scheduler** — View and manage training calendar (top-level **Admin Calendar**: every class that has a learner (a class with no learner is not shown), green Confirmed when a trainer is assigned, orange Pending when none is, red Cancelled when the class is cancelled (`adminCalendarStatus`), each chip naming its assigned trainer or "No trainer assigned"; a class with no sessions yet always shows on its start date; each month day box shows confirmed/total classes at its bottom right; plain-word filters: Search, Trainer, Trainer assigned?, Class status, Reset filters; the class popup shows the course run ID, title, code, class dates, mode of training, venue and Google Meet link, a Trainer table laid out like the learners (name, status, contact, email, and ticks for Accept Invite, TPG Sync and Co-host Google Calendar, each with a tooltip saying why, e.g. invitation expired or Google sign-in lacking the Meet permission), and a learner table with enrolment ID, status, contact and email, the enrolment ID and phone falling back to the learner's SSG enrolment record for the run: `pages/api/admin/class-details.ts`), search by course code/title/name/date; WSQ class-days are live-matched against Google Calendar and any day with no matching event is highlighted (red dashed ⚠) with a "not on GCal" filter
- **Course Management** — View courses, trainers, funding validity. The course card view shows the funding validity end date colour-coded by urgency (green: 3+ months away, orange: under 3 months, red: expired), an Active/Expired Status row, and an "(Expired)" prefix on the title of any course whose funding has lapsed
- **Class Management cards show counts** — each card shows the number its list shows when it opens: Ongoing Classes ("N confirmed ongoing classes": Confirmed, with learners), Upcoming Classes ("N upcoming classes in the next 30 days": Confirmed or Pending, with learners) and Completed Classes ("N completed classes": Confirmed, with learners, graded or not). The cards ask each list's own API (`/api/admin/ongoing-classes`, `/upcoming-classes`, `/completed-classes`) with the list's default filters, which live in one place, `lib/class/classListDefaults.ts`: the lists open on (and **Clear** returns to) the same values, so a default is never changed in one place only (`layouts/AdminLayout.tsx`)
- **Admin sidebar order** — Admin Dashboard, Admin Calendar, **Class Management** (Classes → Ongoing / Upcoming / Completed, then Master List, then Learners / Trainers), then Reschedule & Cancel (`components/admin/AdminSidebar.tsx`)
- **Class Management** — Opened from the admin top bar (beside the app store badges), or from the sidebar by clicking the **Class Management** or **Classes** heading (the arrow beside each heading only expands or collapses it): Ongoing, Upcoming and Completed Classes. Manage upcoming/ongoing/completed classes, assign trainers and learners, search past learners. **A class is Confirmed only when it has learners** (an enrolment, a present mark, an SSG enrolment or a self-registration request): a Pending class with a trainer becomes Confirmed when its first learner arrives, a class whose last learner leaves goes back to Pending, and an empty class is never stored as Confirmed, whoever sets it (admin, SSG/WSQ syncs, imports, the default trainer). The database enforces it (`database/migrations/confirmed_class_needs_learners.sql`, rule in `lib/class/confirmedClassRule.ts`); an empty class is cancelled on its start date by *Cancel Classes With No Learners*. Cancelled and Unconfirmed are never overwritten. The class page's Trainer Management section masks each trainer's NRIC/FIN on screen (first 4 digits hidden, e.g. `S****205C`, `maskNricFirstDigits` in `utils/index.ts`), including the reassign dropdown and the Assign to TPG confirmations; the full number is still what goes to SSG
- **Upcoming Classes days slider** — a slider just below General Search (with 7 / 14 / 21 / 30 day shortcuts) shows only classes starting in the next 1 to 30 days, from tomorrow; the KPI cards and the list both follow it, and it sets the same Upcoming Window as Advanced Filters (60 / 90 / custom days stay there). The page opens at 30 days, the Class Management card's count (`components/UpcomingClassesTable.tsx`)
- **Completed Classes default view** — opens on every **Confirmed** class with learners that has ended, whether or not its grading is finished, so a class still being graded shows, sorted by end date, latest first. "With learners" (here and on Ongoing Classes) means an enrolment row or a learner marked present in digital attendance (`classHasLearnersSql()` in `lib/class/classListDefaults.ts`), since some ended classes have attendance but no enrolment rows. Advanced Filters → *Class Status* and *Assessments* (All / Done: every learner has a result, Competent / Not Yet Competent, none still Pending / Not Done) narrow it; **Clear** returns to this view. `GET /api/admin/completed-classes?assessmentFilter=done|notDone`
- **One expanded row for Upcoming, Ongoing and Completed Classes** — the chevron beside a Course Run ID opens the same layout in all three lists (`components/admin/ClassExpandedRecords.tsx`): the **Signed Attendance Sheet (PDF)**, **Signed ASR (PDF)** and **ASR Folder Link** (from **7 PM on the last day**, Singapore time, after the 6 PM ASR signing), then the Class Records panel (trainers, session tabs with the SSG E-Attendance Check, every learner, always shown), then the class's sessions (SSG, matched live against the calendar). Until the downloads open a line says when, and an open page switches over without a reload. On **Ongoing Classes** only, **Refresh** (with the time the row was loaded) reloads the learners and the sessions, skipping the sessions cache (`showRefresh`); Upcoming and Completed have neither. The panel stays in the visible part of the wide table. The lists send `endDateText` (YYYY-MM-DD) from `GET /api/admin/upcoming-classes` and `/ongoing-classes`; Completed uses its text dates
- **Class Records (completed classes)** — on Completed Classes, the chevron beside a Course Run ID opens the class's records, the same panel as the **Class Records** tab of Class Details (which opens on that tab from Completed Classes): **Signed Attendance Sheet (PDF)**, **Signed ASR (PDF)** (every signed Assessment Summary Record in one file, with the signed count), **ASR Folder Link** (the class's Assessment Summary Records folder on Drive), the trainers (Local / TPG), the class's **sessions as tabs** (each with its present count) and, for the open session, the **SSG E-Attendance Check**: **E-Attendance Taken**, **Confirmed Enrolments** and **Manual Attendance**, the same three cards and numbers as E-Attendance (shared `components/attendance/SessionKpis.tsx` + `lib/attendance/sessionKpis.ts`, read-only, **Refresh E-Attendance** re-reads SSG; `components/admin/ClassSessionCheck.tsx`), then every learner in the class with masked NRIC, sessions attended, assessment result, learner/trainer ASR signatures and a link to their own signed ASR. Learners follow the class-membership rule (`classMemberSql`), duplicate enrolment rows of one person are listed once, and the Enrolled Learners tab uses the same rule. Code: `components/admin/ClassRecordsPanel.tsx`, `GET /api/admin/class-records` (staff only)
- **Direct Application** — Upload, view, and manage direct applications
- **TPG Management (SkillsFuture)**
  - Course Run: Create, search, view, upload, delete course runs; manage sessions and attendance
  - Enrolment: Enroll learners, bulk upload, search/view/update/cancel enrolments, manage fees
  - Assessment: Submit, update, search, and view SSG assessments
  - Grant: Search grants and view grant status
- **Certificate Management** — Create, delete, and send certificates (SG and GH variants) with configurable CC email lists
- **Software Credentials** — shared software logins (licence, login, password, URL, notes) plus the vendor's 2FA recovery code and a note on how two-step verification is set up (authenticator app, phone number, backup email), so a locked-out shared account can be recovered; limited to the admin, training-provider and developer roles. The recovery columns come from `database/migrations/add_software_credential_recovery.sql` and are also added on first use
- **Reference Links** — Configurable external links (Master List, TMS, FMS, MMS, TPMS)
- **n8n Links** — Quick access to n8n workflow hosts
- **Useful Links** — Quick access to Magento backend and other tools

### Finance Features
- **Financial Dashboard** — Grants and Claims overview with KPIs: Total Grants, Total Estimated, Total Approved
- **FMS (n8n) Automation** — View All Course Runs, Process Enrolments, Manual Enrolment, Create Enrolments For Error Status, Employer Enrolment, Append Cancelled Class Trainees, Update Assessment, Process Grants, Update Grant Status & Total Grant, Grant Query, Direct Application, Check Duplicates for DA, Update Claim ID
- **TPG Management** — Full SSG course run, enrolment, session, attendance, assessment, grant, and claim management. Opened from the Finance top bar (in place of the search bar, beside the app store badges; function search on ⌘K) or by clicking the **TPG Management** heading in the sidebar (its arrow only expands or collapses the list): six cards — Course Run, Session, Enrolment, Attendance, Assessment, Grant (`layouts/FinanceLayout.tsx`)
- **Claim Management** — Search, view, upload, and cancel SSG claims; track outstanding claims
- **QuickBooks Integration** — OAuth2 proxy supporting query, create, send, delete, void, pdf, read actions on estimates, invoices, and payments
- **Bizfile Integration** — Company profile, key dates, address, SSIC, capital, shareholders lookup
- **Agentic Workflows** (formerly SOP / Workflow Guides) — Billing History, Proforma Invoice, Invoice Generation Subflow, Company Invoice, Receipt workflows
- **Useful Links** — Quickbooks, Vendors@gov, GeBiz, Bizfile quick access

### Invoice Workflows
- **Invoice Generation Subflow** (Finance; called by Direct Application and Web Registration - Personal; formerly Personal Invoice Agentic Flow)
  1. Learner enrolled on TPGateway with an enrolment ID and SSG grant
  2. QuickBooks Online API v3 (`query`, `POST invoice`, `invoice/{id}/pdf`) makes up to three invoices, never twice for one enrolment (a used number is reissued `-R2`):
     - Net fee after the WSQ subsidy and SFC claim, plus GST: `TC<yy>-<mmdd>-<last 6 of the enrolment ID>`, customer WSQ Individual, Due on receipt. It names the learner's SSG enrolment ID on the course line, the grant ID on each subsidy line and, when there is one, the SkillsFuture claim ID on the credit line
     - SWDA or IBF grant amount: numbered by the SSG grant ID (e.g. `GRN-2601-166607`), customer WSG, PO# = the net fee invoice
     - SkillsFuture Credit claim amount, if any: `SFC-<MySkillsFuture application ID>`, customer WSG, 25 Days SFC, PO# = the net fee invoice
  3. PDFs to Google Drive; recorded in the learner's billing history
  4. Net fee invoice emailed to the learner (Cc Finance); grant and SFC invoices to Finance once the claim ID is in
  5. A website order (self-sponsored, Order invoices switch on): the invoice is made as soon as the learner is enrolled, with or without a trainer on the class. While SSG has not issued the grant yet the TMS tries again by itself, 5, 15 and 45 minutes after the enrolment and then with every scheduled Direct Application run, so the learner always ends with the net-fee invoice
- **Company Invoice Subflow**
  1. Send Excel template to company contact
  2. Receive completed Excel file
  3. Upload Excel file to TMS
  4. Create enrollment and grant for each record on SSG
  5. Retrieve Enrolment ID and Grant ID from SSG
  6. Trigger QuickBooks consolidated invoice and send to company contact
  7. Download PDF to Google Drive
  8. Record in company contact's billing history

### Developer Features
- **Sidebar order** — Course Management, Course Image Generator, Course Funding Validity, Expired Course List, Course Change Control, Courseware Tools, Skills Frameworks (`components/developer/DeveloperSidebar.tsx`)
- Course content creation and editing
- **Course Image Generator** — AI course banner generation (shared with Admin, backed by Cloudflare R2)
- **Course Funding Validity** — WSQ/CASL/IBF course validity dates with funding-type totals (WSQ, CASL and IBF each tiled separately), cumulative expiry-window dashboards (3 months / 2 months / 1 month / 1 week), renewal tracking and whitelist management (shared with Admin). Per course the list shows the Earliest Renewal Date (computed: 3 months before the validity end date, red once reachable) plus stored Actual Renew Date and Renewal Application No, editable inline via the row's Edit button. Excel round-trip: full-list export, a pre-filled upload template, and bulk update by uploading the edited file (matched by course ref code; blank cells leave values unchanged) — the renewal date and application number round-trip too. Two pending-renewal watchlists: Expiring Within 1 Month (the set the daily reminder email sends) and Expiring Within 3 Months (every course already inside its renewal window)
- **Expired Course List** — courses whose funding validity end date has already passed (any course type, including those re-typed to Non-WSQ when funding lapsed), oldest first, with course code, expiry date (and days ago) and renew status; searchable and filterable by renew status, with renewed/not-renewed totals tiled
- Assessment authoring with multiple assessment methods (Written, Practical, Case Study, Role Play, Oral Questioning, Project, Assignment)
- Topic and sub topic management (**Add Topic** / **Add Sub Topic**); the Learning Outcomes section is not shown in the Developer course page
- Course material uploads (lesson plans, slides, guides)
- **Courseware link cards** — in course view mode, courseware documents (lesson plan, guides, slides, brochure, SkillsFuture link, etc.) render as click-to-open cards; empty links are hidden
- **Subtopic assets: URL Link, Embed Video, Quiz** — in the course editor each subtopic offers three assets: **+ URL Link**, **+ Embed Video** (a YouTube link, played inside the course page from a thumbnail, with a zoom button that shows it full screen for the classroom; `components/EmbeddedVideo.tsx`, `lib/youtube.ts`) and **+ Quiz** (opens the question editor straight away). The Developer Lesson editor uses the same layout as the storefront's lesson builder: outlined URL Link / Embed Video / Quiz buttons with primary-coloured icons, bold sub topic titles, each asset in its own bordered row, and an always-visible red-bordered delete button on every sub topic and asset. Older Document / Activity rows still render and stay editable. On the class page staff see a **Show QR** button on each quiz: it opens a full-screen QR code (`components/QuizQrOverlay.tsx`) with a "learners attempted · average" counter that refreshes every 10 s, plus a **Refresh** button and the time of the last update. Learners scan it, sign in and take the quiz at `/quiz/<course id>/<quiz id>` (`pages/quiz/[cid]/[qid].tsx`, `GET /api/courses/quiz`); the score is saved to their course record, and a learner can only submit an attempt for themselves. A tenant's mobile app can open these links instead of the browser: `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` are served from `pages/api/public/app-links.ts` when `MOBILE_APP_IOS_APP_IDS`, `MOBILE_APP_ANDROID_PACKAGE` and `MOBILE_APP_ANDROID_SHA256` are set (404 otherwise)
- **Quiz scores per class, and Quiz Results for the trainer** — every quiz attempt is recorded against the learner's class (`quiz_attempt.course_run_id`). The class page gains a **Quiz Results** section for the trainer and staff: every learner in the class × every quiz on the course, with best score, last score and number of attempts (`/api/trainer/class-quiz-results`, `components/trainer/ClassQuizResultsSection.tsx`). Each quiz row in the Lesson also carries a **Scores · n of m taken** button (learners who took it out of the learners in the class; never "n/m", which read as a score) that opens that quiz's scores in place (`components/trainer/QuizRowScores.tsx`, same data, one request per class). **Leaderboard** opens a full-screen board for the classroom screen (`components/trainer/QuizLeaderboardOverlay.tsx`): a podium for the top three, one bar per learner split by quiz, refreshed every 15 s; the total is a percentage of all quiz points. The answer key never reaches a learner's browser: the server marks the answers on submit and returns, per question, the correct option and the trainer's optional explanation (`lib/quiz/quizRules.ts`). A learner can take a quiz three ways, and the score always lands on their own account: on the class page; by scanning **their own QR code** from the class page (a 6-hour ticket in the link, so the phone needs no sign-in — `/api/courses/quiz-ticket`); or by scanning the **trainer's shared QR code** and entering the name and email they registered with, which must match a learner of that course's classes (`/api/public/quiz`, rate limited). Only a hash of each ticket is stored (`quiz_ticket`). Rules in `lib/quiz/quizAccess.ts` and `lib/quiz/quizAttemptClass.ts`
- **Lab Simulator & Practice Exam links** — two optional course links in the course editor, right after **Activities/Lab URL**: **Lab Simulator URL** (an interactive browser lab, e.g. a GitHub Pages simulator) and **Practice Exam URL**. When set, each appears as a click-to-open card in the Courseware section of the Learner and Trainer class pages, after Activities/Lab; clearing the field and saving removes the card. Columns `course.lab_simulator_url` / `course.practice_exam_url` (`database/migrations/add_course_lab_simulator_and_practice_exam_url.sql`, also added at app start by `lib/db.ts`). The Practice Exam URL is a plain link, separate from the Tertiary Exams registration (`course.practice_exam_code`)
- **"On This Page" section menu** — course view mode shows a jump menu (Learning Outcomes — hidden for Developers —, Courseware, Lesson, Assessment Links, Approved Trainers) that smooth-scrolls to the matching card; topics mount collapsed for a compact overview
- **SEO Metadata Generator** — AI-powered SEO metadata generation for WSQ and non-WSQ courses using Claude Agent SDK
  - WSQ: Meta title (with WSQ prefix), keywords, description with 70% funding subsidy, course description, and 20 job roles
  - Non-WSQ: Region-specific meta titles (Singapore, Malaysia with HRD Corp, International), keywords, description, course description, and 20 job roles

### Training Provider Features
- **Training Analytics Dashboard** — learners enrolled, grants applied and claims disbursed, each with a 3-month forecast (weighted average under 6 months of data, linear trend under 12, trend × seasonal index after that); week/month trend charts over 3–36 months; a **Popular Courses** ranking with its own period select (opens on the last 3 months); and sponsorship, enrolment-status, course-type and age-profile panels. Slicers (period, course type, sponsorship, course) apply across the cards, and clicking a sponsorship or course-type slice filters by it. Endpoints `/api/analytics/dashboard`, `/api/analytics/trend` and `/api/analytics/course-ranking`; shared slicers, forecast and ranking in `lib/analytics/` (tests: `tests/analytics-dashboard.test.ts`)
- **Agentic Workflows** (formerly SOP / Workflow Guides) — Interactive workflow documentation organized by category (Enrollment & Grant, Class Delivery, Finance, General)
- **Course Management** — Full course catalog and course run management
- **User Management** — Add, remove, and manage users; assign/update roles; enable/disable accounts
- **Role Management** — Manage admin-level accounts and role assignments
- **Finance Management** — Access to all finance features (grants, claims, QuickBooks, billing)
- **Company Setting**
  - Company profile (name, UEN, address, logo, color scheme)
  - Contact person management
  - **Integrations** — Virtual class meeting provider selection (Google Meet, Zoom, Microsoft Teams), course-run meeting links override the company default, Google (Calendar, OAuth, Certificate Folder), Zoom OAuth meeting generation, Microsoft Teams meeting generation, n8n, Magento, MailerLite, AI Agent (external WhatsApp/Telegram chat links — separate ops and trainer groups), Reference Links
  - **SSG Authentication** — SSG certificate, private key, and encryption key (with support for App1, App3, App4 credentials)
  - **LLM Credentials** — Anthropic, OpenAI, Gemini, MiniMax, Kimi, DeepSeek with default and fallback provider selection
  - **Security Settings** — OTP login, default OTP, force first password change, default password, sensitive data masking
  - **Admin Settings** — Auto-send pro-forma invoices, confirmation emails, invoices on grant success, receipts, certificates, thank-you emails
  - **Funding Settings** — Normal/enhanced funding rates, GST configuration
  - **Document Templates** — Proforma invoice, invoice, receipt, and certificate templates (text IDs or file uploads)
- **SSG API Summary** — Full summary of SSG API endpoints and their status
- **API Endpoints** — Built-in interactive API documentation covering all 200+ endpoints
- **Task Scheduler** — Schedule and manage automated tasks (auto-create certificates, auto-send emails, sync operations)
- **Webhooks** — Configure and monitor webhooks with webhook logs for debugging
- **Email Templates** — OTP, Congratulations and Certificate, Feedback, Password Reset, Learner Welcome (self-registration), Trainer Invitation, Trainer Accept/Decline, Final Class Confirm, Class Confirmation (Trainer), Welcome to TIA TMS (Trainer), Class Confirm, Welcome to TIA TMS (Learner; Courseware and Attendance, also TIA LMS), Privacy Policy, Acceptable Use Policy. The class emails support `<!-- cw:if … -->` sections (funded/non-funded, Physical/Virtual/Hybrid, Meet link) rendered by one renderer for the scheduled send, the preview and **Send Test**; each has a CC list and, for funded classes, a **To** address (the certificate email goes To each learner's own email instead, with their certificate attached)
- **No Google emails to learners or trainers** — every class email comes from the TMS itself; Google Calendar is the one central Admin Calendar. Every calendar write uses `sendUpdates: 'none'` (guests are added silently), every Drive share to a person sets `sendNotificationEmail: false`, and the class confirmation, Welcome to TIA TMS and trainer accept emails say there is no Google Calendar invitation to accept. `tests/calendar-no-learner-notify.test.ts` enforces all three.
- **Useful Links** — SSG API Portal, SSG Developer quick access

### Learner Support Features
- **Self-service sign-in fix** — On the login page, a learner who can't get their OTP or can't see their class enters Name, Email and Course Run ID. Before submitting, the form (and the API) checks the email format and that the Course Run ID is exactly 7 digits, and flags the common mistake of entering the course code (`TGS-…`) instead (`lib/learner/registrationValidation.ts`). The system creates their account if needed, enrols them, emails a welcome (OTP-first, with a must-change backup password for new accounts) and sends the OTP straight away. Cases it can't fix (unknown/expired run, inactive account, withdrawn enrolment) go to **Admin → Support Tickets → Sign-in Requests** with one-click *Enrol & notify*. Self-enrolled learners often have no NRIC on file, so their attendance placeholders are keyed to their account; the SSG attendance sync (nightly `auto-sync-attendance` and the trainer's *Sync from SSG*) links each SSG record to the learner enrolled in that run with the same email, backfills their NRIC and replaces the placeholder (`lib/ssg/utils/upsertSsgAttendance.ts`), so the 6:30pm certificate job counts their attendance
- **Help & Support** — Built-in support ticket system where learners can raise new tickets for course, connectivity, session, or payment issues
- **Contact Information** — Direct access to company address, hotline (+65 6100 0613), support email (enquiry@tertiaryinfotech.com), and opening hours

### AI-Powered Features
- **AI Chatbot (external agent)** — The operational assistant is **not** built into the platform. The app hands off to an external agent — **OpenClaw** (Kael/Jarvis/Orion) or **Hermes** — reached over WhatsApp or Telegram, which acts on the platform through the authenticated `/api/external/*` HTTPS API. Keeping the agent outside the app means it upgrades independently of a deploy and never needs direct database access. See the chat launcher below for how requests are composed.
- **SEO Metadata Generator** — Claude-powered SEO content generation for WSQ and non-WSQ courses
- **External Agent Chat Launcher** — Floating widget shown as a friendly support avatar (`public/chat-avatar.svg`, the same blinking headset agent as the ai-mms storefront, with a gentle bob) carrying a WhatsApp or Telegram badge in its corner; it hands off to an external agent such as OpenClaw/Kael or Hermes. Two role-scoped variants, each pointing at its own group:
  - **Ops widget** (green — Admin, Finance, Training Provider, Developer, Payroll): 5 starter suggestions, with search or "Browse all" revealing the full catalogue of **40 fill-in-the-blank templates** across Trainers, Learners, Classes, Sessions, SSG/TPGateway, Finance and Reports
  - **Trainer widget** (blue — Trainer role only): a deliberately narrow set of 4 requests — cannot find my class, assign me to this class, send me the Google Meet link, send me the e-attendance link. Classes are identified by course title + start date, never by a course run ID, and the trainer catalogue is a **separate array** rather than a filter, so no admin action (schedules, run IDs, enrolments, SSG, finance) is reachable from the trainer widget
  - Field names mirror the agent's tools and the `/api/external/*` parameters, so a completed template maps onto a real operation
  - Selecting one opens an editable message bubble; the message is copied to the clipboard and the chat opens. WhatsApp only accepts a pre-filled body on `wa.me` one-to-one links — **group invite links cannot be pre-filled**, so for a group the user pastes the copied message
  - Destinations are set per tenant under Company Settings → Integrations → AI Agent (`whatsapp_chat_url` and `trainer_whatsapp_chat_url`); each widget auto-detects WhatsApp vs Telegram and hides itself when its link is blank
- **GenAI Authoring** — AI content generation for course development
- **Quiz Generator** — AI-generated quizzes based on course content

### Automation Features
- **Task Scheduler** — Schedule and run automated tasks: Auto Create Certificates, Auto Send Course Confirmation, Auto Create Learners, Auto Create Assessment Records, Auto Send Class Evaluation to Trainers (compiles learner feedback for ended classes and emails trainers daily at 6:30 PM SGT), Email Assessment Summary Records to Assessor (7 PM SGT on a class's last day, see below), etc.
- **Webhook System** — Configure webhooks with full logging for external integrations
- **Trainer Assignment Agentic Flow and Subflow** (Agentic Workflows → Class Delivery; formerly the Trainer Invitation Workflow) — two animated charts for classes with learners and no confirmed trainer (no learners, no invitation; a course's default trainer is invited first, never assigned without asking). Two triggers start the same subflow: the **event trigger** invites a trainer the moment a learner joins a class with no confirmed trainer, on every path that adds a learner (`lib/trainers/trainerInvitationTrigger.ts`), and the **schedule trigger** checks every Monday at 10 AM the classes starting in the next 3 weeks. One invitation at a time (email and WhatsApp), in ranked order, drawn as the **Trainer Ranking Subflow**: the course's one default trainer first (always the first invitation for a new class, even when left off the approved list; invited like every trainer and put on the class only after accepting), then up to 3 starred (preferred) trainers, then the highest average Course Feedback score and the most classes conducted; every trainer shows their score and classes conducted (`lib/trainers/approvedTrainerRankRule.ts`). A course may also name one **default last trainer**, its backup (the Last column of the Approved Trainers table, `/api/course/last-trainer`): always the last rank, invited only after every other approved trainer, with an invitation that never expires and is reminded every 3 days until they accept or decline (`lib/trainers/courseLastTrainer.ts`, `database/migrations/course_last_trainer.sql`). The course editor's Approved Trainers table shows the rank, a star to prefer a trainer, the classes conducted and the average score. A decline invites the next trainer at once; an unanswered invitation gets one reminder 3 days after it was sent, by email and WhatsApp (same accept/decline links; daily 10 AM job) and, with no answer within a week (the default trainer too), expires and the next trainer is invited at once (daily 9:30 AM job **Expire Unanswered Trainer Invitations**; `lib/trainers/trainerInvitationTriggerRule.ts`). When no approved trainer is left, the Training team is emailed, Cc the Operations team (Company Setting → Teams). A class is **Confirmed** only with at least one enrolled learner and one confirmed trainer: the database enforces it for every writer (`database/migrations/confirmed_class_needs_trainer.sql`, `course_run_has_trainer`), so a class with learners waits as Pending until a trainer accepts. On accept the class is Confirmed, the trainer is synced to SSG/TPG, added to the Admin Calendar and to the Google Calendar event as a guest with no Google notice (Course Run ID stamped in the description, Google Meet auto-generated for Virtual classes), and sent a confirmation email with the class details. Declines auto-cascade immediately; admins can pause per class or reset the cycle back to the first approved trainer. On the Upcoming Classes list and the class-by-date view, a class whose trainer has accepted or is assigned (local, legacy or TPG) shows the **Next Trainer** picker greyed out and empty, and no invite button (`classes-by-date` returns this as `trainerAccepted`). The schedule trigger's API, `POST /api/external/auto-send-trainer-invitations` (x-api-key), is a preview by default (`dryRun` true: lists the classes it would invite for, sends nothing); only `{"dryRun": false}` sends. The Scheduler and the admin Run buttons are not affected The Direct Application chart and both Website Registration subflows (Personal, Company) call it as a step once the learner is on the class: "Confirmed trainer on the class?", No → a Trainer Assignment Subflow box whose link opens the subflow.
- **Trainer sync to TPG, with automatic TP Profile submission** — Assigning a trainer, an accepted invitation, the course's default trainer, the nightly 3:00 AM `sync_trainer_to_tpg` job and Bulk TPG Assign all push the class's trainer to SSG/TPGateway under the run's current course code. A trainer SSG does not yet have in the training provider's TP Profile (`Existing_Trainer_NotFound`) is resubmitted as a New trainer from their LMS trainer profile, which adds them to the TP Profile, and the push is retried (`lib/ssg/tpProfileAutoAdd.ts`; the trainer needs an NRIC on file; off only with `SSG_AUTO_ADD_TRAINER_TO_TP_PROFILE=false`). The class grid shows the real reason when SSG still says no (No TPG Profile, Course Code Mismatch, Not Found (SSG) …).
- **Certificate Workflow** — Auto-generate certificates after class completion, upload to Google Drive, and email to learners
- **Auto-Create Learners** — Automatically creates learner accounts for course runs starting today (via n8n)
- **Auto-Assign Trainers** — Bot-driven trainer assignment with fallback logic
- **Course Run Date Sync** — Automatic synchronization of dates with SSG
- **Enrolment Backfill** — Batch sync of enrollment data from SSG
- **Trainer WhatsApp Notifications** — Rate-gated queue consumed by the external WhatsApp Business agent: invitation/reminder nudges (max 5/day, 10:00–13:00 SGT) and upcoming-class reminders composed from the LMS record 3 days ahead (max 7/day, 13:00–17:00 SGT). An accepted trainer RSVP excludes every reminder with the same TGS and class date, and acceptance is checked again immediately before release. The channels use non-overlapping windows, all messages are ≥15 minutes apart, and a read-only `confirmed-classes` feed supplies authoritative class data.
- **Sync Course Funding Tags** — daily 6:45 AM SGT (`sync_myskillsfuture_listings`): reads the SSG funding tags in force (SFC, SFEC, MCES, Course Fee Grant, ETSS, IBF STS …) from the SSG course API for any WSQ, CASL or IBF course the 6:30 AM availability sync has not covered (that sync saves them for every course it reads), and once a week the SkillsFuture initiative tags **PSEA** and **Free AI Sub** from MySkillsFuture search. MySkillsFuture refuses the production server's IP, so its pages are fetched through Firecrawl (`FIRECRAWL_API_KEY`); without the key PSEA falls back to the course flag. Tags are cached in `course_msf_listing`; a failed read keeps the last good tags. `POST /api/external/sync-myskillsfuture-listings` runs it on demand (`dryRun`, `forceInitiatives`)
- **Funding Renewal Reminder** — Daily 8:00 AM SGT email listing funded courses whose funding validity has expired or expires within 1 month and are not yet marked renewed on the Course Funding Validity page (recipients via `FUNDING_REMINDER_RECIPIENTS`; nothing pending → no email)
- **Funded (TGS) class emails** — daily 10 AM SGT (the welcome emails also at 7 AM), tenant opt-in: the Final Class Confirmation 7 days before and the Welcome to TIA TMS email 3 days before each funded class with a learner that is not Cancelled (learners never wait for a trainer; the trainer emails still need a Confirmed class), and every welcome by 9 AM on the class day at the latest; a trainer set up on a class inside the welcome window gets the Trainer Welcome at once and the learners get the Welcome again ("Updated: …"), one email per class From the sending account, To the template's To address (else the support email), CC the template's list, every learner in Bcc, and the Operations team (Company Setting → Teams) always in Cc, as on the two trainer emails; the Welcome to TIA TMS email follows the class mode (Virtual and Hybrid show the Google Meet link, Physical and Hybrid the venue; a Physical class never shows the Meet link); a later joiner gets it on the next run, and the old per-learner jobs skip funded classes while these are on (`lib/email/fundedClassEmailRule.ts`). The days before class are set per job in the Scheduler. Trainers get the Trainer Class Confirmation 7 days before (course and class details; the class's trainers are pushed to SSG TPGateway first when TPG lacks them) and the Trainer Welcome to TIA TMS email 3 days before, one per trainer assigned to the class on the TMS, To the trainer, CC the template's list. The learner confirmation and welcome emails include the SkillsFuture Credit claim steps; the trainer emails do not, and the Trainer Welcome (its own subject) tells the trainer to take their own SWDA e-attendance and check in as Trainer on the TMS, and carries the trainer's class routine as a step-by-step flow (before the class, creating a WhatsApp group for the class and adding its join link to the TMS, which is encouraged; every-session attendances and check-ins, Course Feedback and TRAQOM marked mandatory, the assessment briefing, grading through to the signed ASR and Competent; `{TRAINER_CLASS_ROUTINE}` from `lib/email/trainerClassRoutine.ts`, placed by the template, else before the help box or sign-off, never after the card, added before the Tel line when a saved template leaves it out). The time in these emails (`{COURSE_TIME}`, also available in the learner Welcome template) is the tenant's class hours, not the SSG session timing: set them with `PUT /api/training-provider/class-email-hours` (`{ startTime, endTime }` as HH:MM; `lib/email/classEmailHoursRule.ts`); a tenant with no hours set, and a non-WSQ class, keep the session timing. A funded class states those hours even before its sessions exist, and the learner confirmation and welcome add an **Arrival** row asking learners to come in the half hour before the class (e.g. 9:00 to 9:30 AM) for their SWDA e-attendance and TIA TMS manual attendance (`{ARRIVAL_NOTE}`, added after the Time row when a template leaves it out). The venue is the one the Admin Calendar shows (the class's own address when it is held away from the centre; templates can branch on `TENANT_VENUE` / `OTHER_VENUE`), and the run is labelled **Course Run ID**, SWDA's term. Learners who join after an email went out are caught up by the same daily jobs (Agentic Workflows → Pre Class Info). `POST /api/external/release-default-trainers` (x-api-key, `dryRun` default true) takes a course's default trainer off every class not yet started that they were put on without accepting, then invites them (`lib/trainers/defaultTrainerAcceptRule.ts`).
- **No double booking** — a trainer teaches one class at a time (a day class and a night class on the same day are fine): the course default trainer, Assign Trainer, the external assign-trainer API, trainer invitations and invitation accept all refuse a trainer who already has an overlapping class (`public.trainer_run_clashes`, `lib/trainers/trainerClashRule.ts`; migration `database/migrations/trainer_no_double_booking.sql`), and the Trainer and Admin Calendars mark existing clashes with a red dashed chip and a "⚠ Clash" note (`lib/trainers/trainerClashOverlap.ts`); existing clashes are shown, never changed automatically. The check covers the trainer's whole schedule (2026-12-21): every Trainer account and email of the same person, and the non-WSQ classes the storefront has assigned to them (`GET <storefront>/courses/api_trainer_classes`, read only; `lib/trainers/storefrontTrainerClashRule.ts`, `storefrontTrainerClasses.ts`; switch `TRAINER_CLASH_STOREFRONT=false`), so a trainer with a schedule conflict on the class days is not invited and the next approved trainer is (the Trainer Assignment Subflow's "Trainer free on the class days?" decision).
- **Daily trainer reminder** — Monday to Friday at 9:30 AM SGT, job `daily_trainer_gap_reminder` (tenant opt-in) emails the staff who schedule trainers one list for the coming days (default 14): classes with learners and no trainer, and trainers on two classes at the same time. Recipients are set on the job in Scheduler (first address To, the others Cc); no email when there is nothing to report (`lib/trainers/trainerGapReminderRule.ts`, `POST /api/external/trainer-gap-reminder`, `dryRun` default true).
- **Class reschedule from the storefront** — when a learner submits the Class Reschedule Request form on tertiarycourses.com.sg for a WSQ (TGS-) class, ai-mms calls `/api/external/reschedule-request` (service key; `dryRun` default true): GET lists the learner's classes that have not started and the classes each can move to; POST moves the learner (TPGateway enrolment, class, Google Calendar guests: `lib/rescheduleHelpers.ts`), starts Trainer Assignment when the new class has no trainer, and sets an old class with no learner left to Cancelled and removes its calendar events (Google emails nobody; recorded in `class_auto_cancel`, so the class is reinstated if a learner joins). Every WSQ request is sent, also one the learner typed by hand with a date and no class (`courseCode`, `originalStartDate`, `newStartDate`): the TMS then finds the learner's class and takes the new class from the storefront's schedule for the date asked (a month picks that month's class, weekend to weekend, weekday to weekday), found in the TMS, imported from TPGateway or created there with its sessions (`pending: true` until it is published; `lib/reschedule/rescheduleTarget.ts`, `rescheduleTargetRule.ts`). The learner's SSG enrolment record follows the move, and a new class with no Google event gets one. Each request is kept on Admin → Reschedule & Cancel → Learner requests, with the date as the learner asked it. ai-mms records the request, emails the learner's confirmation (Cc Finance and Operations) and draws the flow. Code: `lib/reschedule/`.
- **Direct Application automation and escalation** — TPGateway confirms the application (Instant Confirm); job `auto_retrieve_enrol_direct_applications` (9 AM, noon, 3 PM, 6 PM SGT, tenant opt-in) pulls the confirmed applications, enrols each learner on SSG, puts them in the TMS class so it shows on the Admin Calendar, builds the Google Calendar event from that class and, when switched on, raises the QuickBooks invoice. Every enrolment result (enrolled with its ID, or refused with the reason) is emailed to the Finance team to check, Cc Operations, once per result (template **Enrolment Result to Finance**, `lib/directApplicationEnrolmentResult.ts`). After every scheduled run one email lists what needs an admin at 9 escalation points (TPGateway not read, not saved, no NRIC, SSG refused, class not in TMS, not on the Google event, invoice step failed, SkillsFuture claim ID not in after 3 days, cancellation clean-up failed), each open item at most once a day, to the job's Escalation Recipients in Scheduler (first address To, the others Cc). **Agentic Workflows → Enrollment & Grant → Direct Application Workflow** shows the whole flow as an animated flow chart with the escalation points and the To / Cc lists (`lib/directApplicationEscalationRule.ts`, `components/training-provider/DirectApplicationFlowChart.tsx`, `POST /api/external/da-escalation`, `dryRun` default true). A confirmed application with no NRIC gets the SWDA form by email (link and QR code, one reminder; off until switched on in Order Enrolment Emails) and carries on by itself once the learner submits it; a class that is not in the TMS is imported from TPGateway by its course run ID; TPGateway's payment status (Paid / Pending) and the SkillsFuture claim ID are stored on the application, and the invoice's SkillsFuture Credit line shows the claim ID. The chart shows the flow's live status (**Active**, **Inactive** or **Stopped**), and the hourly job `da_flow_status_check` emails the admin when it is Stopped. Every email of the flow (SWDA form, escalation alert, flow stopped alert, and the Cc list of the QuickBooks invoice email) is listed with its To and Cc lists under **Training Provider → Templates → Order Enrolment Emails → Direct Application flow**. In **Agentic Workflows**, Trainer Invitation and Certificate sit under Training, the Admin cards run Direct Application, Website Order, Company Application, Support Ticketing, SSG Process Steps, and the Website Order chart animates the self-sponsored and company-sponsored paths side by side. When an application is cancelled, the learner is taken off the Admin Calendar learner list and the Google Calendar guest list, its QuickBooks invoices are deleted (one with a payment applied is kept) and the Finance team is emailed the result (template **Cancelled: Invoices to Finance**). **Company Setting → Teams** holds the Finance team and the Operations team (name and email); the SWDA Personal form email to a Direct Application learner (QR code or website link) is copied to both teams, and a refused SSG enrolment is escalated to both. Before SSG enrolment the application is checked for the learner details TPGateway needs (NRIC / ID, date of birth, name, email). When the SkillsFuture Credit claim ID arrives after the invoice was issued, it is added to the QuickBooks invoice (optional switch). **Invoice emails:** when the three QuickBooks invoices exist and the IDs are checked, the learner is emailed their invoice (enrolment ID, grant ID, SkillsFuture Credit claim ID, net fee, and a note when the net fee was paid on TPGateway; Cc the Finance team) and the Finance team gets one email with the grant and SkillsFuture invoices attached; a learner who uses no SkillsFuture Credit is not held for a claim ID (templates and switch in Order Enrolment Emails; `POST /api/external/da-invoice-emails`, `dryRun` default true).
- **SkillsFuture Credit on the Personal Forms** — the SWDA Personal Form and the IBF Personal Form ask whether the learner will use SkillsFuture Credit (No by default, with a note on the balance and the $4,000 Mid-Career top-up). No goes straight to the Submit page. Yes runs the **Proforma Invoice Subflow**: QuickBooks makes the proforma as an Estimate in the tax invoice's format (course fee, less the WSQ subsidy, add GST, net fee to pay; everything but the SkillsFuture Credit line) and the learner downloads QuickBooks' PDF of it, opens the course on MySkillsFuture to submit the claim, and enters the Claim ID, which is checked with SSG's View Claim Details API before the Submit page and the **Submit Successful** acknowledgement. Every proforma is listed on the learner's Billing History (`lib/proforma/`, `lib/ssg/sfcClaimLookup.ts`).
- **Workflows match the code (2026-12-18)** — a review of every Agentic Workflow against the code fixed both sides: a Direct Application learner goes on the class's Google event only after the SSG enrolment and the TMS class place (no provisional event); a website order's company learners join the class only after the enrolment result has gone to Finance and Operations; every trainer-invitation check uses the database's one "has a trainer" rule (TMS or TPGateway, `course_run_has_trainer`); a decline or a clash refusal invites the next trainer at once, and staff are alerted when nobody is left; the certificate job lists class members with no TMS enrolment in its log, and a run with a failed email shows Stopped; a Direct Application run that finished with escalated applications keeps its workflows Active
- **Execution tab on every Agentic Workflow (2026-12-22)** — each workflow page has two tabs only, Workflow and Execution. The tabs sit on the left of the toolbar; Pause, Restart, the status chip and Share sit together on the right. Execution lists the workflow's runs and items newest first (like an n8n execution log) with Status (Completed / Processing / Failed), Start Time, End Time and Duration; a row opens to its steps, green when done and red on the step that has the issue. Scheduler job runs are recorded in `workflow_execution`; applications, orders, forms, invitations and invoices are read from the records they already keep. Rule: `lib/sop/workflowExecutionRule.ts`. Staff can stop any execution that is Processing: its status changes to Stopped and the TMS stops working on that record in every workflow (a job run ends after the item it is on), until somebody presses Resume.
- **A Direct Application learner is always on both calendars (2026-12-21)** — whatever the enrolment, the grant or the invoice did, a confirmed applicant is on the Admin Calendar class and a guest of its Google Calendar event; every scheduled run compares the confirmed applicants of classes from today on with the live guest lists and adds anyone missing. The flow runs enrol → grant → Admin Calendar → Google Calendar → Finance and Operations email → trainer → Google Meet → SkillsFuture Credit check → co-host → invoices → net fee invoice email, with 14 checkpoint alerts to the admin, always copied to the Operations team.
- **Reusable subflows (2026-12-19)** — the main Agentic Flows are built from subflows, each drawn once and opened from a box on the flow that calls it: **TPG Enrollment Subflow** and **Enhanced SFEC Subflow** (Enrollment & Grant), **Class Creation Subflow**, **Trainer Assignment**, **Trainer Ranking**, **Class Evaluation** and **Certificate Subflows** (Class Delivery), **Proforma Invoice**, **Invoice Generation** and **Company Invoice Subflows** (Finance). Direct Application and both Website Registration subflows call TPG Enrollment → Class Creation → Trainer Assignment and their invoice subflow (`components/training-provider/sharedSubflowPhases.ts`).
- **Agentic Workflows status and email lists** — the Agentic Workflows categories run Enrollment & Grant (Direct Applications, website registrations, Enhanced SFEC), Class Delivery (trainer assignment, pre-class info, delivery and assessment, certificates), Finance (invoices, receipts, billing history, payroll) and General (support tickets, SSG process steps). Every Finance workflow (Proforma Invoice, Invoice Generation Subflow, Company Invoice, Receipt, Billing History, Trainer Payroll) is an animated chart that draws what the code does today, so a step that is not built says so: receipts come from QuickBooks (TMS receipts are not built yet), and Billing History reads the enrolment's proforma link and the finished invoices (`components/training-provider/financeFlowPhases.ts`). Every workflow page shows a **Flow status** (Active, Inactive, or Stopped when one of its scheduled jobs failed or hung) and one toolbar row: **Flows**, **Email Alerts** (the escalation checkpoints and each email it sends, when, and its live To and Cc lists), **API**, **DB**, **Templates** (each email template, its To and Cc lists and where to edit it), then Pause, Restart, Status and Share (`lib/sop/sopEmailRule.ts`, `lib/sop/sopFlowStatusRule.ts`, `GET /api/admin/sop-emails`). Job `sop_flow_status_check` (hourly, tenant opt-in; `POST /api/external/sop-flow-status`, `dryRun` default true) emails the admin when a workflow is Stopped, once a day per cause, using the **Workflow Stopped Alert** template under Order Enrolment Emails. **Delivery and Assessment Agentic Flow** is one animated flow chart (Class Info, Lesson Delivery and the Certificate Subflow share the Direct Application chart's three-column layout: diamonds on one spine, numbered escalation checkpoints E1…, subflow-call boxes), and **Class Delivery → Pre Class Info Agentic Flow** (formerly Class Info / Class Processes) charts the class emails with a checkpoint diamond for each check the code makes and a red escalation box where staff are told: Class Confirmation 7 days ahead and Welcome to TMS 3 days ahead (learners and trainers, Cc the Operations team; the learner Welcome shows the Meet link for Virtual and Hybrid classes and the venue for Physical and Hybrid ones), the trainer's Class Evaluation (6:30 PM) and Assessment Summary Records (7 PM) on the last day, and the learner's Congratulations and Certificate of Achievement at 6:30 PM after the class. Delivery and Assessment Agentic Flow follows the trainer's class routine: SSG e-attendance and signed manual attendance every session (the learner's details stay on the phone after the first check-in), the trainer's own check-in, the check that e-attendance, manual attendance and the SSG enrolment figure match, a quiz with leaderboard after each topic, Course Feedback and TRAQOM, the assessment brief (PDF, DOCX or Pages; other files are evidence only), the signed Assessment Summary Record, every roster tick (WA, PP, CF, TQ, AS, ASR) before grading Competent, and the ASR signature placed on the attendance sheet when a check-in signature is missing. It ends by calling the **Certificate Subflow** (daily 6:30 PM: one email per Competent learner, To that learner alone, Cc the template's Cc and the Operations team). A Stopped alert of these two workflows is also copied to the Operations team (`SOP_STOPPED_TEAM_CC` in `lib/staffTeams/staffTeamRule.ts`). The Admin, Training Provider and Finance sidebars list the workflows from one file (`lib/sop/sopSidebarItems.ts`) with short names that fit one row (e.g. **Web Registration**); the workflow page and the hover tooltip show the full title (e.g. **Website Course Registration Agentic Flow**).
- **Website Course Registration** — only funded (TGS) registrations come from the storefront: its push and the registration feed it serves never carry a non-WSQ (C-) registration. A new storefront order for a funded (TGS) course is posted to `POST /api/external/mms-order` (x-api-key, `dryRun` default true) by the storefront the moment it is placed or cancelled, with all its details (learner, course, class dates, run ID, sponsorship, company, and the checkout step 3 choices: the Funding Option (WSQ/CASL or IBF-STS, `order_intake.funding_option`) and the Payment Option for the nett fee after subsidy (`order_intake.payment_method`), where **Enhanced SFEC is a payment option**, no longer a checkbox); both choices appear on the staff form emails and their Excel. There is no scheduled job. The answer lists the saved order items (`savedItemIds`, re-checked with `GET ?orderItemIds=`), and the storefront emails an escalation for any order the TMS does not confirm. The flow (`lib/orderIntake/`) finds the class, else imports or creates the course run on TPGateway, then: **self-sponsored** — the buyer is emailed the SWDA Personal Form (`/enrol/<class>?order=<token>`; IBF course: the IBF Personal Form at `/ibf-enrol/<class>`), pre-filled with the name, email and phone and with the NRIC/FIN, date of birth and nationality the learner gave at the storefront checkout (the receipt's `learner`, kept in `order_intake.source_payload`; only values that pass the form's own checks are used, `orderLearnerPrefill`); on submit the learner is enrolled on TPGateway and the form with the enrolment result goes to the Finance team to check, enrolled or refused. The class is settled in the TMS only after the enrolment (the learner joins the class, so it shows on the Admin Calendar, which updates Google Calendar one way), so a refused enrolment leaves nothing on the class. **Company-sponsored** — the company is emailed a public form (`/company-enrol/<token>`; IBF course: `/ibf-company-enrol/<token>`: company and UEN, any number of learners with **Add another learner**, one supporting documents section for all learners with an evidence-of-employment checklist, the declaration, then Submit) that replaces the Excel template; the form's Enhanced SFEC switch is pre-set when the buyer chose the Enhanced SFEC payment option; documents are saved to Google Drive in `WSQ Supporting Document / <date> - <company>` (IBF course: `IBF Supporting Document`). The steps then run in this order: the form and documents are emailed to the Finance and Operations teams at once; once all the supporting documents are in (every learner covered, both declarations ticked) the learners are enrolled on TPGateway; after the SSG grants, the enrolment data (each enrolment ID and grant ID, also as Excel) goes to Finance, Cc Operations; an Enhanced SFEC company gets the claim procedure with a QR code to the **Enhanced SFEC Claim form** (`/sfec-claim/<token>`: claim ID, amount per learner, optional phone-camera photo); the QuickBooks invoice at the net fee, less the SFEC, goes to the company, Cc Finance and Operations, SFEC or not; the learners join the class right after the enrolment data has gone to Finance and Operations (Class Creation, then Trainer Assignment Subflow), before the Enhanced SFEC check and the invoice, and the storefront's Enrolled status follows; the company is found in QuickBooks by its UEN, then its name, or created with its contact and ACRA address, and a company invoice QuickBooks cannot make stops the order at Needs attention (E5); otherwise they wait for staff to verify the documents. For an IBF course the two forms are the **IBF Personal Form** and the **IBF Company Form**: the same fields plus the IBF-STS questions (personal: based in Singapore, employer type, job title; company: type of organisation), emailed with their own templates (IBF Personal Form / IBF Company Form), and the learners are enrolled on TPGateway for IBF-STS funding in the same way. Every submitted form is emailed to staff with the documents attached; a company form also goes to the Finance team and the Operations team (Company Setting → Teams) with a link to its review page (`/supporting-documents/<form id>`, TMS sign-in): the completed form, the learners and their status, and one ZIP of the form and all supporting documents, open to staff and to every Finance or Operations team member. After the review an Admin or Training Provider clicks **Enrol all learners** on that page, which verifies and enrols every waiting learner on TPGateway (`lib/orderIntake/companySubmissionReview.ts`). An order that stops at **Needs attention** is emailed to staff after the flow runs, each order at most once a day (**Needs Attention Alert** template; `POST /api/external/order-review-alert` previews it, `dryRun` default true). Templates, To and Cc lists, switches and the Drive parent folder are edited in Training Provider → Templates → **Order Enrolment Emails**; Agentic Workflows → Enrollment & Grant → *Website Course Registration* shows the flow as an animated chart with two subflows, *Website Registration - Personal Subflow* and *- Company Subflow* (the Company Subflow replaces the Excel Company Application Workflow; old links still open it), end to end to the QuickBooks invoices and their emails, with escalation checkpoints E1–E6 (`lib/orderIntake/orderEscalationRule.ts`) and a green ✓ on each finished step. **Self-sponsored billing** (switch `order_invoice_enabled`, off by default; `POST /api/external/order-invoices`, `dryRun` default true) makes the learner, grant and SkillsFuture Credit invoices as for a Direct Application and emails them (learner Cc Finance; grant and SFC invoices to the Finance team). The receipt check carries a per-item `tracker` (no personal data) for the storefront's order page. Tables: `database/migrations/order_intake.sql` (also created on first use). A real run holds one lock (`lib/orderIntake/orderIntakeLock.ts`), so the storefront's call and the Scheduler never email one order's form twice; a second caller waits up to 30 s, then answers `busy: true`.
- **Class hours in class emails** — the confirmation and Welcome to TIA TMS emails (learner and trainer) state the class hours set for the tenant (`training_provider.class_email_start_time` / `class_email_end_time`, else env `CLASS_EMAIL_START_TIME` / `CLASS_EMAIL_END_TIME`), not the first SSG session, which is only the morning half (`lib/email/classEmailHoursRule.ts`; `GET/PUT /api/training-provider/class-email-hours`). A tenant with no hours set, and a non-WSQ class, keep the session timing.
- **Personal Form skipped when the website sent everything** — a self-sponsored order whose receipt carries every detail the SWDA / IBF Personal Form asks for (each passing the form's own check) is enrolled on TPGateway directly, with no form email; the form is still sent when a detail is missing, who pays is not known, the order has more than one seat, or the learner will use SkillsFuture Credit but gave no amount to claim. The storefront's checkout step 2 collects all of it for a self-sponsored funded learner (name as per NRIC, NRIC / FIN, date of birth, nationality, an 8-digit Singapore mobile and "Will you use SkillsFuture Credit?", No by default), so most self-sponsored WSQ orders go straight to TPGateway. **Yes with the amount to claim skips the form too**: the Proforma Invoice Subflow makes the proforma (QuickBooks Estimate) and emails its PDF to the learner, Cc the Finance team, with the amount and the steps to claim on MySkillsFuture (template **Proforma for SFC Claim**, once per learner; `lib/orderIntake/orderSfcProforma.ts`), and the learner is enrolled on TPGateway and placed in the class in the same pass: nothing waits for the proforma, the claim or its outcome. Yes with no amount sends the form with the SkillsFuture Credit switch already on, for its proforma and claim step. An IBF self order still gets the IBF Personal Form for its IBF-STS answers, and a company order always gets the Company Form for its supporting documents. On the Website Registration charts a Yes/No side answer that carries on names the box it returns to ("↩ Then on to …"), and that box shows where else it is reached from.
- **Enhanced SFEC claims** — Finance → Claim Management → **Enhanced SFEC Claim** records a company's SFEC claim (SSG has no SFEC API). The company is then billed in three invoices like a personal learner: its tax invoice at the net fee (the SFEC offset as an Out of Scope line, so the GST stays), the SWDA grant invoice, and the Enhanced SFEC invoice numbered by the claim ID. Finance and the company are emailed through the `ca_sfec_invoice_finance` / `ca_sfec_invoice_company` templates in Order Enrolment Emails (`lib/finance/sfecClaimRule.ts`, `lib/finance/sfecInvoiceRule.ts`; `POST /api/finance/sfec-claims`, `dryRun` default true). A company that chooses Enhanced SFEC (the checkout payment option, or the switch on its form) is emailed a four-step guide after its learners are enrolled (unlock, submit the claim, the training provider requests the payment, send the claim ID on the Enhanced SFEC Claim form by QR code or link; template **SFEC: How to Claim (Company)**, `lib/finance/sfecApplyGuideRule.ts`). The form records the claim, emails it with the optional photo to Finance, Cc Operations (template **SFEC: Claim to Finance**), and makes the SFEC invoice and deduction (`lib/orderIntake/sfecClaimSubmission.ts`, rule `lib/finance/sfecClaimFormRule.ts`); the automatic invoice email waits until the claim is in, so the company receives one invoice, at the net fee. Agentic Workflows → Enrollment & Grant → **Enhanced SFEC Subflow** draws it.
- **Trainer set-up on Confirmed classes** — hourly (tenant opt-in) and right after a trainer is assigned: each assigned trainer of a Confirmed class that has not ended gets their TMS account on the class (created when missing; the class shows in My Classes and the Trainer Calendar), a Google Calendar invitation for every session, and co-host of the class's Google Meet (`lib/trainers/classTrainerSetupRule.ts`). Co-host needs the Google Meet permission on the Google sign-in.
- **Congratulations and Certificate email** — 6:30 PM SGT, for TGS classes ended in the last 30 days (so a learner graded Competent late still gets it): each learner the trainer assessed Competent (and who meets the attendance minimum) gets their Certificate of Achievement attached, one email per learner, To the learner's own registered email (TMS, plus SSG when different), greeting them by their SSG-registered name (the name on the certificate), and closes with an After your course section (the TMS for the latest materials, consulting the trainer, a free refresher course on request; `{AFTER_COURSE_SUPPORT}` from `lib/email/certificateAfterCourse.ts`, added by every certificate sender)
- **Google Calendar is one way** — every class is created, rescheduled and cancelled on the TMS Admin Calendar, which then changes Google Calendar; nothing is synced from Google Calendar into the TMS, and there is no switch that brings it back (`lib/calendar/oneWayCalendarRule.ts`). A change made on Reschedule & Cancel, the Admin Calendar or Move Class is always written to the class's Google event: the Sync Google Calendar switch is removed (2026-12-21). No scheduled job syncs Google Calendar: the jobs `sync_google_calendar`, `sync_trainers_to_calendar`, `auto_add_today_enrolments_to_calendar`, `import_calendar_learners` and `mms_registration_calendar` are removed (2026-12-21), with the calendar guests → learners import, the Sync from Calendar tool and the storefront sync's trainer-from-calendar fallback. Non-WSQ (C-code) storefront orders are left to the storefront's own calendar (`MMS_CALENDAR_HANDLE_NON_WSQ=true` hands them back to the TMS)
- **Admin Calendar feed** — the Admin Calendar is one in-app view (no embedded Google Calendar); its toolbar buttons **Add all to Google Calendar**, **Apple or Outlook** and **Copy ICS link** subscribe a staff member's own calendar app to a signed iCalendar feed of the Admin Calendar's classes (`GET /api/public/calendar-feed`, link from `/api/calendar/feed-link`; `lib/calendar/calendarFeedRule.ts`). The link is the authentication, it is served only while that user is active staff, and it carries class facts only, never learner details. Admins also get an **Admin Calendar** shortcut in the header.
- **Learner details from check-in** — a learner's QR check-in keeps their name, email and phone on their account and creates the account for an SSG-only learner (`lib/learner/captureLearnerDetails.ts`)
- **Auto-Send Emails** — Configurable auto-send for proforma invoices, confirmation emails, invoices, receipts, certificates, and thank-you emails

### Singapore-Specific Features
- **SSG API Integration** - Full SkillsFuture Singapore API support
  - Course run management (create, view, edit, delete, publish)
  - Session and attendance management
  - Enrolment synchronization
  - Assessment submission and updates
  - Grant search and status tracking
  - SSG data encryption/decryption
- **WSQ/CASL/IBF Course Support** - Support for WSQ, CASL, IBF, and non-funded courses; CASL courses behave identically to WSQ across enrollment, grants, funding validity and SSG/TPGateway operations. CASL courses are not mapped to a Skills Framework TSC, so their TSC Title and TSC Code read **NA** and the skill area they cover has its own **CASL Skills** field (course editor, Add Course, bulk upload, course list and course pages). `database/migrations/add_course_casl_skills.sql` moves existing CASL TSC Title values into it and records every overwritten value in the course change log; the app also adds the column at startup on tenants that have not run it. Generated course banners drop leading WSQ / IBF / CASL prefixes from the title
- **Funding Calculations** - Normal (50%/70%), enhanced (MCES), and GST calculations
- **Singapore ID Validation** - NRIC/FIN and UEN verification

## User Roles

| Role | Description | Key Permissions |
|------|-------------|-----------------|
| **Learner** | Course participants | Browse active WSQ/CASL/IBF courses with funding and upcoming classes, star favourites, enroll in courses, track progress, submit assessments, download certificates, raise support tickets |
| **Trainer** | Course instructors | View, publish assessments for, and grade only their assigned classes; take attendance; access Ed Tools and GenAI tools. Can also hold Learner (dual-role flag) to attend courses |
| **Developer** | Course developers | Create and edit course content, assessments, learning materials, SEO metadata generation |
| **Admin** | System administrators | Full class management, trainer/learner assignment, TPG management, certificate generation, ticket system, workflow guides |
| **Finance** | Financial operations | Financial dashboard, FMS automation, QuickBooks, claims, grants, personal/company invoice workflows, Bizfile lookup |
| **Payroll** | Trainer payout operations | Manage payout tiers, per-class trainer payouts made when a class completes (the class triggers its own record, with no Scheduler job: a WSQ, CASL or IBF class 30 minutes after its last session ends, with SSG enrolment, SSG e-attendance and manual attendance; a non-WSQ C-code class when the storefront tells the TMS it is done, with its run ID and attendees; the daily job `payroll_sanity_check` at 11:45 PM checks that every completed class is in payroll and adds any that was missed), an **Add Non-WSQ Class** button for an ad-hoc non-WSQ class that is not in ai-mms, QuickBooks bill numbers, approval workflow, payout history, and a compact per-class **Review Score** column showing the class average of learners' overall course-feedback scores (each the mean of the 1–5 star questions; 2 and below in red, above in green) with a link that pops up each learner's score broken down by feedback question (Learning Objectives, Trainer Knowledge, Training Environment, or a custom question's own label), with the class average for every question, and flags how many scored 2 or below, to apply the no-payout-for-low-rating rule (gated by `payroll_enabled` feature flag) |
| **Training Provider** | Organization admins | Company settings, user/role management, finance management, scheduler, webhooks, email templates, API documentation |

## Technology Stack

| Category | Technology |
|----------|------------|
| **Framework** | Next.js 16 (Pages Router, TypeScript) |
| **Frontend** | React 18, Tailwind CSS |
| **Database** | PostgreSQL 17 |
| **Authentication** | bcryptjs password hashing + OTP flow; server-side session tokens (hashed at rest in `user_session`) with role-based authorization on every API route |
| **AI Integration** | Claude Agent SDK, Anthropic SDK, Google Generative AI (Gemini), OpenAI, MiniMax, Kimi, DeepSeek |
| **Finance Integration** | QuickBooks Online (OAuth2), Bizfile API |
| **File Uploads** | Multer, Google Drive API |
| **Document Conversion** | LibreOffice 26.2 headless (official build, installed in the Dockerfile) + libheif `heif-convert` — Mac Pages assessment submissions → PDF for assessor signing |
| **Email** | Nodemailer (Gmail OAuth2) |
| **Password Hashing** | bcryptjs |
| **Icons** | Lucide React |
| **Database Client** | pg (node-postgres) |
| **Container** | Docker, Docker Compose |
| **Deployment** | Coolify (self-hosted) |
| **Automation** | n8n workflows, Task Scheduler, Webhooks |
| **Email Marketing** | MailerLite (daily learner-email subscriber sync) |
| **E-commerce** | Magento integration |

## API Documentation

> **All API routes require authentication.** Every endpoint below is guarded except a
> small public allowlist (login/OTP, OAuth callbacks, static asset serving, the
> tokenised webhook route and the public feedback form). See
> [API Authentication](#api-authentication) for how to authenticate.

### External APIs (x-api-key authenticated)

```
POST /api/external/assign-trainer         # Assign trainer to course run
POST /api/external/unassign-trainer       # Remove trainer from course run
GET  /api/external/get-course-run         # Get course run details
GET  /api/external/list-course-runs       # List course runs (with filters)
GET  /api/external/list-trainers          # List trainers (with filters)
POST /api/external/auto-create-learners   # Auto-create learner accounts
POST /api/external/certificates/issue     # Resolve, issue/store, and email one learner certificate
POST /api/external/sync-course-run-dates  # Sync dates with SSG
GET  /api/external/backfill-enrollments   # Preview enrollment backfill
POST /api/external/backfill-enrollments   # Execute enrollment backfill
POST /api/external/wsq-submit-runs        # Create specific course runs in SSG (previews unless confirm:true)
GET  /api/external/wsq-schedule-gap       # What course runs are missing, and why
GET  /api/external/wsq-sync-status        # Outcome of the last schedule sync
POST /api/external/sync-myskillsfuture-listings  # Refresh course funding tags: SSG + PSEA / Free AI Sub (dryRun, forceInitiatives)
POST /api/external/order-invoices        # Self-sponsored website order invoices and their emails (dryRun default true)
POST /api/external/funded-class-emails   # Funded class confirmation / welcome emails (kind, dryRun default true, courseRunId, previewTo)
POST /api/external/create-course-run      # BROKEN (27 Aug 2026) — SSG rejects the payload shape. Use wsq-submit-runs.
```

Orion/OpenClaw certificate tool registration and operating procedure:
[docs/orion-certificate-tool.md](docs/orion-certificate-tool.md).

### Authentication

```
POST /api/auth/login              # Login (password or OTP) → returns a session token
POST /api/auth/send-otp           # Send OTP to email
POST /api/auth/self-register      # Public: learner self-enrols with Name, Email + 7-digit Course Run ID (+ optional mobile)
GET  /api/auth/verify             # Validate the current session token
POST /api/auth/logout             # Revoke the current session token
PUT  /api/auth/update-password    # Update password (own account, or admin for any)
```

### API Authentication

Two ways to authenticate, both required as of the August 2026 lockdown:

**1. User sessions (browser/UI).** `POST /api/auth/login` returns an opaque
`lms_…` session token. Send it as a bearer token on every request:

```
Authorization: Bearer lms_<token>
```

Tokens are server-side records — only a SHA-256 hash is stored, they expire after
30 days, and they are revoked on logout, password change and admin reset. The
browser app does this automatically via the global fetch interceptor in
`lib/clientAuthFetch.ts`, so UI code needs no per-call auth handling.

**2. Service key (machines).** Schedulers, agents and other back-end systems send a
server-side API key instead, valid on any route:

```
x-api-key: $EXTERNAL_API_KEY_FOR_CLAWDBOT
```

Authorization is role-based (Admin, Training Provider, Finance, Payroll, Trainer,
Developer, Learner); a request with a valid session but the wrong role gets `403`.
Unauthenticated requests get `401`.

`scripts/check-api-auth.js` runs as part of `npm run lint` and fails the build if a
new route is added without authentication — new public routes must be added to its
allowlist deliberately.

### Courses & Course Runs

```
GET  /api/courses/list            # List all courses
GET  /api/courses/detail          # Get course details
POST /api/courses/create-course   # Create course (multipart)
POST /api/admin/save-course-run   # Create/update course run
GET  /api/admin/search-course-runs # Search course runs
POST /api/admin/import-course-run # Import from SSG
GET  /api/admin/course-code-history # Every course reference code a course has carried
GET  /api/admin/course-change-log   # Chronological audit of course field changes
PUT  /api/admin/update-course-title # Bulk rename by course_code (title only; supports dryRun)
```

**Course code history.** SSG funding renewal issues a *new* course reference code for what
is still the same course, so a course accumulates codes over time. `course_code_history`
records every one of them, which keeps past records retrievable by the code they were
created under. Use `lib/courseCode.ts` — `resolveCourseIdByCode()` accepts any code, current
or superseded, and returns the single course it belongs to; resolving with a bare
`WHERE course_code = $1` sees only the pre-renewal code and will miss.

**Two code columns on `course`.** `course_code` is the ORIGINAL registration code and never
changes — past enrolments and SSG records were created against it. `new_course_code` is the
code currently in force (kept equal to the original until a renewal issues a new one, so it
is always populated). The course editor edits them as separate fields; a blank submitted
value never clears the stored one. Both codes are shown as separate fields in view mode as
well as edit mode — including when the course was never renewed and the two match — so the
read-only pane and the edit form present the same set of fields.

**Records show the code of their own era.** The SQL function `course_code_at(course_id, at)`
resolves the code in force at any moment. Class and enrolment listings use it with the
record's creation date, so an enrolment submitted under a superseded code keeps displaying
that code while records created after the renewal show the new one — all attached to the
same course throughout.

**Course Change Control.** `course_change_log` is an append-only audit of key course field
changes (title, both codes, type, hours, fee, funding validity, TSC title/code) as
old → new rows with timestamp and author, written inside the course-save transaction
(`lib/courseChangeLog.ts`). The Developer role's Course Change Control page renders it as a
chronological table filterable by course title.

### Enrolments

```
POST /api/enrolment/create        # Create enrolment
GET  /api/enrolment/search        # Search enrolments
GET  /api/enrolment/view          # View enrolment details
PUT  /api/enrolment/update        # Update enrolment
POST /api/enrolment/cancel        # Cancel enrolment
POST /api/enrolments/bulk-create  # Bulk create enrolments
GET  /api/enrolments/by-run?courseRunId=  # All SSG enrolments for a course run (every page, de-duplicated by reference)
```

### Assessments & Grading

```
PUT  /api/assessments/publish     # Publish/unpublish assessment (staff or assigned trainer)
PUT  /api/assessments/publish-link # Publish/unpublish an assessment method link (staff or assigned trainer)
POST /api/submissions/submit      # Submit assessment
POST /api/grading/update-grading  # Grade submission
POST /api/trainer/grade-student   # Toggle learner competency (single enrolmentId or enrolmentIds[] for a merged learner)
POST /api/trainer/traqom-status   # Tick TRAQOM survey completion (single or batch)
GET/POST /api/trainer/assessor-signature  # Trainer's assessor block (name, NRIC, date, drawn signature)
POST /api/trainer/sign-assessments        # Stamp / unstamp the assessor block on a learner's submitted files (learnerUserIds[] covers a merged learner's accounts)
POST /api/assessments/ssg-create  # Create SSG assessment
PUT  /api/assessments/ssg-update  # Update SSG assessment
```

### User Management

```
POST /api/admin/create-learner-account       # Create learner
POST /api/admin/add-trainer                  # Add trainer
POST /api/admin/assign-all-roles             # Assign roles to user
POST /api/training-provider/update-user-roles # Update user roles
POST /api/training-provider/delete-user      # Disable user
POST /api/admin/bulk-upload-courses          # Bulk import courses
POST /api/admin/bulk-upload-trainers         # Bulk import trainers
```

Full interactive API documentation with example requests/responses is available in-app under **Training Provider > API Endpoints**.

## Project Structure

```
ai-lms-tms/
├── components/                 # React components
│   ├── admin/                  # Admin dashboard & management
│   ├── trainer/                # Trainer views & tools
│   ├── training-provider/      # Training provider management
│   ├── ssg/                    # SSG API integration views
│   ├── ui/                     # Reusable UI components
│   ├── common/                 # Shared components
│   ├── LoginScreen.tsx         # Two-column, one-screen login: learner self-registration + sign-in (phones: sign-in first)
│   ├── AiChatbot.tsx           # Floating WhatsApp/Telegram chat launcher + template picker
│   ├── chatTemplates.ts        # 44 TMS request templates for the chat launcher
│   ├── CourseDetail.tsx         # Course detail view
│   ├── GradingView.tsx         # Assessment grading
│   └── ...
│
├── pages/                      # Next.js pages & API routes
│   ├── api/
│   │   ├── admin/              # Admin operations (~215 endpoints)
│   │   ├── external/           # External/machine APIs (~79 endpoints)
│   │   ├── auth/               # Authentication (9 endpoints)
│   │   ├── courses/            # Course management (25 endpoints)
│   │   ├── enrolment/          # Enrolment operations
│   │   ├── assessments/        # Assessment CRUD & SSG
│   │   ├── grading/            # Grading system
│   │   ├── trainer/            # Trainer operations
│   │   ├── training-provider/  # TP management (~38 endpoints)
│   │   ├── profile/            # User profiles
│   │   ├── ssg/                # SSG API proxies
│   │   ├── ai/                 # AI endpoints
│   │   ├── upload/             # File uploads
│   │   └── grants/             # Grant management
│   ├── _app.tsx
│   └── index.tsx               # Main SPA entry
│
├── lib/                        # Core libraries
│   ├── assessment/             # Assessor sign-off stamping (PDF via pdfjs/pdf-lib, DOCX via PizZip) + Drive round trip
│   ├── auth/                   # API authentication & authorization
│   │   ├── withAuth.ts         # Route guard wrapper (roles + service key)
│   │   ├── requireRole.ts      # Session/role resolution
│   │   ├── session.ts          # Session token issue/revoke (hashed at rest)
│   │   ├── courseRunAccess.ts  # Trainer-mode class authorization (assigned trainer / staff)
│   │   └── serviceKey.ts       # Machine (x-api-key) authentication
│   ├── services/               # Business logic services
│   │   ├── authService.ts      # Client-side auth state
│   │   ├── certificateService.ts # Certificate generation
│   │   ├── geminiService.ts    # AI integration
│   │   └── ...
│   ├── clientAuthFetch.ts      # Browser fetch interceptor (bearer + 401 logout)
│   ├── ssg/                    # SSG API utilities
│   ├── config.ts               # Environment configuration
│   └── db.ts                   # PostgreSQL connection pool
│
├── contexts/                   # React context (LmsContext)
├── types/                      # TypeScript definitions
├── database/                   # SQL schema & migrations
├── scripts/                    # Utility scripts
├── styles/                     # Global CSS
└── public/                     # Static assets & uploads
```

## Database Schema

### Entity Relationship Overview

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│    app_user     │────>│  user_role_map  │     │ training_provider│
│  (Core User)    │     │   (Roles)       │     │   (Tenant)      │
└────────┬────────┘     └─────────────────┘     └────────┬────────┘
         │                                               │
    ┌────┴────┬────────────┬────────────┐               │
    v         v            v            v               │
┌────────┐┌────────┐┌───────────┐┌───────────┐         │
│learner ││trainer ││ developer ││   admin   │         │
│_profile││_profile││ _profile  ││ _profile  │         │
└───┬────┘└───┬────┘└───────────┘└───────────┘         │
    │         │                                         │
    v         v                                         │
┌─────────────────┐     ┌─────────────────┐            │
│   enrollment    │────>│    course_run   │<───────────┘
│ (User<>Course)  │     │  (Scheduled)    │
└────────┬────────┘     └────────┬────────┘
         │                       │
         │              ┌────────┴────────┐
         │              v                 v
         │       ┌─────────────┐   ┌─────────────┐
         │       │   course    │   │  assessment │
         │       │ (Template)  │   │   (Tests)   │
         │       └──────┬──────┘   └──────┬──────┘
         │              │                 │
         │       ┌──────┴──────┐         │
         │       v             v         │
         │ ┌──────────┐ ┌──────────┐     │
         │ │ learning │ │  subtopic│     │
         │ │  _unit   │ │          │     │
         │ └──────────┘ └──────────┘     │
         │                               │
         └───────────────────────────────┘
                        │
                 ┌──────┴──────┐
                 v             v
          ┌───────────┐ ┌───────────┐
          │submission │ │assessment │
          │  (Files)  │ │  _grade   │
          └───────────┘ └───────────┘
```

### Core Tables

| Table | Description |
|-------|-------------|
| `app_user` | Core user accounts with email, password hash, and profile |
| `user_role_map` | Maps users to roles (Learner, Trainer, Admin, Developer, Finance, Payroll, Training Provider) |
| `training_provider` | Organization settings, templates, integrations, and security config |
| `training_provider_member` | User membership in training provider organizations |
| `course` | Course templates with metadata, materials, funding info, and assessment methods |
| `course_code_history` | Every course reference code a course has carried, with validity windows — funding renewal issues a new code for the same course |
| `course_title_history` | Every title a course has carried — a renamed course stays findable by its former titles |
| `course_change_log` | Append-only audit of key course field changes (old → new, when, by whom) behind the Course Change Control page |
| `course_run` | Scheduled course instances with dates, trainers, and digital attendance |
| `enrollment` | Learner enrollments with progress, payment, and sponsorship tracking |
| `assessment` | Course assessments (Written, Practical, Case Study, Role Play, etc.) |
| `submission` | Learner assessment submissions |
| `learning_unit` | Course chapters/modules |
| `subtopic` | Individual learning topics within units |

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL 17+
- npm or yarn
- *(optional)* [LibreOffice](https://www.libreoffice.org/) — only needed locally to sign Mac Pages (.pages) submissions; the binary is auto-detected (set `SOFFICE_PATH` to override). The Docker image already includes it.

### Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/alfredang/AI-LMS-TMS.git
   cd AI-LMS-TMS
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   ```bash
   cp .env.example .env.local
   # Edit .env.local with your configuration
   ```

4. **Set up the database**
   ```bash
   # Run schema migration
   psql -f database/01-schema.sql

   # Seed initial data (optional)
   psql -f database/02-data-clean-fixed.sql
   ```

5. **Start development server**
   ```bash
   npm run dev
   ```

   The application will be available at `http://localhost:3000`.

   `npm run dev` disables the startup cron scheduler by setting
   `ENABLE_APP_SCHEDULER=false`. This prevents local development servers from
   automatically executing production-like scheduled jobs when developers are
   connected to shared, production, or production-clone databases.

   To test scheduled jobs locally, run the scheduler-enabled dev script instead:

   ```bash
   npm run dev:scheduler
   ```

   Only one app instance connected to a shared database should run with
   `ENABLE_APP_SCHEDULER=true`. Manual "Run Now" actions in the admin UI and
   direct API-triggered jobs can still run even when the startup scheduler is
   disabled.

## Environment Variables

Create a `.env.local` file with the following variables:

```env
# Database Connection
DATABASE_URL=postgresql://user:password@host:port/database

# Application URLs
NEXT_PUBLIC_BASE_URL=http://localhost:3000
BASE_URL=http://localhost:3000

# Google Gemini AI
NEXT_PUBLIC_GOOGLE_GEMINI_API_KEY=your-gemini-api-key

# SSG API Integration
SSG_API_BASE_URL=https://api.ssg-wsg.sg

# External / machine API Authentication
# Required for schedulers, agents and back-end systems to call the API.
# Sent as the `x-api-key` header; must be a server-side secret (never NEXT_PUBLIC_*).
EXTERNAL_API_KEY_FOR_CLAWDBOT=your-external-api-key
SCHEDULER_SECRET=your-scheduler-secret
DIRECT_APPLICATION_EMAIL_INGEST_TOKEN=your-direct-application-email-ingest-token

# Funding renewal reminder — comma-separated recipient emails (tenants without it skip the job)
FUNDING_REMINDER_RECIPIENTS=ops@example.com,finance@example.com

# Tertiary Exams practice-exam registration (optional fallback — normally set under Company Settings → Integrations → AI Exam)
# Token from exams.tertiaryinfotech.com → Admin → API Tokens, scope assign:practice-exams
EXAMS_API_TOKEN=your-exams-api-token
EXAMS_API_URL=https://exams.tertiaryinfotech.com
```

## Deployment

### Coolify (Multi-Tenant)

The same codebase is deployed across multiple tenants on **Coolify** (self-hosted PaaS — not Vercel, not Nixpacks). Pushes to `main` trigger automatic redeployment for each tenant.

| Tenant | Build Pack | URL |
|--------|------------|-----|
| **Tertiary Infotech Academy** | Dockerfile | https://lms-tms.tertiaryinfotech.com |
| **Chariot / Intellisoft** | Docker Compose | (per-tenant) |

The old Tertiary address `ai-lms-tms.tertiaryinfo.tech` is retired (2026-12-09): the Coolify proxy answers every request on it with a **permanent redirect** (301, or 308 for POST) to the same path on https://lms-tms.tertiaryinfotech.com, the only address the app serves. The redirect lives in the proxy's dynamic config (`ai-lms-tms-old-domain-redirect.yaml`), not in the app. Do not add the old address back to the app's domain list.

Tenant-specific behavior is gated via DB config, env vars, or feature flags (e.g. `payroll_enabled` in `lib/payroll/featureFlag.ts`) — never by forking shared code.

### Local Docker

A `docker-compose.yml` is provided for local development (Next.js app + Postgres 17, ports 3003 / 6434).

```bash
# Build for production
npm run build

# Start production server
npm start
```

## Documentation

Full documentation is available at **[https://alfredang.github.io/AI-LMS-TMS/](https://alfredang.github.io/AI-LMS-TMS/)**

| Role | Guide |
|------|-------|
| **Learner** | [Learner User Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-learner) |
| **Trainer** | [Trainer User Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-trainer) |
| **Developer** | [Developer User Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-developer) |
| **Admin** | [Admin User Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-admin) |
| **Finance** | [Finance User Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-finance) |
| **Training Provider** | [Training Provider Guide](https://alfredang.github.io/AI-LMS-TMS/user-guide-training-provider) |

## License

This project is proprietary software developed by Tertiary Infotech Pte Ltd. All rights reserved.

---

<p align="center">
  <strong>Developed by Tertiary Infotech Pte Ltd</strong><br>
  <em>Empowering Training Excellence in Singapore</em>
</p>

## Native iOS companion

The learner/trainer-only Tertiary Learning iPhone and iPad app uses the scoped mobile API, email OTP, courseware, a class calendar and APNs class reminders. See [iOS backend setup](docs/mobile-ios.md).

**Roles and updates (both apps).** Sign-in needs Learner or Trainer; an account that also holds Developer gets it in its role list so the app can switch views (`lib/mobile/roles.ts`; each endpoint still checks its own role). `GET /api/public/app-version?platform=ios|android&version=x.y.z` (public, called at launch) returns `minVersion`, `latestVersion`, `storeUrl`, `updateRequired` and `updateAvailable` from `training_provider.app_support` (`iosMinVersion`, `androidMinVersion`, `iosLatestVersion`, `androidLatestVersion`); an app below `minVersion` should block with an update screen. Unset means no forced update.

### Native Android learner and trainer client

The Android companion supports email OTP, scoped courseware, class calendars, and optional 3-day/1-day Firebase reminders. See [Android API and deployment notes](docs/android-app.md) for configuration and validation.
