/**
 * SSG API client for course operations
 * Converted from Python core/courses modules
 */

import { 
  CourseRunResponse, 
  CourseSessionResponse,
  OptionalSelector,
  SSGApiResponse 
} from '../models/course-runs';
import { 
  AddRunInfo,
  AddCourseRunResponse,
  AddCourseRunUtils
} from '../models/add-course-run';
import {
  EditRunInfo,
  DeleteRunInfo,
  RunSessionEditInfo,
  EditDeleteCourseRunUtils
} from '../models/edit-delete-course-run';
import { HttpClient, HTTPRequestBuilder, HttpMethod, handleRequest } from '../utils/http-utils';
import { Cryptography } from '../utils/cryptography';
import { SSGCredentials } from '../services/credentials-service';
import {
  assertNoDuplicateCourseRunDates,
  countRunsOnDates,
  DuplicateCourseRunDateError,
} from '../courseRunDuplicateGuard';
import { CourseRunPublishBusyError, withCourseRunPublishLock } from '../courseRunPublishLock';

import { getDirectApplicationInstantConfirmSettings } from '../../directApplicationInstantConfirmSettings';
import { extractCourseRun } from '../course-run-response';
import { buildCourseRunEdit, buildSessionChange, prepareNewCourseRun } from '../courseRunWritePayload';
import { preserveCourseRunTrainers } from '../preserveCourseRunTrainers';
import type { PoolClient } from 'pg';

export type CourseRunPublisher = (runs: Record<string, any>[]) => Promise<SSGApiResponse<AddCourseRunResponse>>;
const hasSsgError = (result: SSGApiResponse) => result.status >= 300 || result.status < 200
  || Boolean(result.error?.code || result.error?.message || result.error?.details?.length);

export class SSGCourseAPI {
  private httpClient: HttpClient;
  private baseUrl: string;
  private credentials: SSGCredentials;

  constructor(baseUrl: string, credentials: SSGCredentials) {
    this.baseUrl = baseUrl;
    this.credentials = credentials;
    
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };

