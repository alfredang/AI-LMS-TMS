/**
 * Admin Calendar class popup: how the class's last Google Calendar update went, and a button that compares
 * this one class with Google again (lib/calendar/calendarRecheck.ts).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import type { CalendarCheckState } from '@lib/calendar/stuckCalendarRule';

const sgTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'short' });

function line(check: CalendarCheckState): { text: string; tone: string } {
  switch (check.state) {
    case 'ok': return { text: `Google Calendar matches the class. Last checked ${sgTime(check.checkedAt)}.`, tone: 'text-success' };
    case 'waiting': return { text: check.detail ? `Updating Google Calendar. The last try did not work: ${check.detail}. The TMS is trying again.` : 'Updating Google Calendar…', tone: 'text-info' };
    case 'failed': return { text: `Google Calendar was not updated: ${check.detail}.`, tone: 'text-danger' };
    default: return { text: 'Not checked against Google Calendar yet.', tone: 'text-on-surface-secondary' };
  }
}

export function CalendarCheckPanel({ courseRunUuid, ended }: { courseRunUuid: string; ended?: boolean }) {
  const [check, setCheck] = useState<CalendarCheckState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const url = getApiUrl('/api/admin/calendar-recheck');

  const load = useCallback(async () => {
    const r = await fetch(`${url}?courseRunUuid=${encodeURIComponent(courseRunUuid)}`).then(x => x.json()).catch(() => null);
    if (r?.success) setCheck(r.data);
  }, [url, courseRunUuid]);

  useEffect(() => { setCheck(null); setError(''); void load(); }, [load]);

  // The worker looks every 15 seconds. Follow a running check until it ends.
  const waiting = check?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => { void load(); }, 5000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const start = async () => {
    setBusy(true); setError('');
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseRunUuid }) })
      .then(x => x.json()).catch(() => null);
    if (r?.success) setCheck(r.data); else setError(r?.error || 'The check could not be started. Try again.');
    setBusy(false);
  };

  if (!check) return null;
  const { text, tone } = line(check);
  return (
    <div className="flex flex-col items-start gap-2 mb-3 sm:flex-row sm:justify-between sm:gap-3">
      <div className="text-sm" role="status">
        <p className={tone}>{text}</p>
        {error && <p className="text-danger">{error}</p>}
      </div>
      {!ended && (
        <button type="button" className="btn btn-outline shrink-0" disabled={busy || waiting} onClick={() => void start()}
          title="Compares this class with its Google Calendar event and corrects what differs. Nobody gets an email from Google.">
          {waiting ? 'Checking…' : 'Check Google Calendar'}
        </button>
      )}
    </div>
  );
}
