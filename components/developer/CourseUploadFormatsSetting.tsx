import React, { useCallback, useEffect, useState } from 'react';
import { UPLOAD_FORMATS } from '../../lib/assessment/uploadFormatRule';

/**
 * Course editor → Course Settings → Assessment Upload Formats. The file formats learners may upload
 * for this course's assessments. Has its own Save button: it is not part of "Save Course".
 */
export function CourseUploadFormatsSetting({ courseId }: { courseId: string }) {
  const [formats, setFormats] = useState<string[]>([]);
  const [saved, setSaved] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoaded(false);
    setNote(null);
    try {
      const res = await fetch(`/api/courses/assessment-upload-formats?courseId=${encodeURIComponent(courseId)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error);
      setFormats(json.formats);
      setSaved(json.formats);
      setLoaded(true);
    } catch {
      // Not loaded = not editable, so a failed read can never be saved over the real list.
      setNote({ ok: false, text: 'Could not load the upload formats. Please refresh the page.' });
    }
  }, [courseId]);

  useEffect(() => { load(); }, [load]);

  const toggle = (key: string) => {
    setFormats(formats.includes(key) ? formats.filter(k => k !== key) : [...formats, key]);
    setNote(null);
  };

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch('/api/courses/assessment-upload-formats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId, formats }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setNote({ ok: false, text: json.error || 'Could not save' });
        return;
      }
      setFormats(json.formats);
      setSaved(json.formats);
      setNote({ ok: true, text: 'Saved. It applies to every class of this course.' });
    } catch {
      setNote({ ok: false, text: 'Could not save. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  const dirty = [...formats].sort().join() !== [...saved].sort().join();

  return (
    <div className="mt-3 rounded-md border border-default bg-surface-elevated p-3">
      <p className="text-sm font-semibold text-on-surface">Assessment Upload Formats</p>
      <p className="text-xs text-muted">
        The files learners may upload for an assessment. Assessors sign only .docx, .pages and .pdf; the others are kept as extra evidence.
      </p>
      {loaded && (
        <>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {UPLOAD_FORMATS.map(f => (
              <label key={f.key} className="flex items-center gap-2 text-sm text-on-surface">
                <input type="checkbox" checked={formats.includes(f.key)} onChange={() => toggle(f.key)} className="h-4 w-4" />
                {f.label}
              </label>
            ))}
          </div>
          <button type="button" onClick={save} disabled={busy || !dirty} className="btn btn-primary btn-sm mt-3 disabled:opacity-50">
            {busy ? 'Saving…' : 'Save formats'}
          </button>
        </>
      )}
      {note && <p className={`mt-2 text-xs ${note.ok ? 'text-success' : 'text-danger'}`} role="status">{note.text}</p>}
    </div>
  );
}
