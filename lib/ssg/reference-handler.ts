import type { NextApiRequest, NextApiResponse } from 'next';
import { getSsgReference, SsgReferenceError } from './api/reference-api';

export async function handleSsgReference(req: NextApiRequest, res: NextApiResponse, productionOnly = false) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    return res.status(200).json(await getSsgReference(req.query, productionOnly));
  } catch (error) {
    if (error instanceof SsgReferenceError) return res.status(error.httpStatus).json({ error: error.message });
    return res.status(502).json({ error: 'The SWDA lookup failed.' });
  }
}
