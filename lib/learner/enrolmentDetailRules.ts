import { NATIONALITY_OPTIONS } from './nationality';
import {
  cleanSgPhone, companyNameValid, emailValid, learnerDobValid, nricFinValid, nricFitsNationality, NRIC_FORMAT,
  personNameValid, sgMobileValid, sgPhoneValid, uenValid,
} from '../forms/swdaFieldRules';

// The Personal SWDA Form's checks (public /enrol/<class>). Pure: the page runs them in the browser
// before it submits, and pages/api/public/enrolment-request.ts runs them again on the server
// (user rule, 2026-12-17: "The SWDA form must have validation for all the entries").

export type SponsorshipChoice = 'Individual' | 'Employer';

export interface EnrolmentDetailsInput {
  traineeName: string;
  nric: string;
  contactNumber: string;
  email: string;
  dateOfBirth: string; // YYYY-MM-DD
  nationality: string;
  sponsorshipType: SponsorshipChoice;
  /** Self-sponsored only: the learner pays part of the fee with SkillsFuture Credit (user rule, 2026-12-17). */
  usesSfc?: boolean | null;
  /** The SkillsFuture Credit amount the learner will claim, in dollars. */
  sfcAmount?: number | null;
  /** The learner confirmed their SkillsFuture Credit balance covers that amount. */
  sfcBalanceChecked?: boolean | null;
  employerName?: string;
  employerUen?: string;
  employerContactName?: string;
  employerContactEmail?: string;
  employerContactNumber?: string;
}

/** The most SkillsFuture Credit one form may claim: the base credit plus any top-up, rounded up. */
export const SFC_MAX_CLAIM = 10000;

const clean = (v: unknown) => String(v ?? '').trim();

/** Normalise + validate a submission. Returns the cleaned input or a list of field errors. */
export function validateEnrolmentDetails(body: any): { ok: true; data: EnrolmentDetailsInput } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const data: EnrolmentDetailsInput = {
    traineeName: clean(body?.traineeName).replace(/\s+/g, ' '),
    nric: clean(body?.nric).toUpperCase(),
    contactNumber: cleanSgPhone(body?.contactNumber),
    email: clean(body?.email).toLowerCase(),
    dateOfBirth: clean(body?.dateOfBirth),
    nationality: clean(body?.nationality).replace(/\s+/g, ' ').slice(0, 60),
    sponsorshipType: clean(body?.sponsorshipType) === 'Employer' ? 'Employer' : 'Individual',
  };

  if (!personNameValid(data.traineeName)) errors.traineeName = 'Enter your full name as in your NRIC/FIN (letters only, no numbers).';
  if (!NRIC_FORMAT.test(data.nric)) errors.nric = 'Enter your NRIC/FIN in full, e.g. S1234567D.';
  else if (!nricFinValid(data.nric)) errors.nric = 'This NRIC/FIN is not valid: check the letters and digits.';
  if (!sgMobileValid(data.contactNumber)) errors.contactNumber = 'Enter an 8-digit Singapore mobile number starting with 8 or 9.';
  if (!emailValid(data.email)) errors.email = 'Enter a valid email address.';
  if (!(NATIONALITY_OPTIONS as readonly string[]).includes(data.nationality)) {
    errors.nationality = 'Select Singapore Citizen, Singapore PR or Foreigner.';
  } else if (!errors.nric && !nricFitsNationality(data.nric, data.nationality)) {
    errors.nric = data.nationality === 'Foreigner'
      ? 'A foreigner\'s FIN starts with F, G or M.' : 'A Singapore Citizen\'s or PR\'s NRIC starts with S or T.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.dateOfBirth)) errors.dateOfBirth = 'Enter your date of birth.';
  else if (!learnerDobValid(data.dateOfBirth)) errors.dateOfBirth = 'Check your date of birth.';

  if (data.sponsorshipType === 'Individual') {
    // SkillsFuture Credit (user rule, 2026-12-17): ask whether the learner claims it, how much, and
    // that their balance covers it, so the invoice and the claim are right the first time.
    const uses = clean(body?.usesSfc).toLowerCase();
    if (uses !== 'yes' && uses !== 'no') {
      errors.usesSfc = 'Tell us whether you will use SkillsFuture Credit.';
    } else if (uses === 'no') {
      Object.assign(data, { usesSfc: false, sfcAmount: null, sfcBalanceChecked: null });
    } else {
      const amount = Number(clean(body?.sfcAmount).replace(/[$,\s]/g, ''));
      data.usesSfc = true;
      data.sfcAmount = Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
      data.sfcBalanceChecked = body?.sfcBalanceChecked === true || body?.sfcBalanceChecked === 'true';
      if (!data.sfcAmount || data.sfcAmount <= 0 || data.sfcAmount > SFC_MAX_CLAIM) {
        errors.sfcAmount = `Enter the SkillsFuture Credit amount to claim (up to $${SFC_MAX_CLAIM.toLocaleString('en-SG')}).`;
      }
      if (!data.sfcBalanceChecked) errors.sfcBalanceChecked = 'Check your SkillsFuture Credit balance on MySkillsFuture first, then tick the box.';
    }
  }

  if (data.sponsorshipType === 'Employer') {
    Object.assign(data, cleanEmployerDetails(body));
    // Only the company name is required: learners often do not know the UEN or the HR contact.
    // Staff add what is missing (Enrolment Requests → Edit company) before enrolling on TPGateway.
    Object.assign(errors, employerDetailErrors(data, { requireAll: false }));
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, data };
}