    // No longer using Bearer token - using certificate-based authentication
    this.httpClient = new HttpClient(baseUrl, headers);
  }

  /**
   * View course run by run ID
   * Equivalent to Python ViewCourseRun class
   */
  async viewCourseRun(
    runId: string, 
    includeExpired: OptionalSelector = OptionalSelector.NO
  ): Promise<SSGApiResponse<CourseRunResponse>> {
    try {
      const builder = new HTTPRequestBuilder()
        .withEndpoint(this.baseUrl, `/courses/courseRuns/id/${runId}`)
        .withMethod(HttpMethod.GET)
        .withHeader('accept', 'application/json')
        .withHeader('Content-Type', 'application/json');

      // Add certificate authentication
      if (this.credentials.certificateContent && this.credentials.privateKeyContent) {
        builder.withCertificate(this.credentials.certificateContent, this.credentials.privateKeyContent);
      }

      // Add query parameter based on includeExpired
      switch (includeExpired) {
        case OptionalSelector.YES:
          builder.withParam('includeExpiredCourses', 'true');
          break;
        case OptionalSelector.NO:
          builder.withParam('includeExpiredCourses', 'false');
          break;
      }

      const config = builder.build();
      return await handleRequest<CourseRunResponse>(this.httpClient, config);
    } catch (error) {
      return {
        error: {
          code: 'VIEW_COURSE_RUN_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error'
        },
        status: 0
      };
    }
  }

  /**
   * Search course runs by course reference number (course code)
   * Calls GET /courses/courseRuns/reference
   */
  async searchCourseRunsByCode(
    courseReferenceNumber: string,
    options: { page?: number; pageSize?: number; includeExpired?: boolean; uen?: string } = {}
  ): Promise<SSGApiResponse<any>> {
    try {
      const { page = 0, pageSize = 40, includeExpired = false, uen } = options;

      const builder = new HTTPRequestBuilder()
        .withEndpoint(this.baseUrl, '/courses/courseRuns/reference')
        .withMethod(HttpMethod.GET)
        .withParam('uen', uen || this.credentials.uen || '')
        .withParam('courseReferenceNumber', courseReferenceNumber)
        .withParam('pageSize', String(pageSize))
        .withParam('page', String(page))
        .withParam('includeExpiredCourses', String(includeExpired));

      if (this.credentials.certificateContent && this.credentials.privateKeyContent) {
        builder.withCertificate(this.credentials.certificateContent, this.credentials.privateKeyContent);
      }

      const config = builder.build();
      return await handleRequest<any>(this.httpClient, config);
    } catch (error) {
      return {
        error: {
          code: 'SEARCH_COURSE_RUNS_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error'
        },
        status: 0
      };
    }
  }

  /** Publish the flat TMS form through the shared SSG writer. */
  async addCourseRun(runInfo: AddRunInfo, includeExpired = OptionalSelector.NO) {
    const validation = AddCourseRunUtils.validateAddRunInfo(runInfo);
    if (validation.errors.length) {
      return this.writeFailure('ADD_COURSE_RUN_ERROR', new Error(validation.errors.join(', ')), 400);
    }
    return this.publishCourseRuns(runInfo.courseReferenceNumber, runInfo.runs, includeExpired);
  }

  async publishCourseRuns(
    courseReferenceNumber: string, runs: Record<string, any>[], includeExpired = OptionalSelector.NO,
  ): Promise<SSGApiResponse<AddCourseRunResponse>> {
    if (typeof courseReferenceNumber !== 'string' || !courseReferenceNumber.trim() || !Array.isArray(runs) || !runs.length) {
      return this.writeFailure('ADD_COURSE_RUN_ERROR', new Error('A course reference and at least one run are required.'), 400);
    }
    try {
      return await this.withCourseRunPublisher(courseReferenceNumber, includeExpired, async (publish) => {
        await assertNoDuplicateCourseRunDates({ api: this, courseReferenceNumber, runs, uen: this.credentials.uen });
        const result = await publish(runs);
        if (!hasSsgError(result)) await this.warnIfDuplicatedAfterPublish(courseReferenceNumber, runs);
        return result;
      });
    } catch (error) {
      if (error instanceof DuplicateCourseRunDateError) {
        return {
          status: error.status,
          error: {
            code: 'DUPLICATE_COURSE_RUN_DATE', message: error.message,
            details: [{ field: 'courseRunDates', message: `Existing run ${error.existingRunId} for ${error.courseReferenceNumber} on ${error.startDate} to ${error.endDate}` }],
          },
        };
      }
      return this.writeFailure('ADD_COURSE_RUN_ERROR', error);
    }
  }

  /** Callers with their own duplicate check can keep it and their local save within this lock. */
  async withCourseRunPublisher<T>(
    courseReferenceNumber: string, includeExpired: OptionalSelector,
    action: (publish: CourseRunPublisher, db: PoolClient) => Promise<T>,
  ): Promise<T> {
    return withCourseRunPublishLock(courseReferenceNumber, async (db) => action(async (runs) => {
      const settings = await getDirectApplicationInstantConfirmSettings(db);
      return this.writeCourseRun<AddCourseRunResponse>('publish', courseReferenceNumber, {
        runs: runs.map((run) => prepareNewCourseRun(run, settings)),
      }, includeExpired);
    }, db));
  }

  private async warnIfDuplicatedAfterPublish(courseReferenceNumber: string, runs: Record<string, any>[]) {
    for (const run of runs) {
      const iso = (value: unknown) => String(value ?? '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      const start = iso(run.courseStartDate ?? run.courseDates?.start);
      const end = iso(run.courseEndDate ?? run.courseDates?.end);
      if (!start || !end) continue;
      try {
        const { count, runIds } = await countRunsOnDates(this, courseReferenceNumber, start, end, this.credentials.uen);
        if (count > 1) console.warn(`[course-run-publish] ${courseReferenceNumber} ${start}..${end} has ${count} SSG runs: ${runIds.join(', ')}`);
      } catch (error) {
        console.warn('[course-run-publish] post-publish duplicate check failed:', error instanceof Error ? error.message : error);
      }
    }
  }

  /** A run edit accepts only the fields the caller intends to change. */
  async editCourseRun(runId: string, patch: EditRunInfo, includeExpired = OptionalSelector.NO) {
    const validation = EditDeleteCourseRunUtils.validateEditRunInfo(patch);
    if (!validation.isValid) return this.writeFailure('EDIT_COURSE_RUN_ERROR', new Error(validation.errors.join(', ')), 400);
    return this.updateExistingRun(runId, patch, patch.sessions ?? [], includeExpired);
  }

  async editCourseRunTrainerOnly(runId: string, info: EditRunInfo, includeExpired = OptionalSelector.NO) {
    if (!Array.isArray(info.linkCourseRunTrainer)) {
      return this.writeFailure('EDIT_COURSE_RUN_ERROR', new Error('Specify the trainer list for a trainer assignment or removal.'), 400);
    }
    return this.editCourseRun(runId, {
      courseReferenceNumber: info.courseReferenceNumber,
      linkCourseRunTrainer: info.linkCourseRunTrainer,
    }, includeExpired);
  }

  async addSessionsToCourseRun(runId: string, info: EditRunInfo, includeExpired = OptionalSelector.NO) {
    return this.updateExistingRun(runId, { courseReferenceNumber: info.courseReferenceNumber },
      (info.sessions ?? []).map((session) => ({ ...session, action: 'add' })), includeExpired);
  }

  async updateSessionsFromCourseRun(runId: string, info: EditRunInfo, sessions: RunSessionEditInfo[], includeExpired = OptionalSelector.NO) {
    return this.updateExistingRun(runId, { courseReferenceNumber: info.courseReferenceNumber },
      sessions.map((session) => ({ ...session, action: 'update' })), includeExpired);
  }

  async deleteSessionsFromCourseRun(runId: string, info: EditRunInfo, sessions: RunSessionEditInfo[], includeExpired = OptionalSelector.NO) {
    return this.updateExistingRun(runId, { courseReferenceNumber: info.courseReferenceNumber },
      sessions.map((session) => ({ ...session, action: 'delete' })), includeExpired);
  }

  private async updateExistingRun(runId: string, patch: EditRunInfo, sessions: RunSessionEditInfo[], includeExpired: OptionalSelector) {
    try {
      return await withCourseRunPublishLock(`run:${String(runId).trim()}`, async (db) => {
        const view = await this.viewCourseRun(runId, includeExpired);
        const existing = extractCourseRun(view);
        if (hasSsgError(view) || !existing) {
          return this.writeFailure('SSG_RUN_SNAPSHOT_REQUIRED', new Error('The live SSG course run could not be read for preservation.'), 502);
        }
        if (String(existing.id ?? existing.runId ?? existing.courseRunId ?? runId).trim() !== String(runId).trim()) {
          return this.writeFailure('SSG_RUN_MISMATCH', new Error('SSG returned a different course run.'), 409);
        }
        const courseReferenceNumber = String(existing.referenceNumber ?? existing.courseReferenceNumber ?? patch.courseReferenceNumber).trim();
        if (courseReferenceNumber.toUpperCase() !== patch.courseReferenceNumber.trim().toUpperCase()) {
          return this.writeFailure('SSG_COURSE_MISMATCH', new Error('The course reference does not match this SSG run.'), 409);
        }
        const trainers = patch.linkCourseRunTrainer === undefined
          ? await preserveCourseRunTrainers(existing.linkCourseRunTrainer, db)
          : patch.linkCourseRunTrainer.map((trainer) => EditDeleteCourseRunUtils.trainerToPayload(trainer));
        const sessionChanges = await this.prepareSessionChanges(runId, courseReferenceNumber, sessions, includeExpired, existing.venue);
        const run = buildCourseRunEdit(existing, patch, trainers, sessionChanges);
        return this.writeCourseRun('edit', courseReferenceNumber, { run }, includeExpired, runId);
      });
    } catch (error) {
      return this.writeFailure('EDIT_COURSE_RUN_ERROR', error, 409);
    }
  }

  private async prepareSessionChanges(
    runId: string, courseReferenceNumber: string, sessions: RunSessionEditInfo[], includeExpired: OptionalSelector,
    runVenue: unknown,
  ) {
    if (!sessions.length) return [];
    let existing: Record<string, any>[] = [];
    if (sessions.some((session) => session.action !== 'add')) {
      const result = await this.viewCourseSessions(courseReferenceNumber, runId, includeExpired);
      const data = result.data as any;
      const values = data?.sessions ?? data?.result?.sessions ?? data?.data?.sessions ?? data?.data?.result?.sessions;
      if (hasSsgError(result) || !Array.isArray(values)) throw new Error('The live SSG sessions could not be read for preservation.');
      existing = values;
    }
    const seen = new Set<string>();
    return sessions.map((session) => {
      const action = session.action ?? 'update';
      if (action === 'add') {
        const change = buildSessionChange(session, action, { venue: runVenue });
        if (!change.startDate || !change.endDate || !change.startTime || !change.endTime || !change.modeOfTraining) {
          throw new Error('A new session needs dates, times and a mode of training.');
        }
        return change;
      }
      if (action !== 'update' && action !== 'delete') throw new Error('Invalid SSG session operation.');
      const id = String(session.sessionId ?? session.id ?? '').trim();
      const current = existing.find((entry) => String(entry.sessionId ?? entry.id) === id);
      if (!id || !current || seen.has(id)) throw new Error('A targeted SSG session could not be uniquely verified.');
      if (session.expectedStartDate &&
          String(session.expectedStartDate).replace(/-/g, '') !== String(current.startDate ?? '').replace(/-/g, '')) {
        throw new Error('The SSG session date has changed. Refresh the schedule before making this edit.');
      }
      seen.add(id);
      return buildSessionChange(action === 'delete' ? { sessionId: id } : { ...session, sessionId: id }, action, current);
    });
  }

  async deleteCourseRun(runId: string, info: DeleteRunInfo, includeExpired = OptionalSelector.NO) {
    try {
      const validation = EditDeleteCourseRunUtils.validateDeleteRunInfo(info);
      if (!validation.isValid) return this.writeFailure('DELETE_COURSE_RUN_ERROR', new Error(validation.errors.join(', ')), 400);
      return await withCourseRunPublishLock(`run:${String(runId).trim()}`, () =>
        this.writeCourseRun('edit', info.courseReferenceNumber, { run: { action: 'delete' } }, includeExpired, runId));
    } catch (error) {
      return this.writeFailure('DELETE_COURSE_RUN_ERROR', error);
    }
  }

  /** The only TMS transport for SSG course-run mutations. */
  private async writeCourseRun<T>(
    operation: 'publish' | 'edit', courseReferenceNumber: string, body: Record<string, unknown>,
    includeExpired?: OptionalSelector, runId?: string,
  ): Promise<SSGApiResponse<T>> {
    if (!this.credentials.encryptionKey || !this.credentials.uen) throw new Error('SSG encryption key and UEN are required.');
    const endpoint = operation === 'publish' ? '/courses/courseRuns/publish' : `/courses/courseRuns/edit/${encodeURIComponent(String(runId).trim())}`;
    const builder = new HTTPRequestBuilder()
      .withEndpoint(this.baseUrl, endpoint)
      .withMethod(HttpMethod.POST)
      .withHeader('Content-Type', 'application/json');
    if (this.credentials.certificateContent && this.credentials.privateKeyContent) {
      builder.withCertificate(this.credentials.certificateContent, this.credentials.privateKeyContent);
    }
    if (includeExpired !== undefined) builder.withParam('includeExpiredCourses', String(includeExpired === OptionalSelector.YES));
    builder.withBody(Cryptography.encryptJSON(this.credentials.encryptionKey, {
      course: { courseReferenceNumber, trainingProvider: { uen: this.credentials.uen }, ...body },
    }));
    const result = await handleRequest<T>(this.httpClient, builder.build());
    const status = Number(result.status);
    if (hasSsgError(result)) {
      return {
        ...result,
        status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502,
        error: {
          ...result.error,
          code: result.error?.code || 'SSG_COURSE_RUN_WRITE_REJECTED',
          message: result.error?.message || 'SSG rejected the course-run write.',
        },
      };
    }
    return { ...result, status };
  }

  private writeFailure(code: string, error: unknown, status = 502): SSGApiResponse<any> {
    if (error instanceof CourseRunPublishBusyError) {
      return { status: 409, error: { code: 'COURSE_RUN_WRITE_BUSY', message: 'Another SSG course-run write is in progress.' } };
    }
    return { status, error: { code, message: error instanceof Error ? error.message : 'SSG course-run write failed.' } };
  }


  /**
   * View course sessions
   * Equivalent to Python ViewCourseSessions class
   */
  async viewCourseSessions(
    courseReferenceNumber: string,
    courseRunId: string,
    includeExpired: OptionalSelector = OptionalSelector.NO,
    month?: number,
    year?: number
  ): Promise<SSGApiResponse<CourseSessionResponse>> {
    try {
      const builder = new HTTPRequestBuilder()
        .withEndpoint(this.baseUrl, `/courses/runs/${courseRunId}/sessions`)
        .withMethod(HttpMethod.GET)
        .withHeader('accept', 'application/json')
        .withHeader('Content-Type', 'application/json');

      // Add certificate authentication
      if (this.credentials.certificateContent && this.credentials.privateKeyContent) {
        builder.withCertificate(this.credentials.certificateContent, this.credentials.privateKeyContent);
      }

      // Add required query parameters
      builder.withParam('uen', this.credentials.uen);
      builder.withParam('courseReferenceNumber', courseReferenceNumber);

      // Add query parameter for expired courses
      switch (includeExpired) {
        case OptionalSelector.YES:
          builder.withParam('includeExpiredCourses', 'true');
          break;
        case OptionalSelector.NO:
          builder.withParam('includeExpiredCourses', 'false');
          break;
      }

      // Add month and year as sessionMonth parameter in MMYYYY format
      if (month !== undefined && year !== undefined && month >= 1 && month <= 12 && year >= 1900 && year <= 9999) {
        const formattedMonth = month < 10 ? `0${month}` : month.toString();
        const sessionMonth = `${formattedMonth}${year}`;
        builder.withParam('sessionMonth', sessionMonth);
      }

      const config = builder.build();
      return await handleRequest<CourseSessionResponse>(this.httpClient, config);
    } catch (error) {
      return {
        error: {
          code: 'VIEW_COURSE_SESSIONS_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error'
        },
        status: 0
      };
    }
  }

  /**
   * Update encryption key and other credentials
   */
  updateCredentials(credentials: SSGCredentials): void {
    this.credentials = credentials;
  }

  /**
   * Get current UEN
   */
  getCurrentUEN(): string {
    return this.credentials.uen;
  }
}

