import crypto from 'crypto';
import pool from '../db';
import { getSSGCredentialsService } from '../ssg/services/credentials-service';
import { HttpClient, HTTPRequestBuilder, HttpMethod } from '../ssg/utils/http-utils';
import { createSSGEnrolmentAPI } from '../ssg/api/enrolment-api';
import { upsertSsgEnrolmentFromLocalEnrollment } from '../services/billingSync';
import { cancelInvoiceJobOnEnrolmentCancelled } from '../services/invoiceJobs';
import { cleanupDaInvoicesForEnrolment } from '../services/daInvoiceCleanup';
import { syncClassAttendees, type AttendeeSyncResult } from '../calendar/ensureClassCalendarEvent';
import { guardAttendedLearner } from './attendedCancelGuard';

function parseSsgResponseBody(rawData: unknown, encKey: Buffer, iv: Buffer): any {
  const rawBody = typeof rawData === 'string' ? rawData : JSON.stringify(rawData);
  try {
    const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
    let decrypted = decipher.update(rawBody, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return JSON.parse(decrypted);
  } catch {
    return JSON.parse(rawBody);
  }
}

function ssgErrorMessage(parsed: any): string {
  return String(parsed?.error?.details?.[0]?.message || parsed?.error?.message || '');
}

function hasSsgError(parsed: any): boolean {
  if (parsed?.status && String(parsed.status) !== '200') return true;
  return !!(parsed?.error && (parsed.error.code || parsed.error.message || parsed.error.details?.length));
}

function isEmployerUenCancelValidation(parsed: any): boolean {
  const detailFields = Array.isArray(parsed?.error?.details)
    ? parsed.error.details.map((d: any) => String(d?.field || '').toLowerCase())
    : [];
  const message = ssgErrorMessage(parsed).toLowerCase();
  return detailFields.includes('employer.uen') || message.includes('invalid employer uen');
}

function buildEnrichedCancelPayload(enrolmentData: any, courseRunId: string) {
  const enrolment = enrolmentData?.enrolment ?? enrolmentData;
  const trainee = enrolment?.trainee ?? {};
  const course = enrolment?.course ?? {};
  const trainingPartner = enrolment?.trainingPartner ?? {};
  const employerUen = String(trainee?.employer?.uen || '').trim().toUpperCase();

  const payload: any = {
    enrolment: {
      action: 'Cancel',
      course: {
        run: { id: String(courseRunId) },
      },
    },
  };

  if (course?.referenceNumber) {
    payload.enrolment.course.referenceNumber = String(course.referenceNumber).trim();
  }

  if (trainee?.id || trainee?.idType || trainee?.sponsorshipType || employerUen) {
    payload.enrolment.trainee = {};
    if (trainee?.id) payload.enrolment.trainee.id = String(trainee.id).trim().toUpperCase();
    if (trainee?.idType) payload.enrolment.trainee.idType = trainee.idType;
    if (trainee?.sponsorshipType) payload.enrolment.trainee.sponsorshipType = trainee.sponsorshipType;
    if (employerUen) payload.enrolment.trainee.employer = { uen: employerUen };
  }

  if (trainingPartner?.uen || trainingPartner?.code) {
    payload.enrolment.trainingPartner = {};
    if (trainingPartner?.uen) payload.enrolment.trainingPartner.uen = String(trainingPartner.uen).trim().toUpperCase();
    if (trainingPartner?.code) payload.enrolment.trainingPartner.code = String(trainingPartner.code).trim();
  }

  return payload;
}

function buildDedicatedCancelPayload(enrolmentData: any, courseRunId: string) {
  const enrolment = enrolmentData?.enrolment ?? enrolmentData;
  const trainee = enrolment?.trainee ?? {};
  const course = enrolment?.course ?? {};
  const trainingPartner = enrolment?.trainingPartner ?? {};

  const payload: any = {
    enrolment: {
      course: {
        run: { id: String(courseRunId) },
      },
      trainee: {},
      trainingPartner: {},
    },
  };

  if (course?.referenceNumber) {
    payload.enrolment.course.referenceNumber = String(course.referenceNumber).trim();
  }
  if (trainee?.id) {
    payload.enrolment.trainee.id = String(trainee.id).trim().toUpperCase();
  }
  if (trainee?.idType) {
    payload.enrolment.trainee.idType = trainee.idType;
  }
  if (trainingPartner?.uen) {
    payload.enrolment.trainingPartner.uen = String(trainingPartner.uen).trim().toUpperCase();
  }
  if (trainingPartner?.code) {
    payload.enrolment.trainingPartner.code = String(trainingPartner.code).trim();
  }

  return payload;
}

async function postEncryptedCancelPayload(opts: {
  ssgBaseUrl: string;
  enrolmentId: string;
  payload: any;
  encKey: Buffer;
  iv: Buffer;
  credentials: any;
  path?: string;
  queryUen?: string;
}) {
  const { ssgBaseUrl, enrolmentId, payload, encKey, iv, credentials, path, queryUen } = opts;
  const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
  let encryptedPayload = cipher.update(JSON.stringify(payload), 'utf8', 'base64');
  encryptedPayload += cipher.final('base64');

  const builder = new HTTPRequestBuilder()
    .withEndpoint(ssgBaseUrl, path || `/tpg/enrolments/details/${enrolmentId}`)
    .withMethod(HttpMethod.POST)
    .withBody(encryptedPayload);

  if (queryUen) {
    builder.withParam('uen', queryUen);
  }

  if (credentials?.certificateContent && credentials.privateKeyContent) {
    builder.withCertificate(credentials.certificateContent, credentials.privateKeyContent);
  }

  const httpClient = new HttpClient(ssgBaseUrl, { 'Content-Type': 'application/json', 'Accept': 'application/json' });
  const httpResponse = await httpClient.request(builder.build());

  let parsed: any = null;
  try {
    parsed = parseSsgResponseBody(httpResponse.data, encKey, iv);
  } catch {
    parsed = null;
  }

  if (httpResponse.status !== 200) {
    return {
      ok: false,
      httpStatus: httpResponse.status,
      parsed,
      raw: httpResponse.data,
      message: ssgErrorMessage(parsed) || `SSG error ${httpResponse.status}`,
    };
  }

  return {
    ok: parsed !== null && !hasSsgError(parsed),
    httpStatus: httpResponse.status,
    parsed,
    raw: httpResponse.data,
    message: parsed === null
      ? 'Unable to parse SSG response'
      : ssgErrorMessage(parsed) || `SSG status ${parsed?.status || httpResponse.status}`,
  };
}

export interface CancelEnrolmentInput {
  /** TPGateway enrolment reference (ENR-…). */
  enrolmentId: string;
  /** SSG course run ID; found from the stored SSG enrolments, then from SSG, when not given. */
  courseRunId?: string | null;
  /** Staff's explicit, separately confirmed override of the attended-learner guard. */
  allowAttended?: boolean;
  /** TPGateway answering "already cancelled" (TGS-439) counts as done, so the TMS side is still followed. */
  acceptAlreadyCancelled?: boolean;
  ssgApp?: string | null;
  /** false when the caller emails Finance itself (lib/enrolment/enrolmentCancellation.ts). */
  alertFinance?: boolean;
}

/** TPGateway's "this enrolment is already cancelled", never a refusal such as "cannot be cancelled". */
export function isAlreadyCancelledOnTpg(message: string): boolean {
  return /TGS-439|already (been )?cancelled/i.test(message || '');
}

/** HTTP status and JSON body, so a route can answer with it as it is. */
export interface CancelEnrolmentOutcome {
  status: number;
  body: Record<string, any>;
}

/**
 * Cancel one enrolment on TPGateway, then follow it through the TMS: the enrolment and its SSG
 * record become Cancelled, its QuickBooks invoices are removed (an invoice with a payment is
 * kept and reported in qbWarnings), and the learner leaves the class's calendar event.
 * Used by /api/enrolment/cancel (Cancel Enrolment) and by the Cancel button on Upcoming Enrolment.
 *
 * A learner marked present in the class is not cancelled (409, code LEARNER_ATTENDED) unless
 * `allowAttended` is true: lib/enrolment/attendedCancelRule.ts.
 *
 * SSG payload: { "enrolment": { "action": "Cancel", "course": { "run": { "id": "<courseRunId>" } } } }
 */
export async function cancelEnrolmentWithCleanup(input: CancelEnrolmentInput): Promise<CancelEnrolmentOutcome> {
  const { enrolmentId, courseRunId: courseRunIdInput, allowAttended } = input;

  try {
    const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, input.ssgApp || undefined);
    if (!credentials) {
      return { status: 500, body: { success: false, error: 'SSG credentials not found' } };
    }

    const ssgBaseUrl = process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';

    // Resolve courseRunId: prefer the value posted by the caller; otherwise look it up.
    let courseRunId: string | undefined = courseRunIdInput ? String(courseRunIdInput).trim() : undefined;
    if (!courseRunId) {
      const cached = await pool.query<{ course_run_id: string | null }>(
        `SELECT course_run_id FROM ssg_enrolments
         WHERE enrolment_id = $1 AND course_run_id IS NOT NULL AND course_run_id <> ''
         ORDER BY imported_at DESC LIMIT 1`,
        [String(enrolmentId).trim()]
      );
      courseRunId = cached.rows[0]?.course_run_id ?? undefined;
    }
    if (!courseRunId) {
      const api = createSSGEnrolmentAPI(ssgBaseUrl, credentials);
      const view = await api.viewEnrolment(String(enrolmentId).trim());
      const ssgRunId = (view?.data as any)?.enrolment?.course?.run?.id ?? (view?.data as any)?.course?.run?.id;
      if (view?.error || !ssgRunId) {
        const msg = (view?.error as any)?.message ?? 'Unable to resolve courseRunId from SSG for this enrolmentId';
        return { status: view?.status || 400, body: { success: false, error: msg } };
      }
      courseRunId = String(ssgRunId);
    }

    const enrolmentRef = String(enrolmentId).trim();

    const attended = await guardAttendedLearner(
      { run: String(courseRunId), enrolmentRef },
      { override: allowAttended === true, what: 'cancel', who: enrolmentRef }
    );
    if (attended.blocked) {
      return { status: 409, body: {
        success: false,
        code: attended.code,
        presentSessions: attended.presentSessions,
        error: attended.message,
        message: attended.message,
      } };
    }

    const payload = {
      enrolment: {
        action: 'Cancel',
        course: {
          run: { id: String(courseRunId) }
        }
      }
    };

    const encKey = Buffer.from(credentials.encryptionKey, 'base64');
    const iv = Buffer.from('SSGAPIInitVector', 'utf8');

    {
      let cancelResult = await postEncryptedCancelPayload({
        ssgBaseUrl,
        enrolmentId: enrolmentRef,
        payload,
        encKey,
        iv,
        credentials,
      });

      let parsed = cancelResult.parsed;
      console.log('Cancel enrolment SSG response:', JSON.stringify(parsed ?? cancelResult.raw));

      if (!cancelResult.ok && parsed && isEmployerUenCancelValidation(parsed)) {
        console.warn(`[enrolment/cancel] Employer.UEN validation failed for ${enrolmentRef}; retrying with dedicated cancel payload`);
        const api = createSSGEnrolmentAPI(ssgBaseUrl, credentials);
        const view = await api.viewEnrolment(enrolmentRef);
        if (!view?.error && view?.data) {
          const dedicatedCancelPayload = buildDedicatedCancelPayload(view.data, String(courseRunId));
          cancelResult = await postEncryptedCancelPayload({
            ssgBaseUrl,
            enrolmentId: enrolmentRef,
            payload: dedicatedCancelPayload,
            path: `/tpg/enrolments/${enrolmentRef}/cancel`,
            queryUen: credentials.uen,
            encKey,
            iv,
            credentials,
          });
          parsed = cancelResult.parsed;
          console.log('Cancel enrolment dedicated SSG response:', JSON.stringify(parsed ?? cancelResult.raw));

          if (!cancelResult.ok) {
            console.warn(`[enrolment/cancel] Dedicated cancel failed for ${enrolmentRef}; retrying with enriched enrolment payload`);
            const enrichedPayload = buildEnrichedCancelPayload(view.data, String(courseRunId));
            cancelResult = await postEncryptedCancelPayload({
              ssgBaseUrl,
              enrolmentId: enrolmentRef,
              payload: enrichedPayload,
              encKey,
              iv,
              credentials,
            });
            parsed = cancelResult.parsed;
            console.log('Cancel enrolment enriched SSG response:', JSON.stringify(parsed ?? cancelResult.raw));
          }
        } else {
          console.warn('[enrolment/cancel] Could not fetch enrolment for dedicated cancel retry:', view?.error);
        }
      }

      const alreadyCancelled = input.acceptAlreadyCancelled === true && isAlreadyCancelledOnTpg(cancelResult.message);
      if (!cancelResult.ok && !alreadyCancelled) {
        if (cancelResult.httpStatus !== 200) {
          console.error(`SSG cancel error [${cancelResult.httpStatus}]:`, JSON.stringify(cancelResult.raw));
          return { status: cancelResult.httpStatus || 400, body: { success: false, error: cancelResult.message, details: cancelResult.raw } };
        }
        return { status: Number(parsed?.status) || 400, body: { success: false, error: parsed?.error ?? cancelResult.message } };
      }

      const followed = await followCancelledEnrolment(enrolmentRef, courseRunId, { alertFinance: input.alertFinance });
      return { status: 200, body: { success: true, data: parsed?.data ?? parsed, ...followed } };
    }
  } catch (error) {
    console.error('❌ Cancel enrolment error:', error);
    return { status: 500, body: { success: false, error: error instanceof Error ? error.message : 'Internal server error' } };
  }
}

