import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import { cors } from '../../../lib/cors';
import { parseDriveUploadUrl } from '../../../lib/uploads/documentStorageRule';
import { removeUpload, uploadUsedByOthers } from '../../../lib/uploads/removeUpload';
import { PROFILE_UPLOAD_FOLDERS, removableUploadPath } from '../../../lib/uploads/uploadPathRule';
import { managesAccounts } from '../../../lib/auth/accountAccess';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Handle CORS
  if (cors(req, res)) {
    return;
  }

  if (req.method !== 'DELETE') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const { fileUrl } = req.query;
    
    if (!fileUrl || typeof fileUrl !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'File URL is required'
      });
    }

    // Admin, Training Provider and machine keys may remove any web upload. Everyone else removes
    // their own profile files only (photo, CV, certificates): never a file on somebody else's
    // record, never course material. Keys and certificates of the server are never removable here.
    const user = (req as AuthedApiRequest).authUser!;
    const folders = managesAccounts(user) ? null : PROFILE_UPLOAD_FOLDERS;
    if (!parseDriveUploadUrl(fileUrl) && !removableUploadPath(fileUrl, folders)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (folders && (await uploadUsedByOthers(fileUrl, user.id))) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    return (await removeUpload(fileUrl, folders))
      ? res.status(200).json({ success: true, message: 'File deleted successfully' })
      : res.status(404).json({ success: false, error: 'File not found' });
  } catch (error) {
    console.error('❌ Error deleting file:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

export default withAuth(handler);