import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '@/lib/auth/withAuth';
import { NO_EXECUTION_RECORD } from '@/lib/sop/workflowExecutionRule';
import { loadWorkflowExecutions } from '@/lib/sop/workflowExecutions';
import { changeExecution } from '@/lib/sop/workflowStopActions';
import { SOP_SIDEBAR_ITEMS } from '@/lib/sop/sopSidebarItems';

const WORKFLOWS = new Set(Object.values(SOP_SIDEBAR_ITEMS).flat().map((i) => i.id));

/**
 * GET  ?workflow=<id>                                  the workflow's executions, newest first (Execution tab)
 * POST { workflow, id, action: 'stop' | 'resume' }     stop a Processing execution, or let a stopped one carry on
 * Staff only.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const workflow = String((req.method === 'GET' ? req.query.workflow : req.body?.workflow) ?? '');
  if (!WORKFLOWS.has(workflow)) return res.status(400).json({ success: false, error: 'Unknown workflow' });
  try {
    if (req.method === 'POST') {
      const { id, action } = req.body;
      if (typeof id !== 'string' || !id || (action !== 'stop' && action !== 'resume')) return res.status(400).json({ success: false, error: 'id and action (stop or resume) are required' });
      const user = (req as AuthedApiRequest).authUser;
      const result = await changeExecution(workflow, id, action, user?.isService ? null : user?.id ?? null);
      if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    }
    const { executions, unread } = await loadWorkflowExecutions(workflow);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, executions, unread, note: NO_EXECUTION_RECORD[workflow] ?? null });
  } catch (e) {
    console.error('[workflow-executions]', e instanceof Error ? e.message : e);
    return res.status(500).json({ success: false, error: req.method === 'POST' ? 'Unable to change the execution. Try again.' : 'Unable to read the executions.' });
  }
}
export default withAuth(handler, { roles: ['admin', 'developer', 'trainingProvider', 'finance'] });
