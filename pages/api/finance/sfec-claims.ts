import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { listSfecClaims, lookupSfecEnrolment, saveSfecClaim } from '../../../lib/finance/sfecClaims';
import { createSfecClaimInvoice } from '../../../lib/quickbooks/createCompanyApplicationSfecInvoice';
import {
  SFEC_CLAIM_STATUSES, SFEC_SCHEME, SFEC_TRAINEE_STATUS_SUGGESTIONS, SSG_ENROLMENT_ID_PATTERN, normaliseSfecClaim, sfecStatusCounts,
} from '../../../lib/finance/sfecClaimRule';

/**
 * Finance → Claim Management → Enhanced SFEC Claim. An SFEC claim is made by the employer on the
 * SkillsFuture portal (no SSG API), so Finance records its claim ID and trainees here.
 *
 * GET                       → { claims, counts, statuses, traineeStatuses, scheme }
 * GET ?enrolmentId=ENR-…    → { enrolment } the learner, course run and employer, to fill the form
 * POST { claim }            → adds a claim (409 when the claim ID is already recorded)
 * PUT  { claim }            → updates the claim with that claim ID
 * POST { action: 'invoice', claimId, dryRun } → the claim's Enhanced SFEC invoice in QuickBooks (billed to SWDA,
 *      numbered by the claim ID) and the SFEC offset line on the company's tax invoice. dryRun defaults to
 *      true and writes nothing: it answers what would be made.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      const enrolmentId = String(req.query.enrolmentId || '').trim().toUpperCase();
      if (enrolmentId) {
        if (!SSG_ENROLMENT_ID_PATTERN.test(enrolmentId)) {
          return res.status(400).json({ success: false, error: 'An enrolment ID looks like ENR-2611-095671.' });
        }
        const enrolment = await lookupSfecEnrolment(enrolmentId);
        if (!enrolment) return res.status(404).json({ success: false, error: `${enrolmentId} is not in the TMS yet. Type the trainee's details by hand.` });
        return res.status(200).json({ success: true, enrolment });
      }
      const claims = await listSfecClaims();
      return res.status(200).json({
        success: true, claims, counts: sfecStatusCounts(claims), statuses: SFEC_CLAIM_STATUSES,
        traineeStatuses: SFEC_TRAINEE_STATUS_SUGGESTIONS, scheme: SFEC_SCHEME,
      });
    }
    if (req.method === 'POST' && (req.body || {}).action === 'invoice') {
      const claimId = String(req.body.claimId || '').trim().toUpperCase();
      if (!claimId) return res.status(400).json({ success: false, error: 'claimId is required' });
      try {
        const invoice = await createSfecClaimInvoice(claimId, { dryRun: req.body.dryRun !== false });
        return res.status(200).json({ success: true, invoice });
      } catch (err) {
        return res.status(422).json({ success: false, error: err instanceof Error ? err.message : 'Could not make the invoice.' });
      }
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const checked = normaliseSfecClaim((req.body || {}).claim);
      if (!checked.ok) return res.status(400).json({ success: false, error: checked.error });
      const user = (req as AuthedApiRequest).authUser;
      const by = user?.isService ? 'API' : await userName(user?.id);
      const saved = await saveSfecClaim(checked.claim, by, req.method === 'POST' ? 'create' : 'update');
      if ('error' in saved) return res.status(req.method === 'POST' ? 409 : 404).json({ success: false, error: saved.error });
      return res.status(200).json({ success: true, claim: saved });
    }
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('❌ sfec-claims error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

async function userName(id?: string): Promise<string | null> {
  if (!id) return null;
  const { rows } = await pool.query(`SELECT COALESCE(NULLIF(full_name, ''), email) AS name FROM app_user WHERE id::text = $1`, [id]).catch(() => ({ rows: [] as any[] }));
  return rows[0]?.name || null;
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance', 'developer'] });
