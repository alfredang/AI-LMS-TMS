import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InvoiceBalance, NetFeePayment, NetFeeState } from '../../lib/enrolment/netFeePaymentRule';
import { googleTick, TICK_LEGEND, tickText, type GoogleAnswer, type Tick } from '../../lib/enrolment/enrolmentTicksRule';

/**
 * The ticks before the Cancel column of Upcoming and New Enrolment, their hover tips and the legend above the table
 * (user requests, 2026-12-25). Rule: lib/enrolment/enrolmentTicksRule.ts.
 */
const TONE = {
  success: 'text-success accent-green-600',
  primary: 'text-primary accent-blue-600',
  warning: 'text-warning accent-amber-600',
} as const;

/** One tick. Hover, or Tab to it, to see its key facts (ID, amount, payment status) or why it is off. The tip is drawn on the page, so the table never clips it. */
export const TickCell: React.FC<{
  label: string;
  tick: Tick | null;
  tone: keyof typeof TONE;
  /** Set when staff may tick it by hand. */
  onChange?: (on: boolean) => void;
}> = ({ label, tick, tone, onChange }) => {
  const box = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const shown: Tick = tick || { on: false, facts: [], note: 'Checking Google Calendar…' };
  const tip = tickText(shown);
  const show = () => {
    const r = box.current?.getBoundingClientRect();
    // Kept inside the window: the tip is at most 20rem wide and centred on the tick.
    if (r) setAt({ x: Math.min(Math.max(r.left + r.width / 2, 170), window.innerWidth - 170), y: r.bottom + 6 });
  };
  const hide = () => setAt(null);
  const open = at !== null;
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [open]);
  return (
    <td className="px-2 py-1.5 text-center">
      <span ref={box} className="inline-flex p-1" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
        {tick ? (
          <input
            type="checkbox" checked={tick.on} readOnly={!onChange} onChange={(e) => onChange?.(e.target.checked)}
            aria-label={`${label}: ${tip}`}
            className={`w-3.5 h-3.5 rounded border-strong ${onChange ? 'cursor-pointer' : 'cursor-default'} ${tick.on ? TONE[tone] : ''}`}
          />
        ) : <span className="w-3.5 h-3.5 rounded border border-strong animate-pulse bg-surface-elevated" role="img" aria-label={`${label}: ${tip}`} />}
      </span>
      {at && createPortal(
        <div role="tooltip" style={{ left: at.x, top: at.y }} className="fixed z-50 -translate-x-1/2 w-max max-w-xs rounded-md bg-on-surface text-surface px-2.5 py-1.5 text-xs text-left shadow-lg pointer-events-none break-words">
          {shown.facts.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              {shown.facts.map((f, i) => (
                <React.Fragment key={`${f.label}-${i}`}><dt className="whitespace-nowrap opacity-80">{f.label}</dt><dd className="font-semibold">{f.value}</dd></React.Fragment>
              ))}
            </dl>
          )}
          {shown.note && <p className={shown.facts.length ? 'mt-1' : ''}>{shown.note}</p>}
        </div>,
        document.body)}
    </td>
  );
};

export const TickLegend: React.FC = () => (
  <dl className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-lg border border-default bg-surface px-4 py-2.5 text-xs" aria-label="What the columns mean">
    {TICK_LEGEND.map(({ code, meaning }) => (
      <div key={code} className="flex items-center gap-1.5">
        <dt className="font-semibold text-on-surface">{code}</dt>
        <dd className="text-muted">{meaning}</dd>
      </div>
    ))}
    <p className="text-muted">Hover a tick to see its ID, amount and payment status, or why it is not ticked.</p>
  </dl>
);

const BATCH = 25;

/**
 * The GC ticks, read from Google after the table is on screen, a few classes at a time. A row with no
 * entry yet is still being checked.
 */
export function useGoogleTicks(rows: any[]): Record<string, Tick> {
  const [ticks, setTicks] = useState<Record<string, Tick>>({});
  useEffect(() => {
    let live = true;
    setTicks({});
    const asked = rows
      .map((r) => ({ key: String(r.id), run: String(r.course_run_uuid || r.course_run_id || ''), email: String(r.email || '') }))
      .sort((a, b) => a.run.localeCompare(b.run));   // a class's learners go together, so it is read once
    const unread: GoogleAnswer = { state: 'unknown', missing: [] };
    void (async () => {
      for (let i = 0; live && i < asked.length; i += BATCH) {
        const batch = asked.slice(i, i + BATCH);
        let guests: Record<string, GoogleAnswer> = {};
        try {
          const res = await fetch('/api/admin/enrolment-google-guests', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: batch }),
          });
          guests = (await res.json()).guests || {};
        } catch { /* these rows say Google could not be read */ }
        if (live) setTicks((prev) => ({ ...prev, ...Object.fromEntries(batch.map((r) => [r.key, googleTick(guests[r.key] || unread)])) }));
      }
    })();
    return () => { live = false; };
  }, [rows]);
  return ticks;
}

/** The balance of each row's net fee invoice, read from QuickBooks after the table is on screen. A missing entry is still being read. */
export function useNetFees(rows: any[]): Record<string, InvoiceBalance | null> {
  const [invoices, setInvoices] = useState<Record<string, InvoiceBalance | null>>({});
  useEffect(() => {
    let live = true;
    setInvoices({});
    const ids = Array.from(new Set(rows.map((r) => r.ticks?.net?.invoiceId).filter(Boolean))) as string[];
    void (async () => {
      for (let i = 0; live && i < ids.length; i += 300) {
        const batch = ids.slice(i, i + 300);
        let read: Record<string, InvoiceBalance | null> = {};
        try {
          const res = await fetch('/api/admin/enrolment-net-fees', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoiceIds: batch }),
          });
          read = (await res.json()).invoices || {};
        } catch { /* these rows say QuickBooks could not be read */ }
        if (live) setInvoices((prev) => ({ ...prev, ...Object.fromEntries(batch.map((id) => [id, read[id] || null])) }));
      }
    })();
    return () => { live = false; };
  }, [rows]);
  return invoices;
}

const PAYMENT_CHIP: Record<NetFeeState, string> = {
  paid: 'chip chip-success', part: 'chip chip-warning', unpaid: 'chip chip-danger', none: 'chip chip-neutral', unknown: 'chip chip-neutral',
};

/** Net Fee Payment: the net fee only. SWDA pays the grant and the SkillsFuture Credit after the class. */
export const NetFeeCell: React.FC<{ payment: NetFeePayment }> = ({ payment }) => (
  <td className="px-2 py-1.5 whitespace-nowrap">
    <span className={PAYMENT_CHIP[payment.state]} title={payment.note}>{payment.label}</span>
  </td>
);
