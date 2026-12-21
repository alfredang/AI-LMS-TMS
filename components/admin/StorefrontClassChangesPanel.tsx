import React, { useCallback, useEffect, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import { classChangeStatusLabel, type ClassChangeKind, type ClassChangeStatus } from '@/lib/reschedule/storefrontClassChangeRule';

/**
 * Admin → Reschedule & Cancel → Learner requests: every Class Reschedule Request and Withdrawal
 * Form a learner submitted on the website for a funded class, with what happened
 * (lib/reschedule/storefrontClassChangeRule.ts; data from /api/admin/storefront-class-changes).
 */
interface RequestRow {
  id: string; kind: ClassChangeKind; sourceSite: string; sourceId: string;
  learnerName: string | null; learnerEmail: string | null; learnerPhone: string | null; nricMasked: string | null;
  courseCode: string | null; courseTitle: string | null;
  currentRunId: string | null; currentStart: string | null; targetRunId: string | null; targetStart: string | null;
  orderRef: string | null; netAmountPaid: string | null; sfcClaimed: string | null; refundAmount: string | null;
  reason: string | null; originalDate: string | null; requestedDate: string | null; status: ClassChangeStatus; resultNote: string | null; attempts: number;
  submittedAt: string | null; receivedAt: string;
}

const KIND_TABS: { key: '' | ClassChangeKind; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'reschedule', label: 'Reschedule' },
  { key: 'withdrawal', label: 'Withdrawal' },
];

const fmtWhen = (iso: string | null) => (iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  : '');
const fmtDay = (ymd: string | null) => (ymd
  ? new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric' })
  : '');

const statusChip = (kind: ClassChangeKind, status: ClassChangeStatus) => {
  const cls = status === 'completed' ? 'chip-success' : status === 'failed' ? 'chip-danger' : kind === 'withdrawal' ? 'chip-warning' : 'chip-info';
  return <span className={`chip ${cls}`}>{classChangeStatusLabel(kind, status)}</span>;
};

const StorefrontClassChangesPanel: React.FC = () => {
  const [kind, setKind] = useState<'' | ClassChangeKind>('');
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(getApiUrl(`/api/admin/storefront-class-changes${kind ? `?kind=${kind}` : ''}`));
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Could not load the requests');
      setRows(json.requests || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the requests');
    } finally {
      setLoading(false);
    }
  }, [kind]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="card">
      <div className="card-header flex-wrap">
        <div>
          <h3 className="text-base font-semibold text-on-surface">Learner requests</h3>
          <p className="text-xs text-muted mt-0.5">
            The record of every Class Reschedule Request and Withdrawal Form a learner submitted on the website for a WSQ, CASL or IBF class, with what was done.
            Both are carried out at once. A reschedule moves the learner to the class the website sells for the date asked, on TPGateway, the Admin Calendar and Google Calendar. A withdrawal cancels the TPGateway enrolment and takes the learner off the class. A request that could not be carried out shows the reason: finish it on the Classes tab.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="tabs">
            {KIND_TABS.map((t) => (
              <button key={t.key || 'all'} type="button" onClick={() => setKind(t.key)} className={`tab ${kind === t.key ? 'tab-active' : ''}`}>{t.label}</button>
            ))}
          </div>
          <button type="button" className="btn btn-outline" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        </div>
      </div>

      {error && <div className="m-4 rounded-md bg-danger-bg p-3 text-sm text-danger">{error}</div>}

      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Received</th>
              <th>Request</th>
              <th>Learner</th>
              <th>Course</th>
              <th>Details</th>
              <th>Status</th>
              <th>What happened</th>
            </tr>
          </thead>
          <tbody>
            {!loading && rows.length === 0 && (
              <tr><td colSpan={7} className="text-center text-muted py-8">No learner request recorded yet.</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td className="whitespace-nowrap">
                  {fmtWhen(r.receivedAt)}
                  <div className="text-xs text-muted">{r.sourceSite ? `${r.sourceSite.toUpperCase()} ` : ''}#{r.sourceId}</div>
                </td>
                <td>
                  <span className={`chip ${r.kind === 'reschedule' ? 'chip-info' : 'chip-neutral'}`}>{r.kind === 'reschedule' ? 'Reschedule' : 'Withdrawal'}</span>
                </td>
                <td>
                  <div className="font-medium text-on-surface">{r.learnerName || 'Name not given'}</div>
                  <div className="text-xs text-muted">{r.learnerEmail}</div>
                  {r.learnerPhone && <div className="text-xs text-muted">{r.learnerPhone}</div>}
                  {r.nricMasked && <div className="text-xs text-muted">NRIC {r.nricMasked}</div>}
                </td>
                <td>
                  <div className="text-on-surface">{r.courseTitle || 'Course title not given'}</div>
                  <div className="text-xs text-muted">{r.courseCode}</div>
                </td>
                <td className="text-xs text-on-surface-secondary">
                  {r.kind === 'reschedule' ? (
                    <>
                      <div>From run {r.currentRunId || 'not found'}{r.currentStart ? ` (${fmtDay(r.currentStart)})` : r.originalDate ? ` (${r.originalDate})` : ''}</div>
                      <div>To run {r.targetRunId || 'not found'}{r.targetStart ? ` (${fmtDay(r.targetStart)})` : ''}</div>
                      {r.requestedDate && <div className="text-muted">New date asked: {r.requestedDate}</div>}
                      {r.attempts > 1 && <div className="text-muted">Sent {r.attempts} times</div>}
                    </>
                  ) : (
                    <>
                      {r.orderRef && <div>Order / invoice {r.orderRef}</div>}
                      {r.netAmountPaid && <div>Net paid {r.netAmountPaid}</div>}
                      {r.sfcClaimed && <div>SkillsFuture claimed {r.sfcClaimed}</div>}
                      {r.refundAmount && <div>Refund asked {r.refundAmount}</div>}
                      {r.reason && <div className="mt-1 max-w-xs whitespace-pre-line text-muted">{r.reason}</div>}
                    </>
                  )}
                </td>
                <td className="whitespace-nowrap">{statusChip(r.kind, r.status)}</td>
                <td className="text-xs text-on-surface-secondary max-w-sm">
                  {r.resultNote || (r.kind === 'withdrawal' ? 'Received: not carried out yet.' : 'The move is in progress.')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default StorefrontClassChangesPanel;
