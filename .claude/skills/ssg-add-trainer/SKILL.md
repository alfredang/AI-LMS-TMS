---
name: ssg-add-trainer
description: Onboard a new trainer end to end without logging in to TPGateway. Gives an LMS account the Trainer role and NRIC, adds the trainer to the SSG TP Profile through the API, assigns them to a class (LMS + TPG + calendar) and optionally makes them a course's default trainer. Use when asked to "assign <new trainer> to <course/class>", "add him as trainer in SSG/TPG", "upload the trainer profile to SSG", or when an LMS push fails with no_tpg_profile / "Trainer not registered in SSG TP Profile" / Existing_Trainer_NotFound.
---

# SSG add trainer (new trainer onboarding)

**Key fact:** SSG has no standalone "add trainer" API. The TP Profile trainers endpoint only
lists, updates and deletes. You add a trainer by linking them to a course run as trainer type
**"2 New"** with full details and `inTrainingProviderProfile: true`. SSG creates the TP Profile
record, and every later run links them as **"1 Existing"** (the normal LMS push). No Singpass or
Corppass login is needed. First used 2026-11-30 on run 1449950 (TGS-2023036088).

**Automatic since 2026-12-08:** every LMS trainer push (`/api/external/assign-trainer`, invitation accept,
default trainer, the nightly `sync-trainer-to-tpg`, Bulk TPG Assign) goes through
`editRunTrainersWithAutoAdd` (`lib/ssg/tpProfileAutoAdd.ts`): on `Existing_Trainer_NotFound` it resends the
trainer as New from the LMS profile. So for a trainer with an NRIC on file, step 4 alone usually does it
(the reply says "Trainer added to the SSG TP Profile and pushed to TPG"). Use step 3 when you want a richer
profile than the LMS holds (domain, experience, real qualifications from the resume) or the auto add failed.

All prod calls use `x-api-key: $EXTERNAL_API_KEY_FOR_CLAWDBOT` from `.env.local` against
`https://lms-tms.tertiaryinfotech.com`. Run scripts with
`./node_modules/.bin/tsx --env-file=.env.local --tsconfig tsconfig.json` (node is not on PATH:
`export PATH="$HOME/.nvm/versions/node/v22.18.0/bin:$PATH"`).

## 1. Gather the trainer's details

- The resume and certificates are in `~/Documents/Supporting Document/Tertiary Infotech/ACTA Trainers /<NAME>/`
  (find them with `mdfind -name "<name>"`). Take the email, phone, qualifications, domain and experience from the resume.
- Get the NRIC and full legal name from the ACLP/ACTA certificate or from the user.
- Never write the NRIC into a tracked file. This repo is public.

## 2. LMS account: Trainer role + NRIC

- Check whether an account exists: look up `app_user` by email with a read-only query. Many trainers already have a Learner account from OTP sign-in.
- `POST /api/admin/add-trainer` (multipart, `--form-string`): `email, password (random; ignored for an
  existing account), fullName, telephone, trainerType (ACLP|non-ACLP), status=Active, gender`. On an
  existing email it adds only the Trainer role and the `trainer_profile` row.
- `PUT /api/admin/update-trainer-nric {"userId","nric"}`.

## 3. Add to the SSG TP Profile (the API route)

Put a profile JSON in the scratchpad (format in the script header). Then:

```bash
./node_modules/.bin/tsx --env-file=.env.local --tsconfig tsconfig.json \
  .claude/skills/ssg-add-trainer/scripts/add_trainer_to_tp_profile.ts \
  --run <SSG run id> --course <TGS-…> --profile <scratchpad>/<trainer>.json --dry-run
```

- The script reads the NRIC from the LMS (or env `TR_ID`), searches the TP Profile first, and stops
  with `ALREADY IN TP PROFILE` if the trainer is there. In that case go straight to step 4.
- Drop `--dry-run` to send. **It replaces that run's SSG trainer list with this trainer**, so use a
  run they actually teach. It verifies the result with a TP Profile search (`ADDED to TP Profile`).
- **Trainer with no class yet** (e.g. adding a course's approved trainers): use a far-future run of the
  course, then put that run's real trainer straight back with `/api/external/assign-trainer`
  (`sync_calendar:false`). Check the run with a view afterwards. Done 2026-11-30 for Don Chan on run 1390443.
- Qualification (SSEC-EQA) codes: 47 ACLP, 51 poly diploma, 62 other/overseas diploma, 63 professional body, 71 degree, 81 master's, 92 doctoral.

## 4. Assign to the classes (LMS + TPG as Existing + calendar)

`POST /api/external/assign-trainer {"run_id","trainer_email","action":"assign","is_official":true}`
for each run. Expect `tpg.status: "synced"`. If a run's TPG trainer is someone else who has an LMS
row, follow the trainer-swap order: assign the new trainer first, then unassign the old one with
`sync_tpg:false`.

## 5. Default trainer for the course (when asked)

`POST /api/course/default-trainer {"courseId","trainerEmail","applyToUpcoming":true}` assigns every
upcoming trainer-less run (LMS + TPG + calendar) and puts the trainer first in the approved list.
Run it after step 3, or the TPG part fails `no_tpg_profile`. If that happens, re-run step 4 for those runs.
Check the `applied` list afterwards: `listUnassignedUpcomingRuns` compares `end_date` with the DB's UTC
`CURRENT_DATE`, so before 08:00 SGT it also picks up yesterday's trainer-less runs. Remove the trainer from any
run the user did not ask for (`action:"unassign"`, `sync_tpg:false`, `sync_calendar:false`).

## Gotchas

- "No TPG Profile" is not proof the trainer is missing. Read the raw SSG reply in `sync_trainer_tpg_log.ssg_response`
  (or the run's push result): `Existing_Trainer_NotFound` = not in the TP Profile; `CourseRunId is unmatched with
  courseRefNo` = the push sent a retired course code (now `course_code_mismatch`). Classify with
  `classifySsgError(ssgErrorText(error))`, never `error.message` alone. 2026-12-08: Kesston showed "No TPG Profile"
  on run 1414798 while already in the TP Profile; the nightly sync was sending TGS-2024046112 instead of TGS-2026065050.
- TP Profile search: `GET /trainingProviders/{uen}/trainers?keyword=<one word>&pageSize=50&page=0`.
  The response is encrypted (decrypt with `Cryptography.decryptJSON`), and a no-match returns HTTP 404, not an empty list.
  Multi-word keywords return 404, so search one word.
- `tpg.status: skipped_no_nric` while the trainer profile has an ID: the value is the placeholder `NA`
  (overseas trainers, e.g. Ghana), which `pushTrainerToTpgForRun` treats as missing. Check with
  `upper(trim(nric))='NA'` without printing it, and ask the user for a real NRIC/FIN or another TPG trainer.
- `run_not_found_ssg` on a run means it is not on SSG (often a duplicate run). Report it; don't retry.
- A trainer added in the TPGateway portal by hand did not show up in the API (2026-11-30). The API route above is the reliable one.
