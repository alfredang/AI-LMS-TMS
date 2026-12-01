import type { NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '../../../lib/auth/withAuth';
import { mmsCoursewareSettings, previewMmsCourseware, resendMmsCourseware, runMmsCourseware, updateMmsCoursewareSettings } from '../../../lib/mmsSync/coursewareService';

async function handler(req: AuthedApiRequest, res: NextApiResponse) {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
        if (req.method === 'GET') {
            if (req.query.date !== undefined) {
                if (typeof req.query.date !== 'string') return res.status(400).json({ success: false, error: 'Select one preview date.' });
                return res.json({ success: true, ...await previewMmsCourseware(req.query.date) });
            }
            return res.json({ success: true, ...await mmsCoursewareSettings() });
        }
        if (req.method === 'POST') {
            if (req.body?.action === 'settings' && typeof req.body.enabled === 'boolean')
                return res.json({ success: true, ...await updateMmsCoursewareSettings(req.body.enabled) });
            if (req.body?.action === 'send_unsent')
                return res.json({ success: true, stats: await runMmsCourseware({ actor: req.authUser!.id }) });
            if (req.body?.action === 'resend' && Number.isSafeInteger(req.body.runId) && typeof req.body.email === 'string')
                return res.json({ success: true, stats: await resendMmsCourseware(req.body.runId, req.body.email, req.authUser!.id) });
            return res.status(400).json({ success: false, error: 'Select settings, send_unsent or a specific resend.' });
        }
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ success: false, error: 'GET or POST required.' });
    } catch (error) {
        return res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'MMS courseware request failed.' });
    }
}
export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
