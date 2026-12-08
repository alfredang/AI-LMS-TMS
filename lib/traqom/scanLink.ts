/**
 * TRAQOM survey QR links, DB-free so client components can import them
 * (the recording side is lib/traqom/scan.ts).
 */
export const TRAQOM_SURVEY_URL = 'https://ssgtraqom.qualtrics.com/jfe/form/SV_3K9i7rTJ9OLsauW?Q_CHL=qr';

/** The scan page for a class: what the TRAQOM QR code encodes. */
export const traqomScanPath = (runUuid: string) => `/traqom/${encodeURIComponent(runUuid)}`;
