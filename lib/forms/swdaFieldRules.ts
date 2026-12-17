/**
 * Field checks shared by the SWDA forms (user rule, 2026-12-17: "The SWDA form must have validation
 * for all the entries"): the Personal SWDA Form (/enrol/<class>, lib/learner/enrolmentDetailRules.ts)
 * and the Company SWDA Form (/company-enrol/<token>, validateCompanySubmission in
 * lib/orderIntake/orderIntakeRule.ts). Pure, so the pages run the same checks in the browser before
 * they submit and the server runs them again on what arrives.
 */

const ST_LETTERS = 'JZIHGFEDCBA';
const FG_LETTERS = 'XWUTRQPNMLK';
const WEIGHTS = [2, 7, 6, 5, 4, 3, 2];

export const NRIC_FORMAT = /^[STFGM]\d{7}[A-Z]$/;

/**
 * A Singapore NRIC or FIN with the right check letter (S/T: citizens and PRs; F/G/M: foreigners).
 * M-series FINs (from 2022) are checked for their format only.
 */
export function nricFinValid(value: string): boolean {
  const v = String(value || '').trim().toUpperCase();
  if (!NRIC_FORMAT.test(v)) return false;
  const prefix = v[0];
  if (prefix === 'M') return true;
  let sum = WEIGHTS.reduce((acc, w, i) => acc + w * Number(v[i + 1]), 0);
  if (prefix === 'T' || prefix === 'G') sum += 4;
  const letters = prefix === 'S' || prefix === 'T' ? ST_LETTERS : FG_LETTERS;
  return letters[sum % 11] === v[8];
}

/** Citizens and PRs hold an NRIC (S/T); foreigners a FIN (F/G/M). */
export function nricFitsNationality(nric: string, nationality: string): boolean {
  const p = String(nric || '').trim().toUpperCase()[0];
  if (nationality === 'Foreigner') return p === 'F' || p === 'G' || p === 'M';
  if (nationality === 'Singapore Citizen' || nationality === 'Singapore PR') return p === 'S' || p === 'T';
  return true;
}

/** The company form's identity type against the number: NRIC = S/T, FIN = F/G/M. */
export function nricFitsIdentityType(nric: string, identityType: string): boolean {
  const p = String(nric || '').trim().toUpperCase()[0];
  if (identityType === 'NRIC') return p === 'S' || p === 'T';
  if (identityType === 'FIN') return p === 'F' || p === 'G' || p === 'M';
  return true;
}

/**
 * A Singapore UEN: a business (8 digits + letter), a local company (4-digit year + 5 digits + letter,
 * e.g. 201200696W) or another entity (T/S/R + 2 digits + 2-letter type + 4 digits + letter).
 */
export function uenValid(value: string): boolean {
  const v = String(value || '').trim().toUpperCase();
  if (/^\d{8}[A-Z]$/.test(v)) return true;
  const company = v.match(/^(\d{4})\d{5}[A-Z]$/);
  if (company) {
    const year = Number(company[1]);
    return year >= 1800 && year <= new Date().getFullYear() + 1;
  }
  return /^[TSR]\d{2}[A-Z]{2}\d{4}[A-Z]$/.test(v);
}

/** A person's name as on the ID: letters (any script), spaces and . , ' - / @ ( ); no digits. */
export function personNameValid(value: string): boolean {
  const v = String(value || '').trim();
  return v.length >= 2 && v.length <= 120 && /^[\p{L}\p{M}][\p{L}\p{M} .,'’\-/@()]*$/u.test(v);
}

/** A company name: at least two characters with a letter in it. */
export function companyNameValid(value: string): boolean {
  const v = String(value || '').trim();
  return v.length >= 2 && v.length <= 200 && /\p{L}/u.test(v);
}

export const EMAIL_FORMAT = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
export function emailValid(value: string): boolean {
  const v = String(value || '').trim();
  return v.length <= 254 && EMAIL_FORMAT.test(v) && !/\.\./.test(v);
}

/** Digits only, with a typed +65 dropped: '+65 9123 4567' → '91234567'. */
export function cleanSgPhone(value: unknown): string {
  let d = String(value ?? '').replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('65')) d = d.slice(2);
  return d;
}
/** A Singapore phone number: 8 digits starting 3, 6, 8 or 9. */
export function sgPhoneValid(digits: string): boolean {
  return /^[3689]\d{7}$/.test(digits);
}
/** A mobile number: 8 digits starting 8 or 9. */
export function sgMobileValid(digits: string): boolean {
  return /^[89]\d{7}$/.test(digits);
}

/** A learner's age on the given day, in whole years; null for a date that is not YYYY-MM-DD. */
export function ageOn(isoDate: string, today = new Date()): number | null {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== isoDate) return null;
  let age = today.getUTCFullYear() - Number(m[1]);
  const before = today.getUTCMonth() + 1 < Number(m[2]) || (today.getUTCMonth() + 1 === Number(m[2]) && today.getUTCDate() < Number(m[3]));
  if (before) age -= 1;
  return age;
}

/** Learners of a funded course are 13 to 100 years old. */
export const LEARNER_MIN_AGE = 13;
export const LEARNER_MAX_AGE = 100;
export function learnerDobValid(isoDate: string, today = new Date()): boolean {
  const age = ageOn(isoDate, today);
  return age !== null && age >= LEARNER_MIN_AGE && age <= LEARNER_MAX_AGE;
}
