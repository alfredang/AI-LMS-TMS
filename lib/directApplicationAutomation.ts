import { randomUUID } from 'crypto';
import pool from './db';
import { withDaLock } from './daAutomationLock';
import { ensureDaAutomationTable } from './directApplicationAutomationSchema';
import { applicationsToSync, directApplicationFingerprint, directApplicationSyncWindow, directApplicationRecoveryDue, type DirectApplicationSyncMode } from './directApplicationSync';
import { reconcileDirectApplicationCancellation } from './directApplicationCancellation';
import type { DaPipelineResult } from './autoEnrolDirectApplications';
import { enrollableDaStatusSql } from './da-status';
import { asStoppableRun, notStoppedSql, runStopRequested } from './sop/workflowStop';

export const DA_AUTOMATION_TASK = 'auto_retrieve_enrol_direct_applications';
export const DA_AUTOMATION_CRON = '0 9,12,15,18 * * *';
/** A note (`note: true`) is kept on the run for staff to check; it is not a failure and does not count as an issue. */
export interface DaAutomationIssue { applicationId?: string; step: string; message: string; note?: boolean }
export interface DaAutomationRun {
  id: string; started_at?: string; completed_at?: string; status: string;
  fetched: number; imported: number; attempted: number; enrolled: number;
  already_enrolled: number; deferred: number; error_count: number; errors: DaAutomationIssue[];
  unchanged: number; cancelled: number; recovery: boolean; last_update_date: string;
  /** Staff stopped this run on the Execution tab: the rest of it was left for the next run. */
  stopped?: boolean;
  /** The step it was on then; the steps after it did not run. */
  stopped_step?: string;
}
interface Dependencies {
  retrieve: (filters: { lastUpdateDate: string }) => Promise<{ rows: Record<string, unknown>[]; complete?: boolean; warnings?: string[] }>;
  importRows: (rows: Record<string, unknown>[]) => Promise<{
    inserted: number; updated: number; errors: { row: number; error: string; application_id?: string }[];
  }>;
  process: (ids: string[]) => Promise<DaPipelineResult[]>;
  cancel?: typeof reconcileDirectApplicationCancellation;
  calendar?: typeof syncDirectApplicationCalendars;
  now?: () => Date;
}

