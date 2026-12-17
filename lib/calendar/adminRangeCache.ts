/**
 * The Admin Calendar's last-seen copy of each range (2026-12-17), in the browser's memory.
 *
 * The Admin Calendar is where staff change classes, so it always asks the server again; this
 * cache only decides what is on screen WHILE that request runs. Going back to a month already
 * visited paints its last copy at once instead of an empty grid, and the fresh answer replaces
 * it when it arrives. Nothing here is ever shown in place of a server answer.
 *
 * Memory only (a range is about a megabyte: too large for sessionStorage), a few ranges at
 * most, oldest dropped first, and cleared on logout with clearAdminRangeCache().
 *
 * No app imports, so it is unit-testable.
 */

const MAX_RANGES = 8;

// A Map keeps insertion order: the first key is the least recently stored.
const ranges = new Map<string, unknown[]>();

export const adminRangeKey = (start: string, end: string): string => `${start}|${end}`;

/** The last copy of a range, or null when it has not been seen. */
export function getAdminRange<T>(key: string): T[] | null {
  return (ranges.get(key) as T[] | undefined) || null;
}

/** Keep a range's events as its last copy. */
export function setAdminRange<T>(key: string, events: T[]): void {
  ranges.delete(key);
  ranges.set(key, events);
  while (ranges.size > MAX_RANGES) {
    const oldest = ranges.keys().next().value;
    if (oldest === undefined) break;
    ranges.delete(oldest);
  }
}

/** Drop everything: call on logout so nothing crosses accounts. */
export function clearAdminRangeCache(): void {
  ranges.clear();
}

/** Ranges held, for tests. */
export const adminRangeCount = (): number => ranges.size;
