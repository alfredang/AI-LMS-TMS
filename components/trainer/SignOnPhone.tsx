import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, IconName } from '../ui/Icon';

/**
 * "Sign on your phone" pieces (rule: lib/assessment/signOnPhoneRule.ts).
 *
 * QR codes are drawn in the browser (qrcode package), never by an outside QR
 * service: a sign-on-phone link stands for the person who showed it.
 */

/**
 * A QR code for `text`, drawn locally. With `href` the code is also a link:
 * someone already on their phone (who cannot scan their own screen) taps it
 * to open the same page there.
 */
export const QrImage: React.FC<{ text: string; size?: number | string; alt: string; className?: string; href?: string }> = ({ text, size = 200, alt, className = '', href }) => {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    import('qrcode')
      .then(QR => QR.toDataURL(text, { errorCorrectionLevel: 'M', margin: 1, width: 600 }))
      .then(url => { if (!stop) setSrc(url); })
      .catch(() => { if (!stop) setSrc(null); });
    return () => { stop = true; };
  }, [text]);
  const dim = typeof size === 'number' ? `${size}px` : size;
  const box = `bg-white p-2 rounded-lg inline-flex items-center justify-center ${className}`; // design-tokens-allow
  const inner = src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />
  ) : (
    <Icon name={IconName.Spinner} className="w-6 h-6 animate-spin text-muted" />
  );
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title="Scan with your phone, or tap / click to sign on this device"
        className={`${box} cursor-pointer hover:ring-2 hover:ring-primary transition-shadow`}
        style={{ width: dim, height: dim }}
      >
        {inner}
      </a>
    );
  }
  return <div className={box} style={{ width: dim, height: dim }}>{inner}</div>;
};

/** "Open on this device" under a QR code, for someone already on their phone. */
export const OpenHereLink: React.FC<{ href: string; label?: string }> = ({ href, label = 'On your phone already? Tap here to sign' }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
  >
    <Icon name={IconName.Edit} className="w-3.5 h-3.5" />
    {label}
  </a>
);

interface TicketStatus {
  expired: boolean;
  expiresAt: string;
  signatureSavedAt: string | null;
  lastSignedAt: string | null;
  signedCount: number;
}

/**
 * Issues a sign-on-phone ticket for the signed-in user and shows it as a QR
 * code, then watches it: `onSignatureSaved` fires when the phone saves the
 * signature, `onRecordSigned` each time it signs a record.
 */
