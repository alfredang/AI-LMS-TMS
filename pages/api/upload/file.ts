import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import { IncomingForm } from 'formidable';
import fs from 'fs';
import path from 'path';
import { cors } from '../../../lib/cors';
import { DocumentDriveError, storeDocumentOnDrive } from '../../../lib/uploads/documentDrive';

// Disable body parser to handle multipart/form-data
export const config = {
  api: {
    bodyParser: false,
  },
};

const uploadDir = path.join(process.cwd(), 'public', 'uploads', 'submissions');

// Ensure upload directory exists
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Handle CORS
  if (cors(req, res)) {
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    // Parsed into the system temp folder first: a document then goes to Google Drive and never
    // into the uploads folder (lib/uploads/documentStorageRule.ts).
    const form = new IncomingForm({
      keepExtensions: true,
      allowEmptyFiles: true,
      minFileSize: 0,
    });

    const [fields, files] = await form.parse(req);
    
    const file = Array.isArray(files.file) ? files.file[0] : files.file;
    
    if (!file) {
      return res.status(400).json({
        success: false,
        error: 'No file uploaded'
      });
    }

    const driveUrl = await storeDocumentOnDrive(
      { filepath: file.filepath, originalName: file.originalFilename, mimeType: file.mimetype },
      ['Submissions'],
    );

    let fileUrl = driveUrl;
    if (!fileUrl) {
      const cleanName = (file.originalFilename || 'file').replace(/[^a-zA-Z0-9.-]/g, '_');
      const storedName = `${Date.now()}_${cleanName}`;
      fs.copyFileSync(file.filepath, path.join(uploadDir, storedName));
      try { fs.unlinkSync(file.filepath); } catch { /* temp file already gone */ }
      fileUrl = `/uploads/submissions/${storedName}`;
    }

    return res.status(200).json({
      success: true,
      data: {
        filename: file.originalFilename,
        fileUrl: fileUrl,
        size: file.size,
        mimetype: file.mimetype
      }
    });

  } catch (error) {
    console.error('Error uploading file:', error);
    if (error instanceof DocumentDriveError) return res.status(503).json({ success: false, error: error.message });
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

export default withAuth(handler);