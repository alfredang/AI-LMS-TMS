import { arrivalNote, classTimeRange, withArrivalNote } from '../email/classEmailHoursRule';
import { classTypeOf, safeMeetLink } from '../email/confirmationEmailTemplate';
/** Client-safe courseware rendering shared by the scheduled sender and previews. */
export type CoursewareScenario = 'funded' | 'non-funded' | 'unrecognised';
export const COURSEWARE_SCENARIOS: CoursewareScenario[] = ['funded', 'non-funded', 'unrecognised'];
export const COURSEWARE_CONDITIONS = [
  'FUNDED', 'NON_FUNDED', 'UNRECOGNISED', 'SHOW_FUNDED', 'SHOW_NON_FUNDED',
  'HAS_RUN_CODE', 'NO_RUN_CODE', 'HAS_ATTENDANCE_LINK', 'NO_ATTENDANCE_LINK',
  // Mode of the class (user rule, 2026-12-17): Virtual and Hybrid show the Meet link; Physical and Hybrid
  // show the venue; a Physical class shows no Meet link (its TMS link is only for the trainer to facilitate).
  'PHYSICAL', 'VIRTUAL', 'HYBRID', 'IN_PERSON', 'ONLINE', 'HAS_MEET_LINK', 'NO_MEET_LINK', 'HAS_VENUE', 'NO_VENUE',
  // Where the class is (user rule, 2026-12-18): the tenant's centre, or somewhere else (its own address).
  'TENANT_VENUE', 'OTHER_VENUE',
] as const;
type Condition = typeof COURSEWARE_CONDITIONS[number];
export const COURSEWARE_VARIABLES = [
  'EMAIL_PURPOSE', 'STUDENT_NAME', 'COURSE_NAME', 'COURSE_CODE', 'COURSE_RUN_CODE',
  'COURSE_DATES', 'COURSE_START_DATE', 'COURSE_START_TIME', 'COURSE_TIME', 'COURSE_VENUE',
  'DIGITAL_ATTENDANCE_ID', 'E_ATTENDANCE_URL', 'COMPANY_NAME', 'COMPANY_SHORT_NAME',
  'COMPANY_WEBSITE', 'COMPANY_EMAIL', 'COMPANY_PHONE', 'SITE_URL', 'CLASS_TYPE', 'MEET_LINK', 'ARRIVAL_NOTE',
] as const;
export interface CoursewareValues {
  courseCode: string;
  courseName: string;
  courseRunCode?: string;
  courseDates?: string;
  courseStartDate?: string;
  courseStartTime?: string;
  /** With courseStartTime, fills {COURSE_TIME}, e.g. "9:30 AM - 6:30 PM". */
  courseEndTime?: string;
  courseVenue?: string;
  /** course_run.class_type: Physical (default), Virtual or Hybrid. */
  classType?: string | null;
  /** The class's Google Meet (course_run.virtual_meeting_link); shown only for a Virtual or Hybrid class. */
  meetLink?: string | null;
  studentName?: string;
  attendanceId?: string;
  /** Only the sender may establish this from the funded class record. */
  attendanceVerified?: boolean;
  companyName?: string;
  companyShortName?: string;
  companyWebsite?: string;
  companyEmail?: string;
  companyPhone?: string;
  siteUrl?: string;
  /** A funded class's learner email gets the "Arrival" line (classEmailHoursRule.ts, user rule 2026-12-18). */
  learnerArrival?: boolean;
  /** False when the class is held away from the tenant's centre (classVenueRule.ts isTenantVenue); default true. */
  venueIsTenant?: boolean;
}
export class CoursewareTemplateError extends Error {}
export const escapeCoursewareHtml = (s: string) => s.replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function coursewareScenario(code: unknown): CoursewareScenario {
  const normalized = String(code ?? '').trim().toUpperCase();
  if (/^TGS-\S+$/.test(normalized)) return 'funded';
  if (/^C(?:-\S+|\d[A-Z0-9-]*)$/.test(normalized)) return 'non-funded';
  return 'unrecognised';
}
export function isConditionalCoursewareTemplate(body: string): boolean {
  return /<!--\s*cw:/i.test(body);
}

