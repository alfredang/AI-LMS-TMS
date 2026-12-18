import { arrivalNote, classTimeRange, formatClassTime, withArrivalNote } from './classEmailHoursRule';
import { renderTrainerClassRoutineHtml, TRAINER_CLASS_ROUTINE_VARIABLE } from './trainerClassRoutine';
import { renderTrainerDutiesHtml, TRAINER_DUTIES_VARIABLE } from './trainerConfirmationDuties';

export { formatClassTime };

/**
 * Course confirmation emails (the 7-day "course_confirmation" and the 2-day
 * "final_course_confirmation" templates): one client-safe renderer shared by the
 * scheduled sender, the test email and the template editor's preview.
 *
 * A template with no `<!-- cw:if X -->…<!-- cw:end -->` sections renders exactly as
 * before (plain text becomes one <p> per line, values are inserted as they are).
 * A template with sections can branch on the class (WSQ or not, physical, virtual
 * or hybrid, Meet link or not); its values are HTML-escaped and inserted once, so a
 * course title can never open a section or a variable.
 */
export const CONFIRMATION_CONDITIONS = [
  'FUNDED', 'NOT_FUNDED', 'PHYSICAL', 'VIRTUAL', 'HYBRID', 'IN_PERSON', 'ONLINE', 'HAS_MEET_LINK', 'NO_MEET_LINK',
  'TENANT_VENUE', 'OTHER_VENUE',
] as const;
type Condition = typeof CONFIRMATION_CONDITIONS[number];
export const CONFIRMATION_VARIABLES = [
  'STUDENT_NAME', 'COURSE_NAME', 'COURSE_CODE', 'COURSE_RUN_CODE', 'COURSE_DATES', 'COURSE_START_DATE',
  'COURSE_START_TIME', 'COURSE_TIME', 'COURSE_VENUE', 'CLASS_TYPE', 'MEET_LINK',
  'COMPANY_NAME', 'COMPANY_SHORT_NAME', 'COMPANY_WEBSITE', 'COMPANY_EMAIL', 'COMPANY_PHONE',
  'TRAINER_NAME', 'TRAINER_EMAIL', 'LEARNER_COUNT', 'SITE_URL', 'TRAINER_CLASS_ROUTINE', 'TRAINER_DUTIES', 'ARRIVAL_NOTE',
] as const;
export const CONFIRMATION_CONDITION_HELP: Record<Condition, string> = {
  FUNDED: 'WSQ course (code starts with TGS-)', NOT_FUNDED: 'any other course code',
  PHYSICAL: 'Physical class', VIRTUAL: 'Virtual class', HYBRID: 'Hybrid class',
  IN_PERSON: 'Physical or Hybrid', ONLINE: 'Virtual or Hybrid',
  HAS_MEET_LINK: 'the class has an online meeting link', NO_MEET_LINK: 'no meeting link yet',
  TENANT_VENUE: 'the class is at your own centre (the Admin Calendar venue)', OTHER_VENUE: 'the class is held somewhere else (e.g. a client\'s premises)',
};

export interface ConfirmationValues {
  studentName?: string;
  courseName: string;
  /** Code used for routing and for FUNDED: the course's code as stored. */
  courseCode: string;
  /** Code shown to the learner (a renewed course shows its new code); falls back to courseCode. */
  displayCourseCode?: string;
  courseRunCode?: string;
  courseDates?: string;
  courseStartDate?: string;
  courseStartTime?: string;
  courseEndTime?: string;
  courseVenue?: string;
  /** course_run.class_type: Physical, Virtual or Hybrid (anything else counts as Physical). */
  classType?: string | null;
  meetLink?: string | null;
  companyName?: string;
  companyShortName?: string;
  companyWebsite?: string;
  companyEmail?: string;
  companyPhone?: string;
  /** Trainer emails (trainer_confirmation, trainer_welcome): the trainer's name, the class's learner count and the TMS address. */
  trainerName?: string;
  /** The trainer's own address, which is also their TMS sign-in (OTP) email (user request, 2026-12-17). */
  trainerEmail?: string;
  learnerCount?: number | string;
  siteUrl?: string;
  /** The tenant's store links (lib/mobileAppLinks.ts) for the app badges in {TRAINER_DUTIES}; none = no badge. */
  mobileAppIosUrl?: string | null;
  mobileAppAndroidUrl?: string | null;
  /** The tenant's app name for the badges line (e.g. "TIA TMS"). */
  mobileAppName?: string | null;
  /**
   * Learner emails of a funded class: an "Arrival" line asks the learner to come in the half hour before
   * the class starts for their e-attendance and manual attendance (classEmailHoursRule.ts, user rule
   * 2026-12-18). Added after the Time row when the template has no {ARRIVAL_NOTE}. Never for trainers.
   */
  learnerArrival?: boolean;
  /** False when the class is held away from the tenant's centre (classVenueRule.ts isTenantVenue); default true. */
  venueIsTenant?: boolean;
}
export class ConfirmationTemplateError extends Error {}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const MARKER = /<!--\s*cw:/i;

