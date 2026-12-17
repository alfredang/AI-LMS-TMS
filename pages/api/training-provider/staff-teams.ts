import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { loadStaffTeams, saveStaffTeam } from '../../../lib/staffTeams/staffTeams';
import { EMAIL_TEAM_CC, EMAIL_TEAM_TO_FALLBACK, STAFF_TEAMS, isStaffTeamId, normaliseStaffTeamMembers } from '../../../lib/staffTeams/staffTeamRule';

/**
 * Company Setting → Teams: the Finance team and the Operations team (name and email of each member).
 * Emails that copy a team read its members from here (lib/staffTeams/staffTeamRule.ts).
 *
 * GET → { teams: { finance: [{ name, email }], operations: [...] }, definitions, emailCc, emailToFallback }
 * PUT { team: 'finance' | 'operations' | 'training', members: [{ name, email }] } → replaces that team's members
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      return res.status(200).json({
        success: true, teams: await loadStaffTeams(), definitions: STAFF_TEAMS, emailCc: EMAIL_TEAM_CC, emailToFallback: EMAIL_TEAM_TO_FALLBACK,
      });
    }
    if (req.method === 'PUT') {
      const { team, members } = (req.body || {}) as { team?: unknown; members?: unknown };
      if (!isStaffTeamId(team)) return res.status(400).json({ success: false, error: 'Unknown team' });
      if (!Array.isArray(members)) return res.status(400).json({ success: false, error: 'members must be a list' });
      const clean = normaliseStaffTeamMembers(members);
      if (clean.errors.length) return res.status(400).json({ success: false, error: clean.errors.join('; ') });
      const saved = await saveStaffTeam(team, clean.members);
      return res.status(200).json({ success: true, team, members: saved });
    }
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('❌ staff-teams error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
