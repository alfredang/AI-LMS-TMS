// The venue shown on a Physical class's "Class Details" card.
//
// A class run's venue comes from its own course_run.venue_* columns (filled
// from TPGateway). Most runs carry only floor / unit / postal code, and the
// ones with a street spell the tenant's own premises inconsistently, so a run
// with no venue, or one at the tenant's own postal code, shows the tenant's
// default class venue. A run at another postal code (a client's premises)
// shows its own venue.
//
// The default is tenant config: a per-tenant value keyed by UEN, else the
// tenant's company address. Never hardcode one tenant's address in a view.

export interface ClassVenueFields {
  venue_block?: string | null;
  venue_street?: string | null;
  venue_building?: string | null;
  venue_floor?: string | null;
  venue_unit?: string | null;
  venue_postal_code?: string | null;
}

const clean = (v?: string | null) => (v ?? '').trim();

function postalOf(address: string): string {
  const m = address.match(/\b(\d{6})\b(?!.*\b\d{6}\b)/);
  return m ? m[1] : '';
}

/**
 * True when the class is at the tenant's own premises: no venue on the run, or the tenant's postal code.
 * The class emails use it (TENANT_VENUE / OTHER_VENUE) to give the centre's directions only there;
 * a class held elsewhere shows its own address (user rule, 2026-12-18).
 */
export function isTenantVenue(run: ClassVenueFields, tenantDefault: string): boolean {
  const postal = clean(run.venue_postal_code);
  const fallback = clean(tenantDefault);
  if (!postal) return true;
  return !!fallback && postal === postalOf(fallback);
}

/**
 * The address to show for a Physical class. `tenantDefault` is the tenant's
 * default class venue ('' when the tenant has none).
 */
export function formatClassVenue(run: ClassVenueFields, tenantDefault: string): string {
  const block = clean(run.venue_block);
  const street = clean(run.venue_street);
  const building = clean(run.venue_building);
  const floor = clean(run.venue_floor);
  const unit = clean(run.venue_unit);
  const postal = clean(run.venue_postal_code);
  const fallback = clean(tenantDefault);

  const unitPart = floor && unit ? `#${floor}-${unit}` : floor ? `Level ${floor}` : unit ? `#${unit}` : '';
  const postalPart = postal ? `Singapore ${postal}` : '';

  // At the tenant's own premises (same postal code) or with no address at all:
  // the tenant's default, written the same way on every class.
  if (fallback && (!postal || postal === postalOf(fallback))) return fallback;

  // Somewhere else (a client's premises): the run's own venue.
  if (street || postal) {
    return [[block, street].filter(Boolean).join(' '), unitPart, building, postalPart]
      .filter(Boolean)
      .join(', ');
  }
  return fallback;
}
