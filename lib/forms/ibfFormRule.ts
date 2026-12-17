/**
 * The IBF forms (user rule, 2026-12-17: "There should be IBF form for personal and company similar to
 * the SWDA form for personal and company"; "for IBF, also auto enrol the learners for IBF funding after
 * receiving the SWDA IBF info").
 *
 * An IBF class (course type IBF) uses the same two forms as a WSQ class, named and asked for IBF:
 *   - IBF Personal Form (/ibf-enrol/<class>): the SWDA Personal Form plus an IBF-STS section;
 *   - IBF Company Form (/ibf-company-enrol/<token>): the Company SWDA Form plus an IBF-STS section.
 * IBF courses are enrolled on TPGateway like WSQ courses, and TPGateway works out the IBF-STS funding,
 * so on submit the learner is enrolled automatically, exactly as from the SWDA forms. The IBF-STS answers
 * are facts for Finance to check against the enrolment result: this file never refuses an enrolment
 * on them. Pure: no database, so the pages run the same checks in the browser before they submit.
 */

export type FormKind = 'personal' | 'company';

/**
 * Each of the four forms has its own address (user request, 2026-12-17: "two different routes to be
 * more clear"): /enrol/<class> SWDA Personal, /ibf-enrol/<class> IBF Personal, /company-enrol/<token>
 * Company SWDA, /ibf-company-enrol/<token> IBF Company. The page still follows the class's course type,
 * so an older /enrol or /company-enrol link of an IBF class keeps working and moves to the IBF address.
 */
export const FORM_ROUTES = {
  personal: { swda: '/enrol', ibf: '/ibf-enrol' },
  company: { swda: '/company-enrol', ibf: '/ibf-company-enrol' },
} as const;
export function formRoute(kind: FormKind, ibf: boolean): string {
  return FORM_ROUTES[kind][ibf ? 'ibf' : 'swda'];
}
/** The page's own path for the class's course type, or null when it is already on it. */
export function formRouteRedirect(pathname: string, kind: FormKind, ibf: boolean): string | null {
  const want = formRoute(kind, ibf);
  const base = `/${pathname.split('/').filter(Boolean)[0] ?? ''}`;
  if (base === want) return null;
  return want + pathname.slice(base.length);
}

/** An IBF course: its course type is IBF (a TGS- code, like WSQ and CASL). */
export function isIbfCourseType(courseType: unknown): boolean {
  return String(courseType ?? '').trim().toUpperCase() === 'IBF';
}

/**
 * The form's name on the page, in emails and on the charts. The personal forms are named scheme first
 * (user rule, 2026-12-18: "Rename Personal SWDA form to SWDA Personal Form"): SWDA Personal Form and
 * IBF Personal Form. The company forms keep their names.
 */
export function enrolmentFormName(kind: FormKind, ibf: boolean): string {
  if (kind === 'personal') return `${ibf ? 'IBF' : 'SWDA'} Personal Form`;
  return `Company ${ibf ? 'IBF' : 'SWDA'} Form`;
}
export function ibfFormName(kind: FormKind): string {
  return kind === 'company' ? 'IBF Company Form' : 'IBF Personal Form';
}

/** The order flow's form request template: the IBF form for an IBF class, else the SWDA form. */
export type FormRequestKey = 'swda_form_request' | 'company_form_request' | 'ibf_form_request' | 'ibf_company_form_request';
export function formRequestKey(kind: FormKind, ibf: boolean): FormRequestKey {
  if (ibf) return kind === 'company' ? 'ibf_company_form_request' : 'ibf_form_request';
  return kind === 'company' ? 'company_form_request' : 'swda_form_request';
}

/** Who the learner works for, as IBF-STS asks it. */
export const IBF_EMPLOYER_TYPES = [
  'Financial institution regulated by MAS',
  'FinTech firm (member of the Singapore FinTech Association)',
  'Other organisation',
  'Not employed',
] as const;
export type IbfEmployerType = typeof IBF_EMPLOYER_TYPES[number];

/** The sponsoring company, on the IBF Company Form. */
export const IBF_COMPANY_TYPES = IBF_EMPLOYER_TYPES.filter((t) => t !== 'Not employed');

/** The note on both forms: funding is IBF's decision, never the form's. */
export const IBF_STS_NOTE =
  'IBF Standards Training Scheme (IBF-STS) funding is for Singapore Citizens and Permanent Residents, '
  + 'subject to IBF\'s eligibility criteria. The funding is worked out when you are enrolled; '
  + 'a learner who is not eligible can still attend at the full course fee.';

export const IBF_DECLARATION =
  'I confirm the IBF-STS information above is true, and I understand that IBF-STS funding is subject to IBF\'s eligibility criteria.';

export interface IbfPersonalInfo {
  basedInSingapore: boolean;
  employerType: IbfEmployerType;
  /** Job title; blank when not employed. */
  jobTitle: string;
  declaration: true;
}

export interface IbfCompanyInfo {
  companyType: IbfEmployerType;
  declaration: true;
}

const clean = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ');
const ticked = (v: unknown) => v === true || v === 'true' || v === 'yes' || v === 'on';

/** The IBF-STS section of the IBF Personal Form. Field names are prefixed `ibf` on the page and in errors. */
export function validateIbfPersonal(body: any): { ok: true; data: IbfPersonalInfo } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const based = clean(body?.ibfBasedInSingapore).toLowerCase();
  const employerType = clean(body?.ibfEmployerType) as IbfEmployerType;
  const jobTitle = clean(body?.ibfJobTitle).slice(0, 120);
  if (based !== 'yes' && based !== 'no') errors.ibfBasedInSingapore = 'Tell us whether you are physically based in Singapore.';
  if (!(IBF_EMPLOYER_TYPES as readonly string[]).includes(employerType)) errors.ibfEmployerType = 'Select who you work for.';
  else if (employerType !== 'Not employed' && (jobTitle.length < 2 || !/\p{L}/u.test(jobTitle))) errors.ibfJobTitle = 'Enter your job title.';
  if (!ticked(body?.ibfDeclaration)) errors.ibfDeclaration = 'Tick the IBF-STS declaration.';
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    data: { basedInSingapore: based === 'yes', employerType, jobTitle: employerType === 'Not employed' ? '' : jobTitle, declaration: true },
  };
}

/** The IBF-STS section of the IBF Company Form. */
export function validateIbfCompany(body: any): { ok: true; data: IbfCompanyInfo } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const companyType = clean(body?.ibfCompanyType) as IbfEmployerType;
  if (!(IBF_COMPANY_TYPES as readonly string[]).includes(companyType)) errors.ibfCompanyType = 'Select the kind of company.';
  if (!ticked(body?.ibfDeclaration)) errors.ibfDeclaration = 'Tick the IBF-STS declaration.';
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, data: { companyType, declaration: true } };
}

/** The IBF-STS answers as rows of the staff email's fact table. */
export function ibfPersonalRows(info: IbfPersonalInfo | null | undefined): Array<[string, string]> {
  if (!info) return [];
  return [
    ['IBF-STS: physically based in Singapore', info.basedInSingapore ? 'Yes' : 'No'],
    ['IBF-STS: works for', info.employerType],
    ['IBF-STS: job title', info.jobTitle || '-'],
    ['IBF-STS declaration', 'Yes'],
  ];
}
export function ibfCompanyRows(info: IbfCompanyInfo | null | undefined): Array<[string, string]> {
  if (!info) return [];
  return [['IBF-STS: company type', info.companyType], ['IBF-STS declaration', 'Yes']];
}