export function isConditionalConfirmationTemplate(subject: string, body: string): boolean {
  return MARKER.test(subject) || MARKER.test(body);
}

/** Limited HTML-comment sections; no expressions. Throws on a malformed or unknown marker. */
function sections(source: string, flags: Partial<Record<Condition, boolean>>): string {
  const marker = /<!--\s*cw:(?:if\s+([A-Z_]+)|(end))\s*-->/g;
  const stack: boolean[] = [];
  let output = '', cursor = 0;
  for (const match of source.matchAll(marker)) {
    const chunk = source.slice(cursor, match.index);
    if (MARKER.test(chunk)) throw new ConfirmationTemplateError('Invalid conditional marker.');
    if (stack.every(Boolean)) output += chunk;
    if (match[1]) {
      if (!CONFIRMATION_CONDITIONS.includes(match[1] as Condition)) throw new ConfirmationTemplateError(`Unknown condition: ${match[1]}`);
      if (stack.length >= 12) throw new ConfirmationTemplateError('Conditions are nested too deeply.');
      stack.push(!!flags[match[1] as Condition]);
    } else if (!stack.length) throw new ConfirmationTemplateError('An end marker has no opening condition.');
    else stack.pop();
    cursor = match.index! + match[0].length;
  }
  const tail = source.slice(cursor);
  if (MARKER.test(tail)) throw new ConfirmationTemplateError('Invalid conditional marker.');
  if (stack.length) throw new ConfirmationTemplateError('A condition is missing its end marker.');
  return output + tail;
}

/** For the template editors' save: a conditional template must parse and use only known variables. */
export function validateConfirmationTemplate(subject: string, body: string): void {
  if (subject.length > 1000 || body.length > 250000) throw new ConfirmationTemplateError('Template is too large.');
  if (!isConditionalConfirmationTemplate(subject, body)) return; // older free-form templates stay as they are
  sections(subject, {});
  sections(body, {});
  for (const m of (subject + body).matchAll(/\{([A-Z][A-Z0-9_]*)\}/g)) {
    if (!CONFIRMATION_VARIABLES.includes(m[1] as typeof CONFIRMATION_VARIABLES[number]))
      throw new ConfirmationTemplateError(`Unknown variable: ${m[1]}`);
  }
}

export function classTypeOf(classType?: string | null): 'Physical' | 'Virtual' | 'Hybrid' {
  const t = String(classType || '').trim().toLowerCase();
  return t === 'virtual' ? 'Virtual' : t === 'hybrid' ? 'Hybrid' : 'Physical';
}

