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
    /if \(classItem\.displayOnly\) return <BookingClassRow/,
    /UPCOMING_LIST_DEFAULTS\.classStatus/, /UPCOMING_LIST_DEFAULTS\.learnerFilter/,
  ],
  'components/admin/BookingClassRow.tsx': [/run\.pendingReason/, /<ClassStatusControl/, /run\.booking/],
  'lib/class/upcomingClassColumns.ts': [/classStatus: \[\.\.\.ADMIN_CALENDAR_STATUSES\]/],
  'components/admin/ClassStatusControl.tsx': [/disabled=\{value === 'Confirmed' && !canConfirm\}/],
  'lib/class/classStatusService.ts': [/validBookingChange\(input\)/, /requireCourseRun: status === 'Confirmed'/, /flushCalendarStatus\(input.bookingKey\)/],
  'lib/calendar/bookingStatusCalendar.ts': [/manualCalendarAction\(change.expected, change.status\)/, /matchesUnnumberedBooking\(/, /patchCalendarStatus\(/, /ensureClassCalendarEvent\(/],
  'lib/class/updateAdminClassRun.ts': [/flushCalendarStatus\(row.id\)/, /previous_class_status \|\| 'Pending'/],
  'lib/calendar/basicCalendarRuntime.ts': [/bookingStatuses\(\[input.key\], db\)/],
  'lib/class/classListDefaults.ts': [/UPCOMING_LIST_DEFAULTS = \{\s*classStatus: 'all',\s*learnerFilter: 'all'/],
  'layouts/AdminLayout.tsx': [/count\('\/api\/admin\/upcoming-classes', UPCOMING_LIST_DEFAULTS/],
};

function violations(file, source) {
  const missing = (contracts[file] || []).filter(rule => !rule.test(source)).map(String);
  if (file.startsWith('components/') && /\b(?:adminCalendarClassShownSql|loadStorefrontCalendarBookings|provisionalStorefrontBookings|storefrontDayRows)\s*\(/.test(source)) {
    missing.push('separate selection of displayed classes');
  }
  if (file === 'components/admin/BookingClassRow.tsx' && /<(?:button|select|input)\b|\bonClick=/.test(source)) {
    missing.push('booking rows allow only shared status changes');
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
