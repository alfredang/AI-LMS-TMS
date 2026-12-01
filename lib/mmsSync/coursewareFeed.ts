import { coursewareScenario } from '../learner/coursewareEmailTemplate';
import type { MmsRuntimeConfig } from './runtimeConfig';

export interface MmsCoursewareClass {
    run_id: number; class_id: string; product_id: number; course_code: string; course_title: string;
    start_date: string; end_date: string; start_time: string | null; end_time: string | null;
    mode: string; virtual_link: string | null; login_url: string; class_url: string | null;
    courseware_available: boolean; warnings: string[]; learners: { name: string; email: string }[];
}
export type CoursewareConnection = Pick<MmsRuntimeConfig, 'enabled' | 'url' | 'apiKey' | 'publicOrigin' | 'providerId' | 'websiteId'>;
export const singaporeDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);
export function validateCoursewareDate(date: unknown): asserts date is string {
    if (typeof date !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
        throw new Error('Select a valid date between 2000 and 2099.');
}
export function coursewareEndpoint(config: CoursewareConnection): URL {
    const url = new URL(config.url);
    const origin = new URL(config.publicOrigin);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!config.enabled || !config.apiKey || (!local && url.protocol !== 'https:') || url.origin !== origin.origin ||
        origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password ||
        url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/courses/api_tms_import'))
        throw new Error('Configure the existing MMS integration and matching participant origin before using its courseware feed.');
    url.pathname = url.pathname.replace(/api_tms_import$/, 'api_tms_courseware');
    return url;
}

function participantUrl(value: unknown, origin: string): string {
    if (typeof value !== 'string') throw new Error('MMS did not return a learner login URL.');
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password || url.search || url.hash ||
        !['/learnerlogin', '/learnerlogin/', '/lmslogin/'].includes(url.pathname)) throw new Error('MMS returned an invalid learner login URL.');
    return url.href;
}

/** Complete, bounded cursor traversal. Redirects never receive the integration key. */
export async function readMmsCourseware(config: CoursewareConnection, date: string, options: { runId?: number; fetch?: typeof fetch } = {}) {
    validateCoursewareDate(date);
    const base = coursewareEndpoint(config), request = options.fetch || fetch;
    const classes: MmsCoursewareClass[] = [], seen = new Set<number>();
    let cursor = 0;
    for (let page = 0; page < 1000; page++) {
        const url = new URL(base);
        url.searchParams.set('start_date', date); url.searchParams.set('limit', '100'); url.searchParams.set('cursor', String(cursor));
        if (options.runId) url.searchParams.set('run_id', String(options.runId));
        let response: Response;
        try { response = await request(url, { headers: { 'x-api-key': config.apiKey }, redirect: 'error', signal: AbortSignal.timeout(30000) }); }
        catch { throw new Error('MMS courseware feed could not be reached. No fallback recipient source was used.'); }
        if (!response.ok) throw new Error(`MMS courseware feed returned HTTP ${response.status}.`);
        const data = await response.json();
        if (data.success !== true || data.source !== 'mms' || data.timezone !== 'Asia/Singapore' || data.start_date !== date ||
            data.provider_id !== config.providerId || data.website_id !== config.websiteId || !Array.isArray(data.classes) || data.classes.length > 100)
            throw new Error('MMS courseware feed returned an invalid or out-of-scope response.');
        let last = cursor;
        for (const row of data.classes) {
            if (!Number.isSafeInteger(row.run_id) || row.run_id <= last || seen.has(row.run_id) ||
                (options.runId && row.run_id !== options.runId) || !/^[A-Z]{1,3}\d{6}$/.test(row.class_id) ||
                coursewareScenario(row.course_code) !== 'non-funded' || row.start_date !== date ||
                typeof row.course_title !== 'string' || !Array.isArray(row.learners) || row.learners.length > 10000 ||
                typeof row.courseware_available !== 'boolean' || !Array.isArray(row.warnings) || row.warnings.some((w: unknown) => typeof w !== 'string'))
                throw new Error('MMS courseware feed contains an invalid class.');
            const login = participantUrl(row.login_url, base.origin);
            // Use the universally supported login entry, not an unverified class deep link.
            classes.push({ ...row, login_url: login, class_url: null, learners: row.learners.map((p: any) => ({
                name: typeof p.name === 'string' ? p.name : '', email: typeof p.email === 'string' ? p.email.trim().toLowerCase() : '',
            })) });
            seen.add(row.run_id); last = row.run_id;
        }
        if (data.next_cursor === null) return classes;
        if (!Number.isSafeInteger(data.next_cursor) || data.next_cursor <= cursor || data.next_cursor !== last || data.classes.length === 0)
            throw new Error('MMS courseware pagination did not advance.');
        cursor = data.next_cursor;
    }
    throw new Error('MMS courseware feed exceeded the pagination limit.');
}

export function coursewareRecipients(row: MmsCoursewareClass) {
    const recipients = new Map<string, { name: string; email: string }>();
    const invalid: { name: string; email: string }[] = [];
    for (const person of row.learners) {
        if (person.email.length > 254 || !/^[^\s@<>;,\r\n]+@[^\s@<>;,\r\n]+\.[^\s@<>;,\r\n]+$/.test(person.email)) invalid.push(person);
        else if (!recipients.has(person.email)) recipients.set(person.email, person);
    }
    return { valid: [...recipients.values()], invalid };
}