/** Only an https link without spaces or quotes may become a "Join" button. */
export function safeMeetLink(link?: string | null): string {
  const l = String(link || '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(l) ? l : '';
}

export function renderConfirmationEmail(subject: string, rawBody: string, v: ConfirmationValues) {
  const classType = classTypeOf(v.classType);
  const meetLink = safeMeetLink(v.meetLink);
  const funded = /^TGS-\S+$/i.test(String(v.courseCode || '').trim());
  const arrival = v.learnerArrival && funded ? arrivalNote(v.courseStartTime, classType) : '';
  const body = arrival ? withArrivalNote(rawBody) : rawBody;
  const values: Record<string, string> = {
    STUDENT_NAME: v.studentName || '', COURSE_NAME: v.courseName || '',
    COURSE_CODE: v.displayCourseCode || v.courseCode || '', COURSE_RUN_CODE: v.courseRunCode || '',
    COURSE_DATES: v.courseDates || '', COURSE_START_DATE: v.courseStartDate || '',
    COURSE_START_TIME: v.courseStartTime || '', COURSE_TIME: classTimeRange(v.courseStartTime, v.courseEndTime),
    COURSE_VENUE: v.courseVenue || '', CLASS_TYPE: `${classType} class`, MEET_LINK: meetLink,
    COMPANY_NAME: v.companyName || 'Training Provider', COMPANY_SHORT_NAME: v.companyShortName || v.companyName || 'Training Provider',
    COMPANY_WEBSITE: v.companyWebsite || '', COMPANY_EMAIL: v.companyEmail || '', COMPANY_PHONE: v.companyPhone || '',
    TRAINER_NAME: v.trainerName || 'Trainer', TRAINER_EMAIL: v.trainerEmail || '', LEARNER_COUNT: v.learnerCount == null ? '' : String(v.learnerCount),
    SITE_URL: v.siteUrl || '', ARRIVAL_NOTE: arrival,
  };
  // The trainer's class routine (lib/email/trainerClassRoutine.ts) is HTML built by the code, never data,
  // so it is inserted as it is; every other value is escaped in an HTML template.
  // So are the Trainer Class Confirmation's responsibilities and app badges (trainerConfirmationDuties.ts).
  const routine = renderTrainerClassRoutineHtml();
  const duties = body.includes(`{${TRAINER_DUTIES_VARIABLE}}`)
    ? renderTrainerDutiesHtml({ mobileAppIosUrl: v.mobileAppIosUrl, mobileAppAndroidUrl: v.mobileAppAndroidUrl, mobileAppName: v.mobileAppName, siteUrl: v.siteUrl })
    : '';
  const fill = (source: string, html: boolean) => source.replace(/\{([A-Z][A-Z0-9_]*)\}/g,
    (all, key) => key === TRAINER_CLASS_ROUTINE_VARIABLE ? routine
      : key === TRAINER_DUTIES_VARIABLE ? duties
      : Object.hasOwn(values, key) ? (html ? escapeHtml(values[key]) : values[key]) : all);

  if (!isConditionalConfirmationTemplate(subject, body)) {
    // Unchanged behaviour for every template saved before sections existed.
    const text = fill(body, false);
    const isHtml = /<[a-z][\s\S]*>/i.test(fill(body.split(`{${TRAINER_CLASS_ROUTINE_VARIABLE}}`).join('').split(`{${TRAINER_DUTIES_VARIABLE}}`).join(''), false));
    return {
      conditional: false,
      subject: fill(subject, false).replace(/[\r\n]+/g, ' ').trim(),
      html: `<div style="font-family: Arial, sans-serif; color: #333;">${isHtml ? text : text.split('\n').map(line => line.trim() ? `<p style="margin:0 0 2px 0;">${line}</p>` : '<br/>').join('\n')}</div>`,
    };
  }

  validateConfirmationTemplate(subject, body);
  const venueIsTenant = v.venueIsTenant !== false;
  const flags: Record<Condition, boolean> = {
    FUNDED: funded, NOT_FUNDED: !funded,
    PHYSICAL: classType === 'Physical', VIRTUAL: classType === 'Virtual', HYBRID: classType === 'Hybrid',
    IN_PERSON: classType !== 'Virtual', ONLINE: classType !== 'Physical',
    HAS_MEET_LINK: !!meetLink, NO_MEET_LINK: !meetLink,
    TENANT_VENUE: venueIsTenant, OTHER_VENUE: !venueIsTenant,
  };
  // Sections first, then one pass of values, so inserted data cannot add markers or variables.
  return {
    conditional: true,
    subject: fill(sections(subject, flags), false).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim(),
    html: `<div style="font-family: Arial, sans-serif; color: #333;">${fill(sections(body, flags), true)}</div>`,
  };
}

/** Sample class for previews and test emails. */
export function confirmationSample(kind: 'physical' | 'virtual' | 'other', company: Partial<ConfirmationValues> = {}): ConfirmationValues {
  return {
    studentName: 'Example Learner',
    courseName: kind === 'other' ? 'Example Non-WSQ Course' : 'Agentic AI for Video Creation',
    courseCode: kind === 'other' ? 'C251' : 'TGS-SAMPLE', courseRunCode: kind === 'other' ? 'C000000' : 'SAMPLE',
    courseDates: '14 Dec 2026 - 15 Dec 2026', courseStartDate: '14 Dec 2026',
    courseStartTime: '09:30', courseEndTime: '18:30',
    classType: kind === 'virtual' ? 'Virtual' : 'Physical',
    meetLink: kind === 'virtual' ? 'https://meet.google.com/abc-defg-hij' : '',
    trainerName: 'Example Trainer', trainerEmail: 'trainer@example.com',
    learnerArrival: true, venueIsTenant: true,
    ...company,
  };
}
