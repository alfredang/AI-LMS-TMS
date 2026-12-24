/**
 * Does a non-direct invoice carry the SkillsFuture Credit line? (user request, 2026-12-24)
 *
 *   'line'      a negative amount line whose text or item says SkillsFuture / SFC (the current form)
 *   'text_only' SFC wording in a text-only line and no amount line (the older form)
 *   'none'      neither
 *
 * Pure: no QuickBooks, no database. Used by pages/api/finance/invoice-jobs/sfc-line-check.ts.
 * Tested in tests/sfc-line-rule.test.ts.
 */

export type SfcKind = 'line' | 'text_only' | 'none';

const SFC_TEXT = /skill\s*future|skillsfuture|\bsfc\b/i;

export function classifySfcLines(raw: any): { kind: SfcKind; amount: number } {
  const lines: any[] = Array.isArray(raw?.Line) ? raw.Line : [];
  let amount = 0;
  for (const l of lines) {
    if (l?.DetailType !== 'SalesItemLineDetail') continue;
    const amt = Number(l.Amount);
    const text = `${l.Description || ''} ${l.SalesItemLineDetail?.ItemRef?.name || ''}`;
    if (amt < 0 && SFC_TEXT.test(text)) amount += -amt;
  }
  if (amount > 0) return { kind: 'line', amount: Math.round(amount * 100) / 100 };
  const textOnly = lines.some(
    (l) => l?.DetailType !== 'SalesItemLineDetail' && l?.DetailType !== 'SubTotalLineDetail' && SFC_TEXT.test(String(l?.Description || ''))
  );
  return textOnly ? { kind: 'text_only', amount: 0 } : { kind: 'none', amount: 0 };
}

