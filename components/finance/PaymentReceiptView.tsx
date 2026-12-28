import React, { useCallback, useEffect, useState } from 'react';
import { invoicePaidLabel } from '@lib/finance/paymentReceiptRule';

/**
 * Finance → Invoices → Receipt, and Admin → Enrolment → Receipt (Receipt Agentic Flow; rule
 * lib/finance/paymentReceiptRule.ts, API /api/finance/payment-receipts). Each learner invoice has a Paid
 * button: the QuickBooks receipt is emailed to the learner and added to their Billing History.
 */
interface Receipt {
  id: string; receiptNo: string; amount: number; paymentDate: string | null; source: string; recordedPayment: boolean;
  markedBy: string | null; emailedAt: string | null; emailedTo: string | null; emailError: string | null; link: string | null;
}
interface Invoice {
  id: string; invoiceNo: string | null; enrolmentId: string | null; learnerName: string | null; learnerEmail: string | null;
  courseCode: string | null; invoicedAt: string; receipts: Receipt[];
}
interface Confirm { invoice: Invoice; balance: number; total: number; date: string; reference: string }
interface CheckItem { receiptNo: string; invoiceNo: string | null; learner: string; amount: number; email: string; note?: string; detail?: string }
interface CheckResult { dryRun: boolean; from: string | null; paymentsRead: number; matched: number; sent: number; failed: number; waiting: number; items: CheckItem[] }

