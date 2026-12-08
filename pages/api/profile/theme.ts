import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth, AuthedApiRequest } from '../../../lib/auth/withAuth';
import { isAccountThemePreference, saveAccountThemePreference } from '../../../lib/auth/accountThemePreference';

/**
 * PUT { theme: 'light' | 'dark' | 'system' } saves the signed-in user's theme
 * choice on their account, so it follows them to other browsers and the mobile app.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'PUT') {
        res.setHeader('Allow', 'PUT');
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }
    const user = (req as AuthedApiRequest).authUser;
    if (!user || user.isService) {
        return res.status(403).json({ success: false, error: 'A signed-in user is required' });
    }
    const theme = req.body?.theme;
    if (!isAccountThemePreference(theme)) {
        return res.status(400).json({ success: false, error: 'theme must be light, dark or system' });
    }
    try {
        await saveAccountThemePreference(user.id, theme);
        return res.status(200).json({ success: true, theme });
    } catch (e) {
        console.error('Saving theme preference failed:', e instanceof Error ? e.message : e);
        return res.status(500).json({ success: false, error: 'Could not save the theme' });
    }
}

export default withAuth(handler);