export interface FollowedCancellation {
  qbInvoiceDeleted: boolean; qbWarnings: string[]; deletedGrantInvoices: string[]; directApplication: boolean;
  calendarAttendeeRemoved: AttendeeSyncResult | { status: 'error' };
}

/**
 * The TMS side of an enrolment that is cancelled on TPGateway: the enrolment and its SSG record become
 * Cancelled, its QuickBooks invoices are removed (one with a payment is kept and reported) and its Direct
 * Application is closed. It sends nothing to TPGateway. Used after a cancel from the TMS, and for an
 * enrolment that was cancelled on TPGateway itself (lib/enrolment/learnerCancellation.ts).
 */
export async function followCancelledEnrolment(
  enrolmentRef: string, courseRunId: string, options: { alertFinance?: boolean } = {},
): Promise<FollowedCancellation> {
  await pool.query(
    `UPDATE enrollment SET enrolment_status = 'Cancelled', updated_at = NOW() WHERE enrolment_id = $1`,
    [enrolmentRef]
  );

  try {
    await upsertSsgEnrolmentFromLocalEnrollment(enrolmentRef);
  } catch (e) {
    console.warn('[enrolment/cancel] ssg_enrolments sync:', e);
  }

  let qbResult: { qbDeleted: boolean; warnings: string[]; deletedGrantInvoices?: string[] } = { qbDeleted: false, warnings: [] };
  try {
    qbResult = await cancelInvoiceJobOnEnrolmentCancelled(enrolmentRef);
  } catch (e: unknown) {
    console.warn('[enrolment/cancel] invoice job cancel:', e instanceof Error ? e.message : e);
  }

  // Drop the cancelled learner from the live Google Calendar event's attendee list.
  // syncClassAttendees compares Confirmed enrolments (desired) against everyone ever
  // associated with the run (known) — now that the status flip above has taken effect,
  // this learner is known-but-no-longer-desired and gets removed. sendUpdates:'none',
  // best-effort — never fails the cancellation itself.
  let calendarResult: AttendeeSyncResult | { status: 'error' } = { status: 'skipped', added: 0, removed: 0, errors: 0 };
  try {
    calendarResult = await syncClassAttendees(courseRunId);
  } catch (e: unknown) {
    console.warn('[enrolment/cancel] calendar attendee sync:', e instanceof Error ? e.message : e);
    calendarResult = { status: 'error' };
  }

  // Awaited (not fire-and-forget) so the admin sees what was and wasn't removed from QuickBooks.
  let daResult: { found: boolean; warnings: string[] } = { found: false, warnings: [] };
  try {
    daResult = await cleanupDaInvoicesForEnrolment(enrolmentRef, { alertFinance: options.alertFinance });
    if (daResult.warnings.length > 0) {
      console.warn(`[enrolment/cancel] ${enrolmentRef}: DA QB delete warnings: ${daResult.warnings.join('; ')}`);
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[enrolment/cancel] DA invoice cleanup:', msg);
    daResult = { found: true, warnings: [`Direct Application clean-up failed: ${msg}`] };
  }

  const qbWarnings = [...qbResult.warnings, ...daResult.warnings];
  return {
    qbInvoiceDeleted: qbWarnings.length === 0 && (qbResult.qbDeleted || daResult.found),
    qbWarnings,
    deletedGrantInvoices: qbResult.deletedGrantInvoices || [],
    directApplication: daResult.found,
    calendarAttendeeRemoved: calendarResult,
  };
}
