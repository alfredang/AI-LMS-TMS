// Signature images from the Manual Attendance signature pad (components/attendance/SignaturePad.tsx).
// Pure: no database import, so tests and the client can use it.

const MAX_PNG_BYTES = 400 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A `data:image/png;base64,…` signature from the form as PNG bytes, or null when it is not a usable PNG. */
export function decodeSignature(dataUrl: unknown): Buffer | null {
  const s = String(dataUrl ?? '');
  const m = s.match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return null;
  const bytes = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  if (bytes.length < 100 || bytes.length > MAX_PNG_BYTES) return null;
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) return null;
  return bytes;
}
