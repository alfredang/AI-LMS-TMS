// A new feature may save Admin Calendar data or read events. It cannot open a second writer.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const owner = 'lib/calendar/googleCalendarWriter.ts';

function violations(file, source) {
  if (file === owner || file === 'scripts/check-google-calendar-writer.js') return [];
  const errors = [];
  const code = source.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\[\s*['"](\w+)['"]\s*\]/g, '.$1').replace(/\?\./g, '.');
  if (/\b\w+\s*\.\s*calendar\s*\(\s*\{[^}]*\bversion\b|\bgoogle\s*\.\s*calendar\b|\bnew\s+(?:\w+\.)?Calendar\s*\(\s*\{[^}]*\bauth\b|@googleapis\/calendar|googleapis\/build\/src\/apis\/calendar|new\s+calendar_v3\./i.test(code))
    errors.push('Use calendarReader or getCalendarReadClient');
  if (/\bevents\s*\.\s*(?:insert|patch|delete|update|move|import|quickAdd)\b|\bCalendarApp\b|Calendar\.Events\.(?:insert|patch|remove|update)\b|\bGoogle_Service_Calendar\b/i.test(code))
    errors.push('Direct Calendar event mutation');
  if (/googleapis\.com\/(?:calendar\/|batch\/calendar)|\/calendar\/v3\/calendars|\/calendars\/[^'"\n]*\/events\b/i.test(code))
    errors.push('Raw Calendar REST endpoint');
  if (/\bqueue_admin_calendar_change\s*\(/i.test(code) && file !== 'database/migrations/admin_calendar_status_queue.sql')
    errors.push('Only database triggers may originate Calendar work');
  if (/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+(?:public\.)?(?:admin_calendar_status_queue|admin_calendar_applied)\b/i.test(code)
      && file !== 'database/migrations/admin_calendar_status_queue.sql')
    errors.push('Only the status trigger and writer may manage the queue');
  if (/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+(?:public\.)?admin_calendar_recheck\b/i.test(code)
      && file !== 'lib/calendar/calendarRecheck.ts')
    errors.push('Only a staff request for one class may ask for a re-check');
  if (/\bevents\s*\.\s*(?:createEvent|applyPatch|removeEvent)\b/.test(code)
      && !['lib/calendar/ensureClassCalendarEvent.ts', 'lib/calendar/basicClassCalendar.ts',
        'lib/calendar/manualStatusCalendar.ts', 'lib/storefrontClass/storefrontClassStore.ts',
        'lib/storefrontClass/storefrontClassGoogle.ts'].includes(file))
    errors.push('Do not add an independent event operation');
  return errors;
}

function check(dir = root) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const file = path.relative(root, full).split(path.sep).join('/');
    if (entry.isSymbolicLink() || ['node_modules', 'scratch', 'tests', 'coverage', 'dist', 'build'].includes(entry.name)
        || entry.name.startsWith('.') && entry.name !== '.github') continue;
    if (entry.isDirectory()) check(full);
    else if (/\.(?:[cm]?[jt]sx?|py|php|gs|sh|ps1|sql|ya?ml)$/.test(entry.name)) {
      for (const message of violations(file, fs.readFileSync(full, 'utf8'))) {
        console.error(file + ' - ' + message + '. Use ' + owner);
        process.exitCode = 1;
      }
    }
  }
}
module.exports = { violations };
if (require.main === module) check();
