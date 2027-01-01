import React, { useCallback, useEffect, useState } from 'react';
import { githubRepo, MAX_INSTALLERS, MAX_SOFTWARE, type SoftwareInstaller, type SoftwareItem, type SoftwareView } from '../../lib/course/softwareDownloadRule';

const EMPTY_ROW: SoftwareInstaller = { platform: '', url: '', note: '' };
const newSoftware = (): SoftwareItem => ({
  name: '',
  website: '',
  version: '',
  installers: [{ ...EMPTY_ROW, platform: 'Mac' }, { ...EMPTY_ROW, platform: 'Windows' }],
});

/**
 * Course editor → Course Settings → Software Download. The software this course uses, with a
 * download link per kind of computer. Every class of the course shows it to its learners and
 * trainers after WhatsApp Group. Has its own Save button: it is not part of "Save Course".
 */
export function CourseSoftwareDownloadSetting({ courseId }: { courseId: string }) {
  const [items, setItems] = useState<SoftwareView[]>([]);
  const [saved, setSaved] = useState('[]');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoaded(false);
    setNote(null);
    try {
      const res = await fetch(`/api/courses/software-downloads?courseId=${encodeURIComponent(courseId)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error);
      setItems(json.software);
      setSaved(JSON.stringify(json.software));
      setLoaded(true);
    } catch {
      // Not loaded = not editable, so a failed read can never be saved over the real list.
      setNote({ ok: false, text: 'Could not load the software list. Please refresh the page.' });
    }
  }, [courseId]);

  useEffect(() => { load(); }, [load]);

  const change = (next: SoftwareView[]) => { setItems(next); setNote(null); };
  const setItem = (i: number, patch: Partial<SoftwareItem>) =>
    change(items.map((item, n) => (n === i ? { ...item, ...patch } : item)));
  const setRow = (i: number, r: number, patch: Partial<SoftwareInstaller>) =>
    setItem(i, { installers: items[i].installers.map((row, n) => (n === r ? { ...row, ...patch } : row)) });

  const save = async () => {
    setBusy(true);
    setNote(null);
    // A Mac / Windows row whose link was left empty is not a download.
    const software = items.map(item => ({
      ...item,
      installers: item.installers.filter(row => row.url.trim() || row.note.trim()),
    }));
    try {
      const res = await fetch('/api/courses/software-downloads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId, software }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setNote({ ok: false, text: json.error || 'Could not save' });
        return;
      }
      setItems(json.software);
      setSaved(JSON.stringify(json.software));
      setNote({ ok: true, text: 'Saved. Learners and trainers see it on every class of this course.' });
    } catch {
      setNote({ ok: false, text: 'Could not save. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  const dirty = JSON.stringify(items) !== saved;

  return (
    <div className="mt-3 rounded-md border border-default bg-surface-elevated p-3">
      <p className="text-sm font-semibold text-on-surface">Software Download</p>
      <p className="text-xs text-muted">
        Software learners install for this course. It shows on the class page after WhatsApp Group.
      </p>

      {loaded && (
        <div className="mt-3 space-y-3">
          {items.map((item, i) => (
            <div key={i} className="space-y-3 rounded-md border border-default bg-surface p-3">
              <div className="grid gap-3 sm:grid-cols-[2fr_2fr_1fr]">
                <label className="block text-xs text-on-surface-secondary">
                  Software name
                  <input value={item.name} onChange={e => setItem(i, { name: e.target.value })} className="input mt-1 w-full" />
                </label>
                <label className="block text-xs text-on-surface-secondary">
                  Website (optional)
                  <input type="url" value={item.website} onChange={e => setItem(i, { website: e.target.value })} placeholder="https://" className="input mt-1 w-full" />
                </label>
                <label className="block text-xs text-on-surface-secondary">
                  Version (optional)
                  <input value={item.version} onChange={e => setItem(i, { version: e.target.value })} placeholder="1.4.1" className="input mt-1 w-full" />
                </label>
              </div>
              {githubRepo(item.website) && (
                <p className="text-xs text-muted">
                  The class page shows the latest GitHub release{item.latestVersion ? ` (now ${item.latestVersion})` : ''}. The version you type shows only when GitHub cannot be read.
                </p>
              )}
              {item.installers.map((row, r) => (
                <div key={r} className="grid gap-2 border-t border-default pt-3 sm:grid-cols-[1fr_2fr_2fr_auto] sm:items-end">
                  <label className="block text-xs text-on-surface-secondary">
                    Computer
                    <input value={row.platform} onChange={e => setRow(i, r, { platform: e.target.value })} placeholder="Mac, M1 or newer" className="input mt-1 w-full" />
                  </label>
                  <label className="block text-xs text-on-surface-secondary">
                    Download link
                    <input type="url" value={row.url} onChange={e => setRow(i, r, { url: e.target.value })} placeholder="https://" className="input mt-1 w-full" />
                  </label>
                  <label className="block text-xs text-on-surface-secondary">
                    How to install (optional)
                    <input value={row.note} onChange={e => setRow(i, r, { note: e.target.value })} className="input mt-1 w-full" />
                  </label>
                  <button
                    type="button"
                    onClick={() => setItem(i, { installers: item.installers.filter((_, n) => n !== r) })}
                    aria-label={`Remove the ${row.platform || 'empty'} download`}
                    className="btn btn-ghost btn-sm"
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setItem(i, { installers: [...item.installers, { ...EMPTY_ROW }] })}
                  disabled={item.installers.length >= MAX_INSTALLERS}
                  className="btn btn-outline btn-sm"
                >
                  Add download
                </button>
                <button type="button" onClick={() => change(items.filter((_, n) => n !== i))} className="btn btn-ghost btn-sm text-danger">
                  Remove software
                </button>
              </div>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => change([...items, newSoftware()])} disabled={items.length >= MAX_SOFTWARE} className="btn btn-outline btn-sm">
              Add software
            </button>
            <button type="button" onClick={save} disabled={busy || !dirty} className="btn btn-primary btn-sm disabled:opacity-50">
              {busy ? 'Saving…' : 'Save software'}
            </button>
          </div>
        </div>
      )}
      {note && <p className={`mt-2 text-xs ${note.ok ? 'text-success' : 'text-danger'}`} role="status">{note.text}</p>}
    </div>
  );
}