export const NRIC_PATTERN = NRIC_FORMAT;

export interface EmployerDetails {
  employerName?: string | null;
  employerUen?: string | null;
  employerContactName?: string | null;
  employerContactEmail?: string | null;
  employerContactNumber?: string | null;
}

/**
 * Field errors for the company details of a company-sponsored request. A value that is filled in
 * must be valid; with `requireAll` (what TPGateway needs) a blank UEN or contact detail is an error too.
 */
export function employerDetailErrors(d: EmployerDetails, { requireAll }: { requireAll: boolean }): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = clean(d.employerName), uen = clean(d.employerUen), contact = clean(d.employerContactName);
  const email = clean(d.employerContactEmail), phone = clean(d.employerContactNumber);
  if (!companyNameValid(name)) errors.employerName = 'Enter the company name.';
  if (uen ? !uenValid(uen) : requireAll) errors.employerUen = 'Enter the company UEN, e.g. 201200696W.';
  if (contact ? !personNameValid(contact) : requireAll) errors.employerContactName = 'Enter the company contact person (e.g. HR).';
  if (email ? !emailValid(email) : requireAll) errors.employerContactEmail = 'Enter a valid email address.';
  if (phone ? !sgPhoneValid(phone) : requireAll) errors.employerContactNumber = 'Enter an 8-digit Singapore number.';
  return errors;
}

/** Normalise company details typed by a learner or by staff (blank stays blank). */
export function cleanEmployerDetails(body: any): Required<{ [K in keyof EmployerDetails]: string }> {
  const phone = cleanSgPhone(body?.employerContactNumber);
  return {
    employerName: clean(body?.employerName).replace(/\s+/g, ' ').slice(0, 200),
    employerUen: clean(body?.employerUen).toUpperCase().replace(/\s+/g, ''),
    employerContactName: clean(body?.employerContactName).replace(/\s+/g, ' ').slice(0, 200),
    employerContactEmail: clean(body?.employerContactEmail).toLowerCase(),
    employerContactNumber: phone,
  };
}

/** The company details TPGateway needs that a company-sponsored request does not have yet. */
export function missingEmployerDetails(row: any): string[] {
  if (row?.sponsorship_type !== 'Employer') return [];
  const missing: string[] = [];
  if (!clean(row.employer_uen)) missing.push('company UEN');
  if (!clean(row.employer_contact_name)) missing.push('contact person');
  if (!clean(row.employer_contact_email)) missing.push('contact email');
  if (!clean(row.employer_contact_number)) missing.push('contact number');
  return missing;
}

