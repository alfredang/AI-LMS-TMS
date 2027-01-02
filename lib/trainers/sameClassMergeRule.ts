/**
 * The type the runs of one class take when one trainer teaches them together (user rule,
 * 2027-01-02): a Physical and a Virtual run become Hybrid; a Hybrid run makes its twin
 * Hybrid too. null = leave them (for example two Physical runs).
 */
export function mergedClassType(types: Array<string | null | undefined>): 'Hybrid' | null {
  const seen = new Set(types.map((t) => (t || 'Physical').trim()));
  if (seen.size < 2) return null;
  return seen.has('Hybrid') || (seen.has('Physical') && seen.has('Virtual')) ? 'Hybrid' : null;
}
