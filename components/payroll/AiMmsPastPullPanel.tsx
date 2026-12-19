import React, { useState } from 'react';
import { authHeader } from '@lib/auth/authHeader';
import type { AiMmsPullOutcome } from '@lib/payroll/aiMmsPayrollPull';

/**
 * One-off back-fill of every past non-WSQ class from ai-mms (user request, 2026-12-19).
 * Preview first: it shows what would be created. Creating rows needs a second click.
 * The nightly job keeps using the 7-day window after this.
 */
export default function AiMmsPastPullPanel({ onApplied }: { onApplied: () => void }) {
  const [preview, setPreview] = useState<AiMmsPullOutcome | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const call = async (dryRun: boolean): Promise<AiMmsPullOutcome> => {
    const res = await fetch('/api/payroll/ai-mms-pull-past', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ dryRun }),
    });
    const j = await res.json();
    if (!j.success) throw new Error(j.error || 'pull failed');
    return j.data as AiMmsPullOutcome;
  };

  const runPreview = async () => {
    setLoading(true);
    setError(null);
    setDone(null);
    try {
      setPreview(await call(true));
    } catch (e: any) {
      setError(e?.message || 'preview failed');
    } finally {
      setLoading(false);
    }
  };

  const create = async () => {
    if (!window.confirm('Create a pending payout row for every past non-WSQ class listed above? Rows that already exist are skipped.')) return;
    setSaving(true);
    setError(null);
    try {
      const out = await call(false);
      if (out.status === 'skipped') throw new Error(out.reason);
      setDone(`Created ${out.result.created} pending payout(s). Skipped ${out.result.skipped.length}.`);
      setPreview(null);
      onApplied();
    } catch (e: any) {
      setError(e?.message || 'create failed');
    } finally {
      setSaving(false);
    }
  };

  const ran = preview && preview.status === 'ran' ? preview : null;
  const toCreate = ran ? ran.result.rows.filter((r) => r.kind === 'create').length : 0;

  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-on-surface">Pull all past non-WSQ classes from ai-mms</h2>
          <p className="text-xs text-on-surface-secondary">
            One-off: looks at every completed non-WSQ class in ai-mms, not only the last 7 days. Preview first; nothing is created until you confirm.
          </p>
        </div>
        <button onClick={runPreview} disabled={loading || saving} className="btn btn-outline h-9 px-3 text-sm">
          {loading ? 'Checking…' : 'Preview past classes'}
        </button>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}
      {done && <p className="text-sm text-success">{done}</p>}

      {preview && preview.status === 'skipped' && (
        <p className="text-sm text-warning">Not run: {preview.reason}</p>
      )}

      {ran && (
        <div className="space-y-2">
          <p className="text-xs text-on-surface-secondary">
            {ran.fetched} class(es) in ai-mms · {ran.inWindow} non-WSQ and ended · {toCreate} would get a new pending row ·{' '}
            {ran.inWindow - toCreate} skipped (already in payroll or no trainer / no attendance / no price)
          </p>
          {toCreate > 0 && (
            <button onClick={create} disabled={saving} className="btn btn-primary h-9 px-3 text-sm">
              {saving ? 'Creating…' : `Create ${toCreate} pending row(s)`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
