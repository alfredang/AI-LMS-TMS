import React, { useCallback, useEffect, useRef } from 'react';

// Finger (or mouse) signature pad for Manual Attendance: the public check-in form and the
// trainer's "Sign as Trainer" dialog on the E-Attendance page. Ink is drawn at device
// resolution on white paper in both themes and read back as a PNG data URL, which the server
// stores (lib/attendance/signatures.ts) and prints on the signed attendance sheet.

export interface SignaturePadHandle {
  clear: () => void;
  /** The drawing as a PNG data URL, or null when too little was drawn to count as a signature. */
  toDataUrl: () => string | null;
}

const SignaturePad: React.FC<{ padRef: React.MutableRefObject<SignaturePadHandle | null>; invalid?: boolean; onInk?: () => void; id?: string; className?: string }> = ({ padRef, invalid = false, onInk, id = 'ci-sig', className = 'h-40' }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ink = useRef(0);
  const last = useRef<{ x: number; y: number } | null>(null);
  const scale = useRef(1);

  // Set the HiDPI transform on every stroke: a browser may reset the 2D context (sleep/wake,
  // GPU reset), and a transform set once at load would then draw at half size.
  const pen = () => {
    const cx = canvas.current!.getContext('2d')!;
    const k = scale.current;
    cx.setTransform(k, 0, 0, k, 0, 0);
    cx.lineWidth = 2.6; cx.lineCap = 'round'; cx.lineJoin = 'round'; cx.strokeStyle = '#0f172a'; cx.fillStyle = '#0f172a';
    return cx;
  };

  const size = useCallback(() => {
    const cv = canvas.current;
    if (!cv) return;
    const r = cv.getBoundingClientRect();
    const k = Math.min(window.devicePixelRatio || 1, 3);
    cv.width = Math.round(r.width * k);
    cv.height = Math.round(r.height * k);
    scale.current = k;
    ink.current = 0;
  }, []);

  useEffect(() => {
    size();
    const onTurn = () => setTimeout(size, 300);
    window.addEventListener('orientationchange', onTurn);
    padRef.current = {
      clear: () => {
        const cv = canvas.current;
        if (!cv) return;
        const cx = cv.getContext('2d')!;
        cx.setTransform(1, 0, 0, 1, 0, 0);
        cx.clearRect(0, 0, cv.width, cv.height);
        ink.current = 0;
      },
      toDataUrl: () => (ink.current >= 40 && canvas.current ? canvas.current.toDataURL('image/png') : null),
    };
    return () => window.removeEventListener('orientationchange', onTurn);
  }, [size, padRef]);

  const pt = (ev: React.PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  return (
    <canvas
      ref={canvas}
      id={id}
      role="img"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-hint`}
      tabIndex={0}
      className={`w-full ${className} rounded-lg border-2 touch-none ${invalid ? 'border-danger' : 'border-strong'}`}
      style={{ background: '#ffffff' }}
      onPointerDown={ev => {
        ev.preventDefault();
        canvas.current!.setPointerCapture(ev.pointerId);
        const p = pt(ev); last.current = p;
        const cx = pen();
        cx.beginPath(); cx.arc(p.x, p.y, 1.2, 0, 2 * Math.PI); cx.fill();
      }}
      onPointerMove={ev => {
        if (!last.current) return;
        ev.preventDefault();
        const p = pt(ev);
        const cx = pen();
        cx.beginPath(); cx.moveTo(last.current.x, last.current.y); cx.lineTo(p.x, p.y); cx.stroke();
        ink.current += Math.abs(p.x - last.current.x) + Math.abs(p.y - last.current.y);
        last.current = p;
        if (ink.current > 40) onInk?.();
      }}
      onPointerUp={() => { last.current = null; }}
      onPointerCancel={() => { last.current = null; }}
      onPointerLeave={() => { last.current = null; }}
    />
  );
};

export default SignaturePad;
