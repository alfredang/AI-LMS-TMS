type GrantLine = { itemName: string; amount: number };

/**
 * Check a 50% Baseline and 20% enhanced grant pair when both amounts
 * independently point to the same fee. Other funding rates and capped grants
 * can have different bases, so leave those to the recorded TPGateway amounts.
 */
export function assertGrantFeeConsistency(
  courseFee: number,
  enrolmentId: string,
  lines: GrantLine[]
): void {
  if (!Number.isFinite(courseFee) || courseFee <= 0) return;

  const baseline = lines.filter(line => /^(WSQ|CASL) Funding \(Baseline\)$/.test(line.itemName));
  const enhanced = lines.filter(line => /^(WSQ Funding \((SMEs|MCES)\)|CASL Funding \(MCES\/SME\))$/.test(line.itemName));
  if (baseline.length !== 1 || enhanced.length !== 1) return;
  if (baseline[0].itemName.split(' ', 1)[0] !== enhanced[0].itemName.split(' ', 1)[0]) return;

  const baselineBasis = 2 * Math.round(baseline[0].amount * 100);
  const enhancedBasis = 5 * Math.round(enhanced[0].amount * 100);
  if (baselineBasis <= 0 || baselineBasis !== enhancedBasis || baselineBasis <= Math.round(courseFee * 100)) return;

  throw new Error(
    `Grant fee mismatch for ${enrolmentId}. The baseline and enhanced grants imply a ` +
      `S$${(baselineBasis / 100).toFixed(2)} funding basis but the invoice fee is S$${courseFee.toFixed(2)}. ` +
      'Reconcile the course fee and any recorded discount in TPGateway before generating the invoice.'
  );
}
