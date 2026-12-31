import { restoreClassCalendarEvents, removeClassCalendarEvents } from './ensureClassCalendarEvent';
import { flushCalendarStatus } from './googleCalendarWriter';

// Older callers may wake the worker. Without a saved Admin Calendar change this does nothing.
export function triggerClassCalendarSync(courseRunId: string): void {
  void syncClassCalendarNow(courseRunId);
}
export async function syncClassCalendarNow(courseRunId: string): Promise<void> {
  if (courseRunId) await flushCalendarStatus(courseRunId);
}

export async function applyRunStatus(courseRunId: string, previous: string, status: string) {
  if (!courseRunId || previous === status) return { status: 'unchanged' };
  try {
    if (previous === 'Cancelled') return await restoreClassCalendarEvents(courseRunId);
    if (status !== 'Cancelled') return { status: 'unchanged' };
    const result = await removeClassCalendarEvents(courseRunId, { reason: 'class cancelled', requireCancelled: true });
    return result.errors || result.status !== 'ok'
      ? { status: 'review', reason: result.reason || 'Check remaining Google events.' }
      : { status: 'removed' };
  } catch { return { status: 'review', reason: 'Unable to verify the Google Calendar update.' }; }
}
