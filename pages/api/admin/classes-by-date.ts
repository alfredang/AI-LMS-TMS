import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import { loadAdminClassDays, loadClassSchedule } from '@lib/class/adminClassDays';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const { monthStart, monthEnd } = req.query;

    if (typeof monthStart !== 'string' || !isoDateRegex.test(monthStart)) {
      return res.status(400).json({ success: false, error: 'monthStart must be YYYY-MM-DD' });
    }
    if (typeof monthEnd !== 'string' || !isoDateRegex.test(monthEnd)) {
      return res.status(400).json({ success: false, error: 'monthEnd must be YYYY-MM-DD' });
    }

    const data = req.query.includeProvisional === '1'
      ? await loadAdminClassDays(monthStart, monthEnd, 'calendar')
      : await loadClassSchedule(monthStart, monthEnd, 'dates');
    return res.status(200).json({ success: true, data: { ...data, totalCount: data.events.length } });
  } catch (error) {
    console.error('Error fetching classes by date:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
