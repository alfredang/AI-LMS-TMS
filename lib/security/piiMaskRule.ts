/**
 * Data Sanitisation: the mask for a learner's NRIC and phone number (user rule, 2026-12-22: "all the data
 * after 6 months, the NRIC and telephone will be sanitized by only [showing] the last 4 digits, the front
 * will be masked with *"; 2026-12-23, the format: "****1234", "****567D"). Always four stars, then the last 4
 * characters, whatever the length, so the mask does not tell how long the number was. Pure: no database.
 * The sweep is lib/security/dataSanitisation.ts. A date of birth keeps only its year (maskDob).
 *
 *   S1234567D      → ****567D
 *   91234567       → ****4567
 *   +65 9123 4567  → ****4567     (Singapore country code dropped first)
 *   +60167309733   → ****9733
 *
 * Older masks are brought to the same shape: Sxxxx567D and xxxxx567D (NRIC) → ****567D; 9xxxx567 (phone,
 * the old sweep kept only 3 digits, so the 4th from the end is gone for good) → *****567.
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

/** True when the value carries a mask: stars, or the old `xxxx` mask, which some writers saved in capitals (SXXXX567D). */
export function isMaskedValue(value: unknown): boolean {
  const s = String(value ?? '');
  return s.includes('*') || /x{4}/i.test(s);
}

/** NRIC, FIN or another ID number: four stars, then the last 4 characters. */
export function maskNric(value: string | null | undefined): string | null | undefined {
  if (value == null) return value;
  const compact = String(value).trim().replace(/[\s-]/g, '');
  if (compact.length <= VISIBLE_TAIL || FINAL_SHAPE.test(compact)) return value;
  if (!/^[A-Za-z0-9*]+$/.test(compact)) return value;              // a placeholder, an email, free text
  if (!compact.includes('*') && !/\d.*\d.*\d/.test(compact)) return value; // a word ("PENDING"), not an ID
  const body = compact.replace(/x(?=x*\d)/g, '*');                 // old lowercase mask Sxxxx567D / xxxxx567D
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

/**
 * Date of birth: only the year (user rule, 2026-12-24: "DOB only show the YYYY"). '1985-03-15', '15/03/1985',
 * '15 Mar 1985' → '1985'. A bare year is already masked; text that is not a date we know is left as it is.
 * A JS Date (a DATE column read by pg) gives its year. An ISO time in UTC is read in Singapore time, so a
 * birthday on 1 January stored as the evening before in UTC keeps its own year.
 */
export function maskDob(value: unknown): string | null | undefined {
  if (value == null) return value as null | undefined;
  if (value instanceof Date) return Number.isNaN(+value) ? undefined : String(value.getFullYear());
  const s = String(value).trim();
  if (/^\d{4}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) return String(new Date(t + 8 * 3600_000).getUTCFullYear());
  }
  let m = /^(\d{4})[-/.]\d{1,2}[-/.]\d{1,2}/.exec(s);
  if (m) return m[1];
  m = /^\d{1,2}[-/. ]\s*(?:\d{1,2}|[A-Za-z]{3,9})[-/. ,]\s*(\d{4})$/.exec(s);
  if (m) return m[1];
  return s;
}

/** One more star in front: used only when the masked value collides on a unique index. */
export const withExtraStar = (masked: string): string => `*${masked}`;

/** A Singapore NRIC or FIN inside any text: S1234567D, F1234567N, T…, G…, M…. */
export const NRIC_IN_TEXT = /\b[STFGM]\d{7}[A-Z]\b/gi;
/** JSON keys that hold a whole email or message: phone numbers inside the text are masked too. */
export const TEXT_KEY = /^raw_?text$/i;
/** A Singapore phone number inside text, with +65 or as 8 digits standing alone (not in a link, a reference or a longer number). */
export const PHONE_IN_TEXT = /(?<![\w.@/#*-])(?:\+?65[ -]?)?[3689]\d{3}[ -]?\d{4}(?![\w@/-]|\.\w)/g;
/** JSON keys that hold an ID number or a phone number, whatever their value looks like. */
export const ID_KEY = /nric/i;
/** JSON keys that hold a date of birth. */
export const DOB_KEY = /^(dob|date_?of_?birth|birth_?date)$/i;
export const PHONE_KEY = /(phone|mobile|contact_?(number|no)$|^tel$|telephone)/i;

/**
 * The same masks inside a saved JSON copy (an SSG enrolment's raw_data, an imported grant row): every NRIC or
 * FIN found in any string, every value under an NRIC key, every phone number under a phone key or in the text of
 * a saved email (TEXT_KEY). Keys, numbers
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
      if (typeof v === 'string' && DOB_KEY.test(key)) next = maskDob(v);
      else if (PHONE_KEY.test(key)) next = maskPhone(v);
      else if (typeof v === 'string' && ID_KEY.test(key)) next = maskNric(v);
      if (typeof next === 'string' && TEXT_KEY.test(key)) next = next.replace(PHONE_IN_TEXT, (m) => String(maskPhone(m)));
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
 * SQL: the value is a mask (stars, or the old xxxx, in either case). A profile writer that fills only an empty NRIC or
 * phone number treats a masked one as empty, so a returning learner's new form puts the real one back.
 */
export const maskedValueSql = (col: string): string => `(${col} ~ '[*]|[xX]{4}')`;

/* SQL predicates: rows that may still need a mask (the JS above decides). */

/** A text column that may still hold an unmasked ID or phone number: 3+ digits and not yet in the final shape. */
export const textNeedsMaskSql = (col: string): string =>
  `(${col} IS NOT NULL AND ${col} ~ '[0-9].*[0-9].*[0-9]' AND btrim(${col}) !~ '^\\*+[^*]{0,4}$')`;

/** A JSON column that may still hold an NRIC, or a phone number under a phone key. */
export const jsonNeedsMaskSql = (col: string): string =>
  `(${col} IS NOT NULL AND (${col}::text ~* '[STFGM][0-9]{7}[A-Z]'`
  + ` OR ${col}::text ~* '"[A-Za-z_]*(phone|mobile|contactnumber|contact_number|contact_no|tel|telephone)"\\s*:\\s*"?\\+?[0-9][0-9 ()-]{6,}'`
  + ` OR ${col}::text ~* '"(dob|date_?of_?birth|birth_?date)"\\s*:\\s*"[^"]{5,}"'`
  + ` OR ${col}::text ~* '"raw_?text"\\s*:\\s*"[^"]*[+]65[ -]?[0-9]{4}[ -]?[0-9]{4}'))`;

/** A text date of birth that is more than its year. */
export const dobTextNeedsMaskSql = (col: string): string =>
  `(${col} IS NOT NULL AND btrim(${col}) !~ '^[0-9]{4}$' AND ${col} ~ '[0-9]{4}')`;
