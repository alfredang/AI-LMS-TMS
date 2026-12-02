/**
 * Add a trainer to the training provider's SSG TP Profile through the API (no TPGateway login).
 *
 * SSG has no standalone "add trainer" endpoint (the TP Profile trainers API only lists, updates
 * and deletes). A trainer is added by linking them to a course run as trainer type "2 New" with
 * full details and inTrainingProviderProfile: true. SSG then creates the TP Profile record and
 * the trainer can be linked to every other run as type "1 Existing" (the normal LMS push).
 *
 * Usage (from the repo root):
 *   ./node_modules/.bin/tsx --env-file=.env.local --tsconfig tsconfig.json \
 *     .claude/skills/ssg-add-trainer/scripts/add_trainer_to_tp_profile.ts \
 *     --run <SSG run id> --course <TGS-...> --profile <profile.json> [--dry-run]
 *
 * profile.json (keep it in the scratchpad, never in the repo):
 *   {
 *     "name": "FULL NAME AS ON NRIC",          // upper case, as on the ID
 *     "email": "trainer@example.com",           // must match the LMS account
 *     "idType": "SP",                           // SP pink IC, SB blue IC, SO FIN, FP passport, OT
 *     "salutationId": 1,                        // 1 Mr, 2 Ms, 3 Mdm, 4 Mrs, 5 Dr, 6 Prof
 *     "roles": ["1", "2"],                      // 1 Trainer, 2 Assessor
 *     "domainAreaOfPractice": "...",
 *     "experience": "...",
 *     "linkedInURL": "https://...",             // optional
 *     "qualifications": [{ "code": "71", "description": "Bachelor of ..." }]
 *   }
 * The ID number is read from the LMS (trainer_profile.nric by email), or from env TR_ID.
 * Qualification codes (SSEC-EQA) seen in our TP Profile: 45 WSQ Certificate, 47 WSQ Advanced
 * Certificate (ACLP), 51 Polytechnic diploma, 52 Polytechnic post-diploma, 62 Other diploma
 * (incl. overseas, SIM, LASALLE, NAFA, SAE), 63 Professional body qualification, 64 WSQ diploma,
 * 71 First degree, 81 Master's, 92 Doctoral.
 *
 * WARNING: the run's SSG trainer list is REPLACED by this one trainer. Use a run this trainer
 * actually teaches. Without --dry-run it writes to SSG.
 */
import fs from 'fs';
import { Client } from 'pg';
import { getSSGCredentialsService } from '../../../../lib/ssg/services/credentials-service';
import { createSSGCourseAPI } from '../../../../lib/ssg/api/course-api';
import { Cryptography } from '../../../../lib/ssg/utils/cryptography';
import { HTTPRequestBuilder, HttpMethod, handleRequest } from '../../../../lib/ssg/utils/http-utils';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const mask = (id?: string) => (id ? id.replace(/^(.).*(..)$/, '$1****$2') : '');

async function nricFromLms(email: string): Promise<string | null> {
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query('BEGIN TRANSACTION READ ONLY');
    const r = await c.query(
      `SELECT tp.nric FROM trainer_profile tp JOIN app_user u ON u.id = tp.user_id WHERE LOWER(u.email) = LOWER($1) LIMIT 1`,
      [email]
    );
    await c.query('ROLLBACK');
    return r.rows[0]?.nric?.trim() || null;
  } finally {
    await c.end();
  }
}

async function searchTpProfile(api: any, creds: any, keyword: string): Promise<any[]> {
  const b = new HTTPRequestBuilder()
    .withEndpoint(api.baseUrl, `/trainingProviders/${creds.uen}/trainers`)
    .withMethod(HttpMethod.GET)
    .withParam('pageSize', '50').withParam('page', '0').withParam('keyword', keyword);
  if (creds.certificateContent && creds.privateKeyContent) b.withCertificate(creds.certificateContent, creds.privateKeyContent);
  const r: any = await handleRequest(api.httpClient, b.build());
  if (r.status === 404) return []; // SSG answers 404 when nothing matches
  let d: any = r.data;
  if (typeof d === 'string') d = Cryptography.decryptJSON(creds.encryptionKey, d);
  return d?.data?.trainers || [];
}

