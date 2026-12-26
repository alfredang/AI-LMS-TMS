/** Text placed between single quotes in a Google Drive search (`q`). */
export const driveQueryText = (value: unknown): string =>
  String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
