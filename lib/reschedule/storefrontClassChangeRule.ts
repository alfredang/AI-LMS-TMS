/**
 * Website reschedule and withdrawal requests are recorded in the TMS (user request, 2026-12-21).
 *
 * The storefront (ai-mms) has two learner forms: Class Reschedule Request (MMD_Reschedule) and
 * the Withdrawal Form (MMD_Refund). Every request for a funded class that reaches the TMS is
 * kept in `storefront_class_change`, one row per form submission, and listed on Admin →
 * Reschedule & Cancel → Learner requests:
 *
 *   - reschedule: recorded by POST /api/external/reschedule-request with what the TMS did
 *     (moved, or why it could not move the learner). A repeated request updates its row. Every
 *     WSQ request is sent, also one the learner typed by hand with no class picked (user rule
 *     2026-12-21): its row keeps the date asked as typed and the classes the TMS found for it.
 *   - withdrawal: recorded by POST /api/external/withdrawal-request with what the TMS did. For a
 *     class the learner picked that has not started, the learner is taken off the class and its
 *     calendar events, and a class with nobody left is Cancelled (lib/reschedule/withdrawalRequest.ts).
 *     The flow cancels the learner's TPGateway enrolment first (user rule 2026-12-21); when
 *     TPGateway refuses, staff cancel it on this page. A learner who attended is never changed
 *     (lib/enrolment/attendedCancelRule.ts). Finance decides any refund.
 *
 * A non-WSQ (C-code) class belongs to the storefront (lib/calendar/myCalendarRule.ts), so its
 * requests stay there and are not recorded here.
 *
 * The NRIC a learner types on the withdrawal form is kept masked (last 4 characters).
 *
 * Pure: no database, no network. tests/storefront-class-change-rule.test.ts holds the rule.
 */

export type ClassChangeKind = 'reschedule' | 'withdrawal';
export type ClassChangeStatus = 'received' | 'completed' | 'failed';

export const STOREFRONT_CLASS_CHANGE_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS storefront_class_change (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('reschedule', 'withdrawal')),
  source_site TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL,
  learner_name TEXT,
  learner_email TEXT,
  learner_phone TEXT,
  nric_masked TEXT,
  course_code TEXT,
  course_title TEXT,
  current_run_id TEXT,
  target_run_id TEXT,
  order_ref TEXT,
  net_amount_paid TEXT,
  sfc_claimed TEXT,
  refund_amount TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'completed', 'failed')),
  result_note TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  submitted_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS storefront_class_change_received_idx ON storefront_class_change (received_at DESC);
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS original_date TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS requested_date TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up JSONB;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_steps JSONB;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_started_at TIMESTAMPTZ;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_cleaned_at TIMESTAMPTZ;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_error TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_email_to TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_email_cc TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_emailed_at TIMESTAMPTZ;`;

export interface ClassChangeRecord {
  kind: ClassChangeKind;
  sourceSite: string;
  sourceId: string;
  learnerName: string | null;
  learnerEmail: string | null;
  learnerPhone: string | null;
  nricMasked: string | null;
  courseCode: string | null;
  courseTitle: string | null;
  currentRunId: string | null;
  targetRunId: string | null;
  orderRef: string | null;
  netAmountPaid: string | null;
  sfcClaimed: string | null;
  refundAmount: string | null;
  reason: string | null;
  /** Reschedule: the start date of the class left and the new date asked, as the learner gave them ("april"). */
  originalDate: string | null;
  requestedDate: string | null;
  submittedAt: string | null;
}

const text = (v: unknown, max: number): string | null => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

/** Only the last 4 characters of an NRIC / FIN are kept. */
export function maskNric(value: unknown): string | null {
  const s = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  if (!s) return null;
  const tail = s.slice(-4);
  return `${'*'.repeat(Math.max(s.length - tail.length, 1))}${tail}`;
}

/** A non-WSQ (C + digit) class is the storefront's: its requests are not recorded here. */
export function recordedHere(courseCode: unknown): boolean {
  return !/^C[0-9]/i.test(String(courseCode ?? '').trim());
}

const isEmail = (v: string | null) => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

const isoOrNull = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function base(kind: ClassChangeKind, r: Record<string, unknown>): ClassChangeRecord {
  return {
    kind,
    sourceSite: text(r.sourceSite, 60) ?? '',
    sourceId: text(r.sourceId, 60) ?? '',
    learnerName: text(r.learnerName, 200),
    learnerEmail: text(r.learnerEmail, 200)?.toLowerCase() ?? null,
    learnerPhone: text(r.learnerPhone, 40),
    nricMasked: null,
    courseCode: text(r.courseCode, 64),
    courseTitle: text(r.courseTitle, 300),
    currentRunId: text(r.currentRunId, 40),
    targetRunId: text(r.targetRunId, 40),
    orderRef: null, netAmountPaid: null, sfcClaimed: null, refundAmount: null, reason: null,
    originalDate: text(r.originalStartDate, 60), requestedDate: text(r.newStartDate, 120),
    submittedAt: isoOrNull(r.submittedAt),
  };
}

/** The reschedule form's request, as the storefront posts it to /api/external/reschedule-request. */
export function rescheduleRecord(request: Record<string, unknown>): ClassChangeRecord | null {
  const rec = base('reschedule', request || {});
  // Without the storefront's own id two submissions cannot be told apart: not recorded.
  return rec.sourceId ? rec : null;
}

/** The withdrawal form's data. `errors` is empty when it can be recorded. */
export function withdrawalRecord(request: Record<string, unknown>): { record: ClassChangeRecord; errors: string[] } {
  const r = request || {};
  const record: ClassChangeRecord = {
    ...base('withdrawal', r),
    targetRunId: null,
    nricMasked: maskNric(r.nric),
    orderRef: text(r.orderRef, 120),
    netAmountPaid: text(r.netAmountPaid, 60),
    sfcClaimed: text(r.skillsfutureClaimed, 60),
    refundAmount: text(r.refundAmount, 60),
    reason: text(r.reason, 2000),
  };
  const errors: string[] = [];
  if (!record.sourceId) errors.push('request.sourceId is required');
  if (!record.learnerName) errors.push('request.learnerName is required');
  if (!isEmail(record.learnerEmail)) errors.push('request.learnerEmail must be an email address');
  if (!record.courseCode && !record.courseTitle) errors.push('request.courseCode or request.courseTitle is required');
  return { record, errors };
}

/** Plain words for the page's Status column. */
export function classChangeStatusLabel(kind: ClassChangeKind, status: ClassChangeStatus): string {
  if (kind === 'withdrawal') return status === 'completed' ? 'Removed from class' : status === 'failed' ? 'Not removed' : 'Received';
  if (status === 'completed') return 'Moved';
  if (status === 'failed') return 'Not moved';
  return 'In progress';
}
