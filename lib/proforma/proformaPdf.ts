import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { ProformaAmounts } from './proformaRule';

/**
 * The proforma invoice PDF, drawn in the TMS (no Google Doc template). One A4 page: the training
 * provider from Company Settings (never hardcoded: multi-tenant), the learner, the class, the fee lines
 * (./proformaRule.ts proformaAmounts) and the net fee the learner pays or claims with SkillsFuture Credit.
 */
export interface ProformaPdfInput {
  number: string;
  issuedOn: string; // e.g. 18 Dec 2026
  validUntil: string;
  provider: { name: string; uen: string; address: string; email: string; website: string; gstNo: string | null };
  learner: { name: string; email: string; nricMasked: string };
  course: { title: string; code: string; runId: string; dates: string };
  amounts: ProformaAmounts;
  notes: string[];
}

const A4: [number, number] = [595.28, 841.89];
const M = 48;
const ink = rgb(0.1, 0.12, 0.16);
const soft = rgb(0.38, 0.42, 0.48);
const rule = rgb(0.82, 0.85, 0.88);
const band = rgb(0.94, 0.96, 0.98);

/** WinAnsi (the standard fonts) cannot draw every character a name may hold. */
const safe = (s: string) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const sgd = (n: number) => `${n < 0 ? '-' : ''}S$${Math.abs(n).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

export async function buildProformaPdf(input: ProformaPdfInput): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Proforma Invoice ${input.number}`);
  doc.setAuthor(safe(input.provider.name));
  const page: PDFPage = doc.addPage(A4);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = A4[0] - 2 * M;
  let y = A4[1] - M;

  const text = (s: string, x: number, yy: number, opts: { f?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {}) =>
    page.drawText(safe(s), { x, y: yy, font: opts.f ?? font, size: opts.size ?? 10, color: opts.color ?? ink });
  const right = (s: string, xr: number, yy: number, opts: { f?: PDFFont; size?: number } = {}) => {
    const f = opts.f ?? font, size = opts.size ?? 10;
    text(s, xr - f.widthOfTextAtSize(safe(s), size), yy, { f, size });
  };
  const para = (s: string, x: number, width: number, size = 9, color = soft, f = font) => {
    for (const l of wrap(s, f, size, width)) { text(l, x, y, { f, size, color }); y -= size + 3.5; }
  };

  // Provider and title.
  text(input.provider.name, M, y, { f: bold, size: 14 });
  right('PROFORMA INVOICE', M + W, y, { f: bold, size: 16 });
  y -= 16;
  const providerLines = [
    input.provider.address,
    [input.provider.uen && `UEN ${input.provider.uen}`, input.provider.gstNo && `GST Reg No. ${input.provider.gstNo}`].filter(Boolean).join('   '),
    [input.provider.email, input.provider.website].filter(Boolean).join('   '),
  ].filter(Boolean) as string[];
  const topY = y;
  for (const l of providerLines) para(l, M, W * 0.58, 9);
  let ry = topY;
  for (const [k, v] of [['Proforma No.', input.number], ['Date', input.issuedOn], ['Valid until', input.validUntil]]) {
    text(k, M + W * 0.64, ry, { size: 9, color: soft });
    right(v, M + W, ry, { f: bold, size: 9 });
    ry -= 13;
  }
  y = Math.min(y, ry) - 14;
  page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 1, color: rule });
  y -= 20;

  // Bill to and class.
  const colY = y;
  text('BILL TO', M, y, { f: bold, size: 8, color: soft }); y -= 14;
  text(input.learner.name, M, y, { f: bold, size: 11 }); y -= 13;
  if (input.learner.nricMasked) { text(`NRIC/FIN ${input.learner.nricMasked}`, M, y, { size: 9, color: soft }); y -= 12; }
  if (input.learner.email) { text(input.learner.email, M, y, { size: 9, color: soft }); y -= 12; }
  const leftEnd = y;
  y = colY;
  const cx = M + W * 0.5;
  text('COURSE', cx, y, { f: bold, size: 8, color: soft }); y -= 14;
  for (const l of wrap(input.course.title, bold, 10, W * 0.5)) { text(l, cx, y, { f: bold, size: 10 }); y -= 13; }
  for (const l of [
    input.course.code && `Course code ${input.course.code}`,
    input.course.runId && `Course run ID ${input.course.runId}`,
    input.course.dates && `Class dates ${input.course.dates}`,
  ].filter(Boolean) as string[]) { text(l, cx, y, { size: 9, color: soft }); y -= 12; }
  y = Math.min(y, leftEnd) - 18;

  // Fee lines.
  page.drawRectangle({ x: M, y: y - 6, width: W, height: 20, color: band });
  text('Description', M + 8, y, { f: bold, size: 9 });
  right('Amount', M + W - 8, y, { f: bold, size: 9 });
  y -= 24;
  for (const line of input.amounts.lines) {
    text(line.description, M + 8, y, { size: 10 });
    right(sgd(line.amount), M + W - 8, y, { size: 10 });
    y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.5, color: rule });
    y -= 14;
  }
  y -= 2;
  page.drawRectangle({ x: M + W * 0.45, y: y - 8, width: W * 0.55, height: 24, color: band });
  text('Net fee payable (GST included)', M + W * 0.45 + 8, y, { f: bold, size: 10 });
  right(sgd(input.amounts.netFee), M + W - 8, y, { f: bold, size: 11 });
  y -= 36;

  // Notes.
  text('NOTES', M, y, { f: bold, size: 8, color: soft }); y -= 13;
  for (const n of input.notes) { para(`- ${n}`, M, W, 9); y -= 2; }

  page.drawText(safe('This is a proforma invoice, not a tax invoice. The tax invoice is issued after enrolment.'), {
    x: M, y: M - 10, font, size: 8, color: soft,
  });
  return Buffer.from(await doc.save());
}
