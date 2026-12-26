import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import {
    getSchedulerTasks,
    updateTaskSchedule,
    runTaskNow,
    disableLegacyMmsNonfundedTasks,
} from '../../../lib/scheduler/scheduler';
import { mayControlScheduler, recordSchedulerAudit, safeJobError, type SchedulerAuditEntry } from '../../../lib/scheduler/schedulerGuard';

/**
 * Admin API — Scheduler Management
 *
 * GET  /api/admin/scheduler          — List all scheduled tasks
 * PUT  /api/admin/scheduler          — Update a task's schedule
 * POST /api/admin/scheduler          — Run a task immediately
 *
 * PUT body:   { taskId, cron_expression?, enabled?, email_template?, days_in_advance?, alert_recipients? }
 * POST body:  { taskId }
 *
 * PUT and POST need a signed-in staff member: a machine key is refused. Each one is kept in
 * scheduler_audit (lib/scheduler/schedulerGuard.ts).
 */

async function handler(req: NextApiRequest, res: NextApiResponse) {
    // GET — List all tasks
    if (req.method === 'GET') {
        try {
            const tasks = await getSchedulerTasks();
            return res.status(200).json({ success: true, tasks });
        } catch (err) {
            console.error('❌ Scheduler GET error:', err);
            return res.status(500).json({ success: false, error: safeJobError(err) || 'Failed to fetch scheduler tasks' });
        }
    }

    if (req.method !== 'PUT' && req.method !== 'POST') {
        res.setHeader('Allow', ['GET', 'PUT', 'POST']);
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const user = (req as AuthedApiRequest).authUser;
    const { action: bodyAction, taskId, cron_expression, enabled, email_template, days_in_advance, alert_recipients } = req.body ?? {};
    const action: SchedulerAuditEntry['action'] =
        req.method === 'POST' ? 'run' : bodyAction === 'disableLegacyMmsNonfundedTasks' ? 'disable_legacy' : 'update';
    const updates = { cron_expression, enabled, email_template, days_in_advance, alert_recipients };
    const forwarded = req.headers['x-forwarded-for'];
    const audit = (outcome: SchedulerAuditEntry['outcome'], detail?: unknown) => recordSchedulerAudit(pool, {
        userId: user?.id,
        ip: (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.socket?.remoteAddress,
        action, taskId, outcome, detail,
    });

    if (!mayControlScheduler(user)) {
        await audit('refused', { reason: 'machine key' });
        return res.status(403).json({ success: false, error: 'Sign in as staff to change or run a Scheduler job' });
    }

    if (action === 'disable_legacy') {
        try {
            const tasks = await disableLegacyMmsNonfundedTasks();
            await audit('ok');
            return res.status(200).json({ success: true, tasks });
        } catch {
            await audit('failed');
            return res.status(500).json({ success: false, error: 'Could not disable the legacy MMS jobs together' });
        }
    }

    if (typeof taskId !== 'string' || !taskId) {
        return res.status(400).json({ success: false, error: 'taskId is required' });
    }

    // PUT — Update schedule
    if (action === 'update') {
        try {
            const updated = await updateTaskSchedule(taskId, updates);
            if (!updated) {
                return res.status(404).json({ success: false, error: 'Task not found' });
            }
            await audit('ok', updates);
            return res.status(200).json({ success: true, task: updated });
        } catch (err) {
            console.error('❌ Scheduler PUT error:', err);
            await audit('refused', { ...updates, reason: safeJobError(err) });
            return res.status(400).json({ success: false, error: safeJobError(err) || 'Failed to update task' });
        }
    }

    // POST — Run now
    try {
        await audit('ok');
        const result = await runTaskNow(taskId);
        return res.status(200).json(result);
    } catch (err) {
        console.error('❌ Scheduler POST error:', err);
        return res.status(500).json({ success: false, error: safeJobError(err) || 'Failed to run task' });
    }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
