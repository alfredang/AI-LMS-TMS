import { withVenueRooms } from './venueRoom';
import { EditDeleteCourseRunUtils, type EditRunInfo, type RunSessionEditInfo } from './models/edit-delete-course-run';
import { OptionalSelector, TrainerType } from './models/course-runs';
import type { AddRunIndividualInfo } from './models/add-course-run';
import type { DirectApplicationInstantConfirmSettings } from '../directApplicationInstantConfirmSettings';

type Fields = Record<string, any>;
type SessionOperation = 'add' | 'update' | 'delete';

const venueKeys = ['block', 'street', 'floor', 'unit', 'building', 'postalCode', 'room', 'wheelChairAccess'];
const writableRunKeys = [
  'sequenceNumber', 'scheduleInfoType', 'scheduleInfo', 'venue', 'intakeSize', 'threshold',
  'registeredUserCount', 'modeOfTraining', 'courseAdminEmail', 'courseVacancy', 'file',
  'notShownToPublic', 'toAppendCourseApplicationURL', 'courseApplicationUrl',
];

const object = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const provided = (value: Fields) => Object.fromEntries(Object.entries(value).filter(([, field]) => field != null));
const pick = (value: Fields, keys: string[]) => provided(Object.fromEntries(keys.map((key) => [key, value[key]])));
const modeCode = (value: unknown) => typeof value === 'object' && value !== null ? object(value).code : value;
const wheelchair = (value: unknown) => value === true || value === OptionalSelector.YES || value === 'true';
const asDay = (value: unknown) => String(value ?? '').replace(/-/g, '');