export const SignOnPhonePanel: React.FC<{
  kind: 'assessor' | 'learner';
  courseRunId?: string | null;
  /** What the phone will do, shown under the QR code. */
  hint: string;
  qrSize?: number;
  onSignatureSaved?: () => void;
  onRecordSigned?: (signedCount: number) => void;
}> = ({ kind, courseRunId, hint, qrSize = 200, onSignatureSaved, onRecordSigned }) => {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<TicketStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const savedRef = useRef(onSignatureSaved);
  const signedRef = useRef(onRecordSigned);
  savedRef.current = onSignatureSaved;
  signedRef.current = onRecordSigned;

  useEffect(() => {
    let stop = false;
    setToken(null);
    setError(null);
    setStatus(null);
    fetch('/api/assessments/sign-on-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, ...(courseRunId ? { courseRunId } : {}) }),
    })
      .then(async r => ({ ok: r.ok, j: await r.json().catch(() => null) }))
      .then(({ ok, j }) => {
        if (stop) return;
        if (ok && j?.success && j.t) setToken(j.t);
        else setError(j?.error || 'The QR code could not be made.');
      })
      .catch(() => { if (!stop) setError('The QR code could not be made. Check your connection.'); });
    return () => { stop = true; };
  }, [kind, courseRunId, attempt]);

  // Watch the ticket for what the phone did.
  useEffect(() => {
    if (!token) return;
    let stop = false;
    let seenSaved: string | null = null;
    let seenSigned: string | null = null;
    const check = () => {
      fetch(`/api/assessments/sign-on-phone?t=${encodeURIComponent(token)}`)
        .then(r => (r.ok ? r.json() : null))
        .then(j => {
          if (stop || !j?.success) return;
          const t: TicketStatus = j.ticket;
          setStatus(t);
          if (t.signatureSavedAt && t.signatureSavedAt !== seenSaved) {
            seenSaved = t.signatureSavedAt;
            savedRef.current?.();
          }
          if (t.lastSignedAt && t.lastSignedAt !== seenSigned) {
            seenSigned = t.lastSignedAt;
            signedRef.current?.(t.signedCount);
          }
          if (t.expired) stop = true;
        })
        .catch(() => { /* keep watching */ });
    };
    const timer = setInterval(() => { if (!stop) check(); }, 3000);
    return () => { stop = true; clearInterval(timer); };
  }, [token]);

  const link = token && typeof window !== 'undefined' ? `${window.location.origin}/sign/${encodeURIComponent(token)}` : '';

  return (
    <div className="flex flex-col items-center text-center gap-2">
      {error ? (
        <p className="text-xs text-danger">{error}</p>
      ) : status?.expired ? (
        <div className="flex flex-col items-center gap-2 py-4">
          <p className="text-xs text-muted">This QR code has expired.</p>
          <button type="button" className="btn btn-outline text-xs" onClick={() => setAttempt(a => a + 1)}>New QR code</button>
        </div>
      ) : link ? (
        <>
          <QrImage text={link} size={qrSize} href={link} alt="Scan with your phone to sign there, or tap to sign on this device" />
          <OpenHereLink href={link} />
        </>
      ) : (
        <div style={{ width: qrSize, height: qrSize }} className="flex items-center justify-center">
          <Icon name={IconName.Spinner} className="w-6 h-6 animate-spin text-muted" />
        </div>
      )}
      <p className="text-xs text-on-surface-secondary max-w-xs">{hint}</p>
      {status?.signatureSavedAt && !status.lastSignedAt && (
        <p className="text-xs font-medium text-success flex items-center gap-1">
          <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" /> Signature received from your phone
        </p>
      )}
      {status?.lastSignedAt && (
        <p className="text-xs font-medium text-success flex items-center gap-1">
          <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" /> {status.signedCount} record{status.signedCount === 1 ? '' : 's'} signed on your phone
        </p>
      )}
      <p className="text-[11px] text-muted">Works for 30 minutes · camera app or Google Lens</p>
    </div>
  );
};

/** Full-screen QR overlay for the classroom / shared screen. */
export const QrOverlay: React.FC<{
  title: string;
  subtitle: string;
  link: string;
  footer?: React.ReactNode;
  onClose: () => void;
}> = ({ title, subtitle, link, footer, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const qrSize = 'min(60vh, 84vw)';
  return createPortal(
    <div
      className="fixed inset-0 z-[1000] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out" // design-tokens-allow
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-4 right-4 p-2 rounded-full text-white bg-white/10 hover:bg-white/25 transition-colors" // design-tokens-allow
        aria-label="Close"
      >
        <Icon name={IconName.Close} className="w-7 h-7" />
      </button>
      <div className="flex flex-col items-center min-w-0" onClick={e => e.stopPropagation()}>
        <h2 className="text-xl md:text-4xl font-bold mb-1 text-green-300 text-center">{title}</h2>
        <p className="mb-4 text-sm md:text-xl text-white text-center">{subtitle}</p>{/* design-tokens-allow */}
        <QrImage text={link} size={qrSize} href={link} alt={title} className="p-3 md:p-5 rounded-2xl" />
        {footer && <div className="mt-4 text-base md:text-2xl text-white font-medium text-center">{footer}</div>}{/* design-tokens-allow */}
        <a href={link} target="_blank" rel="noopener noreferrer" className="mt-1 text-xs md:text-sm text-muted hover:underline break-all text-center" style={{ maxWidth: qrSize }}>{link}</a>
      </div>
    </div>,
    document.body
  );
};
