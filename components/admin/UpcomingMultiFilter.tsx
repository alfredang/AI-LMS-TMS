import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  label: string;
  options: readonly string[];
  value?: string | string[];
  onChange: (value: string[]) => void;
  compact?: boolean;
}

/** Render outside the scrolling table and its clipped, sticky header. Empty means All. */
export default function UpcomingMultiFilter({ label, options, value, onChange, compact }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<React.CSSProperties>();
  const selected = Array.isArray(value) ? value : value ? [value] : [];
  const open = !!position;
  const summary = !selected.length ? 'All' : selected.length === 1 ? selected[0] : selected.length + ' selected';
  const close = () => { setPosition(undefined); button.current?.focus(); };

  function place() {
    const box = button.current?.getBoundingClientRect();
    if (!box) return;
    const above = innerHeight - box.bottom < 220 && box.top > innerHeight - box.bottom;
    setPosition({
      left: Math.max(8, Math.min(box.left, innerWidth - 208)),
      ...(above ? { bottom: innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
      maxHeight: Math.max(80, (above ? box.top : innerHeight - box.bottom) - 12),
    });
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setPosition(undefined);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    panel.current?.querySelector('input')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  return <>
    <button type="button" ref={button} aria-label={'Filter ' + label + ', ' + summary}
      title={selected.join(', ') || 'All'} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => open ? close() : place()}
      className={'flex w-full items-center justify-between gap-2 rounded border bg-surface ' +
        (compact ? 'mt-1 min-w-[7rem] px-1.5 py-1 text-xs ' : 'px-3 py-2 text-sm ') +
        (selected.length ? 'border-primary text-primary' : 'border-default text-on-surface-secondary')}>
      {summary}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
        <path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </button>
    {open && createPortal(
      <div ref={panel} id={id} role="group" aria-label={label} style={position}
        className="fixed z-[1100] w-[200px] overflow-auto rounded-lg border border-default bg-surface p-1.5 text-sm text-on-surface shadow-lg">
        {['All', ...options].map(option => {
          const all = option === 'All';
          const checked = all ? !selected.length : selected.includes(option);
          return <label key={option} className={'flex cursor-pointer items-center gap-2 rounded px-2 py-2 hover:bg-surface-hover ' +
              (all ? 'border-b border-default font-medium' : '')}>
            <input type="checkbox" checked={checked} onChange={() => {
              const next = all ? [] : options.filter(item => item === option ? !checked : selected.includes(item));
              onChange(next);
            }} />
            {option}
          </label>;
        })}
        <button type="button" className="w-full border-t border-default py-2 font-medium text-primary" onClick={close}>Done</button>
      </div>, document.body)}
  </>;
}
