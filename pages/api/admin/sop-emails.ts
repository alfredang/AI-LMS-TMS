import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@/lib/auth/withAuth';
import { daStaffEmailRecipients } from '@/lib/directApplicationEscalation';
import { loadOrderEmailTemplates } from '@/lib/orderIntake/orderIntakeSettings';
import { loadSopEmails } from '@/lib/sop/sopEmails';
import { loadSopFlowStatuses } from '@/lib/sop/sopFlowStatus';
import { loadStaffTeams } from '@/lib/staffTeams/staffTeams';
import { sopStoppedRecipients } from '@/lib/staffTeams/staffTeamRule';

/**
 * GET ?workflow=<sop id>: the emails a workflow sends with the live To and Cc lists, each workflow's status
 * (Active / Inactive / Stopped) and who the Stopped alert goes to (first To, others Cc). Read only, staff only.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const workflow = typeof req.query.workflow === 'string' ? req.query.workflow : undefined;
  try {
    const [emails, statuses, stoppedBase, teams] = await Promise.all([
      loadSopEmails(workflow),
      loadSopFlowStatuses(),
      loadOrderEmailTemplates().then((t) => daStaffEmailRecipients(t.workflow_stopped)).catch(() => [] as string[]),
      loadStaffTeams().catch(() => ({})),
    ]);
    // The Operations team is copied on a Stopped alert of the workflows in SOP_STOPPED_TEAM_CC.
    const stoppedAlertRecipients = sopStoppedRecipients(stoppedBase, workflow, teams);
    return res.status(200).json({ success: true, emails, statuses, stoppedAlertRecipients });
  } catch {
    return res.status(500).json({ success: false, error: 'Unable to read the email lists.' });
  }
}
export default withAuth(handler, { roles: ['admin', 'developer', 'trainingProvider', 'finance'] });
