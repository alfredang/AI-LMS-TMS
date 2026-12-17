import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';

/** Roles that see every ticket (the Admin Support Tickets page). */
const SUPPORT_STAFF_ROLES = ['admin', 'trainingProvider', 'developer'];
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  try {
    const { userId: queryUserId, role } = req.query;
    const authUser = (req as AuthedApiRequest).authUser;
    if (!authUser) {
      return res.status(401).json({ success: false, message: 'Not authenticated' });
    }
    const isStaff = authUser.isService || SUPPORT_STAFF_ROLES.some((r) => authUser.roles.has(r));
    const requestedUserId = typeof queryUserId === 'string' && queryUserId ? queryUserId : undefined;

    // Whose tickets: the signed-in user's own. Staff (and machine callers) may
    // name another user; anyone else naming someone else is refused.
    if (requestedUserId && !isStaff && requestedUserId !== authUser.id) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const userId = requestedUserId || (authUser.isService ? undefined : authUser.id);

    let query: string;
    let params: any[];

    if (role === 'admin') {
      if (!isStaff) {
        return res.status(403).json({ success: false, message: 'Forbidden' });
      }
      // Admin sees all tickets
      query = `
        SELECT st.*, au.full_name AS learner_name, au.email AS learner_email,
               (SELECT COUNT(*) FROM support_ticket_reply WHERE ticket_id = st.id) AS reply_count
        FROM support_ticket st
        JOIN app_user au ON st.user_id = au.id
        ORDER BY st.created_at DESC
      `;
      params = [];
    } else if (userId) {
      // Learner sees only their tickets
      query = `
        SELECT st.*,
               (SELECT COUNT(*) FROM support_ticket_reply WHERE ticket_id = st.id) AS reply_count
        FROM support_ticket st
        WHERE st.user_id = $1
        ORDER BY st.created_at DESC
      `;
      params = [userId];
    } else {
      return res.status(400).json({ success: false, message: 'userId or role=admin is required' });
    }

    const result = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: result.rows,
    });
  } catch (error) {
    console.error('Error fetching support tickets:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

export default withAuth(handler);
