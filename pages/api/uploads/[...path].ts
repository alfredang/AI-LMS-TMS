import { NextApiRequest, NextApiResponse } from 'next';
import path from 'path';
import fs from 'fs';
import { isServableUpload } from '../../../lib/uploads/servable';
import { driveFileIdFromSegments, DRIVE_UPLOAD_SEGMENT, safeUploadName } from '../../../lib/uploads/documentStorageRule';
import { findDriveUpload, openDriveUpload } from '../../../lib/uploads/documentDrive';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    const { path: filePath } = req.query;
    
    if (!filePath || !Array.isArray(filePath)) {
      return res.status(400).json({ message: 'Invalid file path' });
    }

    // Same answer as a missing file, so a probe learns nothing
    if (!isServableUpload(filePath)) {
      return res.status(404).json({ message: 'File not found' });
    }

    // A document kept on Google Drive (lib/uploads/documentStorageRule.ts): streamed from Drive,
    // and only when this app stored it. Never looked up on disk.
    if (filePath[0] === DRIVE_UPLOAD_SEGMENT) {
      const fileId = driveFileIdFromSegments(filePath);
      const driveFile = fileId ? await findDriveUpload(fileId) : null;
      if (!driveFile) return res.status(404).json({ message: 'File not found' });
      const name = safeUploadName(driveFile.name);
      const driveExt = path.extname(name).toLowerCase();
      const inline = driveExt === '.pdf';
      res.setHeader('Content-Type', inline ? 'application/pdf' : (driveFile.mimeType || 'application/octet-stream'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}"`);
      if (driveFile.size != null) res.setHeader('Content-Length', driveFile.size);
      const stream = await openDriveUpload(driveFile.id);
      stream.on('error', (err) => {
        console.error('Error streaming Drive document:', err);
        if (!res.headersSent) res.status(502).json({ message: 'File could not be read' });
        else res.end();
      });
      stream.pipe(res);
      return;
    }

    // Join the path segments
    const requestedPath = filePath.join('/');
    
    // Construct the full file path
    const fullPath = path.join(process.cwd(), 'public', 'uploads', requestedPath);
    
    // Security check: ensure the path is within the uploads directory
    const uploadsDir = path.join(process.cwd(), 'public', 'uploads');
    const resolvedPath = path.resolve(fullPath);
    const resolvedUploadsDir = path.resolve(uploadsDir);
    
    if (!resolvedPath.startsWith(resolvedUploadsDir)) {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Check if file exists — if not, proxy from production in dev mode
    if (!fs.existsSync(resolvedPath)) {
      if (process.env.NODE_ENV !== 'production') {
        const prodBaseUrl = (process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
        const prodUrl = `${prodBaseUrl}/uploads/${requestedPath}`;
        try {
          const prodRes = await fetch(prodUrl);
          if (prodRes.ok && prodRes.body) {
            const contentType = prodRes.headers.get('content-type') || 'application/octet-stream';
            res.setHeader('Content-Type', contentType);
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            const buffer = Buffer.from(await prodRes.arrayBuffer());
            return res.status(200).send(buffer);
          }
        } catch {
          // Fall through to 404
        }
      }
      return res.status(404).json({ message: 'File not found' });
    }

    // Get file stats
    const stats = fs.statSync(resolvedPath);
    if (!stats.isFile()) {
      return res.status(404).json({ message: 'File not found' });
    }

    // Set appropriate content type based on file extension
    const ext = path.extname(resolvedPath).toLowerCase();
    const contentTypes: { [key: string]: string } = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.pdf': 'application/pdf',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.txt': 'text/plain',
      '.svg': 'image/svg+xml',
      '.csv': 'text/csv',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
      '.ppt': 'application/vnd.ms-powerpoint',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.zip': 'application/zip',
      '.mp4': 'video/mp4',
    };

    const contentType = contentTypes[ext] || 'application/octet-stream';
    
    // Set cache headers for images
    if (contentType.startsWith('image/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // An uploaded SVG still shows in <img>, but can never run script when opened on its own.
    if (ext === '.svg') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    // Anything that is not an image, PDF or plain text downloads instead of rendering on this origin.
    if (!contentType.startsWith('image/') && contentType !== 'application/pdf' && contentType !== 'text/plain') {
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(resolvedPath).replace(/[^\w.\- ()]/g, '_')}"`);
    }
    res.setHeader('Content-Length', stats.size);

    // Stream the file
    const readStream = fs.createReadStream(resolvedPath);
    readStream.pipe(res);

  } catch (error) {
    console.error('Error serving file:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
}

