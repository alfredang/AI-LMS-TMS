import React, { useState } from 'react';
import { authHeader } from '@lib/auth/authHeader';
import type { AiMmsPreview, PreviewRow } from '@lib/payroll/aiMmsAttendancePreview';
import type { ApplyResult } from '@lib/payroll/aiMmsAttendanceApply';

/**
 * Non-WSQ e-attendance from ai-mms (user request, 2026-12-18). Preview first, then the
 * person ticks the pending payouts to fill. The server recomputes every figure; this panel
 * sends only payout IDs.
 */
export default function AiMmsAttendancePanel({ onApplied }: { onApplied: () => void }) {
  const [preview, setPreview] = useState<AiMmsPreview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/payroll/ai-mms-attendance-preview', { headers: { ...authHeader() } });
      const j = await res.json();
      if (!j.success) throw new Error(j.error || 'preview failed');
      setPreview(j.data);
      setPicked(new Set(j.data.rows.filter((r: PreviewRow) => r.outcome === 'matched').map((r: PreviewRow) => r.manualId)));
    } catch (e: any) {
      setError(e?.message || 'preview failed');
    } finally {
      setLoading(false);
    }
  };

  const apply = async () => {
    if (picked.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/payroll/ai-mms-attendance-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader() },
        body: JSON.stringify({ manualIds: Array.from(picked), dryRun: false }),
      });
      const j = await res.json();
      if (!j.success) throw new Error(j.error || 'apply failed');
      setResult(j.data);
      setPreview(null);
      onApplied();
    } catch (e: any) {
      setError(e?.message || 'apply failed');
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const matched = preview?.rows.filter((r) => r.outcome === 'matched') ?? [];

  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-on-surface">Non-WSQ e-attendance from ai-mms</h2>
          <p className="text-xs text-on-surface-secondary">
            Fills the learner count of pending non-WSQ payouts from ai-mms. Tick the classes to fill; nothing changes until you apply.
          </p>
        </div>
        <button onClick={load} disabled={loading} className="btn btn-outline h-9 px-3 text-sm">
          {loading ? 'Checking…' : 'Check ai-mms attendance'}
        </button>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      {result && (
        <p className="text-sm text-success">
          Updated {result.changes.length} payout(s). Skipped {result.skipped.length}.
        </p>
      )}

      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-on-surface-secondary">
            {preview.source.nonWsqClasses} non-WSQ class(es) from ai-mms · {preview.pendingChecked} pending payout(s) checked ·{' '}
            {preview.willChange} would change
          </p>
          {matched.length === 0 ? (
            <p className="text-sm text-on-surface-secondary">No pending non-WSQ payout matches an ai-mms class.</p>
          ) : (
            <table className="table text-sm">
              <thead>
                <tr>
                  <th />
                  <th>Class</th>
                  <th>Trainer</th>
                  <th>End</th>
                  <th className="text-right">Learners now</th>
                  <th className="text-right">ai-mms attended</th>
                </tr>
              </thead>
              <tbody>
                {matched.map((r) => (
                  <tr key={r.manualId}>
                    <td>
                      <input
                        type="checkbox"
                        checked={picked.has(r.manualId)}
                        onChange={() => toggle(r.manualId)}
                        aria-label={`Fill ${r.classTitle}`}
                      />
                    </td>
                    <td>
                      {r.classTitle} <span className="text-on-surface-secondary">{r.courseCode}</span>
                    </td>
                    <td>{r.trainerName}</td>
                    <td>{r.endDate ? r.endDate.slice(0, 10) : '—'}</td>
                    <td className="text-right">{r.oldLearners}</td>
                    <td className="text-right font-semibold">{r.newLearners}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {preview.ambiguous.length > 0 && (
            <p className="text-xs text-warning">
              {preview.ambiguous.length} payout(s) match more than one ai-mms class and are left for a person.
            </p>
          )}
          <p className="text-xs text-on-surface-secondary">{preview.ssgNote}</p>
          {matched.length > 0 && (
            <button onClick={apply} disabled={saving || picked.size === 0} className="btn btn-primary h-9 px-3 text-sm">
              {saving ? 'Applying…' : `Fill ${picked.size} selected`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
