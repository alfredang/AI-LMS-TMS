import { mmsCalendarConfig } from '../calendar/mmsCalendarConfig';
import { parseStorefrontClass, type StorefrontClassEdit } from './storefrontClassRule';
import { getStorefrontClass, removeStorefrontClass, saveStorefrontClass, type StorefrontCalendarAnswer } from './storefrontClassStore';

/**
 * A change staff make to a non-WSQ class on the Admin Calendar (user request, 2026-12-28: "all
 * edit/delete must start from the LMS admin calendar"). The storefront holds the class's roster,
 * attendance and course page, so it checks and applies the change first (POST
 * <storefront>/courses/api_lms_class, the registration feed key) and answers with the class as it
 * now is; that copy is saved here and written to Google. Refused there = nothing changes anywhere.
 */
export type StorefrontEditOutcome =
  | { ok: true; removed: boolean; notes: string[]; calendar: StorefrontCalendarAnswer }
  | { ok: false; status: number; error: string };

export async function applyStorefrontEdit(site: string, runId: number, edit: StorefrontClassEdit, actor: string): Promise<StorefrontEditOutcome> {
  const held = await getStorefrontClass(site, runId);
  if (!held) return { ok: false, status: 404, error: 'This class is no longer on the Admin Calendar' };
  const config = await mmsCalendarConfig().catch(() => null);
  if (!config || config.target.countryCode.toLowerCase() !== site) {
    return { ok: false, status: 503, error: 'The storefront is not connected here, so the class cannot be changed' };
  }
  let answer: any = null;
  try {
    const res = await fetch(new URL('courses/api_lms_class', config.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': config.apiKey },
      body: JSON.stringify({ dryRun: false, runId, classId: held.classId, actor, ...edit }),
      signal: AbortSignal.timeout(60000),
    });
    answer = await res.json().catch(() => null);
    if (!answer) return { ok: false, status: 502, error: `The storefront gave no answer (HTTP ${res.status}). Reload the calendar to see whether the class changed.` };
  } catch (e: any) {
    console.error('[storefront-class] edit not answered', held.classId, e?.message || e);
    return { ok: false, status: 502, error: 'The storefront did not answer. Reload the calendar to see whether the class changed.' };
  }
  if (!answer.success) return { ok: false, status: 409, error: String(answer.error || 'The storefront refused the change') };
  const notes = (Array.isArray(answer.notes) ? answer.notes : []).map(String).filter(Boolean);
  if (answer.removed) {
    const r = await removeStorefrontClass({
      site, runId, classId: held.classId, version: Number(answer.version) || Date.now(),
      eventIds: Object.values(answer.eventIds || {}).map(String).filter(Boolean),
    });
    return { ok: true, removed: true, notes, calendar: r.calendar };
  }
  const { value, errors } = parseStorefrontClass(answer.class);
  if (!value || value.runId !== runId || value.site !== site) {
    console.error('[storefront-class] unreadable class after an edit', held.classId, errors);
    return { ok: false, status: 502, error: 'The change was made, but the storefront sent the class back in a form the LMS cannot read. It is sent again within a minute.' };
  }
  const r = await saveStorefrontClass(value);
  return { ok: true, removed: false, notes, calendar: r.calendar };
}
