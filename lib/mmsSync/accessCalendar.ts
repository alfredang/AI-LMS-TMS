export function calendarAccessDescription(description: string, classUrl: string): string {
    const origins = new Set(['https://lms-tms.tertiaryinfotech.com']);
    for (const base of [process.env.NEXT_PUBLIC_BASE_URL, process.env.NEXT_PUBLIC_APP_URL]) {
        try { if (base) origins.add(new URL(base).origin); } catch { /* malformed legacy setting is not a rewrite target */ }
    }
    // Replace login-root links only, never TMS acceptance/feedback/admin URLs.
    const clean = description.replace(/\n?\[MMS CLASS ACCESS\][\s\S]*?\[\/MMS CLASS ACCESS\]/g, '')
        .replace(/https?:\/\/[^\s<>"']+/g, value => {
            try { const url = new URL(value); return origins.has(url.origin) && url.pathname === '/' && !url.search && !url.hash ? classUrl : value; }
            catch { return value; }
        });
    return `${clean.trim()}\n\n[MMS CLASS ACCESS]\nClass delivery: MMS\nOpen MMS class: ${classUrl}\n[/MMS CLASS ACCESS]`;
}
