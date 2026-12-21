import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@/lib/auth/withAuth';
import { NO_EXECUTION_RECORD } from '@/lib/sop/workflowExecutionRule';
import { loadWorkflowExecutions } from '@/lib/sop/workflowExecutions';
import { SOP_SIDEBAR_ITEMS } from '@/lib/sop/sopSidebarItems';

const WORKFLOWS = new Set(Object.values(SOP_SIDEBAR_ITEMS).flat().map((i) => i.id));

/** GET ?workflow=<id>: the workflow's executions, newest first (Execution tab). Read only, staff only. */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const workflow = String(req.query.workflow ?? '');
  if (!WORKFLOWS.has(workflow)) return res.status(400).json({ success: false, error: 'Unknown workflow' });
  try {
    const { executions, unread } = await loadWorkflowExecutions(workflow);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, executions, unread, note: NO_EXECUTION_RECORD[workflow] ?? null });
  } catch {
    return res.status(500).json({ success: false, error: 'Unable to read the executions.' });
  }
}
export default withAuth(handler, { roles: ['admin', 'developer', 'trainingProvider', 'finance'] });
