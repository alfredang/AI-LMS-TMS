/**
 * Next.js Instrumentation — runs once when the server starts.
 * Used to initialise the in-app task scheduler (cron jobs).
 *
 * @see https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 */

export async function register() {
    // Only run on the server side, not during build
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { installSafeErrorLog } = await import('./lib/security/safeErrorLog');
        installSafeErrorLog();

        const schedulerEnabled = process.env.ENABLE_APP_SCHEDULER === 'true'
            || (process.env.NODE_ENV === 'production' && process.env.ENABLE_APP_SCHEDULER !== 'false');

        const writer = await import('./lib/calendar/googleCalendarWriter');
        try {
            await writer.ensureCalendarStatusQueue();
        } catch (error) {
            console.error('[calendar-status] Failed to install status triggers', error);
        }
        if (schedulerEnabled) {
            writer.startCalendarStatusWorker();
            const { startAndroidReminderScheduler } = await import("./lib/android/reminders");
            startAndroidReminderScheduler();
            try {
                const { initScheduler } = await import('./lib/scheduler/scheduler');
                await initScheduler();
            } catch (err) {
                console.error('[Scheduler] Failed to initialize:', err);
            }
            // Trainer payroll is triggered by the class, not by a Scheduler job: a timer set for
            // each class's own end makes its payroll record (user rule, 2026-12-21).
            try {
                const { startWsqClassCompletedTrigger } = await import('./lib/payroll/wsqClassCompletedTrigger');
                startWsqClassCompletedTrigger();
            } catch (err) {
                console.error('[payroll] Failed to start the class-completed trigger:', err);
            }
            // A class with a new confirmed learner always gets its trainer invitation, whatever path
            // made the class or added the learner (user rule, 2026-12-30).
            try {
                const { startNewClassInviteWatcher } = await import('./lib/trainers/newClassInviteWatcher');
                startNewClassInviteWatcher();
            } catch (err) {
                console.error('[trainers] Failed to start the new-class invitation watcher:', err);
            }
            // A withdrawal from the website's form is always finished, also after a restart: invoices and
            // the learner's one email (user request, 2027-01-02).
            try {
                const { startWithdrawalFollowUps } = await import('./lib/reschedule/withdrawalFollowUp');
                startWithdrawalFollowUps();
            } catch (err) {
                console.error('[withdrawal] Failed to start the follow-up watcher:', err);
            }
        } else {
            console.log('[Scheduler] Startup scheduler disabled for this process');
        }

        // Ensure the CP Generator prompt-template table exists. Idempotent —
        // safe to run every boot; first-time deploys get the table without
        // requiring a manual `npm run db:migrate` step.
        try {
            const { ensureCpPromptTemplateTable } = await import('./lib/cp-prompts-ensure-table');
            await ensureCpPromptTemplateTable();
        } catch (err) {
            console.error('[CP] Failed to ensure cp_prompt_template table:', err);
        }

        try {
            const { ensureCourseAnnouncementTable } = await import('./lib/course-announcement-ensure-table');
            await ensureCourseAnnouncementTable();
        } catch (err) {
            console.error('[Announcements] Failed to ensure course_announcement table:', err);
        }

        try {
            const { ensureCaslSkillsColumn } = await import('./lib/course-casl-skills-ensure-column');
            await ensureCaslSkillsColumn();
        } catch (err) {
            console.error('[CASL] Failed to ensure course.casl_skills column:', err);
        }

        // Warm up Gmail OAuth so the first user OTP request after a deploy hits
        // an already-refreshed access token. Without this, the cold OAuth
        // refresh adds 1–3s to the first send and occasionally fails outright,
        // forcing the user to click "Resend" to get a working OTP.
        (async () => {
            try {
                const pool = (await import('./lib/db')).default;
                const { google } = await import('googleapis');
                const r = await pool.query(
                    `SELECT email_user, google_client_id, google_client_secret, google_refresh_token
                       FROM training_provider
                   ORDER BY id LIMIT 1`
                );
                if (r.rows.length === 0) {
                    console.warn('[Gmail] Warm-up skipped: no training_provider row');
                    return;
                }
                const { email_user, google_client_id, google_client_secret, google_refresh_token } = r.rows[0];
                if (!email_user || !google_client_id || !google_client_secret || !google_refresh_token) {
                    console.warn('[Gmail] Warm-up skipped: OAuth credentials not fully configured');
                    return;
                }
                const oauth2 = new google.auth.OAuth2(
                    google_client_id,
                    google_client_secret,
                    'https://developers.google.com/oauthplayground'
                );
                oauth2.setCredentials({ refresh_token: google_refresh_token });
                await oauth2.getAccessToken();
                console.log('[Gmail] OAuth warm-up complete — access token cached');
            } catch (err: any) {
                console.error('[Gmail] OAuth warm-up failed:', err?.message || err);
            }
        })();
    }
}
