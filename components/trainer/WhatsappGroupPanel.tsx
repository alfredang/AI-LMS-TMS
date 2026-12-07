import React, { useCallback, useEffect, useState } from 'react';
import { Icon, IconName } from '../ui/Icon';

const qrSrc = (url: string, size: number) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(url)}`;

/**
 * Class page → WhatsApp Group (trainer and staff). The trainer pastes the group's invite link
 * (WhatsApp → group → Invite via link → Copy link); the panel shows it with its QR code. Learners
 * see the same link and QR on their class page (LearnerWhatsappGroup below) and on the check-in
 * form after their first check-in on Day 1 (lib/class/whatsappGroup.ts, pages/checkin/[token].tsx).
 */
export function WhatsappGroupPanel({ courseRunUuid }: { courseRunUuid: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(false);

  const load = useCallback(async () => {
    if (!courseRunUuid) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/trainer/class-whatsapp-group?courseRunId=${encodeURIComponent(courseRunUuid)}`);
      const j = await res.json();
      if (res.ok && j.success) setLink(j.link || null);
      else setError(j.error || 'Could not load the WhatsApp group link');
    } catch {
      setError('Could not load the WhatsApp group link');
    } finally {
      setLoading(false);
    }
  }, [courseRunUuid]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  const save = async (next: string) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/trainer/class-whatsapp-group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseRunId: courseRunUuid, link: next }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) { setError(j.error || 'Could not save the link'); return; }
      setLink(j.link || null);
      setEditing(false);
    } catch {
      setError('Could not save the link');
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
  };

  if (!courseRunUuid) return <p className="text-xs text-muted italic">Loading class details…</p>;
  if (loading && link === null && !error) return <p className="text-sm text-muted">Loading…</p>;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Learners see this group&apos;s link and QR code on their class page, and on the Manual Attendance check-in form after their first check-in on Day 1.
      </p>

      {link && !editing && (
        <div className="flex flex-col sm:flex-row gap-4 items-center sm:items-start p-3 bg-surface-elevated rounded-md border border-default">
          <button type="button" onClick={() => setZoom(true)} title="Show the QR code full screen" className="flex-shrink-0">
            <img src={qrSrc(link, 320)} alt="QR code of the class WhatsApp group" width={140} height={140} className="rounded border border-default" />
          </button>
          <div className="flex-1 min-w-0 space-y-2 text-center sm:text-left">
            <p className="font-semibold text-on-surface">Class WhatsApp Group</p>
            <a href={link} target="_blank" rel="noopener noreferrer" className="block text-sm text-primary underline break-all">{link}</a>
            <div className="flex flex-wrap gap-2 justify-center sm:justify-start">
              <button type="button" onClick={() => setZoom(true)} className="btn btn-primary text-sm">Show QR</button>
              <button type="button" onClick={copy} className="btn btn-outline text-sm">{copied ? 'Copied' : 'Copy link'}</button>
              <button type="button" onClick={() => { setValue(link); setError(null); setEditing(true); }} className="btn btn-ghost text-sm">Edit</button>
            </div>
          </div>
        </div>
      )}

      {!link && !editing && (
        <button
          type="button"
          onClick={() => { setValue(''); setError(null); setEditing(true); }}
          className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
        >
          <Icon name={IconName.Edit} className="w-4 h-4" />
          Add WhatsApp group link
        </button>
      )}

      {editing && (
        <div>
          <label htmlFor="wa-group-link" className="block text-xs font-semibold text-on-surface-secondary mb-1">
            WhatsApp group invite link
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="wa-group-link"
              type="url"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !saving) save(value); }}
              placeholder="https://chat.whatsapp.com/…"
              disabled={saving}
              autoFocus
              className="input flex-1 min-w-0"
            />
            <div className="flex gap-2">
              <button type="button" onClick={() => save(value)} disabled={saving} className="btn btn-primary text-sm disabled:opacity-50">
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button type="button" onClick={() => { setEditing(false); setError(null); }} disabled={saving} className="btn btn-outline text-sm">
                Cancel
              </button>
            </div>
          </div>
          <p className="mt-1 text-xs text-muted">In WhatsApp: open the group → Invite via link → Copy link.</p>
          {link && (
            <button type="button" onClick={() => save('')} disabled={saving} className="mt-2 text-xs text-danger hover:underline disabled:opacity-50">
              Remove link
            </button>
          )}
        </div>
      )}

      {error && <p className="text-sm text-danger" role="alert">{error}</p>}

      {zoom && link && (
        <div
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 bg-background/95 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Class WhatsApp group QR code"
          onClick={() => setZoom(false)}
        >
          <h2 className="text-3xl font-bold text-on-surface text-center">Join the Class WhatsApp Group</h2>
          <img src={qrSrc(link, 600)} alt="QR code of the class WhatsApp group" className="w-[min(70vh,80vw)] h-auto rounded-xl border border-default shadow-lg" />
          <p className="text-lg text-on-surface-secondary break-all text-center">{link}</p>
          <button type="button" onClick={() => setZoom(false)} className="btn btn-outline">Close</button>
        </div>
      )}
    </div>
  );
}

/**
 * Learner's class page → WhatsApp Group: the class's group (set by the trainer) with a Join button,
 * its QR code and the link. The section always shows on the learner's class page, past classes
 * included; when the trainer has not added a group yet it says so. `wrap` puts the content in the
 * page's own section frame.
 */
export function LearnerWhatsappGroup({ courseRunUuid, wrap }: {
  courseRunUuid: string;
  wrap: (content: React.ReactNode) => React.ReactNode;
}) {
  const [link, setLink] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLink(null);
    setLoaded(false);
    if (!courseRunUuid) return;
    let cancelled = false;
    fetch(`/api/trainer/class-whatsapp-group?courseRunId=${encodeURIComponent(courseRunUuid)}`)
      .then(r => r.json())
      .then(j => { if (!cancelled) setLink(j?.success && j.link ? j.link : null); })
      .catch(() => { if (!cancelled) setLink(null); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [courseRunUuid]);

  if (!link) {
    return (
      <>
        {wrap(
          <p className="text-sm text-muted">
            {loaded || !courseRunUuid
              ? 'Your trainer has not added a WhatsApp group for this class yet. When they do, the link and QR code to join it will appear here.'
              : 'Loading…'}
          </p>
        )}
      </>
    );
  }
  return (
    <>
      {wrap(
        <div className="flex flex-col sm:flex-row gap-4 items-center sm:items-start p-3 bg-surface-elevated rounded-md border border-default">
          <img src={qrSrc(link, 320)} alt="QR code of the class WhatsApp group" width={140} height={140} className="rounded border border-default flex-shrink-0" />
          <div className="flex-1 min-w-0 space-y-2 text-center sm:text-left">
            <p className="font-semibold text-on-surface">Class WhatsApp Group</p>
            <p className="text-sm text-on-surface-secondary">Your trainer shares class updates and materials in this group.</p>
            <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-primary text-sm inline-flex">Join WhatsApp Group</a>
            <a href={link} target="_blank" rel="noopener noreferrer" className="block text-sm text-primary underline break-all">{link}</a>
          </div>
        </div>
      )}
    </>
  );
}
