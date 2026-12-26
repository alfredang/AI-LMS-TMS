import { escapeHtml } from './orderIntake/orderIntakeRule';

/** The small page shown in the popup when an outside service returns to the TMS. */
export function oauthResultPage(title: string, message: string, success: boolean): string {
  const color = success ? '#16a34a' : '#dc2626';
  const icon = success ? '&#10004;' : '&#10008;';
  return `<!DOCTYPE html>
<html><head><title>${escapeHtml(title)}</title></head>
<body style="font-family:system-ui;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#0f172a;color:white;margin:0">
  <div style="text-align:center;max-width:560px;padding:40px">
    <div style="font-size:64px;color:${color};margin-bottom:16px">${icon}</div>
    <h1 style="margin:0 0 12px">${escapeHtml(title)}</h1>
    <p style="color:#cbd5e1;line-height:1.6">${escapeHtml(message)}</p>
    <button onclick="window.close()" style="margin-top:24px;padding:10px 24px;background:#2563eb;color:white;border:none;border-radius:8px;font-size:14px;cursor:pointer">Close Window</button>
  </div>
</body></html>`;
}
