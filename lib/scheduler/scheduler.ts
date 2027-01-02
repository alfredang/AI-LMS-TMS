/**
 * In-app task scheduler using node-cron.
 *
 * Schedule configuration is stored in the `scheduler_config` database table
 * and can be adjusted by admins via the Scheduler admin page.
 *
 * Initialised once on server startup via Next.js instrumentation.ts.
 */

import { finishWorkflowExecution, startWorkflowExecution } from '../sop/workflowExecutionLog';
import { asStoppableRun } from '../sop/workflowStop';
import { jobResultFailure } from './jobResultRule';
import cron, { ScheduledTask } from 'node-cron';
import pool from '../db';
import crypto from 'crypto';
import type { PoolClient } from 'pg';
import { DA_AUTOMATION_TASK, DA_AUTOMATION_CRON } from '../directApplicationAutomation';
import { missedSlot } from './catchUp';
import { requireSchedulerEmailTemplate } from './emailTemplateRule';
import { ensureSchedulerGuards, safeJobError } from './schedulerGuard';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Deterministic 32-bit signed integer from a string, used as the key for
 * PostgreSQL advisory locks.  Two tasks with the same ID always produce the
 * same lock key, so even separate processes/containers contend on the same DB
 * lock row.
 */
function hashStringToInt(s: string): number {
    const hash = crypto.createHash('md5').update(s).digest();
    // Read first 4 bytes as signed 32-bit int (pg advisory lock uses int4/int8)
    return hash.readInt32BE(0);
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SchedulerTask {
    id: string;
    name: string;
    description: string;
    cron_expression: string;
    enabled: boolean;
    api_endpoint: string;
    email_template: string | null;
    days_in_advance: number | null;
    alert_recipients: string | null;
    last_run_at: string | null;
    last_started_at?: string | null;
    last_status: string | null;
    created_at: string;
    updated_at: string;
}

// ── Cross-module-instance singleton state ─────────────────────────────────────
// Turbopack bundles this module into multiple chunks (one per entry point that
// imports it — e.g. instrumentation.ts and pages/api/admin/scheduler.ts), each
// with its own JavaScript module instance and its own top-level state. We hoist
// shared state onto globalThis so all instances see the same Map and Set.
// Without this, scheduleTask()'s "stop existing job" logic can't see jobs
// registered by sibling module instances → cron jobs stack → tasks fire 2×.
// Root cause: .project/research/rca-scheduler-double-fire.md

type SchedulerGlobals = {
    activeJobs: Map<string, ScheduledTask>;
    inFlight: Set<string>;
    initialized: boolean;
    catchUpTimer?: ReturnType<typeof setInterval>;
};

const globalRef = globalThis as unknown as { __lmsScheduler?: SchedulerGlobals };

if (!globalRef.__lmsScheduler) {
    globalRef.__lmsScheduler = {
        activeJobs: new Map<string, ScheduledTask>(),
        inFlight: new Set<string>(),
        initialized: false,
    };
}

const schedulerState = globalRef.__lmsScheduler;

// Diagnostic: every module instance gets a unique ID logged at load time.
// After deploy, look for two different INSTANCE_ID values in container logs
// alongside identical activeJobs.size — that proves the singleton works.
// TODO: remove this diagnostic log in a follow-up commit once verified.
const INSTANCE_ID = Math.random().toString(36).slice(2, 8);
console.log(`⏰ [Scheduler] module instance loaded — instance=${INSTANCE_ID} activeJobs.size=${schedulerState.activeJobs.size} initialized=${schedulerState.initialized}`);

// ── Ensure the scheduler_config table exists ──────────────────────────────────

async function ensureSchedulerTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS scheduler_config (
            id               TEXT PRIMARY KEY,
            name             TEXT NOT NULL,
            description      TEXT NOT NULL DEFAULT '',
            cron_expression  TEXT NOT NULL,
            enabled          BOOLEAN NOT NULL DEFAULT true,
            api_endpoint     TEXT NOT NULL,
            email_template   TEXT,
            days_in_advance  INTEGER DEFAULT 3,
            last_run_at      TIMESTAMPTZ,
            last_status      TEXT,
            created_at       TIMESTAMPTZ DEFAULT NOW(),
            updated_at       TIMESTAMPTZ DEFAULT NOW()
        )
    `);
    // Add columns if they don't exist (for existing installations)
    await pool.query(`
        ALTER TABLE scheduler_config ADD COLUMN IF NOT EXISTS email_template TEXT
    `);
    await pool.query(`
        ALTER TABLE scheduler_config ADD COLUMN IF NOT EXISTS days_in_advance INTEGER DEFAULT 3
    `);
    // Comma-separated emails a task's alert goes to (e.g. the duplicate course-run
    // report). NULL = the task's own fallback. Set per tenant on the Scheduler page.
    await pool.query(`
        ALTER TABLE scheduler_config ADD COLUMN IF NOT EXISTS alert_recipients TEXT
    `);
    // When the latest run began. last_run_at is written only when a run ends, so a
    // run that hangs or is killed by a container swap shows started > last_run_at.
    await pool.query(`
        ALTER TABLE scheduler_config ADD COLUMN IF NOT EXISTS last_started_at TIMESTAMPTZ
    `);
    await ensureSchedulerGuards(pool);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "a@x.com; b@y.com" -> "a@x.com, b@y.com"; blank -> null; throws on a bad address. */
function normalizeAlertRecipients(raw: string | null): string | null {
    const emails = String(raw ?? '').split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const bad = emails.filter((e) => !EMAIL_RE.test(e));
    if (bad.length) throw new Error(`Not a valid email address: ${bad.join(', ')}`);
    return emails.length ? [...new Set(emails)].join(', ') : null;
}

// ── Seed default tasks if they don't exist ────────────────────────────────────

async function seedDefaults() {
    const defaults: Array<{
        id: string;
        name: string;
        description: string;
        cron_expression: string;
        api_endpoint: string;
        email_template?: string;
        days_in_advance?: number;
        default_enabled?: boolean;
    }> = [
        {id:'mms_nonfunded_discovery',name:'MMS Non-funded Master List Sync',description:'Queue existing C-code Master List classes for MMS at 10 pm SGT, including pending, ongoing and future classes. Calendar does not discover classes.',cron_expression:'0 22 * * *',api_endpoint:'/api/external/mms-sync',default_enabled:false},
        {id:'mms_nonfunded_reconcile',name:'MMS Non-funded Class Reconciliation',description:'Synchronize existing non-funded Master List classes and reconcile MMS registrations every two minutes. TGS courses are excluded.',cron_expression:'*/2 * * * *',api_endpoint:'/api/external/mms-sync?mode=reconcile',default_enabled:false},
        {id:'mms_nonfunded_worker',name:'MMS Non-funded Sync Worker',description:'Deliver committed non-funded changes and retry failures every minute. Requires the configured pilot allowlist and integration credentials.',cron_expression:'* * * * *',api_endpoint:'/api/external/mms-sync?mode=worker',default_enabled:false},
        {
            id: DA_AUTOMATION_TASK,
            name: 'Fetch & Enrol Direct Applications',
            description: 'Sync new and updated registrations for classes starting today onward at 9 AM, noon, 3 PM and 6 PM SGT with a one-day overlap. Reconcile TPG cancellations within that scope. Run independent weekly 180-day update-history recovery after the evening pull; incomplete recovery retries next evening. Manual triggers and reports are available on Retrieve Direct Application.',
            cron_expression: DA_AUTOMATION_CRON,
            api_endpoint: '/api/external/auto-retrieve-enrol-direct-applications',
            // Opt in per tenant; never silently enrol another tenant’s learners.
            default_enabled: false,
        },
        {
            id: 'mobile_class_reminders',
            name: 'Mobile Class Reminders',
            description: 'APNs reminders for enrolled learners and assigned trainers, 3 days and 1 day before each active class session.',
            cron_expression: '*/5 * * * *',
            api_endpoint: '/api/mobile/send-reminders',
            default_enabled: process.env.MOBILE_APNS_ENABLED === 'true',
        },
        {
            id: 'auto_create_trainer_folders',
            name: 'Auto Create Assessment Records',
            description: 'Creates assessment folders in Google Drive for all course runs starting today. Trainer names are sourced from local DB (course_run_trainer / assigned_trainer_name / trainer_profile).',
            cron_expression: '0 14 * * *', // 2:00 PM daily
            api_endpoint: '/api/external/auto-create-assessment-records',
        },
        {
            id: 'restore_stray_assessment_files',
            name: 'Restore Stray Assessment Files',
            description: 'Moves learner assessment files found loose in the Google Drive root back to the learner folder of their class (Course → Assessment Records → Class → Learner). Drive drops a file there when a trainer removes it from the class folder. Runs hourly.',
            cron_expression: '20 * * * *', // hourly at :20
            api_endpoint: '/api/external/restore-stray-assessment-files',
        },
        {
            id: 'sync_attendance_sheets',
            name: 'Save Attendance Sheets to Drive',
            description: 'Hourly: for every class with Manual Attendance marked today or yesterday, or a check-in, mark or signature in the last 3 hours, saves the signed attendance sheet of each session, the combined sheet (one page per class day) and the Excel workbook to the class\'s Assessment Summary Records folder on Google Drive (<course> / Assessment Records / <class>), updating the same files in place. Unchanged files are skipped.',
            cron_expression: '40 * * * *', // hourly at :40
            api_endpoint: '/api/external/sync-attendance-sheets',
        },
        {
            id: 'save_class_recordings',
            name: 'Record Classes and Save to Drive',
            description: 'Hourly: turns Google Meet auto-recording ON, and lets anyone with the link join without asking, for every class that is on now or starts within 2 weeks (Physical, Virtual and Hybrid), then moves each finished Meet recording from Meet Recordings to its class folder on Google Drive (<course> / Assessment Records / <class> / Class Recordings). Google makes the file minutes to hours after the recording ends. A recording whose class cannot be told, or whose class folder is open to anyone with the link, stays where it is and is listed on the Execution tab. Off by default; enable per tenant.',
            cron_expression: '50 * * * *', // hourly at :50
            api_endpoint: '/api/external/save-class-recordings',
            // Tenant opt-in: it records classes (user request for Tertiary, 2026-12-30).
            default_enabled: false,
        },
        {
            id: 'auto_cancel_empty_classes',
            name: 'Cancel Classes With No Learners',
            description: 'Hourly, 7 AM to 9 PM SGT: a class that starts today with nobody in it (no enrolment, self-registration, attendance or SSG enrolment) is set to Cancelled, so it leaves the trainer\'s dashboard, and its Google Calendar events are removed without emails. If a learner joins a class this job cancelled (a walk-in registers or is marked present), the class goes back to its previous status the next hour. A status set by hand is never changed back. Off by default; enable per tenant.',
            cron_expression: '5 7-21 * * *', // hourly at :05, 7 AM – 9 PM SGT
            api_endpoint: '/api/external/auto-cancel-empty-classes',
            // Tenant opt-in: it changes class status (user rule for Tertiary, 2026-12-07).
            default_enabled: false,
        },
        {
            id: 'learner_cancellation_notice',
            name: 'Learner Cancellation: Clean Up and Email the Learner',
            description: 'Every 15 minutes, 7 AM to 9:45 PM SGT: finds every learner whose class or enrolment was cancelled, in the TMS or on TPGateway. After 15 minutes (staff may be moving the learner) it takes them off the Admin Calendar, and so off Google Calendar, cancels the SkillsFuture Credit claim and the net fee, grant and SkillsFuture Credit invoices once TPGateway shows the enrolment cancelled, then emails the learner: an apology, what was cancelled, other dates and the course link. Cc the template\'s list and the Finance and Operations teams; with nobody to copy the job fails and sends nothing. What was cancelled before the job was switched on is never emailed. Off by default; enable per tenant.',
            cron_expression: '*/15 7-21 * * *',
            api_endpoint: '/api/external/learner-cancellation',
            // Tenant opt-in: it cancels claims and invoices and emails learners (user request for Tertiary, 2027-01-02).
            default_enabled: false,
        },
        {
            id: 'check_company_docs_folders',
            name: 'Keep Company Document Folders Open',
            description: 'Hourly: checks that anyone with the link can still open and add files to each company\'s supporting documents folder on Google Drive (<Course Run ID>_<Company Name>), and opens a folder again when somebody closed it or set it to view only. A folder Google will not open fails the run, and staff get the workflow stopped alert. Only the folders of company forms sent since 2 January 2027; the folder above them is never shared, and a folder staff deleted is left alone.',
            cron_expression: '35 * * * *', // hourly at :35
            api_endpoint: '/api/external/check-company-docs-folders',
        },
        {
            id: 'email_company_folder_documents',
            name: 'Email Company Folder Documents to Finance',
            description: 'Every 10 minutes: supporting documents a company added to its Google Drive folder after its Company SWDA Form are emailed To the Finance team, Cc the Operations team, as attachments, with the automatic document check on top. A folder is read once nothing was added to it for 10 minutes, so one batch is one email. Each file goes once; a file replaced by a new version goes again. An email that fails is tried again on the next run, and staff get the workflow stopped alert. Nobody is enrolled by this job: staff press Enrol all learners.',
            cron_expression: '*/10 * * * *',
            api_endpoint: '/api/external/email-company-folder-documents',
        },
        {
            id: 'payroll_sanity_check',
            name: 'Payroll Sanity Check: Every Completed Class Is in Payroll',
            description: 'Daily at 11:45 PM SGT. Trainer payroll records are made when a class completes: a WSQ, CASL or IBF class by the TMS when its last session ends, a non-WSQ class when the storefront tells the TMS it is done. This job checks that none was missed: it looks at every class that completed in the last 7 days, of both kinds, and adds a pending Trainer Payout row for each one that is not in payroll yet. It never changes a row that already exists. A WSQ class where nobody took e-attendance gets no row and is looked at again the next day. Non-WSQ classes are read from the storefront (needs AI_MMS_COMPLETED_CLASSES_KEY and AI_MMS_COURSE_PRICE_KEY; without them that half is skipped). Does nothing while payroll is switched off (Company Settings).',
            cron_expression: '45 23 * * *', // daily at 11:45 PM SGT, after the last class of the day has completed
            api_endpoint: '/api/external/payroll-sanity-check',
        },
        {
            id: 'setup_class_trainers',
            name: 'Set Up Trainers on Confirmed Classes',
            description: 'Hourly, 7 AM to 10 PM SGT, and right after a trainer is assigned: for every Confirmed class that has not ended, each trainer assigned on the TMS gets their TMS account on the class (created when the email has none, with the Trainer role), so the class shows in My Classes and on the Trainer Calendar; a place on every Google Calendar event of the class, added without a Google notice; and co-host of the class\'s Google Meet, so they can admit learners, manage the meeting and record. Each step is done once per trainer and class; the co-host is redone when the class gets a new Meet room. A trainer who is replaced or taken off the class is removed from the Meet co-hosts, after the new trainer is added. Co-host needs the Google Meet permission on the Google sign-in (Company Settings → Integration → Google). Off by default; enable per tenant.',
            cron_expression: '25 7-22 * * *', // hourly at :25, 7 AM – 10 PM SGT
            api_endpoint: '/api/external/class-trainer-setup',
            // Tenant opt-in: it creates accounts and adds trainers to the class's Google Calendar events with no Google email (user rule for Tertiary, 2026-12-14; no Google emails to trainers or learners, 2026-12-18).
            default_enabled: false,
        },
        {
            id: 'daily_trainer_gap_reminder',
            name: 'Daily Trainer Reminder (no trainer, trainer clashes)',
            description: 'Monday to Friday at 9:30 AM SGT: one email to the Recipients below (the first address is To, the others are Cc) listing, for the coming days, every class with learners and no trainer, so a trainer can be found, and every trainer who is on two classes at the same time. Only WSQ classes (CASL and IBF included) that are not Cancelled are listed, as on the Admin Calendar. No email on a day with nothing to report. Reports only; it changes nothing. Off by default; set the Recipients and enable per tenant.',
            cron_expression: '30 9 * * 1-5', // Mon–Fri 9:30 AM SGT
            api_endpoint: '/api/external/trainer-gap-reminder',
            days_in_advance: 14,
            // Tenant opt-in: it emails staff (user rule for Tertiary, 2026-12-15).
            default_enabled: false,
        },
        {
            id: 'attendance_tally_followup',
            name: 'Attendance Tally Follow-up (trainer, 11 AM)',
            description: 'Daily at 11 AM SGT: for every funded (TGS) class with a session that started today, compares the SSG enrolment, the SSG e-attendance (read from SSG now) and the manual attendance of each started session. When they do not match, emails the class trainer(s) the three figures to follow up, Cc the Operations team (Company Setting → Teams) and the template\'s Cc; a class with no trainer goes To the Operations team. Once per class per day. Template: Order Enrolment Emails → Attendance does not tally. Off by default; enable per tenant.',
            cron_expression: '0 11 * * *',
            api_endpoint: '/api/external/attendance-tally-followup',
            // Tenant opt-in: it emails trainers (user rule for Tertiary, 2026-12-17).
            default_enabled: false,
        },
        {
            id: 'asr_signature_check',
            name: 'Assessment Summary Record Signature Check',
            description: 'Daily at 5 PM SGT, and at 9 PM for evening classes: for every funded (TGS) class on its last day, checks that each learner who attended and the assessor have signed the Assessment Summary Record. When somebody has not, emails the class trainer(s) the names before the class ends, Cc the Operations team (Company Setting → Teams) and the template\'s Cc; a class with no trainer goes To the Operations team. Once per class per day. It reminds only: it never signs for anybody. Template: Order Enrolment Emails → Assessment Summary Record not signed. Off by default; enable per tenant.',
            cron_expression: '0 17,21 * * *',
            api_endpoint: '/api/external/asr-signature-check',
            // Tenant opt-in: it emails trainers (user request for Tertiary, 2027-01-01).
            default_enabled: false,
        },
        {
            id: 'da_flow_status_check',
            name: 'Direct Application Flow Status Check',
            description: 'Every hour: checks whether the Direct Application flow (Fetch & Enrol Direct Applications) is Active, Inactive or Stopped. Stopped = the last run failed, TPGateway could not be read, a run has hung for over an hour, or no run has finished for 26 hours. When it is Stopped, one alert email goes to the To and Cc lists of Training Provider → Templates → Order Enrolment Emails → Flow stopped alert (while that To list is empty: the Escalation Recipients of Fetch & Enrol Direct Applications), once a day for the same cause. The same status shows on Agentic Workflows → Admin → Direct Application Workflow. Reports only; it changes nothing. Off by default; enable per tenant.',
            cron_expression: '40 * * * *', // hourly at :40
            api_endpoint: '/api/external/da-flow-status',
            // Tenant opt-in: it emails staff (user rule for Tertiary, 2026-12-16).
            default_enabled: false,
        },
        {
            id: 'sop_flow_status_check',
            name: 'Workflow Status Check',
            description: 'Every hour: checks whether each agentic workflow that has scheduled jobs (class emails, attendance and assessment, trainer assignment, certificates, Direct Application invoices) is Active, Inactive or Stopped. Stopped = one of its scheduled jobs failed on its last run or started over 60 minutes ago and has not finished. A Stopped workflow is emailed to the admin once a day for the same cause (template: Training Provider → Templates → Order Enrolment Emails → Workflow stopped alert). Changes nothing.',
            cron_expression: '45 * * * *', // hourly at :45
            api_endpoint: '/api/external/sop-flow-status',
            // Tenant opt-in: it emails staff (user rule for Tertiary, 2026-12-16).
            default_enabled: false,
        },
        {
            id: 'auto_merge_duplicate_learners',
            name: 'Merge Duplicate Learner Accounts',
            description: 'Hourly: in every class running now, starting tomorrow or ended in the last 14 days, a learner\'s second account (made when they checked in, filled the Course Feedback form or self-registered with another or mistyped email) is merged into the account to keep, normally the SSG-enrolled one: attendance, signatures, assessments, feedback and TRAQOM move over, the other email still signs in, and the grading roster shows the learner once. Same person = same NRIC, same name, same email before the @, or one name inside the other. A pair with a conflict a person must settle (two signed ASRs, different grades, two SSG enrolments) is left alone. Off by default; enable per tenant.',
            cron_expression: '50 * * * *', // hourly at :50
            api_endpoint: '/api/external/auto-merge-duplicate-learners',
            // Tenant opt-in: it merges and deletes accounts (user rule for Tertiary, 2026-12-10).
            default_enabled: false,
        },
        {
            id: 'auto_create_learners',
            name: 'Auto Create Learner Accounts',
            description: 'Automatically creates learner accounts and enrolment records for classes starting tomorrow.',
            cron_expression: '0 18 * * *', // 6:00 PM daily
            api_endpoint: '/api/external/auto-create-learners',
        },
        {
            id: 'sync_course_run_dates',
            name: 'Sync Course Run Dates',
            description: 'Syncs course run start/end dates from SSG to the local database for classes starting today.',
            cron_expression: '0 1 * * *', // 1:00 AM daily
            api_endpoint: '/api/external/sync-course-run-dates',
        },
        {
            id: 'auto_sync_attendance',
            name: 'Auto Sync SSG Attendance',
            description: 'Daily at 6 PM: copies SSG e-attendance into Manual Attendance for every class in progress or ended in the last 7 days (a learner SSG has as present is ticked present; a manual mark is never changed), so the database is up to date before certificates are generated.',
            cron_expression: '0 18 * * *', // 6:00 PM daily
            api_endpoint: '/api/external/auto-sync-attendance',
        },
        {
            id: 'sync_ssg_attendance_live',
            name: 'Sync SSG Attendance During Class',
            description: 'Hourly, 9:20 AM to 8:20 PM SGT: for every class in progress today, copies the SSG e-attendance of each session that has started into Manual Attendance, so a learner who took SSG e-attendance is marked present on the E-Attendance page and the attendance sheet without the trainer opening that session. A manual mark (QR check-in or trainer) is never changed; the trainer\'s own SSG sign-in is skipped.',
            cron_expression: '20 9-20 * * *', // hourly at :20, before the :40 attendance-sheet save
            api_endpoint: '/api/external/auto-sync-attendance?mode=live',
        },
        {
            id: 'auto_create_certificates',
            name: 'Congratulations and Certificate Email',
            description: 'Daily at 6:30 PM SGT, for every TGS class whose last day is today (not Cancelled): every learner who attended at least the minimum (Company Settings, default 60%) of the sessions where attendance was taken gets the Certificate of Achievement (the Company Settings template) and the Congratulations and Certificate email with it attached. Assessment is not checked. One message per learner: To the learner\'s registered email(s), Cc the template\'s CC list and the Operations team. Template: Certificate Email.',
            cron_expression: '30 18 * * *',
            api_endpoint: '/api/external/auto-create-certificates',
        },
        {
            id: 'auto_send_course_confirmation',
            name: 'Auto Send Final Class Confirm Emails',
            description: 'Sends Final Class Confirm emails to confirmed learners in TGS-coded course runs starting soon. Uses the email template configured in Company Settings.',
            cron_expression: '0 9 * * *', // 9:00 AM daily
            api_endpoint: '/api/external/auto-send-course-confirmation',
            email_template: 'final_course_confirmation',
            days_in_advance: 3,
        },
        {
            id: 'auto_send_funded_class_confirmation',
            name: 'Funded Class Confirmation Email (TGS, 7 days ahead)',
            description: 'Daily at 10 AM SGT: for every funded (TGS) class with a learner that is not Cancelled (a trainer is not needed) starting in the next 7 days, sends the Final Class Confirmation email once per class: from the sending account, To the template\'s To address (else the support email), Cc the template\'s CC list, every learner in Bcc. A learner who joins later gets it on the next run, until the Welcome to TIA TMS window opens (3 days before the class); from then on the welcome job sends a late joiner both, the confirmation first. While on, the per-learner confirmation jobs skip funded classes. Template: Final Course Confirmation. Off by default; enable per tenant.',
            cron_expression: '0 10 * * *',
            api_endpoint: '/api/external/funded-class-emails',
            email_template: 'final_course_confirmation',
            days_in_advance: 7,
            default_enabled: false,
        },
        {
            id: 'auto_send_funded_class_welcome',
            name: 'Funded Class Welcome to TIA TMS Email (TGS, 3 days ahead)',
            description: 'Daily at 7 AM and 10 AM SGT: for every funded (TGS) class with a learner that is not Cancelled (a trainer is not needed), starting in the next 3 days and at the latest by 9 AM on the class day (the 7 AM run catches a class confirmed the day before), sends the Welcome to TIA TMS email (sign in, self-register, e-attendance, assessment, mobile apps) once per class: To the template\'s To address, Cc the template\'s CC list, every learner in Bcc. While on, the start-day courseware email skips funded classes (their learner materials are still shared). Template: Courseware and Attendance. Off by default; enable per tenant.',
            cron_expression: '0 7,10 * * *', // 7 AM catches a class confirmed after yesterday's run; latest send 9 AM on the class day
            api_endpoint: '/api/external/funded-class-emails',
            email_template: 'courseware_attendance',
            days_in_advance: 3,
            default_enabled: false,
        },
        {
            id: 'auto_send_funded_class_trainer_confirmation',
            name: 'Trainer Class Confirmation Email (TGS, 7 days ahead)',
            description: 'Daily at 10 AM SGT: for every CONFIRMED funded (TGS) class starting in the next 7 days (adjust Days before class), first pushes the class\'s TMS-assigned trainers to SSG TPGateway when TPG does not have them, then sends each assigned trainer the Class Confirmation email with the course and class details. One message per trainer, To the trainer, Cc the template\'s CC list; a trainer only on TPGateway (not assigned on the TMS) is reported, not emailed. Template: Trainer Class Confirmation Email. Off by default; enable per tenant.',
            cron_expression: '0 10 * * *',
            api_endpoint: '/api/external/funded-class-emails',
            email_template: 'trainer_confirmation',
            days_in_advance: 7,
            default_enabled: false,
        },
        {
            id: 'auto_send_funded_class_trainer_welcome',
            name: 'Trainer Welcome to TIA TMS Email (TGS, 3 days ahead)',
            description: 'Daily at 7 AM and 10 AM SGT: for every CONFIRMED funded (TGS) class starting in the next 3 days (adjust Days before class), at the latest by 9 AM on the class day, sends each of the class\'s trainers the Welcome to TIA TMS - <course> email: the class details and what to do on the TMS (attendance QR, roster, assessment and signing, Assessment Summary Records, Course Feedback). One message per trainer, To the trainer, Cc the template\'s CC list; a trainer set up on the class later gets it at once from the Set Up Trainers job (late catch-up), else on the next run. Template: Trainer Welcome Email. Off by default; enable per tenant.',
            cron_expression: '0 7,10 * * *', // 7 AM catches a class confirmed after yesterday's run; latest send 9 AM on the class day
            api_endpoint: '/api/external/funded-class-emails',
            email_template: 'trainer_welcome',
            days_in_advance: 3,
            default_enabled: false,
        },
        {
            id: 'auto_send_class_confirmation',
            name: 'Auto Send Class Confirm Emails',
            description: 'Sends Class Confirm emails to confirmed learners in TGS-coded course runs starting soon. Uses the email template configured in Company Settings.',
            cron_expression: '0 10 * * *', // 10:00 AM daily
            api_endpoint: '/api/external/auto-send-course-confirmation',
            email_template: 'course_confirmation',
            days_in_advance: 7,
        },
        {
            id: 'upcoming_course_runs',
            name: 'Fetch TGS Enrolments & Assign Trainers',
            description: 'For each upcoming TGS- course run within the configured threshold window, searches SSG for enrolments and assigns trainers accordingly. Runs daily at 2:00 AM SGT.',
            cron_expression: '0 2 * * *', // 2:00 AM SGT daily
            api_endpoint: '/api/external/upcoming-course-runs',
        },
        {
            id: 'sync_trainer_to_tpg',
            name: 'Sync Trainer (Local) to TPG/SSG',
            description: 'For each upcoming course run that has a locally assigned trainer but no TPG trainer, calls SSG Edit Course Run to push the trainer (with NRIC if available) to TPG. Runs daily at 3:00 AM SGT.',
            cron_expression: '0 3 * * *', // 3:00 AM SGT daily
            api_endpoint: '/api/external/sync-trainer-to-tpg',
        },
        {
            id: 'sync_course_run_sessions',
            name: 'Sync Course Run Sessions (gap-fill)',
            description: 'Pulls missing SSG sessions for active or upcoming runs with a learner, trainer or linked storefront booking. Booking-only runs are filled in TMS without refreshing Google Calendar. Runs daily at 2:30 AM SGT.',
            cron_expression: '30 2 * * *', // 2:30 AM SGT daily
            api_endpoint: '/api/external/sync-course-run-sessions',
        },
        {
            id: 'auto_sync_wsq_schedule',
            name: 'Auto Sync WSQ Schedule to SSG (fresh)',
            description: 'Daily: pulls the WSQ course schedule from MMS (Tertiary Courses SG) and PUBLISHES FRESH missing course runs to SSG/TPGateway. Skips schedules that have failed before (eligibility failures are retried weekly; other errors need a developer), skips runs that already exist / have no local course or session-timing template, and skips past-dated schedules. Publishes REAL TPGateway runs with the default venue and no human review, so it ships DISABLED — enable here once the MMS feed is verified. Runs daily at 2:00 AM SGT.',
            cron_expression: '0 2 * * *', // 2:00 AM SGT daily
            api_endpoint: '/api/external/auto-sync-wsq-schedule',
            default_enabled: false,
        },
        {
            id: 'detect_duplicate_course_runs',
            name: 'Detect Duplicate Course Runs on SSG',
            description: 'Daily, read-only: checks every TGS course code on SSG for upcoming class dates that hold more than one course run (duplicates on MySkillsFuture) and emails the list - to the Alert Recipients below if set, otherwise the company email. Catches duplicates from any source, including runs created by hand in TPGateway. Changes nothing. Runs daily at 4:30 AM SGT (~15 min).',
            cron_expression: '30 4 * * *', // 4:30 AM SGT daily, after the 2 AM WSQ sync
            api_endpoint: '/api/external/detect-duplicate-course-runs',
        },
        {
            id: 'auto_retry_wsq_blocked',
            name: 'Retry Blocked WSQ Schedules (weekly)',
            description: 'Weekly (Sunday, off-peak): retries ONLY future WSQ schedules whose last SSG failure was an eligibility block (not eligible / outside course support period) — these are resolved by an external approval process, so a gentle once-a-week retry helps. Does NOT retry other error types (those are likely submission bugs needing developer investigation). Publishes REAL TPGateway runs, so it ships DISABLED — enable here once verified. Runs Sundays at 4:00 AM SGT.',
            cron_expression: '0 4 * * 0', // 4:00 AM SGT every Sunday (off-peak)
            api_endpoint: '/api/external/auto-retry-wsq-blocked',
            default_enabled: false,
        },
        {
            id: 'sync_run_trainers_from_tpg',
            name: 'Sync Course Run Trainers from TPG',
            description: 'For each active/upcoming course run that has people, does a live viewCourseRun and upserts the TPG-assigned trainer (handles direct add/remove on TPGateway, incl. removals). Per-run viewing already refreshes on demand; this is the grid-wide backstop for runs nobody opens. Runs daily at 2:00 AM SGT.',
            cron_expression: '0 2 * * *', // 2:00 AM SGT daily
            api_endpoint: '/api/external/sync-run-trainers-from-tpg',
        },
        {
            id: 'sync_enrolment_ids',
            name: 'Sync Learner Enrolment IDs from TPG',
            description: 'SSG → LMS backstop: for each current/upcoming run, reconciles local enrollment.enrolment_id against SSG (links the live TPGateway reference, clears stale ones). enrolment_id ONLY — never adds/removes learners or changes roster status. Per-action reconciliation already runs on enrol/move/cancel; this catches enrolments changed directly on TPGateway. Runs daily at 3:30 AM SGT.',
            cron_expression: '30 3 * * *', // 3:30 AM SGT daily
            api_endpoint: '/api/external/sync-enrolment-ids',
        },
        {
            id: 'auto_send_courseware_attendance',
            name: 'Auto Send Courseware and Attendance Email',
            description: 'Sends courseware and attendance taking emails to learners in course runs starting today. Uses the email template configured in Company Settings.',
            cron_expression: '0 7 * * *', // 7:00 AM SGT daily
            api_endpoint: '/api/external/auto-send-courseware-attendance',
            email_template: 'courseware_attendance',
        },
        {
            id: 'auto_send_course_completion',
            name: 'Auto Send Course Completion Email',
            description: 'Sends course completion and thank you emails to confirmed learners in course runs ending today. Uses the Course Completion and Thank You template configured in Training Provider → Templates.',
            cron_expression: '35 17 * * *', // 5:35 PM SGT daily
            api_endpoint: '/api/external/auto-send-course-completion',
            email_template: 'course_completion',
        },
        {
            id: 'auto_send_class_evaluation',
            name: 'Auto Send Class Evaluation to Trainers',
            description: 'Daily at 7:30 PM SGT (user request 2026-12-29): compiles learner Course Feedback responses for classes that ended today (not Cancelled), and late responses up to 14 days after the class, and emails the class evaluation to the trainer(s), anonymised as Learner 1, Learner 2, etc., copying the CC Recipients below (blank = the Feedback Email CC). A class with no trainer on record goes to the CC list. Course reviews go to the storefront when the learner submits; this run sends any that did not get through (needs STOREFRONT_REVIEW_API_URL/KEY). Each response is emailed and posted once.',
            cron_expression: '30 19 * * *', // 7:30 PM SGT daily (user request, 2026-12-29: was 8 PM; 6:30 PM before 2026-12-18 missed later feedback)
            api_endpoint: '/api/external/auto-send-class-evaluation',
        },
        {
            id: 'auto_send_asr_to_assessor',
            name: 'Email Assessment Summary Records to Assessor',
            description: 'Daily at 7 PM SGT, for every class whose LAST DAY is today with at least one signed Assessment Summary Record: rebuilds every learner\'s signed record (COMPETENT ticked), merges them into one PDF and saves it in the class\'s Assessment Summary Records folder on Google Drive, refreshes the signed attendance sheets there, then emails the combined ASR and the signed attendance sheet (two PDFs) to the assessor (the class trainers and whoever signed the Assessor block), Cc the CC Recipients below (blank = the company mailbox) and the Finance and Operations teams (Company Setting → Teams). Once per class, and again at the next 7 PM when a record is signed after that (within 14 days). A class whose signed records could not be made is reported and tried again every evening for 14 days. The job also makes any record still missing in the classes of the last 90 days, and tests the record template of every course with a class in the next 14 days: staff (the CC Recipients, blank = the company mailbox, Cc the Operations team) are emailed the ones that cannot make a record.',
            cron_expression: '0 19 * * *', // 7 PM SGT daily (user rule, 2026-12-02)
            api_endpoint: '/api/external/auto-send-asr-to-assessor',
        },
        {
            id: 'auto_send_trainer_invitations',
            name: 'Auto Send Trainer Invitations',
            description: 'Trainer Assignment Agentic Flow, SCHEDULE trigger (user rule, 2026-12-17): every Monday, first EXPIRES any invitation the trainer has not answered within a week (its links stop working), then checks the classes starting in the next 2 weeks (Days ahead, default 14) and, for every class with a course run ID, a learner, no confirmed trainer and no invitation pending, runs the Trainer Assignment Subflow: invites the next stage (the default trainer; then the star trainers, ranks 1 to 3, at once; then the unstarred (backup) trainers, ranks 4 to 8, at once; then the default last trainer; reserved trainers are invited by hand only). When every one of them was invited and none took the class, emails the Training team (To) and the Operations team (Cc) from Company Setting → Teams. The EVENT trigger is the main one and needs no schedule: a class is invited the moment a learner is added to it while it has no confirmed trainer (a new class with its first learner), however far ahead it starts; Days ahead limits this Monday check only. While this task is off, nothing is invited automatically, by either trigger. Default schedule is Monday at 10:00 AM SGT.',
            cron_expression: '0 10 * * 1', // 10:00 AM SGT every Monday (user rule, 2026-12-17)
            api_endpoint: '/api/external/auto-send-trainer-invitations',
            days_in_advance: 14,
        },
        {
            id: 'auto_queue_class_reminder_whatsapp',
            name: 'Queue Class-Reminder WhatsApp (3 days ahead)',
            description: 'Daily at 12:30 PM SGT: for every CONFIRMED class starting days_in_advance days from today (default 3) with a trainer assigned in the LMS, excludes the whole TGS/date when a trainer has accepted a matching Google Calendar invite, then composes the upcoming-class reminder from the LMS record (title, code, run ID, dates, duration, mode, venue/Meet link) and queues one WhatsApp message per remaining trainer. Delivery rechecks acceptance and is pulled by the OpenClaw WhatsApp agent via the rate-gated queue API (max 7/day, 15 min apart, 1:00–5:00 PM SGT only).',
            cron_expression: '30 12 * * *', // 12:30 PM SGT daily
            api_endpoint: '/api/external/auto-queue-class-reminders',
            days_in_advance: 3,
        },
        {
            id: 'auto_remind_trainer_invitations',
            name: 'Remind Pending Trainer Invitations',
            description: 'Trainer Assignment Subflow (user rule, 2026-12-17): daily at 10 AM SGT, one reminder to a trainer who has not answered an invitation (not accepted or declined) 3 days after it was sent (SGT dates: sent Monday, reminded Thursday), for an upcoming class with no trainer, with the same Accept / Decline links by email, plus a WhatsApp reminder. One reminder per invitation, except the default last trainer: reminded every 3 days until they accept or decline, or the day before the class starts (user rule, 2027-01-01). With no answer by the 7th day the daily Expire Trainer Invitations job expires it and invites the next stage. Sends nothing when no invitation is due.',
            cron_expression: '0 10 * * *', // 10:00 AM SGT daily (INVITATION_REMINDER_CRON)
            api_endpoint: '/api/external/auto-remind-trainer-invitations',
        },
        {
            id: 'expire_trainer_invitations',
            name: 'Expire Unanswered Trainer Invitations',
            description: 'Trainer Assignment Subflow (user rule, 2026-12-17): daily at 9:30 AM SGT, an invitation the trainer (the default trainer included) has not accepted or declined within a week (7 days after the day it was sent; the default last trainer: the day before the class starts) expires, its Accept / Decline links stop working, and the next stage of the course\'s approved trainers is invited at once. When nobody is left, the Training team is emailed, Cc the Operations team. Runs before the 10 AM reminder job. Invites only while Auto Send Trainer Invitations is on.',
            cron_expression: '30 9 * * *', // 9:30 AM SGT daily (INVITATION_EXPIRY_CRON)
            api_endpoint: '/api/external/expire-trainer-invitations',
        },
        {
            id: 'sync_ssg_enrolments',
            name: 'Sync SSG Enrolments',
            description: 'Pulls recent enrolments from SSG (last 7 days) and stores new ones in the local ssg_enrolment_record table. Runs every 3 hours. Only inserts new records — existing enrolment references are skipped.',
            cron_expression: '0 */3 * * *', // Every 3 hours
            api_endpoint: '/api/external/sync-ssg-enrolments',
        },
        {
            id: 'sync_missing_grants',
            name: 'Sync Missing Grants from TPG',
            description: 'For every Confirmed enrolment with no grants stored locally, asks TPG for its grants (Baseline, MCES, etc.) and saves them, so Consolidated Finance Data shows each learner\'s grants. Never-checked enrolments go first; recent enrolments with no grant yet are rechecked every 12 hours for 45 days. Up to 60 enrolments per run, every 30 minutes.',
            cron_expression: '*/30 * * * *', // Every 30 minutes
            api_endpoint: '/api/external/sync-missing-grants',
        },
        {
            id: 'refresh_tpg_statuses',
            name: 'Refresh Grant & SFC Claim Status from TPG',
            description: 'Keeps the Financial Dashboard\'s Grants and Claims tabs on their live TPG status. Re-reads grants that are not final yet (Processing / Pending Review / Pending Payment) and SFC claims that are not Paid / Cancelled / Rejected, oldest-checked first, at most once every 6 hours each. Paid and cancelled records are never re-read. Up to 60 enrolments\' grants and 40 claims per run, every 30 minutes.',
            cron_expression: '15,45 * * * *', // Every 30 minutes, offset from sync_missing_grants
            api_endpoint: '/api/external/refresh-tpg-statuses',
        },
        {
            id: 'reconcile_enrolment_cancellations',
            name: 'Reconcile Enrolment Cancellations',
            description: 'For active local enrolments on recently-ended or near-future course runs, pulls the current status from TPGateway and writes cancellations/withdrawals back to the local enrolment record. Closes the gap where a learner cancels on TPG but the local status stays Confirmed (which previously let cancelled learners through assessment/certificate guards). Read-mostly: only propagates cancellations, never reactivates. Default 05:00 SGT daily.',
            cron_expression: '0 5 * * *', // 5:00 AM SGT daily
            api_endpoint: '/api/external/reconcile-enrolment-cancellations',
        },
        {
            id: 'auto_sanitise_data',
            name: 'Auto Sanitise Old PII',
            description: 'Data Sanitisation Agentic Flow (Agentic Workflows → Security): weekly, every copy of a learner\'s NRIC and phone number whose class ended longer ago than the window in Company Settings → Security Setting → Auto Sanitise Data (default 6 months) keeps only its last 4 characters behind four stars (S1234567D → ****567D, 91234567 → ****4567), and a date of birth only its year (1985), in 23 tables and their saved JSON copies. Trainers and staff are never masked. Off when the switch is off. Stops after 40 minutes, the rest at the next run. Default Sunday 02:00 SGT. Rule: lib/security/dataSanitisation.ts.',
            cron_expression: '0 2 * * 0', // 2:00 AM SGT every Sunday
            api_endpoint: '/api/external/auto-sanitise-data',
        },
        {
            id: 'sync_learners_to_mailerlite',
            name: 'Sync Learner Emails to MailerLite',
            description: 'Daily: submits NEW learner emails (active accounts, gov.sg addresses always excluded) to the MailerLite subscriber group configured under Company Settings → Integrations → MailerLite (env vars MAILERLITE_API_KEY / MAILERLITE_GROUP_ID as fallback). Already-synced emails are tracked in mailerlite_synced_email and skipped, so each run only pushes learners added since the last one. Tenants without MailerLite configured log a skipped run. Runs daily at 3:00 AM SGT.',
            cron_expression: '0 3 * * *', // 3:00 AM SGT daily
            api_endpoint: '/api/external/sync-learners-to-mailerlite',
        },
        {
            id: 'sync_leads_to_reach',
            name: 'Add Direct Application and Enrolment Leads to Reach',
            description: 'Hourly: sends every new Direct Application learner, enrolment form learner (SWDA / IBF Personal Form, Company Form learners), company contact and new active learner account to the newsletter list on Hostinger Reach (tag src-da / src-enrolment / src-company / src-lms), paced for the Reach rate limit (1.5 s a contact, 200 a run), through the storefront subscriber API (its key under Company Settings → Integrations → Hostinger Reach; the LMS never holds the Hostinger token). gov.sg, role and no-reply addresses are never added, and Reach never re-subscribes someone who unsubscribed. Each address is sent once (reach_synced_email). Tenants without the subscriber API set do nothing. Rule: lib/marketing/reachLeadRule.ts.',
            cron_expression: '35 * * * *', // :35 every hour
            api_endpoint: '/api/external/sync-leads-to-reach',
        },
        {
            id: 'register_lahlahpost_learners',
            name: 'Register Learners on LahLah Post',
            description: 'Four times a day: gives the learners of current and upcoming classes a free LahLah Post account, for courses whose Software Download list has LahLah Post only. Sends their name and email, nothing else, and no email goes to the learner; each address is sent once (lahlahpost_registration). The class page then tells that learner the account is ready. Key under Company Settings → Integrations → LahLah Post; tenants without it do nothing. Rule: lib/lahlahPost/lahlahPostRule.ts.',
            cron_expression: '20 8,12,16,20 * * *', // 8:20 AM, 12:20 PM, 4:20 PM and 8:20 PM SGT
            api_endpoint: '/api/external/register-lahlahpost-learners',
        },
        {
            id: 'check_invoice_payments',
            name: 'Check Invoice Payments and Send Receipts',
            description: 'Every night, hourly from 1 AM to 6 AM: reads the payments QuickBooks changed in the last 7 days. Each payment applied to a learner\'s invoice gets QuickBooks\' own receipt PDF emailed to the learner once (template Payment Receipt to Learner in Training Provider → Templates → Order Enrolment Emails, Cc the Finance team) and added to the learner\'s Billing History. It never records a payment and never changes QuickBooks. Only payments dated on or after the day the job first ran are receipted by the job; for an older payment, or one not yet in QuickBooks, staff press Paid on Finance → Invoices → Receipt. Rule: lib/finance/paymentReceiptRule.ts.',
            cron_expression: '0 1-6 * * *', // every night, on the hour from 1 AM to 6 AM SGT (user request, 2027-01-01)
            api_endpoint: '/api/external/payment-receipts',
            // Tenant opt-in: it emails learners (user request for Tertiary, 2026-12-29).
            default_enabled: false,
        },
        {
            id: 'check_invoice_due_dates',
            name: 'Check Invoice Due Dates',
            description: 'Daily at 7:30 AM: checks the due date of every open QuickBooks invoice against the rules (company 30 days after the invoice date; grant 60 days and SkillsFuture Credit or Enhanced SFEC 30 days after the class end date; individual one day before the class start date). New or changed findings are emailed once to Recipients (blank = the Finance team in Company Setting → Teams), with an Excel list; no email when there is nothing new. It only reports: it never changes an invoice. Each run is on Agentic Workflows → Finance → Invoice Due Dates → Execution. Rule: lib/quickbooks/invoiceDueDateCheckRule.ts.',
            cron_expression: '30 7 * * *', // 7:30 AM SGT daily (user request, 2027-01-02), after the night's payment checks
            api_endpoint: '/api/external/invoice-due-date-check',
            // Tenant opt-in: it needs QuickBooks and emails staff.
            default_enabled: false,
        },
        {
            id: 'sync_course_availability',
            name: 'Sync SSG Course Availability to Website',
            description: 'Daily SSG authority check: refreshes each TGS course support period and future published runs, stores the resulting availability in TMS and sends it to Tertiary Courses SG (information only: the website never hides a course or closes its registration). For each enabled website course SSG has no future run for, the website asks for course runs and its website schedule is published to TPGateway through the WSQ schedule sync; staff are emailed what was published and what needs a person (COURSE_RUNS_NEEDED_RECIPIENTS, else FUNDING_REMINDER_RECIPIENTS). Runs daily at 6:30 AM SGT before customer emails.',
            cron_expression: '30 6 * * *', // 6:30 AM SGT daily
            api_endpoint: '/api/external/sync-course-availability',
        },
        {
            id: 'sync_myskillsfuture_listings',
            name: 'Sync Course Funding Tags (SSG + MySkillsFuture)',
            description: 'Daily: funding badges for Learner → Browse Courses. Reads the SSG funding tags in force (SFC, SFEC, MCES, Course Fee Grant, ETSS, IBF STS ...) from the SSG course API for any WSQ, CASL or IBF course the 6:30 AM availability sync has not covered (that sync saves them for every course it reads), then, once a week, the SkillsFuture initiative tags PSEA and Free AI Sub from MySkillsFuture search, through Firecrawl (FIRECRAWL_API_KEY) when MySkillsFuture refuses the server. A failed read keeps the last good tags. Runs daily at 6:45 AM SGT.',
            cron_expression: '45 6 * * *', // 6:45 AM SGT daily
            api_endpoint: '/api/external/sync-myskillsfuture-listings',
        },
        {
            id: 'funding_renewal_reminder',
            name: 'Funding Renewal Reminder Email',
            description: 'Daily email listing funded courses whose funding validity has expired or expires within 1 month and are not yet marked as renewed on the Course Funding Validity page. Recipients come from the FUNDING_REMINDER_RECIPIENTS env var (comma-separated); tenants without it log a skipped run. No email is sent when nothing is pending. Runs daily at 8:00 AM SGT.',
            cron_expression: '0 8 * * *', // 8:00 AM SGT daily
            api_endpoint: '/api/external/funding-renewal-reminder',
        },
    ];

    // No scheduled Google Calendar sync (user rules, 2026-12-14 and 2026-12-21): Google Calendar
    // changes only when a class changes on the TMS Admin Calendar, one way. The jobs
    // sync_google_calendar, sync_trainers_to_calendar, auto_add_today_enrolments_to_calendar,
    // import_calendar_learners and mms_registration_calendar are removed; the DELETE below takes
    // their rows out of scheduler_config. Do not add a periodic calendar sync job
    // (tests/one-way-calendar-rule.test.ts).
    const ids = defaults.map(t => t.id);
    await pool.query(
        `DELETE FROM scheduler_config WHERE id NOT IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`,
        ids
    );

    for (const task of defaults) {
        await pool.query(
            `INSERT INTO scheduler_config (id, name, description, cron_expression, api_endpoint, email_template, days_in_advance, enabled)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                description = EXCLUDED.description,
                cron_expression = EXCLUDED.cron_expression`,
            [task.id, task.name, task.description, task.cron_expression, task.api_endpoint, task.email_template || null, task.days_in_advance ?? null, task.default_enabled ?? true]
        );
    }
}

// ── Direct handler registry ───────────────────────────────────────────────────
// Tasks registered here are called directly without HTTP round-trips.
// All data comes from the local DB — no external API calls needed.

type TaskHandler = () => Promise<any>;
const directHandlers = new Map<string, TaskHandler>();

/**
 * Register a direct handler so the scheduler can call it without going through
 * the HTTP API layer. Lazy-loaded to avoid circular imports at startup.
 */
function getDirectHandler(taskId: string): TaskHandler | undefined {
    // Lazy-register handlers on first call
    if (directHandlers.size === 0) {
        directHandlers.set(DA_AUTOMATION_TASK, async () => {
            const { runScheduledDirectApplicationAutomation } = await import('../directApplicationAutomation');
            const result = await runScheduledDirectApplicationAutomation();
            if (result && result.error_count > 0) throw new Error(`Direct application automation: ${result.error_count} issue(s); see Retrieve Direct Application report`);
            return result;
        });
        for (const [id,mode] of [['mms_nonfunded_discovery','discovery'],['mms_nonfunded_reconcile','reconcile'],['mms_nonfunded_worker','worker']]) {
            directHandlers.set(id,async()=>{const {runMmsSync}=await import('../../pages/api/external/mms-sync');return runMmsSync(mode);});
        }
        directHandlers.set('auto_create_trainer_folders', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-create-assessment-records');
            return runAutomation();
        });
        directHandlers.set('restore_stray_assessment_files', async () => {
            const { runAutomation } = await import('../../pages/api/external/restore-stray-assessment-files');
            return runAutomation();
        });
        directHandlers.set('payroll_sanity_check', async () => {
            const { runScheduledPayrollSanityCheck } = await import('../payroll/payrollSanityCheck');
            return runScheduledPayrollSanityCheck();
        });
        directHandlers.set('auto_cancel_empty_classes', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-cancel-empty-classes');
            return runAutomation();
        });
        directHandlers.set('learner_cancellation_notice', async () => {
            const { runAutomation } = await import('../../pages/api/external/learner-cancellation');
            return runAutomation();
        });
        directHandlers.set('check_company_docs_folders', async () => {
            const { runAutomation } = await import('../../pages/api/external/check-company-docs-folders');
            return runAutomation();
        });
        directHandlers.set('email_company_folder_documents', async () => {
            const { runAutomation } = await import('../../pages/api/external/email-company-folder-documents');
            return runAutomation();
        });
        directHandlers.set('setup_class_trainers', async () => {
            const { runAutomation } = await import('../../pages/api/external/class-trainer-setup');
            return runAutomation();
        });
        directHandlers.set('daily_trainer_gap_reminder', async () => {
            const { runAutomation } = await import('../../pages/api/external/trainer-gap-reminder');
            return runAutomation();
        });
        directHandlers.set('attendance_tally_followup', async () => {
            const { runAutomation } = await import('../../pages/api/external/attendance-tally-followup');
            return runAutomation();
        });
        directHandlers.set('asr_signature_check', async () => {
            const { runAutomation } = await import('../../pages/api/external/asr-signature-check');
            return runAutomation();
        });
        directHandlers.set('da_flow_status_check', async () => {
            const { runAutomation } = await import('../../pages/api/external/da-flow-status');
            return runAutomation();
        });
        directHandlers.set('sop_flow_status_check', async () => {
            const { runAutomation } = await import('../../pages/api/external/sop-flow-status');
            return runAutomation();
        });
        directHandlers.set('auto_merge_duplicate_learners', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-merge-duplicate-learners');
            return runAutomation();
        });
        directHandlers.set('sync_ssg_attendance_live', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-sync-attendance');
            return runAutomation('live');
        });
        directHandlers.set('save_class_recordings', async () => {
            const { runAutomation } = await import('../../pages/api/external/save-class-recordings');
            return runAutomation();
        });
        directHandlers.set('sync_attendance_sheets', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-attendance-sheets');
            return runAutomation();
        });
        directHandlers.set('auto_create_learners', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-create-learners');
            return runAutomation();
        });
        directHandlers.set('auto_sync_attendance', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-sync-attendance');
            return runAutomation();
        });
        directHandlers.set('auto_create_certificates', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-create-certificates');
            return runAutomation();
        });
        directHandlers.set('auto_send_course_confirmation', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-course-confirmation');
            return runAutomation('auto_send_course_confirmation');
        });
        directHandlers.set('auto_send_funded_class_confirmation', async () => {
            const { runAutomation } = await import('../../pages/api/external/funded-class-emails');
            return runAutomation('confirmation');
        });
        directHandlers.set('auto_send_funded_class_welcome', async () => {
            const { runAutomation } = await import('../../pages/api/external/funded-class-emails');
            return runAutomation('welcome');
        });
        directHandlers.set('auto_send_funded_class_trainer_confirmation', async () => {
            const { runAutomation } = await import('../../pages/api/external/funded-class-emails');
            return runAutomation('trainer_confirmation');
        });
        directHandlers.set('auto_send_funded_class_trainer_welcome', async () => {
            const { runAutomation } = await import('../../pages/api/external/funded-class-emails');
            return runAutomation('trainer_welcome');
        });
        directHandlers.set('auto_send_class_confirmation', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-course-confirmation');
            return runAutomation('auto_send_class_confirmation');
        });
        directHandlers.set('sync_course_run_dates', async () => {
            const { runDateSync } = await import('../../pages/api/external/sync-course-run-dates');
            return runDateSync();
        });
        directHandlers.set('auto_sync_wsq_schedule', async () => {
            const { runAutoSyncWsqSchedule } = await import('../../pages/api/external/auto-sync-wsq-schedule');
            return runAutoSyncWsqSchedule();
        });
        directHandlers.set('detect_duplicate_course_runs', async () => {
            const { runDuplicateCourseRunCheck } = await import('../ssg/duplicateRunDetector');
            return runDuplicateCourseRunCheck();
        });
        directHandlers.set('auto_retry_wsq_blocked', async () => {
            const { runAutoRetryWsqBlocked } = await import('../../pages/api/external/auto-retry-wsq-blocked');
            return runAutoRetryWsqBlocked();
        });
        directHandlers.set('upcoming_course_runs', async () => {
            const { runUpcomingCourseRuns } = await import('../../pages/api/external/upcoming-course-runs');
            return runUpcomingCourseRuns();
        });
        directHandlers.set('sync_trainer_to_tpg', async () => {
            const { runSyncTrainerToTpg } = await import('../../pages/api/external/sync-trainer-to-tpg');
            return runSyncTrainerToTpg();
        });
        directHandlers.set('auto_send_courseware_attendance', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-courseware-attendance');
            return runAutomation();
        });
        directHandlers.set('auto_send_course_completion', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-course-completion');
            return runAutomation();
        });
        directHandlers.set('auto_send_class_evaluation', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-class-evaluation');
            return runAutomation();
        });
        directHandlers.set('auto_send_asr_to_assessor', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-asr-to-assessor');
            return runAutomation();
        });
        directHandlers.set('auto_send_trainer_invitations', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-send-trainer-invitations');
            return runAutomation();
        });
        directHandlers.set('auto_remind_trainer_invitations', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-remind-trainer-invitations');
            return runAutomation();
        });
        directHandlers.set('expire_trainer_invitations', async () => {
            const { runAutomation } = await import('../../pages/api/external/expire-trainer-invitations');
            return runAutomation();
        });
        directHandlers.set('auto_queue_class_reminder_whatsapp', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-queue-class-reminders');
            return runAutomation();
        });
        directHandlers.set('sync_ssg_enrolments', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-ssg-enrolments');
            return runAutomation();
        });
        directHandlers.set('sync_missing_grants', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-missing-grants');
            return runAutomation();
        });
        // Called in-process, not over HTTP: the HTTP self-call to the public address failed with "fetch failed" (2026-12-22).
        directHandlers.set('sync_enrolment_ids', async () => {
            const { reconcileEnrolmentIdsForUpcomingRuns } = await import('../ssg/reconcileEnrolmentIds');
            return reconcileEnrolmentIdsForUpcomingRuns();
        });
        directHandlers.set('refresh_tpg_statuses', async () => {
            const { runAutomation } = await import('../../pages/api/external/refresh-tpg-statuses');
            return runAutomation();
        });
        directHandlers.set('reconcile_enrolment_cancellations', async () => {
            const { runAutomation } = await import('../../pages/api/external/reconcile-enrolment-cancellations');
            return runAutomation();
        });
        directHandlers.set('auto_sanitise_data', async () => {
            const { runAutomation } = await import('../../pages/api/external/auto-sanitise-data');
            return runAutomation();
        });
        directHandlers.set('sync_learners_to_mailerlite', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-learners-to-mailerlite');
            return runAutomation();
        });
        directHandlers.set('register_lahlahpost_learners', async () => {
            const { registerLahLahPostClassLearners } = await import('../lahlahPost/registerLearners');
            return registerLahLahPostClassLearners({ dryRun: false });
        });
        directHandlers.set('sync_leads_to_reach', async () => {
            const { syncLeadsToReach } = await import('../marketing/reachLeadSync');
            return syncLeadsToReach({ dryRun: false });
        });
        directHandlers.set('check_invoice_payments', async () => {
            const { checkQuickBooksPayments } = await import('../finance/paymentReceipts');
            return checkQuickBooksPayments({ dryRun: false });
        });
        directHandlers.set('check_invoice_due_dates', async () => {
            const { runInvoiceDueDateCheck } = await import('../quickbooks/invoiceDueDateCheck');
            return runInvoiceDueDateCheck({ dryRun: false });
        });
        directHandlers.set('funding_renewal_reminder', async () => {
            const { runAutomation } = await import('../../pages/api/external/funding-renewal-reminder');
            return runAutomation();
        });
        directHandlers.set('sync_myskillsfuture_listings', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-myskillsfuture-listings');
            return runAutomation();
        });
        directHandlers.set('sync_course_availability', async () => {
            const { runAutomation } = await import('../../pages/api/external/sync-course-availability');
            return runAutomation();
        });
    }
    return directHandlers.get(taskId);
}

// ── Execute a scheduled task ──────────────────────────────────────────────────

async function executeTask(task: SchedulerTask, trigger: 'schedule' | 'manual' = 'schedule') {
    // ── Layer 1: In-process lock (globalThis) ─────────────────────────────
    // Catches duplicate invocations within the same Node.js process (e.g.
    // two Turbopack module instances, admin Run Now while cron is mid-run).
    if (schedulerState.inFlight.has(task.id)) {
        console.log(`⏰ [Scheduler] "${task.name}" already running (in-process) — skipping [instance=${INSTANCE_ID}]`);
        return { success: false, error: 'already in-flight' };
    }
    schedulerState.inFlight.add(task.id);

    // ── Layer 2: Cross-process lock (PostgreSQL advisory lock) ────────────
    // This is the REAL guard.  In-memory flags are invisible to other
    // containers / processes (e.g. during rolling deployments or if the
    // hosting platform runs >1 replica).  Advisory locks are held in the
    // shared database so only ONE process globally can execute a given task.
    const lockKey = hashStringToInt(task.id);
    let dbLockAcquired = false;
    let lockClient: PoolClient | undefined;
    try {
        lockClient = await pool.connect();
        const lockResult = await lockClient.query(
            'SELECT pg_try_advisory_lock($1) AS acquired',
            [lockKey]
        );
        dbLockAcquired = lockResult.rows[0]?.acquired === true;
        if (!dbLockAcquired) {
            lockClient.release();
            schedulerState.inFlight.delete(task.id);
            console.log(`⏰ [Scheduler] "${task.name}" — DB advisory lock not acquired, another process is already running it — skipping`);
            return { success: false, error: 'another process holds the lock' };
        }
    } catch (lockErr) {
        lockClient?.release(true);
        lockClient = undefined;
        // If the advisory lock query itself fails (e.g. DB hiccup), fall
        // through and rely on the in-process lock alone rather than
        // blocking the task entirely.
        console.warn(`⏰ [Scheduler] "${task.name}" — advisory lock query failed, proceeding with in-process lock only:`, lockErr);
    }

    const startTime = new Date();
    console.log(`⏰ [Scheduler] Running "${task.name}" at ${startTime.toISOString()} [instance=${INSTANCE_ID}]`);
    await pool.query(
        `UPDATE scheduler_config SET last_started_at = NOW() WHERE id = $1`,
        [task.id]
    ).catch(() => {});
    // The run on the workflow's Execution tab (lib/sop/workflowExecutionLog.ts); never fails the job.
    const executionId = await startWorkflowExecution(task, trigger);
    let data: any;   // kept outside the try: a failed run's answer still names its failing items

    try {

        // Try direct handler first (no HTTP round-trip, no API key needed)
        const handler = getDirectHandler(task.id);
        // Staff can stop the run on the Execution tab: its loop asks runStopRequested() before each item.
        const directHandler = handler && (() => asStoppableRun(executionId && `run:${executionId}`, async () => handler()));
        if (directHandler) {
            console.log(`⏰ [Scheduler] "${task.name}" — calling directly (no HTTP)`);
            data = await directHandler();
            // A job that returns { success: false } failed too, not only one that throws (jobResultRule.ts).
            const failure = jobResultFailure(data);
            if (failure) throw new Error(failure);
        } else {
            // Fallback: call via HTTP for tasks that still need it
            const apiKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
            if (!apiKey) {
                throw new Error('EXTERNAL_API_KEY_FOR_CLAWDBOT not configured');
            }

            const baseUrl = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000';
            const url = `${baseUrl}${task.api_endpoint}`;

            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': apiKey,
                },
            });

            data = await response.json();

            if (!response.ok) {
                throw new Error(data?.error || `HTTP ${response.status}`);
            }
        }

        const elapsed = Date.now() - startTime.getTime();
        console.log(`⏰ [Scheduler] "${task.name}" completed in ${elapsed}ms — status: success`);

        await pool.query(
            `UPDATE scheduler_config
             SET last_run_at = NOW(), last_status = $1, updated_at = NOW()
             WHERE id = $2`,
            ['success', task.id]
        );
        await finishWorkflowExecution(executionId, task.name, data);

        return { success: true, data };
    } catch (err) {
        // The full error stays in the server log; the page and the status get no database text.
        const errorMsg = safeJobError(err);
        console.error(`⏰ [Scheduler] "${task.name}" failed:`, err instanceof Error ? err.message : err);

        await pool.query(
            `UPDATE scheduler_config
             SET last_run_at = NOW(), last_status = $1, updated_at = NOW()
             WHERE id = $2`,
            [`error: ${errorMsg.slice(0, 200)}`, task.id]
        ).catch(() => {});
        await finishWorkflowExecution(executionId, task.name, data, errorMsg);

        return { success: false, error: errorMsg };
    } finally {
        // Release the in-process lock
        schedulerState.inFlight.delete(task.id);

        // Release the DB advisory lock (if we acquired it)
        if (lockClient) {
            let destroy = false;
            try {
                if (dbLockAcquired) await lockClient.query('SELECT pg_advisory_unlock($1)', [lockKey]);
            } catch { destroy = true; }
            lockClient.release(destroy);
        }
    }
}

// ── Schedule a single task ────────────────────────────────────────────────────

function scheduleTask(task: SchedulerTask) {
    // Stop existing job if any (cross-instance via globalThis singleton)
    const existing = schedulerState.activeJobs.get(task.id);
    if (existing) {
        existing.stop();
        schedulerState.activeJobs.delete(task.id);
    }

    // Also clean up node-cron's own internal global.scheduledTasks registry.
    // node-cron stores every job created via cron.schedule() in a separate
    // global Map keyed by a UUID. Calling .stop() clears the timer but does
    // NOT remove the entry, so orphaned jobs accumulate. We purge stopped
    // tasks to prevent any edge-case reactivation.
    try {
        const internalTasks = cron.getTasks();
        if (internalTasks && typeof internalTasks.forEach === 'function') {
            internalTasks.forEach((cronTask: any, key: string) => {
                // A stopped task has timeout === null in its internal scheduler
                if (cronTask?._scheduler?.timeout === null) {
                    internalTasks.delete(key);
                }
            });
        }
    } catch { /* non-critical cleanup */ }

    if (!task.enabled) {
        console.log(`⏰ [Scheduler] "${task.name}" is disabled — skipping`);
        return;
    }

    if (!cron.validate(task.cron_expression)) {
        console.error(`⏰ [Scheduler] Invalid cron expression for "${task.name}": ${task.cron_expression}`);
        return;
    }

    const job = cron.schedule(task.cron_expression, () => {
        executeTask(task).catch(console.error);
    }, {
        timezone: 'Asia/Singapore',
    });

    schedulerState.activeJobs.set(task.id, job);
    console.log(`⏰ [Scheduler] Scheduled "${task.name}" — cron: ${task.cron_expression} (SGT) [instance=${INSTANCE_ID}]`);
}

// ── Missed-run catch-up (lib/scheduler/catchUp.ts) ────────────────────────────
// A daily/weekly job whose slot today passed while the app was being redeployed,
// or whose run was killed by the container swap, is run once the same day.

const CATCH_UP_FIRST_CHECK_MS = 3 * 60 * 1000;  // let the old container finish first
const CATCH_UP_INTERVAL_MS = 15 * 60 * 1000;

export async function runMissedTasks(now: Date = new Date()): Promise<string[]> {
    const { rows } = await pool.query<SchedulerTask>(
        `SELECT * FROM scheduler_config WHERE enabled = true ORDER BY name ASC`
    );
    const started: string[] = [];
    for (const task of rows) {
        const slot = missedSlot(task, now);
        if (!slot || schedulerState.inFlight.has(task.id)) continue;
        console.warn(`⏰ [Scheduler] "${task.name}" has no completed run since its ${slot.toISOString()} slot — running it now (catch-up) [instance=${INSTANCE_ID}]`);
        started.push(task.id);
        executeTask(task).catch(console.error);
    }
    return started;
}

function startCatchUpWatch() {
    if (schedulerState.catchUpTimer) return;
    const tick = () => {
        runMissedTasks().catch((err) => console.error('⏰ [Scheduler] catch-up check failed:', err));
    };
    setTimeout(tick, CATCH_UP_FIRST_CHECK_MS).unref?.();
    schedulerState.catchUpTimer = setInterval(tick, CATCH_UP_INTERVAL_MS);
    schedulerState.catchUpTimer.unref?.();
}

// ── Initialise all scheduled tasks ────────────────────────────────────────────

export async function initScheduler() {
    // Idempotency guard — safe to call from multiple module instances.
    // initialized is on the globalThis singleton so any instance can see it.
    if (schedulerState.initialized) {
        console.log(`⏰ [Scheduler] initScheduler called again — already initialised, skipping [instance=${INSTANCE_ID}]`);
        return;
    }

    // Set the flag EAGERLY — before any await — so that a concurrent call
    // from a sibling Turbopack module instance cannot slip through the
    // guard while we are awaiting DB queries.  If init fails we reset the
    // flag so a future call can retry.
    schedulerState.initialized = true;

    try {
        console.log(`⏰ [Scheduler] Initialising... [instance=${INSTANCE_ID}]`);
        await ensureSchedulerTable();
        await seedDefaults();

        const result = await pool.query<SchedulerTask>(
            `SELECT * FROM scheduler_config ORDER BY name ASC`
        );

        for (const task of result.rows) {
            scheduleTask(task);
        }

        startCatchUpWatch();

        console.log(`⏰ [Scheduler] Initialised ${result.rows.length} task(s) [instance=${INSTANCE_ID}]`);
    } catch (err) {
        // Reset flag so a subsequent call can retry initialisation.
        schedulerState.initialized = false;
        console.error('⏰ [Scheduler] Failed to initialise:', err);
    }
}

// ── Reload a single task (called after admin updates) ─────────────────────────

export async function reloadTask(taskId: string) {
    const result = await pool.query<SchedulerTask>(
        `SELECT * FROM scheduler_config WHERE id = $1`,
        [taskId]
    );

    if (result.rows.length === 0) {
        // Task was deleted — stop it (cross-instance via globalThis singleton)
        const existing = schedulerState.activeJobs.get(taskId);
        if (existing) {
            existing.stop();
            schedulerState.activeJobs.delete(taskId);
        }
        return;
    }

    scheduleTask(result.rows[0]);
}

// ── Get all task statuses ─────────────────────────────────────────────────────

export async function getSchedulerTasks(): Promise<SchedulerTask[]> {
    await ensureSchedulerTable();
    await seedDefaults();
    const result = await pool.query<SchedulerTask>(
        `SELECT * FROM scheduler_config ORDER BY name ASC`
    );
    return result.rows;
}

/** Disable the three legacy non-funded MMS jobs in one database operation. */
export async function disableLegacyMmsNonfundedTasks(): Promise<SchedulerTask[]> {
    const ids = ['mms_nonfunded_discovery', 'mms_nonfunded_reconcile', 'mms_nonfunded_worker'];
    await ensureSchedulerTable();
    await seedDefaults();
    const { rows } = await pool.query<SchedulerTask>(`
        UPDATE scheduler_config SET enabled = false, updated_at = NOW()
        WHERE id = ANY($1::text[]) AND
          (SELECT COUNT(*) FROM scheduler_config WHERE id = ANY($1::text[])) = $2
        RETURNING *
    `, [ids, ids.length]);
    if (rows.length !== ids.length) throw new Error('The three legacy MMS scheduler jobs could not be found together');
    rows.forEach(scheduleTask);
    return rows;
}

// ── Update a task's schedule ──────────────────────────────────────────────────

export async function updateTaskSchedule(
    taskId: string,
    updates: { cron_expression?: string; enabled?: boolean; email_template?: string | null; days_in_advance?: number | null; alert_recipients?: string | null }
): Promise<SchedulerTask | null> {
    const setClauses: string[] = ['updated_at = NOW()'];
    const values: any[] = [];
    let paramIdx = 1;

    if (updates.cron_expression !== undefined) {
        if (!cron.validate(updates.cron_expression)) {
            throw new Error(`Invalid cron expression: ${updates.cron_expression}`);
        }
        setClauses.push(`cron_expression = $${paramIdx++}`);
        values.push(updates.cron_expression);
    }

    if (updates.enabled !== undefined) {
        setClauses.push(`enabled = $${paramIdx++}`);
        values.push(updates.enabled);
    }

    if (updates.email_template !== undefined) {
        // It becomes a column name in SQL: only a known template may be saved.
        const template = updates.email_template === null ? null : requireSchedulerEmailTemplate(updates.email_template);
        setClauses.push(`email_template = $${paramIdx++}`);
        values.push(template);
    }

    if (updates.days_in_advance !== undefined) {
        setClauses.push(`days_in_advance = $${paramIdx++}`);
        values.push(updates.days_in_advance);
    }

    if (updates.alert_recipients !== undefined) {
        setClauses.push(`alert_recipients = $${paramIdx++}`);
        values.push(normalizeAlertRecipients(updates.alert_recipients));
    }

    values.push(taskId);

    const result = await pool.query<SchedulerTask>(
        `UPDATE scheduler_config SET ${setClauses.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
        values
    );

    if (result.rows.length === 0) return null;

    // Reload the cron job with the new config
    await reloadTask(taskId);

    return result.rows[0];
}

// ── Run a task immediately ────────────────────────────────────────────────────

export async function runTaskNow(taskId: string): Promise<{ success: boolean; data?: any; error?: string }> {
    const result = await pool.query<SchedulerTask>(
        `SELECT * FROM scheduler_config WHERE id = $1`,
        [taskId]
    );

    if (result.rows.length === 0) {
        return { success: false, error: 'Task not found' };
    }

    return executeTask(result.rows[0], 'manual');
}
