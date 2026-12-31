// Both admin views must use one source, even when adding a new filter or an alternate renderer.
const fs = require('node:fs');
const path = require('node:path');
const contracts = {
  'pages/api/admin/classes-by-date.ts': [
    /includeProvisional\s*===\s*'1'\s*\?\s*await loadAdminClassDays\(monthStart, monthEnd, 'calendar'\)/,
  ],
  'pages/api/admin/upcoming-classes.ts': [
    /includeOngoing \? null : await loadAdminClassDays\(today, end, 'upcoming'\)/,
    /upcomingByClass\(display\.events, today\)/,
    /days \? \['cr\.id = ANY\(\$1::uuid\[\]\)'\]/,
    /days \? upcomingDisplay\(projectedClasses, days,/,
    /pageRunIds = upcomingClasses\.filter\(row => !row\.displayOnly\)/,
  ],
  'lib/class/adminClassDays.ts': [
    /const events = adminClassDisplay\(\[\.\.\.schedule\.events, \.\.\.storefrontDayRows\(/,
    /matchScheduledStorefrontBookings\(/, /tentativeCalendarBookings\(/, /adminCalendarClassShownSql\('cr'\)/,
  ],
  'components/admin/InAppCalendar.tsx': [
    /includeProvisional: '1'/, /const calendarRows = rawEvents;/,
  ],
  'components/UpcomingClassesTable.tsx': [
    /if \(classItem\.displayOnly\) return <ReadOnlyClassRow/,
    /UPCOMING_LIST_DEFAULTS\.classStatus/, /UPCOMING_LIST_DEFAULTS\.learnerFilter/,
  ],
  'components/admin/ReadOnlyClassRow.tsx': [/run\.pendingReason/, /Provisional booking/],
  'lib/class/classListDefaults.ts': [/UPCOMING_LIST_DEFAULTS = \{\s*classStatus: 'all',\s*learnerFilter: 'all'/],
  'layouts/AdminLayout.tsx': [/count\('\/api\/admin\/upcoming-classes', UPCOMING_LIST_DEFAULTS/],
};

function violations(file, source) {
  const missing = (contracts[file] || []).filter(rule => !rule.test(source)).map(String);
  if (file.startsWith('components/') && /\b(?:adminCalendarClassShownSql|loadStorefrontCalendarBookings|provisionalStorefrontBookings|storefrontDayRows)\s*\(/.test(source)) {
    missing.push('separate selection of displayed classes');
  }
  if (file === 'components/admin/ReadOnlyClassRow.tsx' && /<(?:button|select|input|ClassStatusControl)\b|\bonClick=/.test(source)) {
    missing.push('booking rows must stay read-only');
  }
  return missing;
}
if (require.main === module) {
  for (const file of Object.keys(contracts)) {
    const errors = violations(file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
    if (!errors.length) continue;
    console.error(file, 'Keep Admin Calendar and Upcoming Classes on loadAdminClassDays. Update the shared rule and parity tests together.', errors);
    process.exitCode = 1;
  }
}
module.exports = { violations, contracts };
