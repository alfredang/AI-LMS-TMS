import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { getSSGCredentialsService } from '../services/credentials-service';

const PRODUCTION = 'https://api.ssg-wsg.sg';
const UAT = 'https://uat-api.ssg-wsg.sg';
const MAX_RESPONSE_BYTES = 4_000_000;
const SKILLS_FILTERS = ['tscCode', 'skillTitle', 'sectorTitle', 'skillType', 'sfwVersion'] as const;

export class SsgReferenceError extends Error {
  constructor(message: string, readonly httpStatus: number) {
    super(message);
  }
}

type Query = Record<string, string | string[] | undefined>;
type ReferenceRequest = {
  path: string;
  params: URLSearchParams;
  version?: string;
};

function getParam(query: Query, name: string) {
  const value = query[name];
  if (Array.isArray(value)) throw new SsgReferenceError(`Provide one value for ${name}.`, 400);
  return value?.trim() ?? '';
}

function pageParam(query: Query, name: string, fallback: number, max: number) {
  const value = getParam(query, name) || String(fallback);
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new SsgReferenceError(`${name} must be a whole number from 1 to ${max}.`, 400);
  }
  return String(number);
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function referenceRequest(query: Query): ReferenceRequest {
  const operation = getParam(query, 'operation');
  const params = new URLSearchParams({ page: pageParam(query, 'page', 1, 100_000) });
  if (operation === 'skills') {
    params.set('pageSize', pageParam(query, 'pageSize', 20, 500));
    for (const name of SKILLS_FILTERS) {
      const value = getParam(query, name);
      if (!value) continue;
      if (value.length > 160 || (name === 'tscCode' && !/^[A-Za-z0-9][A-Za-z0-9.-]{2,63}$/.test(value))) {
        throw new SsgReferenceError(`Provide a valid ${name}.`, 400);
      }
      params.set(name, value);
    }
    return { path: '/sfw/skillsFramework/skills', version: 'v1.0', params };
  }
  if (operation === 'top-courses') {
    const ssic = getParam(query, 'ssic');
    const fromDate = getParam(query, 'fromDate');
    const toDate = getParam(query, 'toDate');
    if (!/^\d{5}$/.test(ssic)) throw new SsgReferenceError('Enter a five-digit SSIC code.', 400);
    if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate) {
      throw new SsgReferenceError('Enter a valid date range with the end date on or after the start date.', 400);
    }
    params.set('fromDate', fromDate);
    params.set('toDate', toDate);
    params.set('pageSize', pageParam(query, 'pageSize', 20, 100));
    // SWDA's production gateway selects the supported TalentTrack version when the header is omitted.
    return { path: `/tt/talentTrack/topCourses/${ssic}`, params };
  }
  throw new SsgReferenceError('Choose Get Skills Details or Get Top Courses.', 400);
}

async function app2Certificate(origin: string) {
  try {
    const certPath = process.env.SSG_SFW_CERT_FILE;
    const keyPath = process.env.SSG_SFW_KEY_FILE;
    const expected = process.env.SSG_SFW_CERT_SHA256?.replaceAll(':', '').toLowerCase();
    let cert: string | undefined;
    let key: string | undefined;
    if (origin === UAT) {
      if (!certPath || !keyPath || !expected) throw new Error('UAT credentials are incomplete');
      cert = readFileSync(certPath, 'utf8');
      key = readFileSync(keyPath, 'utf8');
    } else {
      const configured = await getSSGCredentialsService().getSSGCredentials(undefined, 'app2', { filesOnly: true });
      cert = configured?.certificateContent;
      key = configured?.privateKeyContent;
    }
    if (!cert || !key) throw new Error('Missing credentials');
    const certificate = new X509Certificate(cert);
    const now = Date.now();
    if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo) ||
        !certificate.checkPrivateKey(createPrivateKey(key))) {
      throw new Error('Invalid certificate or key');
    }
    if (origin === UAT && certificate.fingerprint256.replaceAll(':', '').toLowerCase() !== expected) {
      throw new Error('Unexpected UAT certificate');
    }
    return { cert, key };
  } catch {
    throw new SsgReferenceError('The App 2 certificate and key are unavailable or invalid for this environment.', 503);
  }
}

export async function getSsgReference(query: Query, productionOnly = false) {
  const plan = referenceRequest(query);
  const origin = (process.env.SSG_SFW_API_BASE_URL || PRODUCTION).replace(/\/$/, '');
  if (origin !== PRODUCTION && (origin !== UAT || productionOnly)) {
    throw new SsgReferenceError('The SWDA reference API environment is not configured for this request.', 503);
  }
  const credentials = await app2Certificate(origin);
  const url = new URL(plan.path, origin);
  url.search = plan.params.toString();
  const headers: Record<string, string> = { accept: 'application/json' };
  if (plan.version) headers['x-api-version'] = plan.version;
  const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = https.get(url, { ...credentials, headers, signal: AbortSignal.timeout(15_000) }, response => {
      const chunks: Buffer[] = [];
      let length = 0;
      response.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('Response exceeds limit'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      response.on('error', reject);
    });
    request.on('error', reject);
  }).catch(() => { throw new SsgReferenceError('Could not complete the SWDA request.', 502); });

  if (response.status !== 200) {
    const status = response.status === 400 ? 400 : 502;
    throw new SsgReferenceError(`SWDA returned HTTP ${response.status} for the App 2 request.`, status);
  }
  let body;
  try {
    body = JSON.parse(response.body);
  } catch {
    throw new SsgReferenceError('SWDA returned an unreadable response.', 502);
  }
  if (body?.status !== 200 || !Array.isArray(body.data) ||
      body.data.some((row: unknown) => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new SsgReferenceError('SWDA did not return a successful result.', 502);
  }
  return { ...body, environment: origin === UAT ? 'UAT' : 'Production' };
}
