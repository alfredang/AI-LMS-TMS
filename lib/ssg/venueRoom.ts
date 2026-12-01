/**
 * The venue room is not asked for (user rule, 2026-12-01): staff enter floor and unit
 * only. SSG's course-run API still expects a room on every venue, so the room sent is
 * the unit itself, "#<floor>-<unit>" (e.g. "#07-86"), unless a room was given.
 *
 * `withVenueRooms` fills the room on every venue-shaped object of an outgoing SSG
 * course-run payload (run venue, session venues, flat run fields). Every payload a class
 * sends to SSG goes through it just before encryption.
 */

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());

/** "#07-86" from floor "07" and unit "86"; '' when either is missing. */
export function unitAsRoom(floor: unknown, unit: unknown): string {
  const f = text(floor).replace(/^#/, '');
  const u = text(unit).replace(/^#/, '');
  return f && u ? `#${f}-${u}` : '';
}

/** The room to send: the given room, else the unit. */
export function venueRoom(v: { room?: unknown; floor?: unknown; unit?: unknown } | null | undefined): string {
  if (!v) return '';
  return text(v.room) || unitAsRoom(v.floor, v.unit);
}

/**
 * A copy of the payload with an empty room filled from floor + unit on every venue.
 * Works on a JSON copy, so shared venue constants are never changed.
 */
export function withVenueRooms<T>(payload: T): T {
  if (!payload || typeof payload !== 'object') return payload;
  const copy = JSON.parse(JSON.stringify(payload)) as T;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const o = node as Record<string, unknown>;
    if ('floor' in o && 'unit' in o && !text(o.room)) {
      const room = unitAsRoom(o.floor, o.unit);
      if (room) o.room = room;
    }
    if ('sessionFloor' in o && 'sessionUnit' in o && !text(o.sessionRoom)) {
      const room = unitAsRoom(o.sessionFloor, o.sessionUnit);
      if (room) o.sessionRoom = room;
    }
    Object.values(o).forEach(walk);
  };
  walk(copy);
  return copy;
}
