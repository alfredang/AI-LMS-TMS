/**
 * Drive sharing for Assessment Summary Records (rule: summaryRecordEmailRule.ts).
 *
 * - `ensureAnyoneCanView`: a signed PDF (a learner's own or the combined one)
 *   opens for anyone with the link, so the trainer can open it from the email
 *   whatever Google account they use.
 * - `shareFolderWithRecipients`: the class's Assessment Records folder is
 *   shared read-only with every email recipient, without Google's own
 *   notification email.
 *
 * Both are best effort: a sharing failure is logged and returned, never thrown,
 * so the email still goes out with the PDF attached.
 */

import type { drive_v3 } from 'googleapis';

export async function ensureAnyoneCanView(drive: drive_v3.Drive, fileId: string): Promise<string | null> {
  try {
    await drive.permissions.create({
      fileId,
      supportsAllDrives: true,
      requestBody: { role: 'reader', type: 'anyone' },
    });
    return null;
  } catch (e) {
    const message = (e as Error).message || 'sharing failed';
    console.warn(`ASR sharing: could not make ${fileId} viewable by link:`, message);
    return message;
  }
}

export async function shareFolderWithRecipients(drive: drive_v3.Drive, folderId: string, emails: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const emailAddress of emails) {
    try {
      await drive.permissions.create({
        fileId: folderId,
        supportsAllDrives: true,
        sendNotificationEmail: false,
        requestBody: { role: 'reader', type: 'user', emailAddress },
      });
    } catch (e) {
      const message = (e as Error).message || 'sharing failed';
      // An existing, higher role (e.g. Editor) is not an error.
      if (/already/i.test(message)) continue;
      console.warn(`ASR sharing: could not share folder ${folderId} with ${emailAddress}:`, message);
      errors.push(`${emailAddress}: ${message}`);
    }
  }
  return errors;
}
