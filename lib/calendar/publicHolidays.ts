/**
 * Public holidays shown on the Learner, Trainer and Admin Calendars (user request, 2026-12-14).
 *
 * Source: Ministry of Manpower, https://www.mom.gov.sg/employment-practices/public-holidays
 * (2025–2027 checked against MOM on 2026-12-14). Each holiday is listed on its own date; when it
 * falls on a Sunday, MOM makes the Monday after a public holiday too, listed here with
 * `observed: true`. MOM publishes the next year's list around mid-year: add it here then
 * (tests/public-holidays.test.ts fails once the coming year is missing).
 *
 * Every tenant runs SSG/WSQ classes in Singapore, so SG is the only country today; the data is
 * keyed by country so another can be added without changing the calendars.
 *
 * DB-free and browser-safe: the calendars import it directly.
 */

export interface PublicHoliday {
  /** YYYY-MM-DD */
  date: string;
  name: string;
  /** The weekday holiday given for a holiday that falls on a Sunday. */
  observed?: boolean;
}

export type HolidayCountry = 'SG';

const SG: PublicHoliday[] = [
  // 2025
  { date: '2025-01-01', name: "New Year's Day" },
  { date: '2025-01-29', name: 'Chinese New Year' },
  { date: '2025-01-30', name: 'Chinese New Year' },
  { date: '2025-03-31', name: 'Hari Raya Puasa' },
  { date: '2025-04-18', name: 'Good Friday' },
  { date: '2025-05-01', name: 'Labour Day' },
  { date: '2025-05-03', name: 'Polling Day' },
  { date: '2025-05-12', name: 'Vesak Day' },
  { date: '2025-06-07', name: 'Hari Raya Haji' },
  { date: '2025-08-09', name: 'National Day' },
  { date: '2025-10-20', name: 'Deepavali' },
  { date: '2025-12-25', name: 'Christmas Day' },
  // 2026
  { date: '2026-01-01', name: "New Year's Day" },
  { date: '2026-02-17', name: 'Chinese New Year' },
  { date: '2026-02-18', name: 'Chinese New Year' },
  { date: '2026-03-21', name: 'Hari Raya Puasa' },
  { date: '2026-04-03', name: 'Good Friday' },
  { date: '2026-05-01', name: 'Labour Day' },
  { date: '2026-05-27', name: 'Hari Raya Haji' },
  { date: '2026-05-31', name: 'Vesak Day' },
  { date: '2026-06-01', name: 'Vesak Day', observed: true },
  { date: '2026-08-09', name: 'National Day' },
  { date: '2026-08-10', name: 'National Day', observed: true },
  { date: '2026-11-08', name: 'Deepavali' },
  { date: '2026-11-09', name: 'Deepavali', observed: true },
  { date: '2026-12-25', name: 'Christmas Day' },
  // 2027
  { date: '2027-01-01', name: "New Year's Day" },
  { date: '2027-02-06', name: 'Chinese New Year' },
  { date: '2027-02-07', name: 'Chinese New Year' },
  { date: '2027-02-08', name: 'Chinese New Year', observed: true },
  { date: '2027-03-10', name: 'Hari Raya Puasa' },
  { date: '2027-03-26', name: 'Good Friday' },
  { date: '2027-05-01', name: 'Labour Day' },
  { date: '2027-05-17', name: 'Hari Raya Haji' },
  { date: '2027-05-20', name: 'Vesak Day' },
  { date: '2027-08-09', name: 'National Day' },
  { date: '2027-10-28', name: 'Deepavali' },
  { date: '2027-12-25', name: 'Christmas Day' },
];

export const PUBLIC_HOLIDAYS: Record<HolidayCountry, PublicHoliday[]> = { SG };

const byDate: Record<HolidayCountry, Map<string, PublicHoliday>> = {
  SG: new Map(SG.map((h) => [h.date, h])),
};

/** The holiday on a date (YYYY-MM-DD), if any. */
export function publicHolidayOn(date: string, country: HolidayCountry = 'SG'): PublicHoliday | undefined {
  return byDate[country].get(date);
}

/** Label shown on the calendar, e.g. "Vesak Day" or "Vesak Day (observed)". */
export function publicHolidayLabel(h: PublicHoliday): string {
  return h.observed ? `${h.name} (observed)` : h.name;
}

/** The years that have holiday data. */
export function publicHolidayYears(country: HolidayCountry = 'SG'): number[] {
  return Array.from(new Set(PUBLIC_HOLIDAYS[country].map((h) => Number(h.date.slice(0, 4))))).sort();
}

/** YYYY-MM-DD of a Date in the browser's local time (the calendars run with timeZone 'local'). */
export function localIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
