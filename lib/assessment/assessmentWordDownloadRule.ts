/**
 * Download the assessment questions as a Microsoft Word document.
 *
 * An assessment link on a course is a file on Google Drive (nearly always the
 * .docx question paper) or a Google Doc. Both have a direct-download address,
 * so the learner gets the Word file in one click instead of opening the viewer
 * and looking for File > Download. Any other link has no download button: the
 * learner opens it as before.
 *
 * Pure: no network, so the page and the tests share it.
 */

const ID = '([A-Za-z0-9_-]{10,})';

/** The Word download address for an assessment link, or null when it has none. */
export function assessmentWordDownloadUrl(link: string | null | undefined): string | null {
  const raw = String(link || '').trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();

  // A Google Doc: Google converts it to Word on the way out.
  if (host === 'docs.google.com') {
    const doc = url.pathname.match(new RegExp(`^/document/(?:u/\\d+/)?d/${ID}(?:/|$)`));
    return doc ? `https://docs.google.com/document/d/${doc[1]}/export?format=docx` : null;
  }

  // A file on Drive: downloaded as it is (the .docx question paper).
  if (host === 'drive.google.com') {
    const file = url.pathname.match(new RegExp(`^/file/(?:u/\\d+/)?d/${ID}(?:/|$)`));
    const id = file ? file[1] : (/^\/(open|uc)$/.test(url.pathname) ? url.searchParams.get('id') : null);
    if (!id || !new RegExp(`^${ID}$`).test(id)) return null;
    return `https://drive.google.com/uc?export=download&id=${id}`;
  }

  return null;
}