/** Await and report import, cancellation reconciliation and enrolment outcomes. */
export async function runDirectApplicationAutomation(
  overrides?: Dependencies, options: { mode?: DirectApplicationSyncMode; onStarted?: (report: DaAutomationRun) => void } = {},
): Promise<DaAutomationRun | null> {
  await ensureDaAutomationTable();
  const dependencies: Dependencies = overrides ?? {
    retrieve: async filters => (await import('../pages/api/admin/retrieve-da-applications'))
      .retrieveDirectApplications(filters, { syncExisting: true }),
    importRows: async rows => (await import('../pages/api/admin/upload-da-applications'))
      .importDirectApplications(rows, { enqueue: false, sourceSync: true }),
    process: async ids => (await import('./autoEnrolDirectApplications'))
      .bulkProcessDirectApplications(ids, { onlyUnenrolled: true }),
    calendar: syncDirectApplicationCalendars,
  };
  return withDaLock(pool, 'scheduled-fetch-enrol', async () => {
    await pool.query(`UPDATE da_automation_run SET status = 'interrupted', completed_at = NOW(),
      error_count = error_count + 1, errors = errors || $1::jsonb WHERE status = 'running'`,
    [JSON.stringify([{ step: 'interrupted', message: 'Previous process stopped before reporting completion; unfinished applications will be retried.' }])]);
    const fetchStarted = dependencies.now?.() ?? new Date();
    const state = await pool.query('SELECT * FROM da_application_sync_state WHERE task_id = $1', [DA_AUTOMATION_TASK]);
    const window = directApplicationSyncWindow(state.rows[0] || {}, fetchStarted, options.mode);
    const report: DaAutomationRun = { id: randomUUID(), status: 'running', fetched: 0, imported: 0,
      attempted: 0, enrolled: 0, already_enrolled: 0, deferred: 0, error_count: 0, errors: [],
      unchanged: 0, cancelled: 0, recovery: window.recovery, last_update_date: window.lastUpdateDate };
    await pool.query(`INSERT INTO da_automation_run (id, status, recovery, last_update_date)
      VALUES ($1, 'running', $2, $3)`, [report.id, report.recovery, report.last_update_date]);
    options.onStarted?.(report);
    let step = 'fetch';
    // Asked before each application; once stopped, the later steps of this run are left out too.
    const inRun = <T>(work: () => Promise<T>) => asStoppableRun(`run:da:${report.id}`, work);
    const stopped = async () => {
      if (!report.stopped && await inRun(runStopRequested)) { report.stopped = true; report.stopped_step = step; }
      return !!report.stopped;
    };
    try {
      // All statuses for classes starting today onward (user rule, 2026-12-21: never miss an application).
      // Until then the scope began tomorrow, so somebody who applied after the 6 PM pull for the next
      // day's class was never imported. Existing applications get their updates in the same scope.
      const { rows: fetchedRows, complete = true, warnings = [] } = await dependencies.retrieve({ lastUpdateDate: window.lastUpdateDate });
      for (const message of warnings) report.errors.push({ step: 'fetch', message });
      if (!complete && !warnings.length) report.errors.push({ step: 'fetch', message: 'Incomplete TPGateway retrieval; sync cursor retained for retry.' });
      const fetchedIds = [...new Set(fetchedRows.map(row => String(row['Application ID'] || '').trim()).filter(Boolean))];
      const previous = await pool.query(`SELECT da.id, da.application_id, s.source_fingerprint
        FROM da_application da LEFT JOIN da_application_source_sync s USING (application_id)
        WHERE da.application_id = ANY($1::text[])`, [fetchedIds]);
      const previousById = new Map(previous.rows.map(row => [row.application_id, row]));
      const rows = applicationsToSync(fetchedRows, new Set(previousById.keys()), window.today);
      report.fetched = fetchedIds.length;
      step = 'import';
      let importComplete = true;
      const failedImports = new Set<string>();
      for (const row of rows) {
        // The cursor stays where it was, so the next run reads the rest again.
        if (await stopped()) { importComplete = false; break; }
        const applicationId = String(row['Application ID']).trim();
        const fingerprint = directApplicationFingerprint(row);
        const old = previousById.get(applicationId);
        if (old?.source_fingerprint === fingerprint) {
          // Nothing changed, but keep "has the learner paid?" on the row (first pull after the column was added).
          await import('./directApplicationPayment')
            .then((m) => m.saveDaPaymentStatus(applicationId, row['TPG Payment Status'])).catch(() => undefined);
          report.unchanged++; continue;
        }
        // Coordinate source updates with manual/scheduled enrolment on that row.
        const imported = await withDaLock(pool, old ? `application:${old.id}` : `source:${applicationId}`, async () => {
          const result = await dependencies.importRows([row]);
          report.imported += result.inserted + result.updated;
          if (result.errors.length) {
            for (const error of result.errors) report.errors.push({ applicationId, step: 'import', message: error.error });
            return false;
          }
          const stored = await pool.query('SELECT id FROM da_application WHERE application_id = $1', [applicationId]);
          if (!stored.rows.length) {
            report.errors.push({ applicationId, step: 'import', message: 'Application was not imported; review possible duplicate learner/course run.' });
            return false;
          }
          // Queue cleanup durably before advancing the cursor. A crash after an
          // import is safe: the old cursor/version causes that source row to retry.
          const cancelled = String(row['Application Status'] || '').trim().toLowerCase() === 'cancelled';
          await pool.query(`INSERT INTO da_application_source_sync
            (application_id, source_fingerprint, source_modified_on, cancellation_pending)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (application_id) DO UPDATE SET
              source_fingerprint = EXCLUDED.source_fingerprint, source_modified_on = EXCLUDED.source_modified_on,
              cancellation_pending = EXCLUDED.cancellation_pending, cancellation_error = NULL, synced_at = NOW()`,
          [applicationId, fingerprint, row['TPG Modified On'] || null, cancelled]);
          return true;
        });
        if (imported !== true) {
          importComplete = false;
          failedImports.add(applicationId);
          if (imported === null) {
            report.deferred++;
            report.errors.push({ applicationId, step: 'import', message: 'Application is processing; source update deferred to the next pull.' });
          }
        }
      }
      if (importComplete && complete) {
        // Save FETCH START, not completion: changes published during paging must
        // still be included next time. Cleanup/enrolment retries live separately.
        await pool.query(`INSERT INTO da_application_sync_state (task_id, last_successful_fetch_at, last_recovery_at)
          VALUES ($1, CASE WHEN NOT $3 THEN $2::timestamptz ELSE NULL END, CASE WHEN $3 THEN $2::timestamptz ELSE NULL END)
          ON CONFLICT (task_id) DO UPDATE SET last_successful_fetch_at = COALESCE(EXCLUDED.last_successful_fetch_at, da_application_sync_state.last_successful_fetch_at),
            last_recovery_at = COALESCE(EXCLUDED.last_recovery_at, da_application_sync_state.last_recovery_at)`,
        [DA_AUTOMATION_TASK, fetchStarted.toISOString(), window.recovery]);
      }

      step = 'cancellation';
      // Every pending cancellation is listed (user rule: nobody is missed). One whose class has already started
      // is not retried by the job (its invoices and event are a staff decision), but it is reported every run.
      const pending = await pool.query(`SELECT da.id, da.application_id, (da.course_start_date < $1::date) AS started
        FROM da_application da JOIN da_application_source_sync s USING (application_id)
        WHERE s.cancellation_pending`, [window.today]);
      for (const row of pending.rows) {
        if (await stopped()) break;
        if (row.started) {
          // A staff note, not a failure (2026-12-22): the job does not retry it, and it must not fail every run.
          report.errors.push({ applicationId: row.application_id, step, note: true, message: 'Cancelled after the class started: the job does not retry it. Check the learner, the class event and the invoices by hand.' });
          continue;
        }
        try {
          const result = await (dependencies.cancel ?? reconcileDirectApplicationCancellation)(row.id);
          await pool.query(`UPDATE da_application_source_sync SET cancellation_pending = $2, cancellation_error = $3
            WHERE application_id = $1`, [row.application_id, !result.cancelled, result.warnings.join('; ') || null]);
          if (result.cancelled) report.cancelled++;
          else for (const message of result.warnings) report.errors.push({ applicationId: row.application_id, step, message });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await pool.query('UPDATE da_application_source_sync SET cancellation_error = $2 WHERE application_id = $1', [row.application_id, message]);
          report.errors.push({ applicationId: row.application_id, step, message });
        }
      }

      step = 'enrol';
      // Only source-synced applications are retried. Unchanged rows can still
      // need enrolling after a previous failure, even outside today's API window.
      const existing = await pool.query(`SELECT da.id, da.application_id, da.enrolment_id FROM da_application da
        JOIN da_application_source_sync s USING (application_id)
        WHERE LOWER(TRIM(da.application_status)) LIKE 'confirmed%'
          AND da.course_start_date >= $1::date AND NOT s.cancellation_pending
          AND (NULLIF(TRIM(da.enrolment_id), '') IS NULL OR da.application_id = ANY($2::text[]))`,
      [window.today, rows.map(row => String(row['Application ID']).trim())]);
      // A partial fetch cannot prove an unseen application is still confirmed.
      const eligible = existing.rows.filter(row => !failedImports.has(row.application_id)
        && (complete || fetchedIds.includes(row.application_id)));
      const candidates = eligible.filter(row => !String(row.enrolment_id || '').trim());
      report.already_enrolled = eligible.length - candidates.length;
      report.attempted = candidates.length;
      const results = candidates.length && !(await stopped()) ? await inRun(() => dependencies.process(candidates.map(row => row.id))) : [];
      await stopped();
      const resultsById = new Map(results.map(result => [result.id, result]));
      for (const row of candidates) {
        const result = resultsById.get(row.id);
        if (!result && report.stopped) { report.deferred++; continue; }
        if (result?.skipped) {
          if (result.failedStep === 'already_enrolled') report.already_enrolled++;
          else report.deferred++;
          continue;
        }
        if (result?.enrolmentId) report.enrolled++;
        if (!result?.success) report.errors.push({ applicationId: row.application_id, step: result?.failedStep || step, message: result?.error || 'Pipeline returned no outcome' });
      }

      // After the enrol step: every confirmed application of an upcoming class is checked against the
      // live guest list of its class's Google event, and a missing learner is added.
      step = 'calendar';
      const { calendar } = dependencies;
      if (calendar && !report.stopped) await inRun(() => calendar(window.today, complete ? null : fetchedIds, report, [...failedImports]));
      report.status = report.errors.some((e) => !e.note) ? 'completed_with_errors' : 'completed';
    } catch (error) {
      report.status = 'failed';
      report.errors.push({ step, message: error instanceof Error ? error.message : 'Unexpected automation failure' });
    }
    report.error_count = report.errors.filter((e) => !e.note).length;
    await pool.query(`UPDATE da_automation_run SET completed_at = NOW(), status = $2,
      fetched = $3, imported = $4, attempted = $5, enrolled = $6, already_enrolled = $7,
      deferred = $8, error_count = $9, errors = $10::jsonb, unchanged = $11, cancelled = $12, stopped_step = $13 WHERE id = $1`,
    [report.id, report.status, report.fetched, report.imported, report.attempted, report.enrolled,
      report.already_enrolled, report.deferred, report.error_count, JSON.stringify(report.errors), report.unchanged, report.cancelled, report.stopped_step ?? null]);
    return report;
  });
}

