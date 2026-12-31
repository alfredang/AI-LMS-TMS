export interface ReconcileResult {
  status: 'ok' | 'skipped';
  reason?: string;
  removedStale: number;
  created: number;
  adopted: number;
  kept: number;
  attendeesAdded: number;
  attendeesRemoved: number;
  errors: number;
}

export async function reconcileRunCalendar(courseRunId: string): Promise<ReconcileResult> {
  const out: ReconcileResult = { status: 'ok', removedStale: 0, created: 0, adopted: 0, kept: 0, attendeesAdded: 0, attendeesRemoved: 0, errors: 0 };
  return { ...out, status: 'skipped', reason: 'Google Calendar follows saved Admin Calendar changes.' };
}
