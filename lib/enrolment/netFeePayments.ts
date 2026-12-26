import { createTtlCache } from '../cache/ttlCache';
import { qboQuery } from '../services/qboInvoiceService';
import { toInvoiceBalance, type InvoiceBalance } from './netFeePaymentRule';

/** The balance of net fee invoices, read from QuickBooks (rule: netFeePaymentRule.ts). Reads only. */
const cache = createTtlCache<InvoiceBalance | null>({ ttlMs: 60_000, maxEntries: 1000 });
const PER_QUERY = 60;

export async function netFeeBalances(invoiceIds: string[], fresh = false): Promise<Record<string, InvoiceBalance | null>> {
  const ids = Array.from(new Set(invoiceIds.filter((id) => /^\d{1,20}$/.test(id))));
  const out: Record<string, InvoiceBalance | null> = {};
  for (let i = 0; i < ids.length; i += PER_QUERY) {
    const batch = ids.slice(i, i + PER_QUERY);
    let read: Promise<Map<string, InvoiceBalance>> | null = null;
    // One query for the batch, made only when an invoice of it is not in the cache.
    const query = () => (read ||= (async () => {
      const list = batch.map((id) => `'${id}'`).join(',');
      const json = await qboQuery(undefined, `SELECT Id, TotalAmt, Balance, PrivateNote FROM Invoice WHERE Id IN (${list}) MAXRESULTS ${PER_QUERY}`);
      return new Map<string, InvoiceBalance>((json?.QueryResponse?.Invoice || []).map((r: any) => [String(r.Id), toInvoiceBalance(r)]));
    })());
    try {
      const got = await Promise.all(batch.map((id) => cache.get(id, async () => (await query()).get(id) || null, { fresh })));
      batch.forEach((id, k) => { out[id] = got[k].value; });
    } catch (error) {
      console.warn('[net-fee] QuickBooks not read:', error instanceof Error ? error.message : error);
      batch.forEach((id) => { out[id] = null; });
    }
  }
  return out;
}