function day(value: unknown): number | undefined {
  if (value == null || value === '' || value === 0 || value === '0') return undefined;
  const text = asDay(value);
  const date = new Date(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00Z`);
  if (!/^\d{8}$/.test(text) || Number.isNaN(date.getTime()) || asDay(date.toISOString().slice(0, 10)) !== text) {
    throw new Error('A course or session date in the SSG update is invalid.');
  }
  return Number(text);
}

const registrationDay = (value: unknown) => value === 0 || value === '0' ? 0 : day(value);

function flatVenue(value: Fields) {
  const venue = pick(value, venueKeys);
  if (venue.wheelChairAccess !== undefined) venue.wheelChairAccess = wheelchair(venue.wheelChairAccess);
  return venue;
}

function withChangedVenue(existing: unknown, changes: Fields) {
  const baseline = object(existing);
  const venue = { ...baseline, ...changes };
  // Retain the existing room on unrelated edits. Derive it only when the
  // requested floor/unit changed and the existing room described that unit.
  const unitChanged = changes.floor !== undefined || changes.unit !== undefined;
  if (unitChanged && changes.room === undefined) {
    const previousUnitRoom = withVenueRooms({ floor: baseline.floor, unit: baseline.unit, room: '' }).room;
    if (!baseline.room || baseline.room === previousUnitRoom) return withVenueRooms({ ...venue, room: '' });
  }
  return venue;
}

function flatFile(info: Fields, existing?: unknown) {
  if (info.fileName === undefined && info.fileContent === undefined) return undefined;
  return { ...object(existing), ...provided({ Name: info.fileName, content: info.fileContent }) };
}

/** Accept the older nested form at the API boundary as an explicit field patch. */
export function courseRunEditInfo(body: Fields): EditRunInfo {
  const run = body.course?.run ?? body.run;
  if (!run) return body as EditRunInfo;
  const toIso = (value: unknown) => asDay(value).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') || undefined;
  return provided({
    courseReferenceNumber: body.course?.courseReferenceNumber ?? body.courseReferenceNumber,
    openingRegistrationDate: toIso(run.registrationDates?.opening),
    closingRegistrationDate: toIso(run.registrationDates?.closing),
    courseStartDate: toIso(run.courseDates?.start),
    courseEndDate: toIso(run.courseDates?.end),
    ...flatVenue(object(run.venue)),
    ...pick(run, ['sequenceNumber', 'scheduleInfo', 'intakeSize', 'threshold', 'registeredUserCount', 'courseAdminEmail', 'courseVacancy', 'sessions']),
    modeOfTraining: modeCode(run.modeOfTraining),
    scheduleInfoTypeCode: run.scheduleInfoType?.code,
    scheduleInfoTypeDescription: run.scheduleInfoType?.description,
    fileName: run.file?.Name ?? run.file?.name,
    fileContent: run.file?.content,
    linkCourseRunTrainer: run.linkCourseRunTrainer?.map(({ trainer }: Fields) => provided({
      trainerIdNumber: trainer?.idNumber,
      trainerTypeCode: trainer?.trainerType?.code,
      trainerTypeDescription: trainer?.trainerType?.description,
    })),
  }) as EditRunInfo;
}

function sessionVenue(info: Fields) {
  const prefixed = Object.fromEntries(venueKeys.map(key => [key, info[`session${key[0].toUpperCase()}${key.slice(1)}`]]));
  return { ...flatVenue(info), ...flatVenue(prefixed), ...flatVenue(object(info.venue)) };
}

export function buildSessionChange(info: RunSessionEditInfo | Fields, action: SessionOperation, current?: Fields) {
  const id = info.sessionId ?? info.id;
  const venue = withChangedVenue(current?.venue, sessionVenue(info));
  const previousStart = day(current?.startDate);
  const previousEnd = day(current?.endDate);
  const start = day(info.moveToDate ?? info.startDate) ?? previousStart;
  let end = day(info.endDate) ?? previousEnd;
  if (info.moveToDate) {
    if (!start || !previousStart || !previousEnd || previousEnd < previousStart) {
      throw new Error('SSG did not provide a valid session window to move.');
    }
    const utc = (value: number) => {
      const text = String(value);
      return Date.UTC(Number(text.slice(0, 4)), Number(text.slice(4, 6)) - 1, Number(text.slice(6, 8)));
    };
    end = day(new Date(utc(start) + utc(previousEnd) - utc(previousStart)).toISOString().slice(0, 10));
  }
  if (start && end && end < start) throw new Error('The session end date is before its start date.');
  return provided({
    action,
    sessionId: id == null ? undefined : String(id),
    startDate: start && String(start),
    endDate: end && String(end),
    startTime: info.startTime ?? current?.startTime,
    endTime: info.endTime ?? current?.endTime,
    modeOfTraining: modeCode(info.modeOfTraining ?? current?.modeOfTraining),
    venue: Object.keys(venue).length ? venue : undefined,
    primaryVenue: info.primaryVenue ?? current?.primaryVenue,
  });
}

export function buildCourseRunEdit(current: Fields, patch: EditRunInfo, trainerLinks: Fields[], sessions?: Fields[]) {
  if (!current.venue || typeof current.venue !== 'object' || Array.isArray(current.venue)) {
    throw new Error('SSG did not return the existing venue to preserve.');
  }
  const run: Fields = { action: 'update', ...pick(current, writableRunKeys) };
  const supplied = provided(patch);
  for (const key of ['sequenceNumber', 'scheduleInfo', 'intakeSize', 'threshold', 'registeredUserCount', 'courseAdminEmail']) {
    if (Object.hasOwn(supplied, key)) run[key] = supplied[key];
  }
  if (patch.courseVacancy != null) {
    run.courseVacancy = { ...object(current.courseVacancy), ...provided(object(patch.courseVacancy)) };
  }
  // A zero is a real existing value. Company defaults apply only to creation.
  for (const key of ['intakeSize', 'threshold']) {
    if (typeof run[key] === 'string' && /^\d+$/.test(run[key])) run[key] = Number(run[key]);
    if (!Number.isInteger(run[key]) || run[key] < 0) {
      throw new Error(`SSG did not provide a valid ${key} to preserve.`);
    }
  }
  const registrationDates = provided({
    opening: registrationDay(patch.openingRegistrationDate ?? current.registrationOpeningDate ?? current.registrationDates?.opening),
    closing: registrationDay(patch.closingRegistrationDate ?? current.registrationClosingDate ?? current.registrationDates?.closing),
  });
  if ((patch.openingRegistrationDate != null || patch.closingRegistrationDate != null) &&
      registrationDates.opening && registrationDates.closing && registrationDates.closing < registrationDates.opening) {
    throw new Error('The closing registration date is before its opening date.');
  }
  const courseDates = provided({
    start: day(patch.courseStartDate ?? current.courseStartDate ?? current.courseDates?.start),
    end: day(patch.courseEndDate ?? current.courseEndDate ?? current.courseDates?.end),
  });
  for (const session of sessions ?? []) {
    if (session.action === 'delete') continue;
    const start = day(session.startDate);
    const end = day(session.endDate) ?? start;
    if (start && (!courseDates.start || start < courseDates.start)) courseDates.start = start;
    if (end && (!courseDates.end || end > courseDates.end)) courseDates.end = end;
  }
  if (!courseDates.start || !courseDates.end || courseDates.end < courseDates.start) {
    throw new Error('SSG did not provide valid course run dates for this edit.');
  }
  run.registrationDates = registrationDates;
  run.courseDates = courseDates;
  const scheduleType = provided({ code: patch.scheduleInfoTypeCode, description: patch.scheduleInfoTypeDescription });
  if (Object.keys(scheduleType).length) run.scheduleInfoType = { ...object(run.scheduleInfoType), ...scheduleType };
  const venue = flatVenue(patch);
  if (Object.keys(venue).length) run.venue = withChangedVenue(run.venue, venue);
  if (patch.modeOfTraining != null || run.modeOfTraining != null) run.modeOfTraining = modeCode(patch.modeOfTraining ?? run.modeOfTraining);
  const file = flatFile(patch, run.file);
  if (file) run.file = file;
  run.linkCourseRunTrainer = trainerLinks;
  if (sessions?.length) run.sessions = sessions;
  return run;
}

export function existingTrainerLink(idNumber: string) {
  return EditDeleteCourseRunUtils.trainerToPayload({
    trainerIdNumber: idNumber, trainerTypeCode: TrainerType.EXISTING, trainerTypeDescription: 'Existing',
  });
}

export function prepareNewCourseRun(input: Fields, settings: DirectApplicationInstantConfirmSettings): Fields {
  const flat = input as AddRunIndividualInfo;
  const nested = input.courseDates ? input : provided({
    sequenceNumber: flat.sequenceNumber,
    registrationDates: provided({ opening: day(flat.openingRegistrationDate), closing: day(flat.closingRegistrationDate) }),
    courseDates: provided({ start: day(flat.courseStartDate), end: day(flat.courseEndDate) }),
    scheduleInfoType: provided({ code: flat.scheduleInfoTypeCode, description: flat.scheduleInfoTypeDescription }),
    scheduleInfo: flat.scheduleInfo,
    venue: flatVenue(flat), modeOfTraining: flat.modeOfTraining, courseAdminEmail: flat.courseAdminEmail,
    courseVacancy: typeof flat.courseVacancy === 'string' ? { code: flat.courseVacancy } : flat.courseVacancy,
    file: flatFile(flat), intakeSize: flat.intakeSize, threshold: flat.threshold, registeredUserCount: flat.registeredUserCount,
    sessions: flat.sessions?.map((session) => {
      const { action: _action, ...fields } = buildSessionChange(session, 'add');
      return fields;
    }),
    linkCourseRunTrainer: flat.linkCourseRunTrainer?.map((trainer) => EditDeleteCourseRunUtils.trainerToPayload(trainer)),
  });
  const positiveInteger = (value: unknown, fallback: number) => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
  };
  const run = provided({
    ...nested,
    intakeSize: positiveInteger(nested.intakeSize, settings.intakeSize),
    threshold: nested.threshold === 0 || nested.threshold === '0' ? 0 : positiveInteger(nested.threshold, settings.threshold),
  });
  if (!run.linkCourseRunTrainer?.length) delete run.linkCourseRunTrainer;
  if (run.file?.Name === '' && run.file?.content === '') delete run.file;
  return withVenueRooms(run);
}