/** Limited HTML-comment blocks; no expression evaluation or template execution. */
function blocks(source: string, flags: Partial<Record<Condition, boolean>>): string {
  const marker = /<!--\s*cw:(?:if\s+([A-Z_]+)|(end))\s*-->/g;
  const stack: boolean[] = [];
  let output = '', cursor = 0;
  for (const match of source.matchAll(marker)) {
    const chunk = source.slice(cursor, match.index);
    if (/<!--\s*cw:/i.test(chunk)) throw new CoursewareTemplateError('Invalid courseware conditional marker.');
    if (stack.every(Boolean)) output += chunk;
    if (match[1]) {
      if (!COURSEWARE_CONDITIONS.includes(match[1] as Condition)) throw new CoursewareTemplateError(`Unknown courseware condition: ${match[1]}`);
      if (stack.length >= 12) throw new CoursewareTemplateError('Courseware conditions are nested too deeply.');
      stack.push(!!flags[match[1] as Condition]);
    } else if (!stack.length) throw new CoursewareTemplateError('Courseware end marker has no opening condition.');
    else stack.pop();
    cursor = match.index! + match[0].length;
  }
  const tail = source.slice(cursor);
  if (/<!--\s*cw:/i.test(tail)) throw new CoursewareTemplateError('Invalid courseware conditional marker.');
  if (stack.length) throw new CoursewareTemplateError('Courseware condition is missing its end marker.');
  return output + tail;
}
export function validateCoursewareTemplate(subject: string, body: string): void {
  if (subject.length > 1000 || body.length > 250000) throw new CoursewareTemplateError('Courseware template is too large.');
  // The subject may branch on the same conditions as the body, so one template can title each scenario.
  blocks(subject, {});
  blocks(body, {});
  // Preserve old ordinary HTML, including historical third-party placeholders.
  if (isConditionalCoursewareTemplate(body)) {
    for (const m of (subject + body).matchAll(/\{([A-Z][A-Z0-9_]*)\}/g)) {
      if (!COURSEWARE_VARIABLES.includes(m[1] as typeof COURSEWARE_VARIABLES[number]))
        throw new CoursewareTemplateError(`Unknown courseware variable: ${m[1]}`);
    }
  }
}
export function coursewareDates(start: string, end?: string): string {
  return !end || start === end ? start : `${start} - ${end}`;
}
export function renderCoursewareEmail(subject: string, rawBody: string, data: CoursewareValues) {
  const scenario = coursewareScenario(data.courseCode);
  const arrival = data.learnerArrival && scenario === 'funded' ? arrivalNote(data.courseStartTime, data.classType) : '';
  const body = arrival ? withArrivalNote(rawBody) : rawBody;
  validateCoursewareTemplate(subject, body);
  const runCode = String(data.courseRunCode || '').trim();
  const attendanceId = String(data.attendanceId || '').trim();
  // A C-code/MMS identifier must never become an SWDA attendance link.
  const attendanceUrl = scenario !== 'non-funded' && data.attendanceVerified && /^[1-9]\d{3,11}$/.test(attendanceId)
    ? `https://www.myskillsfuture.gov.sg/api/take-attendance/${attendanceId}` : '';
  const classType = classTypeOf(data.classType);
  // A Physical class never carries the Meet link into a learner email, whatever is stored.
  const meetLink = classType === 'Physical' ? '' : safeMeetLink(data.meetLink);
  const venue = String(data.courseVenue || '').trim();
  const flags: Record<Condition, boolean> = {
    FUNDED: scenario === 'funded', NON_FUNDED: scenario === 'non-funded', UNRECOGNISED: scenario === 'unrecognised',
    SHOW_FUNDED: scenario !== 'non-funded', SHOW_NON_FUNDED: scenario !== 'funded',
    HAS_RUN_CODE: !!runCode, NO_RUN_CODE: !runCode,
    HAS_ATTENDANCE_LINK: !!attendanceUrl, NO_ATTENDANCE_LINK: !attendanceUrl,
    PHYSICAL: classType === 'Physical', VIRTUAL: classType === 'Virtual', HYBRID: classType === 'Hybrid',
    IN_PERSON: classType !== 'Virtual', ONLINE: classType !== 'Physical',
    HAS_MEET_LINK: !!meetLink, NO_MEET_LINK: !meetLink, HAS_VENUE: !!venue, NO_VENUE: !venue,
    TENANT_VENUE: data.venueIsTenant !== false, OTHER_VENUE: data.venueIsTenant === false,
  };
  const values: Record<string, string> = {
    EMAIL_PURPOSE: scenario === 'funded' ? 'Course Materials, Attendance and WSQ Assessment'
      : scenario === 'non-funded' ? 'Course Materials and Class Access' : 'Course Materials and Login Guidance',
    STUDENT_NAME: data.studentName || '', COURSE_NAME: data.courseName,
    COURSE_CODE: data.courseCode || 'Please confirm with your trainer', COURSE_RUN_CODE: runCode || 'Please confirm with your trainer',
    COURSE_DATES: data.courseDates || '', COURSE_START_DATE: data.courseStartDate || '',
    COURSE_START_TIME: data.courseStartTime || '', COURSE_TIME: classTimeRange(data.courseStartTime, data.courseEndTime),
    COURSE_VENUE: venue, CLASS_TYPE: `${classType} class`, MEET_LINK: meetLink,
    DIGITAL_ATTENDANCE_ID: attendanceId, E_ATTENDANCE_URL: attendanceUrl,
    COMPANY_NAME: data.companyName || 'Training Provider', COMPANY_SHORT_NAME: data.companyShortName || data.companyName || 'Training Provider',
    COMPANY_WEBSITE: data.companyWebsite || '', COMPANY_EMAIL: data.companyEmail || '', COMPANY_PHONE: data.companyPhone || '', SITE_URL: data.siteUrl || '', ARRIVAL_NOTE: arrival,
  };
  // Resolve conditions BEFORE values. Replacement is single-pass, so inserted data cannot introduce executable markers or variables.
  const htmlSource = /<[a-z][\s\S]*>/i.test(body);
  const replace = (source: string, html: boolean) => source.replace(/\{([A-Z][A-Z0-9_]*)\}/g,
    (all, key) => Object.hasOwn(values, key) ? (html ? escapeCoursewareHtml(values[key]) : values[key]) : all);
  const renderedBody = replace(blocks(body, flags), htmlSource);
  const html = `<div style="font-family:Arial,sans-serif;color:#333;">${htmlSource ? renderedBody : escapeCoursewareHtml(renderedBody).replace(/\r\n|\r|\n/g, '<br>')}</div>`;
  return { scenario, subject: replace(blocks(subject, flags), false).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim(), html, body: renderedBody };
}
export function coursewareSample(scenario: CoursewareScenario, company: Partial<CoursewareValues> = {}): CoursewareValues {
  return {
    courseName: scenario === 'funded' ? 'Multi AI Agents Workflow for Content Creation'
      : scenario === 'non-funded' ? 'Microsoft 365 Administrator Training (MS-102)' : 'Example Training Course',
    courseCode: scenario === 'funded' ? 'TGS-SAMPLE' : scenario === 'non-funded' ? 'C251' : 'EXAMPLE-UNCONFIRMED',
    courseRunCode: 'SAMPLE-ONLY', courseDates: 'Sample class dates', classType: 'Hybrid',
    courseVenue: 'Sample venue', meetLink: 'https://meet.google.com/abc-defg-hij', courseStartTime: '09:30', courseEndTime: '18:30', studentName: 'Example Learner',
    attendanceVerified: false, companyName: 'Training Provider', learnerArrival: true, ...company,
  };
}