/**
 * A Direct Application learner still on the Google event of a class cancelled or deleted in the TMS is taken off
 * it (user rule, 2026-12-22), and the stored flag is cleared only once Google confirms the removal. A failed
 * removal is reported and tried again on the next run. Only the class's own event is touched (applicationCalendar).
 */
async function clearCancelledClassCalendars(report: DaAutomationRun) {
  const { rows } = await pool.query(`
    SELECT da.id, da.application_id, da.trainee_email, da.course_run_id
      FROM da_application da
      JOIN course_run cr ON (cr.course_run_id = da.course_run_id OR cr.id::text = da.course_run_id)
     WHERE da.calendar_added IS TRUE AND TRIM(COALESCE(da.trainee_email, '')) <> ''
       AND (cr.is_deleted IS TRUE OR COALESCE(cr.class_status::text, '') = 'Cancelled')
       AND NOT EXISTS (SELECT 1 FROM course_run l WHERE (l.course_run_id = da.course_run_id OR l.id::text = da.course_run_id)
         AND l.is_deleted IS NOT TRUE AND COALESCE(l.class_status::text, '') <> 'Cancelled')
     LIMIT 200`);
  if (!rows.length) return;
  const { applicationCalendar } = await import('./calendar/applicationCalendar');
  for (const row of rows) {
    if (await runStopRequested()) { report.stopped = true; report.stopped_step = 'calendar'; return; }
    try {
      await applicationCalendar('da', String(row.trainee_email), String(row.course_run_id), 'remove', { throwOnError: true });
      await pool.query('UPDATE da_application SET calendar_added = false WHERE id = $1', [row.id]);
    } catch (error) {
      report.errors.push({ applicationId: row.application_id, step: 'calendar',
        message: `Taking the learner off the cancelled class's Google event: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
}

/**
 * Nobody is missed (user rule, 2026-12-21): every confirmed application of a class from `from` on,
 * enrolled or not, is compared with the LIVE guest list of the class's Google event, once per class.
 * `calendar_added` is only a record of the answer, never trusted: until 2026-12-21 it said true for
 * learners no longer on the event and false for ones who were. A missing learner is added to the
 * class's own event (applicationCalendar, sendUpdates 'none'); a class the TMS has never had is
 * imported first. What cannot be done is reported with its reason and escalated. Nobody is removed here.
 */
async function syncDirectApplicationCalendars(from: string, fetchedIds: string[] | null, report: DaAutomationRun, failedImports: string[]) {
  await clearCancelledClassCalendars(report);
  // No Google Calendar sync switch any more (user rule, 2026-12-21): a switch that is off must not make this step
  // skip silently. Writes are still guarded by calendarWritesAllowed(); a blocked write is reported per learner.
  const { rows: [settings] } = await pool.query('SELECT auto_add_learner_to_calendar FROM training_provider LIMIT 1');
  if (!settings?.auto_add_learner_to_calendar) return;
  const { applicationCalendar, daCalendarReadiness } = await import('./calendar/applicationCalendar');
  const { readRunGuests } = await import('./calendar/runAttendees');
  const { missingGuestDays } = await import('./calendar/applicantGuestRule');
  const { ensureDaClassInTms } = await import('./directApplicationClass');
  const { rows } = await pool.query(`
    SELECT da.id, da.application_id, da.course_run_id, da.calendar_added,
           EXISTS (SELECT 1 FROM course_run cr WHERE cr.course_run_id = da.course_run_id OR cr.id::text = da.course_run_id) AS class_known
    FROM da_application da LEFT JOIN da_application_source_sync s USING (application_id)
    WHERE s.cancellation_pending IS NOT TRUE AND ${enrollableDaStatusSql('LOWER(TRIM(da.application_status))')}
      AND da.course_start_date >= $1::date
      AND da.course_reference_number LIKE 'TGS-%' AND NULLIF(TRIM(da.trainee_email),'') IS NOT NULL
      AND ($2::text[] IS NULL OR da.application_id = ANY($2::text[]))
      AND da.application_id <> ALL($3::text[])
      AND ${await notStoppedSql(`'da:' || da.id::text`)}
    ORDER BY da.course_start_date, da.course_run_id`, [from, fetchedIds, failedImports]);
  // One read of Google per class, however many applicants it has.
  const guests = new Map<string, Awaited<ReturnType<typeof readRunGuests>>>();
  for (const row of rows) {
    if (await runStopRequested()) { report.stopped = true; report.stopped_step = 'calendar'; return; }
    try {
      // A class the TMS has never had is imported; a deleted or cancelled one was staff's decision.
      if (!row.class_known) await ensureDaClassInTms(String(row.course_run_id || ''));
      const ready = await daCalendarReadiness(row.id);
      if (ready.wait || !ready.classUuid || !ready.email) continue;
      const classId = ready.classUuid;
      if (!guests.has(classId)) guests.set(classId, await readRunGuests(classId));
      const live = guests.get(classId);
      if (!live) return;   // no calendar on this server
      let onEvent = !missingGuestDays(live.days, live.events, ready.emails, from).length;
      if (!onEvent) {
        const done = await withDaLock(pool, `application:${row.id}`, async () => {
          const { rows: [current] } = await pool.query(`SELECT 1 FROM da_application da LEFT JOIN da_application_source_sync s USING (application_id)
            WHERE da.id = $1 AND s.cancellation_pending IS NOT TRUE AND ${enrollableDaStatusSql('LOWER(TRIM(da.application_status))')}`, [row.id]);
          if (!current) return 'gone' as const;
          const result = await applicationCalendar('da', ready.email, classId, 'add', { throwOnError: true });
          if (!result.changed) throw new Error('The learner is not on the class\'s Google Calendar event yet.');
          return 'added' as const;
        });
        if (done !== 'added') continue;   // being processed now, or no longer confirmed
        onEvent = true;
        console.log(`📅 [da-calendar-check] ${row.application_id} added to class ${row.course_run_id}`);
      }
      if (row.calendar_added !== true) {
        // An older provisional event id is dropped, so a cancellation removes the learner from the class's event.
        await pool.query('UPDATE da_application SET calendar_added = true, calendar_pending_event_id = NULL WHERE id = $1', [row.id]);
      }
    } catch (error) {
      // Recorded as not on the event, so the alert names the learner until it is done.
      await pool.query('UPDATE da_application SET calendar_added = false WHERE id = $1', [row.id]).catch(() => undefined);
      report.errors.push({ applicationId: row.application_id, step: 'calendar', message: error instanceof Error ? error.message : 'Calendar verification pending' });
    }
  }
}

/** Recovery never changes the recent-update cursor; failure remains due next evening. */
export async function runScheduledDirectApplicationAutomation() {
  const recent = await runDirectApplicationAutomation();
  if (!recent) return null;
  // Stopped on the Execution tab: the follow-up steps wait for the next run; the admin alerts are always sent.
  if (recent.stopped) {
    await escalate([recent]);
    return recent;
  }
  const now = new Date();
  const hour = Number(now.toLocaleString('en-GB', { timeZone: 'Asia/Singapore', hour: '2-digit', hourCycle: 'h23' }));
  const state = await pool.query('SELECT last_recovery_at FROM da_application_sync_state WHERE task_id = $1', [DA_AUTOMATION_TASK]);
  const recovery = hour >= 18 && directApplicationRecoveryDue(state.rows[0] || {}, now)
    ? await runDirectApplicationAutomation(undefined, { mode: 'recovery' }) : null;
  // A confirmed application with no NRIC / ID: email the learner the SWDA form (link + QR), before
  // the admin is told, so the alert can say the learner was asked (lib/directApplicationIdentityRule.ts).
  try {
    const { sendDaIdentityForms } = await import('./directApplicationIdentityRequest');
    const forms = await sendDaIdentityForms({ dryRun: false });
    if (forms.sent || forms.failed) console.log(`[da-id-form] sent ${forms.sent}, failed ${forms.failed}, waiting ${forms.waiting}`);
  } catch (error) {
    console.error('[da-id-form] failed:', error instanceof Error ? error.message : error);
  }
  // A claim ID that arrived after the invoice was issued goes onto the QuickBooks invoice
  // (lib/directApplicationInvoiceIdsRule.ts; does nothing while its switch is off).
  try {
    const { syncDaInvoiceClaimIds } = await import('./directApplicationInvoiceIds');
    const ids = await syncDaInvoiceClaimIds({ dryRun: false });
    if (ids.updated || ids.failed) console.log(`[da-invoice-ids] updated ${ids.updated}, failed ${ids.failed}, unchanged ${ids.unchanged}`);
  } catch (error) {
    console.error('[da-invoice-ids] failed:', error instanceof Error ? error.message : error);
  }
  // The learner gets their invoice and Finance the grant and SkillsFuture Credit invoices, once the
  // enrolment ID, grant ID and claim ID are checked (lib/directApplicationInvoiceEmailRule.ts; off = nothing).
  try {
    const { sendDaInvoiceEmails } = await import('./directApplicationInvoiceEmail');
    const mails = await sendDaInvoiceEmails({ dryRun: false });
    if (mails.sent || mails.failed) console.log(`[da-invoice-email] sent ${mails.sent}, failed ${mails.failed}, waiting ${mails.waiting}`);
  } catch (error) {
    console.error('[da-invoice-email] failed:', error instanceof Error ? error.message : error);
  }
  // Website orders whose invoice still waits for SSG's grant or a claim ID: billed with the same invoice
  // code, so the learner gets the net-fee invoice without a second order (user rule, 2026-12-20;
  // billing only, the order flow itself is never scheduled; off = nothing).
  try {
    const { billWaitingOrders } = await import('./orderIntake/orderInvoice');
    await billWaitingOrders();
  } catch (error) {
    console.error('[order-invoice] failed:', error instanceof Error ? error.message : error);
  }
  // The numbers of grant and SkillsFuture Credit invoices the TMS holds only by id (made by Finance's
  // SkillsFuture claim import, or before 2026-12-21) are read from QuickBooks and saved (user rule, 2026-12-21).
  try {
    const { syncDaInvoiceNumbers } = await import('./directApplicationInvoiceNumbers');
    await syncDaInvoiceNumbers({ dryRun: false });
  } catch (error) {
    console.error('[da-invoice-numbers] failed:', error instanceof Error ? error.message : error);
  }
  // Escalate what the run could not finish by itself (lib/directApplicationEscalationRule.ts).
  await escalate([recent, recovery]);
  return recovery?.error_count ? recovery : recent;
}

async function escalate(reports: Array<DaAutomationRun | null>) {
  try {
    const { escalateDirectApplications } = await import('./directApplicationEscalation');
    await escalateDirectApplications({ reports });
  } catch (error) {
    console.error('[da-escalation] failed:', error instanceof Error ? error.message : error);
  }
}

/** Return only after the job owns its lock and has a durable running report. */
export function requestDirectApplicationAutomation(mode: DirectApplicationSyncMode): Promise<DaAutomationRun | null> {
  return new Promise((resolve, reject) => {
    let started = false;
    void (async () => {
      const recent = await runDirectApplicationAutomation(undefined, { onStarted: report => {
        started = true; resolve(report);
      } });
      if (!recent) resolve(null);
      if (recent && !recent.stopped && mode === 'recovery') await runDirectApplicationAutomation(undefined, { mode: 'recovery' });
    })().catch(error => {
      if (!started) reject(error);
      else console.error('Manual Direct Application sync failed:', error);
    });
  });
}
