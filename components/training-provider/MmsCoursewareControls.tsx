import React, { useEffect, useState } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { getApiUrl } from '@/lib/urlHelpers';

interface PreviewClass {
    run_id: number; class_id: string; course_code: string; course_title: string; warnings: string[];
    recipients: { name: string; email: string; delivery: string }[];
    invalid_recipients: { name: string; email: string }[];
    preview: { subject: string; html: string };
}
export default function MmsCoursewareControls() {
    const [settings, setSettings] = useState<{ enabled: boolean; configured: boolean; today: string } | null>(null);
    const [date, setDate] = useState('');
    const [classes, setClasses] = useState<PreviewClass[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    async function request(query = '', body?: object) {
        const res = await fetch(getApiUrl(`/api/admin/mms-courseware${query}`), body ? {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        } : undefined);
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'MMS courseware request failed.');
        return data;
    }
    useEffect(() => {
        let active = true;
        request().then(data => { if (active) { setSettings(data); setDate(data.today); } })
            .catch(e => { if (active) setError(e.message); });
        return () => { active = false; };
    }, []);
    async function action(kind: 'preview' | 'settings' | 'send_unsent') {
        setBusy(true); setError(''); setMessage('');
        try {
            if (kind === 'preview') {
                const result = await request(`?date=${encodeURIComponent(date)}`);
                setClasses(result.classes);
                setMessage(`Preview uses the saved template. No emails sent. ${result.classes.length} class(es) start on ${date}.`);
            } else if (kind === 'settings') {
                const result = await request('', { action: 'settings', enabled: !settings?.enabled });
                setSettings(old => old && { ...old, enabled: result.enabled });
                setMessage(result.enabled ? 'MMS roster delivery enabled for the 7:00 AM job.' : 'MMS roster delivery disabled.');
                setClasses(null);
            } else {
                const result = await request('', { action: 'send_unsent' });
                setMessage(`${result.stats.totalSent} sent, ${result.stats.totalSkipped} skipped, ${result.stats.totalErrors} errors. Check the courseware log for delivery details.`);
                setClasses(null);
            }
        } catch (e) { setError(e instanceof Error ? e.message : 'Request failed. Please try again.'); }
        finally { setBusy(false); }
    }
    async function resend(row: PreviewClass, email: string) {
        if (!window.confirm(`Send another courseware email to ${email} for ${row.class_id}? For an uncertain delivery, check Gmail first.`)) return;
        setBusy(true); setError(''); setMessage('');
        try {
            const result = await request('', { action: 'resend', runId: row.run_id, email });
            setMessage(`Resend recorded: ${result.stats.totalSent} sent, ${result.stats.totalErrors} errors. Refresh the preview for delivery status.`);
            setClasses(null);
        } catch (e) { setError(e instanceof Error ? e.message : 'Resend failed.'); }
        finally { setBusy(false); }
    }
    return <Card><section className="p-6 space-y-4" aria-labelledby="mms-courseware-heading" aria-busy={busy}>
        <div className="flex flex-wrap items-start justify-between gap-4">
            <div><h4 id="mms-courseware-heading" className="font-semibold text-on-surface">Non-funded course email delivery</h4>
                <p className="mt-1 text-sm text-muted">At 7:00 AM Singapore time on the first day, use MMS Classes and their learner email rosters. Pending classes are included.</p>
            </div>
            <Button variant="secondary" disabled={busy || !settings || (!settings.enabled && !settings.configured)} onClick={() => action('settings')}>
                {settings?.enabled ? 'Disable MMS delivery' : 'Enable MMS delivery'}
            </Button>
        </div>
        <p className="text-sm text-on-surface-secondary">MMS source: <strong>{settings ? settings.enabled ? 'Enabled' : 'Disabled' : 'Loading'}</strong>
            {settings && !settings.configured && ' — configure the MMS integration before previewing or enabling.'}</p>
        <p className="text-sm text-muted">Before enabling, verify that the older Google Calendar courseware sender is no longer sending this same email.</p>
        <div className="flex flex-wrap items-end gap-3">
            <div><label htmlFor="mms-courseware-date" className="block text-sm font-medium mb-1">Class start date (Singapore)</label>
                <input id="mms-courseware-date" type="date" value={date} onChange={e => { setDate(e.target.value); setClasses(null); }} className="min-h-11 rounded-lg border border-default bg-surface px-3 text-on-surface" /></div>
            <Button variant="secondary" disabled={busy || !date || !settings?.configured} onClick={() => action('preview')}>{busy ? 'Working…' : 'Preview MMS recipients'}</Button>
            <Button disabled={busy || !settings?.enabled || date !== settings.today || classes === null || !classes.some(c => c.recipients.some(p => ['unsent', 'failed', 'pending'].includes(p.delivery)))} onClick={() => action('send_unsent')}>Send today’s unsent emails</Button>
        </div>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {message && <p role="status" className="text-sm text-on-surface-secondary">{message}</p>}
        {classes?.length === 0 && <p className="text-sm text-muted">No MMS non-funded classes start on this date.</p>}
        {classes?.map(row => <details key={row.run_id} className="rounded-lg border border-default p-4">
            <summary className="cursor-pointer font-medium">{row.class_id} · {row.course_code} · {row.course_title} · {row.recipients.length} recipient(s)</summary>
            <div className="mt-4 space-y-3">
                {row.warnings.map((warning, i) => <p key={i} className="text-sm text-warning">{warning}</p>)}
                {row.recipients.length === 0 && <p className="text-sm text-muted">No valid learner email addresses.</p>}
                <ul className="space-y-2 text-sm">{row.recipients.map(p => <li key={p.email} className="flex flex-wrap items-center gap-3">
                    <span>{p.name || 'Learner'} · {p.email} · {p.delivery}</span>
                    {['sent', 'review', 'failed', 'skipped'].includes(p.delivery) && <Button size="sm" variant="secondary" disabled={busy || !settings?.enabled || date !== settings.today} onClick={() => resend(row, p.email)}>Resend email</Button>}
                </li>)}</ul>
                {row.invalid_recipients.length > 0 && <p className="text-sm text-warning">{row.invalid_recipients.length} missing or invalid email address(es) will be skipped.</p>}
                <p className="text-sm font-medium">Subject: {row.preview.subject}</p>
                {/* design-tokens-allow: email preview uses white paper in both themes. */}<iframe title={`Courseware email preview for ${row.class_id}`} sandbox="" referrerPolicy="no-referrer" srcDoc={row.preview.html} className="h-96 w-full rounded border border-default bg-white" />
            </div>
        </details>)}
    </section></Card>;
}
