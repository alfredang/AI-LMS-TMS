/**
 * TRAQOM survey QR links, DB-free so client components can import them
 * (the recording side is lib/traqom/scan.ts).
 */

/**
 * SWDA's official course quality survey link, from its TRAQOM guide (user rule, 2026-12-21;
 * www.swda.gov.sg/home/individuals/training-skills-development/traqom): the same for every class,
 * phone and computer. Add nothing to it. It opens SWDA's survey, and follows it if SWDA moves it.
 */
export const TRAQOM_SURVEY_URL = 'https://go.gov.sg/swdatrainingsurvey';

/** The scan page for a class: what the TRAQOM QR code encodes. It ticks TQ, then opens TRAQOM_SURVEY_URL. */
export const traqomScanPath = (runUuid: string) => `/traqom/${encodeURIComponent(runUuid)}`;

/**
 * SWDA's own QR code image. It encodes TRAQOM_SURVEY_URL itself, so a scan of it cannot be tracked:
 * used only when the class has no scan page. Never put its GO.gov.sg logo on the class's own code,
 * which opens our page first.
 */
export const TRAQOM_QR_IMAGE = '/qr_codes/swda_training_survey_qr_code.png';

/** The class's QR code: the scan page's link, in the dark slate of SWDA's code. */
export const traqomQrCodeUrl = (link: string, size: number) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&color=3c474e&data=${encodeURIComponent(link)}`;

/**
 * What to key in on the survey's first page, as in SWDA's guide, shown with the QR code. The form's
 * own check takes capital letters only, and 6 or 7 digits with no space for the run ID (2026-12-21:
 * learners on phones got "invalid ID").
 */
export const TRAQOM_ENTRY_HINT = 'Key in the last 4 characters of your NRIC/FIN in CAPITALS (e.g. 123A) and the Course Run ID with no spaces.';

/** A run ID SWDA's form accepts: 6 or 7 digits, nothing else. */
export const isSurveyRunId = (id: string) => /^\d{6,7}$/.test(id);