const money = (v: number) => `S$${Number(v || 0).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (v: string | null) => {
  if (!v) return '-';
  const d = new Date(v.length === 10 ? `${v}T00:00:00+08:00` : v);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' });
};
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const EMAIL_WORD: Record<string, string> = {
  sent: 'receipt emailed', already_sent: 'receipt was already emailed', no_email: 'no learner email, so it is on Billing History only',
  failed: 'the email failed', would_send: 'will be emailed',
};

const PaymentReceiptView: React.FC = () => {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);

  const load = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/finance/payment-receipts?search=${encodeURIComponent(q)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Could not load the invoices');
      setInvoices(json.invoices);
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'Could not load the invoices' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(search); }, 300);
    return () => clearTimeout(t);
  }, [load, search]);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/finance/payment-receipts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { res, json: await res.json().catch(() => ({})) };
  };

  const markPaid = async (invoice: Invoice, record?: Confirm) => {
    setBusy(invoice.id);
    setMessage(null);
    try {
      const { res, json } = await post({
        action: 'mark-paid', invoiceJobId: invoice.id,
        ...(record ? { recordPayment: true, paymentDate: record.date, reference: record.reference } : {}),
      });
      if (json.needsPayment) {
        setConfirm({ invoice, balance: json.balance, total: json.total, date: today(), reference: '' });
        return;
      }
      if (!res.ok || !json.success) throw new Error(json.error || 'The invoice could not be marked paid');
      setConfirm(null);
      const words = (json.receipts as { receiptNo: string; email: string; detail?: string }[])
        .map((r) => `${r.receiptNo}: ${EMAIL_WORD[r.email] || r.email}${r.email === 'failed' && r.detail ? ` (${r.detail})` : ''}`).join('; ');
      const failed = (json.receipts as { email: string }[]).some((r) => r.email === 'failed');
      setMessage({
        type: failed ? 'error' : 'success',
        text: `Invoice ${invoice.invoiceNo || ''} is paid${json.recorded ? ' (payment recorded in QuickBooks)' : ' (payment found in QuickBooks)'}. ${words}. The receipt is on the learner's Billing History.`,
      });
      await load(search);
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'The invoice could not be marked paid' });
    } finally {
      setBusy(null);
    }
  };

  const resend = async (receipt: Receipt) => {
    setBusy(receipt.id);
    setMessage(null);
    try {
      const { res, json } = await post({ action: 'resend', receiptId: receipt.id });
      if (!res.ok || !json.success) throw new Error(json.error || 'The receipt was not sent');
      setMessage({ type: 'success', text: `Receipt ${receipt.receiptNo} emailed to ${json.receipt?.emailedTo || 'the learner'}.` });
      await load(search);
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'The receipt was not sent' });
    } finally {
      setBusy(null);
    }
  };

  const runCheck = async (dryRun: boolean) => {
    setBusy('check');
    setMessage(null);
    try {
      const { res, json } = await post({ action: 'check', dryRun });
      if (!res.ok || !json.success) throw new Error(json.error || 'QuickBooks could not be checked');
      setCheck(json as CheckResult);
      if (!dryRun) await load(search);
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'QuickBooks could not be checked' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="page-title">Receipt</h2>
        <p className="mt-1 text-sm text-muted">
          When a learner has paid their invoice, press <strong>Paid</strong>. The TMS takes the payment receipt from QuickBooks, emails it to the
          learner (Cc the Finance team) and adds it to the learner&apos;s Billing History. Payments already recorded in QuickBooks are also picked up
          by the Scheduler job Check Invoice Payments and Send Receipts when it is switched on.
        </p>
      </div>

      {message && (
        <div role="status" className={`rounded-md border px-4 py-2 text-sm ${message.type === 'success' ? 'border-success bg-success-bg text-success' : 'border-danger bg-danger-bg text-danger'}`}>
          {message.text}
        </div>
      )}

      <div className="card">
        <div className="card-header flex flex-wrap items-center gap-3">
          <h3 className="text-lg font-semibold text-on-surface">Check payments in QuickBooks</h3>
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" className="btn btn-outline" disabled={busy !== null} onClick={() => runCheck(true)}>
              {busy === 'check' ? 'Checking…' : 'Preview'}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy !== null || !check?.dryRun || check.sent === 0} onClick={() => runCheck(false)}
              title={!check?.dryRun ? 'Preview first' : undefined}>
              Send receipts
            </button>
          </div>
        </div>
        <div className="p-4 text-sm text-on-surface-secondary">
          {!check ? (
            <p>Preview reads the payments QuickBooks changed in the last 7 days and lists the receipts that would be sent. Nothing is sent until you press Send receipts.</p>
          ) : (
            <div className="space-y-2">
              <p className="text-on-surface">
                {check.paymentsRead} payment{check.paymentsRead === 1 ? '' : 's'} read, {check.matched} on a learner invoice:{' '}
                <strong>{check.sent}</strong> receipt{check.sent === 1 ? '' : 's'} {check.dryRun ? 'would be sent' : 'sent'}
                {check.failed ? `, ${check.failed} failed` : ''}{check.waiting ? `, ${check.waiting} left for staff` : ''}.
                {check.from ? ` Payments dated before ${day(check.from)} are left for the Paid button.` : ''}
              </p>
              {check.items.length > 0 && (
                <ul className="space-y-1">
                  {check.items.map((i, n) => (
                    <li key={`${i.receiptNo}-${n}`}>
                      <span className="font-mono text-on-surface">{i.invoiceNo || i.receiptNo}</span> · {i.learner || 'learner'} · {money(i.amount)} ·{' '}
                      {i.note || `${EMAIL_WORD[i.email] || i.email}${i.detail ? `: ${i.detail}` : ''}`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="card-header flex flex-wrap items-center gap-3">
          <h3 className="text-lg font-semibold text-on-surface">Learner invoices</h3>
          <label htmlFor="receipt-search" className="sr-only">Search invoices</label>
          <input id="receipt-search" className="input ml-auto w-full max-w-sm" placeholder="Search invoice, learner, email or enrolment ID"
            value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Invoice</th><th>Learner</th><th>Course</th><th>Invoiced</th><th>Payment</th><th>Receipt</th><th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="text-center text-muted">Loading…</td></tr>
              ) : invoices.length === 0 ? (
                <tr><td colSpan={7} className="text-center text-muted">No learner invoice{search ? ' matches the search' : ' has been made yet'}.</td></tr>
              ) : invoices.map((inv) => {
                const label = invoicePaidLabel({ receipts: inv.receipts.length, emailed: inv.receipts.filter((r) => r.emailedAt).length });
                return (
                  <tr key={inv.id}>
                    <td className="font-mono text-xs whitespace-nowrap">{inv.invoiceNo || '-'}<div className="text-muted">{inv.enrolmentId}</div></td>
                    <td>{inv.learnerName || '-'}<div className="text-xs text-muted">{inv.learnerEmail}</div></td>
                    <td className="font-mono text-xs">{inv.courseCode || '-'}</td>
                    <td className="whitespace-nowrap text-xs">{day(inv.invoicedAt)}</td>
                    <td><span className={inv.receipts.length ? 'chip-success' : 'chip-neutral'}>{label}</span></td>
                    <td className="text-xs">
                      {inv.receipts.length === 0 ? <span className="text-muted">None yet</span> : inv.receipts.map((r) => (
                        <div key={r.id} className="mb-1">
                          {r.link ? <a className="font-mono text-primary underline" href={r.link} target="_blank" rel="noreferrer">{r.receiptNo}</a> : <span className="font-mono">{r.receiptNo}</span>}
                          {' '}· {money(r.amount)} · {day(r.paymentDate)}
                          <div className="text-muted">
                            {r.emailedAt ? `Emailed ${day(r.emailedAt)} to ${r.emailedTo || 'the learner'}` : r.emailError || 'Not emailed yet'}
                            {r.recordedPayment ? ` · payment recorded by ${r.markedBy || 'staff'}` : ''}
                            {' '}<button type="button" className="text-primary underline disabled:opacity-50" disabled={busy !== null || !r.link} onClick={() => resend(r)}>
                              {busy === r.id ? 'Sending…' : r.emailedAt ? 'Resend' : 'Send'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </td>
                    <td className="text-right">
                      <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => markPaid(inv)}>
                        {busy === inv.id ? 'Checking…' : 'Paid'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4" role="dialog" aria-modal="true" aria-labelledby="receipt-confirm-title">
          <div className="card w-full max-w-lg p-6 space-y-4">
            <h3 id="receipt-confirm-title" className="text-lg font-semibold text-on-surface">Record the payment in QuickBooks?</h3>
            <p className="text-sm text-on-surface-secondary">
              QuickBooks has no payment that settles invoice <strong>{confirm.invoice.invoiceNo}</strong> ({confirm.invoice.learnerName || confirm.invoice.learnerEmail}).
              The open balance is <strong>{money(confirm.balance)}</strong> of {money(confirm.total)}. Confirm only when the learner has paid it: the TMS
              records a payment of {money(confirm.balance)} against the invoice in QuickBooks, then emails the receipt to the learner.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="receipt-date" className="mb-1 block text-sm font-semibold text-on-surface">Payment date</label>
                <input id="receipt-date" type="date" className="input w-full" max={today()} value={confirm.date} onChange={(e) => setConfirm({ ...confirm, date: e.target.value })} />
              </div>
              <div>
                <label htmlFor="receipt-ref" className="mb-1 block text-sm font-semibold text-on-surface">Reference (optional)</label>
                <input id="receipt-ref" className="input w-full" maxLength={21} placeholder="e.g. PayNow reference" value={confirm.reference}
                  onChange={(e) => setConfirm({ ...confirm, reference: e.target.value })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-outline" disabled={busy !== null} onClick={() => setConfirm(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy !== null || !confirm.date} onClick={() => markPaid(confirm.invoice, confirm)}>
                {busy === confirm.invoice.id ? 'Recording…' : `Record ${money(confirm.balance)} and send receipt`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PaymentReceiptView;