(async () => {
  const runId = arg('run');
  const course = arg('course');
  const profilePath = arg('profile');
  const dryRun = process.argv.includes('--dry-run');
  if (!runId || !course || !profilePath) throw new Error('need --run, --course and --profile');
  const p = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  for (const k of ['name', 'email', 'idType', 'domainAreaOfPractice', 'experience', 'qualifications']) {
    if (!p[k] || (Array.isArray(p[k]) && !p[k].length)) throw new Error(`profile.${k} is required`);
  }

  const idNumber = (await nricFromLms(p.email)) || process.env.TR_ID || '';
  if (!idNumber) throw new Error(`no NRIC on file for ${p.email}: set it in the LMS (PUT /api/admin/update-trainer-nric) or pass TR_ID`);

  const creds: any = await getSSGCredentialsService().getSSGCredentials();
  if (!creds) throw new Error('SSG credentials not configured');
  const api: any = createSSGCourseAPI(process.env.SSG_API_URL || 'https://api.ssg-wsg.sg', creds);

  // 1. Already in the TP Profile? Then link as Existing through /api/external/assign-trainer instead.
  const surname = String(p.name).split(/\s+/)[0];
  const already = (await searchTpProfile(api, creds, surname)).filter(
    (t) => (t.idNumber || '').toUpperCase() === idNumber.toUpperCase() || (t.email || '').toLowerCase() === p.email.toLowerCase()
  );
  if (already.length) {
    console.log(`ALREADY IN TP PROFILE: ${already[0].name} (${mask(already[0].idNumber)}). Use /api/external/assign-trainer (Existing).`);
    process.exit(0);
  }

  const trainer: any = {
    trainerTypeCode: 'new',
    trainerTypeDescription: 'New',
    trainerName: p.name,
    trainerEmail: p.email,
    idType: p.idType,
    trainerIdNumber: idNumber,
    trainerRoles: p.roles || ['1', '2'],
    inTrainingProviderProfile: true,
    salutationId: p.salutationId ?? 1,
    domainAreaOfPractice: p.domainAreaOfPractice,
    experience: p.experience,
    ...(p.linkedInURL ? { linkedInURL: p.linkedInURL } : {}),
    linkedSSECEQAs: p.qualifications.map((q: any) => ({ description: q.description, ssecEQA: { code: String(q.code) } })),
  };

  const view: any = await api.viewCourseRun(runId);
  const current = (view.data?.course?.run?.linkCourseRunTrainer || []).map((t: any) => t.trainer?.name);
  console.log(`run ${runId}: SSG trainers now = ${JSON.stringify(current)} → will become [${p.name}] (New, ID ${mask(idNumber)})`);
  if (dryRun) {
    console.log('DRY RUN: nothing sent');
    process.exit(0);
  }

  // 2. Link as New with inTrainingProviderProfile: true (creates the TP Profile record).
  const res: any = await api.editCourseRunTrainerOnly(runId, { courseReferenceNumber: course, linkCourseRunTrainer: [trainer] } as any);
  const hasErr = res.error && (res.error.code || res.error.message);
  if (hasErr || (res.status !== 200 && res.status !== 201)) {
    console.log('SSG REJECTED', res.status, JSON.stringify(res.error));
    process.exit(2);
  }

  // 3. Verify.
  const after = await searchTpProfile(api, creds, surname);
  const found = after.find((t) => (t.idNumber || '').toUpperCase() === idNumber.toUpperCase());
  console.log(found ? `ADDED to TP Profile: ${found.name} (${mask(found.idNumber)})` : 'WARNING: SSG returned 200 but the TP Profile search does not show the trainer yet');
  process.exit(found ? 0 : 3);
})().catch((e) => {
  console.error('ERR', e?.message);
  process.exit(1);
});
