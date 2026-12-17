import fs from 'node:fs';
import { ensurePdfjsNodeGlobals } from '../assessment/pdfjsNodePolyfill';

/**
 * The text of an uploaded supporting document, for the automatic check
 * (lib/orderIntake/supportingDocCheckRule.ts). PDF and Word files are read; pictures and anything
 * that fails give null ("check by hand"). Never throws.
 */
const MAX_PDF_PAGES = 40;
const MAX_TEXT = 400_000;

export async function supportingDocText(path: string, filename: string, mimeType: string): Promise<string | null> {
  try {
    const name = filename.toLowerCase();
    if (mimeType === 'application/pdf' || name.endsWith('.pdf')) {
      ensurePdfjsNodeGlobals();
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const doc = await pdfjs.getDocument({
        data: new Uint8Array(await fs.promises.readFile(path)), disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0,
      }).promise;
      try {
        const parts: string[] = [];
        for (let p = 1; p <= Math.min(doc.numPages, MAX_PDF_PAGES); p++) {
          const content = await (await doc.getPage(p)).getTextContent();
          parts.push((content.items as Array<{ str?: string }>).map((it) => it.str || '').join(' '));
        }
        const text = parts.join('\n').slice(0, MAX_TEXT);
        return text.trim() ? text : null;
      } finally {
        await doc.destroy();
      }
    }
    if (name.endsWith('.docx')) {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ path });
      return value.trim() ? value.slice(0, MAX_TEXT) : null;
    }
    if (name.endsWith('.txt') || name.endsWith('.csv')) {
      const text = (await fs.promises.readFile(path, 'utf8')).slice(0, MAX_TEXT);
      return text.trim() ? text : null;
    }
    return null;
  } catch {
    return null;
  }
}
