import { clearAdminRangeCache } from '../calendar/adminRangeCache';
import { getApiUrl } from '../urlHelpers';

/** A Google warning is separate from a failed class save. Keep the saved type visible. */
export async function saveClassType(id: string, classType: string): Promise<string | undefined> {
  const response = await fetch(getApiUrl('/api/admin/upcoming-classes'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, class_type: classType }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success || result.data?.class_type !== classType) {
    throw new Error(result?.error || 'Could not save the class type. Please try again.');
  }
  clearAdminRangeCache();
  return result.calendarTitleWarning;
}
