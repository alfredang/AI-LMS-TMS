import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';
import { cors } from '../../../lib/cors';
import { parseDriveUploadUrl } from '../../../lib/uploads/documentStorageRule';
import { removeDriveUpload } from '../../../lib/uploads/documentDrive';
import { isServablePublicPath } from '../../../lib/uploads/servable';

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

    // A document kept on Google Drive goes to the Drive bin (lib/uploads/documentStorageRule.ts).
    if (parseDriveUploadUrl(fileUrl)) {
      const removed = await removeDriveUpload(fileUrl);
      return removed
        ? res.status(200).json({ success: true, message: 'File deleted successfully' })
        : res.status(404).json({ success: false, error: 'File not found' });
    }

    // Only an uploaded web asset may be removed here: never a build file, and never the keys,
    // certificates or config the server keeps in the uploads volume.
    const relativePath = fileUrl.replace(/^\/+/, '');
    if (!relativePath.startsWith('uploads/') || !isServablePublicPath(relativePath)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Construct the full file path
    const filePath = path.join(process.cwd(), 'public', relativePath);

    // Security check: make sure the resolved path is within the uploads directory
    const uploadsDir = path.resolve(process.cwd(), 'public', 'uploads') + path.sep;
    if (!path.resolve(filePath).startsWith(uploadsDir)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Check if file exists and delete it
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log('🗑️ File deleted successfully:', filePath);
      
      return res.status(200).json({
        success: true,
        message: 'File deleted successfully'
      });
    } else {
      return res.status(404).json({
        success: false,
        error: 'File not found'
      });
    }

  } catch (error) {
    console.error('❌ Error deleting file:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

export default withAuth(handler);