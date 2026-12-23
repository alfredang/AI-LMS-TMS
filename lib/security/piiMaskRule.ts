/**
 * Data Sanitisation: the mask for a learner's NRIC and phone number (user rule, 2026-12-22: "all the data
 * after 6 months, the NRIC and telephone will be sanitized by only [showing] the last 4 digits, the front
 * will be masked with *"; 2026-12-23, the format: "****1234", "****997A"). Always four stars, then the last 4
 * characters, whatever the length, so the mask does not tell how long the number was. Pure: no database.
 * The sweep is lib/security/dataSanitisation.ts.
 *
 *   S1808997A      → ****997A
 *   96983371       → ****3371
 *   +65 9698 3371  → ****3371     (Singapore country code dropped first)
 *   +60167309733   → ****9733
 *
 * Older masks are brought to the same shape: Sxxxx997A and xxxxx997A (NRIC) → ****997A; 9xxxx371 (phone,
 * the old sweep kept only 3 digits, so the 4th from the end is gone for good) → *****371.
 *
 * Idempotent: a masked value (stars, then at most 4 characters) is returned unchanged. A value that is not
 * an ID or a phone number (an `_uid_…` placeholder, "N/A", an email, free text) is never touched.
 * When two masked values would collide on a unique index (two learners in one session with the same last
 * 4), the sweep puts one more star in front (`withExtraStar`): still only the last 4 visible.
 */

export const VISIBLE_TAIL = 4;
/** The front of every mask: four stars, whatever the length of the number. */
export const MASK_FRONT = '****';

/** Already in the final shape: one or more stars, then at most the last 4 characters. */
const FINAL_SHAPE = /^\*+[^*]{0,4}$/;

/** True when the value carries a mask: stars, or the old lowercase `xxxx` mask. Real IDs are upper case. */
export function isMaskedValue(value: unknown): boolean {
  const s = String(value ?? '');
  return s.includes('*') || /x{4}/.test(s);
}

/** NRIC, FIN or another ID number: four stars, then the last 4 characters. */
export function maskNric(value: string | null | undefined): string | null | undefined {
  if (value == null) return value;
  const compact = String(value).trim().replace(/[\s-]/g, '');
  if (compact.length <= VISIBLE_TAIL || FINAL_SHAPE.test(compact)) return value;
  if (!/^[A-Za-z0-9*]+$/.test(compact)) return value;              // a placeholder, an email, free text
  if (!compact.includes('*') && !/\d.*\d.*\d/.test(compact)) return value; // a word ("PENDING"), not an ID
  const body = compact.replace(/x(?=x*\d)/g, '*');                 // old lowercase mask Sxxxx997A / xxxxx997A
  return MASK_FRONT + body.slice(-VISIBLE_TAIL).toUpperCase();
}

/** Phone number: separators dropped, a Singapore +65 dropped, then four stars and the last 4 digits. */
export function maskPhone(value: string | number | null | undefined): string | null | undefined {
  if (value == null) return value as null | undefined;
  const original = String(value);
  let compact = original.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?[0-9xX*]+$/.test(compact)) return typeof value === 'number' ? original : value as string;
  if (compact.replace(/^\+/, '').length <= VISIBLE_TAIL) return typeof value === 'number' ? original : value as string;
  if (FINAL_SHAPE.test(compact)) return compact === original ? original : compact;
  const sg = /^\+?65(\d{8})$/.exec(compact);
  if (sg) compact = sg[1];
  const body = compact.replace(/[xX]/g, '*');
  return MASK_FRONT + body.slice(-VISIBLE_TAIL);
}

/** One more star in front: used only when the masked value collides on a unique index. */
export const withExtraStar = (masked: string): string => `*${masked}`;

/** A Singapore NRIC or FIN inside any text: S1234567D, F1234567N, T…, G…, M…. */
export const NRIC_IN_TEXT = /\b[STFGM]\d{7}[A-Z]\b/gi;
/** JSON keys that hold an ID number or a phone number, whatever their value looks like. */
export const ID_KEY = /nric/i;
export const PHONE_KEY = /(phone|mobile|contact_?(number|no)$|^tel$|telephone)/i;

/**
 * The same masks inside a saved JSON copy (an SSG enrolment's raw_data, an imported grant row): every NRIC or
 * FIN found in any string, every value under an NRIC key, every phone number under a phone key. Keys, numbers
 * that are not phone numbers (a course run ID, an amount) and everything else stay as they are.
 */
export function maskJsonPii(value: unknown): { value: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown, key: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k);
      return out;
    }
    if (typeof v === 'string' || typeof v === 'number') {
      let next: unknown = v;
      if (PHONE_KEY.test(key)) next = maskPhone(v);
      else if (typeof v === 'string' && ID_KEY.test(key)) next = maskNric(v);
      if (typeof next === 'string') next = next.replace(NRIC_IN_TEXT, (m) => String(maskNric(m.toUpperCase())));
      if (next !== v && String(next) !== String(v)) { changed = true; return next; }
      return v;
    }
    return v;
  };
  const out = walk(value, '');
  return { value: changed ? out : value, changed };
}

/* ---------- SQL ---------- */

/**
 * SQL: the value is a mask (stars, or the old lowercase xxxx). A profile writer that fills only an empty NRIC or
 * phone number treats a masked one as empty, so a returning learner's new form puts the real one back.
 */
export const maskedValueSql = (col: string): string => `(${col} ~ '[*]|x{4}')`;

/* SQL predicates: rows that may still need a mask (the JS above decides). */

/** A text column that may still hold an unmasked ID or phone number: 3+ digits and not yet in the final shape. */
export const textNeedsMaskSql = (col: string): string =>
  `(${col} IS NOT NULL AND ${col} ~ '[0-9].*[0-9].*[0-9]' AND btrim(${col}) !~ '^\\*+[^*]{0,4}$')`;

/** A JSON column that may still hold an NRIC, or a phone number under a phone key. */
export const jsonNeedsMaskSql = (col: string): string =>
  `(${col} IS NOT NULL AND (${col}::text ~* '[STFGM][0-9]{7}[A-Z]'`
  + ` OR ${col}::text ~* '"[A-Za-z_]*(phone|mobile|contactnumber|contact_number|contact_no|tel|telephone)"\\s*:\\s*"?\\+?[0-9][0-9 ()-]{6,}'))`;
