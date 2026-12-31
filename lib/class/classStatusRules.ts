export const CLASS_STATUSES = ['Pending', 'Confirmed', 'Unconfirmed', 'Cancelled'] as const;
export type ClassStatus = typeof CLASS_STATUSES[number];

export interface ManualStatusChange {
  id: string;
  expected: ClassStatus;
  status: ClassStatus;
  confirmed: true;
  cancelEnrolmentsOnTpg?: boolean;
  releaseTrainer?: boolean;
  notify?: { subject: string; message: string; reason?: string; recipients: string[] };
}

export function validManualChange(input: unknown): input is ManualStatusChange {
  if (!input || typeof input !== 'object') return false;
  if ('bookingKey' in input || 'startDate' in input) return false;
  const change = input as ManualStatusChange;
  const { id, expected, status, confirmed, cancelEnrolmentsOnTpg, releaseTrainer, notify } = change;
  if (typeof id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
      || confirmed !== true || !CLASS_STATUSES.includes(expected) || !CLASS_STATUSES.includes(status)
      || (status === expected && !releaseTrainer)) return false;
  if (releaseTrainer !== undefined && typeof releaseTrainer !== 'boolean') return false;
  if (releaseTrainer && (status !== 'Unconfirmed' || expected === 'Cancelled')) return false;
  if (cancelEnrolmentsOnTpg !== undefined && typeof cancelEnrolmentsOnTpg !== 'boolean') return false;
  if (status !== 'Cancelled' && (cancelEnrolmentsOnTpg || notify !== undefined)) return false;
  return notify === undefined || (!!notify && typeof notify.message === 'string' && !!notify.message.trim()
    && typeof notify.subject === 'string' && !!notify.subject.trim() && !/[\r\n]/.test(notify.subject)
    && (notify.reason === undefined || typeof notify.reason === 'string')
    && Array.isArray(notify.recipients) && notify.recipients.length > 0
    && notify.recipients.every(email => typeof email === 'string' && !!email.trim()));
}

export type BookingStatus = Exclude<ClassStatus, 'Confirmed'>;
export interface BookingTarget { bookingKey: string; startDate: string }
export interface BookingStatusChange extends BookingTarget {
  expected: ClassStatus;
  status: ClassStatus;
  confirmed: true;
}

export function hasCourseRunId(id: string | null | undefined) {
  const value = id?.trim();
  return !!value && !/^STAGED-/i.test(value);
}

export function validBookingChange(input: unknown): input is BookingStatusChange & { status: BookingStatus; expected: BookingStatus } {
  if (!input || typeof input !== 'object') return false;
  const change = input as BookingStatusChange;
  const { bookingKey, startDate, expected, status } = change;
  return Object.keys(change).every(k => ['bookingKey', 'startDate', 'expected', 'status', 'confirmed'].includes(k)) &&
    typeof bookingKey === 'string' && /^class:[a-f0-9]{64}$/.test(bookingKey) &&
    typeof startDate === 'string' && /^20\d\d-\d\d-\d\d$/.test(startDate) &&
    Number.isFinite(Date.parse(startDate)) && new Date(startDate).toISOString().slice(0, 10) === startDate &&
    change.confirmed === true && expected !== status && expected !== 'Confirmed' && status !== 'Confirmed' &&
    CLASS_STATUSES.includes(expected) && CLASS_STATUSES.includes(status);
}
