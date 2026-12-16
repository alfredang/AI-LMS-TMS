import { lmsHandlesStorefrontOrder } from '../calendar/oneWayCalendarRule';

/** Deployment cutover scope; independent of the earlier database handover settings. */
export function calendarOwnedCourse(value: unknown): boolean {
    const code = String(value || '').trim().toUpperCase();
    if (!/^C[0-9][A-Z0-9-]*$/.test(code)) return false;
    const scope = (process.env.MMS_CALENDAR_OWNED_COURSES || '').toUpperCase().split(',').map(s => s.trim());
    return scope.includes('C*') || scope.includes(code);
}

export function calendarEventOwnedByMms(description: unknown, ownsCourse: (code: string) => boolean = calendarOwnedCourse): boolean {
    const text = String(description || '').replace(/<[^>]*>/g, ' ').trim();
    if (/\bCourse\s+Code\s*:\s*TGS-/i.test(text)) return false;
    const codes = [...text.matchAll(/\bCourse\s+Code\s*:\s*(C[0-9][A-Z0-9-]*)\b/gi)].map(m => m[1]);
    // The registered Add Orders script also emits a description containing only the course code.
    if (!codes.length && /^C[0-9][A-Z0-9-]*$/i.test(text)) codes.push(text);
    return codes.length > 0 && codes.every(ownsCourse);
}
/** The Master List importer must respect the same C-course boundary as order intake. */
export function skipMmsEventInMasterList(description: unknown): boolean {
    return calendarEventOwnedByMms(description, code => calendarOwnedCourse(code) || !lmsHandlesStorefrontOrder(code));
}