// Factory function to create SSG API client
export const createSSGCourseAPI = (
  baseUrl: string,
  credentials: SSGCredentials
): SSGCourseAPI => {
  return new SSGCourseAPI(baseUrl, credentials);
};

// Export specific course operation functions for convenience
export class CourseOperations {
  private api: SSGCourseAPI;

  constructor(api: SSGCourseAPI) {
    this.api = api;
  }

  async getCourseRun(runId: string, includeExpired?: OptionalSelector) {
    return this.api.viewCourseRun(runId, includeExpired);
  }

  async getCourseRunsByCode(
    courseReferenceNumber: string,
    options?: { page?: number; pageSize?: number; includeExpired?: boolean; uen?: string }
  ) {
    return this.api.searchCourseRunsByCode(courseReferenceNumber, options);
  }

  async createCourseRun(runInfo: AddRunInfo, includeExpired?: OptionalSelector) {
    return this.api.addCourseRun(runInfo, includeExpired);
  }

  async updateCourseRun(runId: string, runInfo: EditRunInfo, includeExpired?: OptionalSelector) {
    return this.api.editCourseRun(runId, runInfo, includeExpired);
  }

  async removeCourseRun(runId: string, runInfo: DeleteRunInfo, includeExpired?: OptionalSelector) {
    return this.api.deleteCourseRun(runId, runInfo, includeExpired);
  }

  async getCourseSessions(
    courseReferenceNumber: string, 
    courseRunId: string, 
    includeExpired?: OptionalSelector
  ) {
    return this.api.viewCourseSessions(courseReferenceNumber, courseRunId, includeExpired);
  }
}
