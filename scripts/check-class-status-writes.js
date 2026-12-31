// Protect manual actions without routing scheduled jobs, trainer changes, moves or intake through a UI.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const screens = [
  'components/UpcomingClassesTable.tsx',
  ...['InAppCalendar', 'ClassManagementViews', 'RescheduleCancelView', 'ViewClassByDateView',
    'OngoingClasses', 'CompletedClasses'].map(name => 'components/admin/' + name + '.tsx'),
];

// Limit each existing non-manual writer to its current number of assignments.
// Adding a second writer in an existing file must also fail.
const allowedWrites = {
  'lib/class/classStatusService.ts': 1,
  'lib/class/unconfirmClass.ts': 1,
  'lib/class/autoCancelEmptyClasses.ts': 2,
  'lib/class/reopenForRegistration.ts': 1,
  'lib/reschedule/withdrawalRequest.ts': 1,
  'lib/reschedule/rescheduleRequest.ts': 1,
  'lib/trainerInvitationSender.ts': 1,
  'lib/ssg/pushTrainerToTpgForRun.ts': 1,
  'pages/api/finance/import-course-run.ts': 1,
  'pages/api/external/upcoming-course-runs.ts': 1,
  'pages/api/public/trainer-invitation/respond.ts': 1,
  'pages/api/admin/classes-by-date.ts': 1,
  'pages/api/admin/import-course-run.ts': 1,
  'pages/api/admin/remove-trainer.ts': 1,
  'pages/api/admin/run-bulk-tpg-assign.ts': 1,
  'pages/api/admin/sync-completed-classes.ts': 1,
  'pages/api/admin/upcoming-classes.ts': 1,
  'pages/api/admin/update-trainer-info.ts': 1,
  'pages/api/admin/wsq-schedule-sync/run-sync.ts': 2,
};

function violations(file, source) {
  const errors = [];
  const writes = source.match(/(?:\bSET|,|['"\x60])\s*"?class_status"?\s*=(?!=)/gi) || [];
  if (writes.length > (allowedWrites[file] || 0)) errors.push('direct class_status assignment');
  if (screens.includes(file) && !/<ClassStatusControl\b/.test(source)) errors.push('missing ClassStatusControl');
  if (file !== 'hooks/useClassStatus.ts' && /['"\x60]\/api\/admin\/class-status\b/.test(source)) {
    errors.push('call the status endpoint only through useClassStatus');
  }
  if (file !== 'pages/api/admin/class-status.ts' && file !== 'lib/class/classStatusService.ts'
      && /\bchangeManualClassStatus\s*\(/.test(source)) errors.push('duplicate status entry point');
  if (file !== 'lib/class/classStatusService.ts' && file !== 'lib/class/unconfirmClass.ts' &&
      /\b(?:unconfirmClass\s*\(|statusChanged\s*:\s*true)/.test(source)) errors.push('manual writer bypass');
  if (file !== 'components/admin/ClassStatusConfirmModal.tsx' && file !== 'hooks/useClassStatus.ts'
      && /(?:from\s+['"][^'"]*\/useClassStatus['"]|\buseClassStatus\s*\()/.test(source)) errors.push('bypasses the shared confirmation');
  if (file !== 'components/admin/ClassStatusControl.tsx' && /<ClassStatusConfirmModal\b/.test(source)) {
    errors.push('use ClassStatusControl instead of a separate control');
  }
  if (!['lib/class/classStatusService.ts', 'lib/class/updateAdminClassRun.ts', 'pages/api/admin/upcoming-classes.ts'].includes(file)
      && /\b(?:updateAdminClassRun|onAdminClassStatusSaved)\s*\(/.test(source)) errors.push('unapproved low-level writer');
  // Status filters and initial creation are separate from editing an existing class.
  if (file !== 'components/admin/ClassStatusControl.tsx' && file !== 'components/admin/ClassStatusConfirmModal.tsx'
      && !file.startsWith('lib/') && !file.startsWith('pages/api/')) {
    const ui = file !== 'components/admin/ClassManagementViews.tsx' ? source : source.replace(/<select\s+value=\{form\.classStatus\}[^]*?<\/select>/g, '');
    if (/>\s*Cancel (?:entire )?class\s*<|changeType\s*[:=]\s*['"]class_cancel['"]|<select\s+value=\{(?:\w+\.)?classStatus\b[^]*?onChange=/i.test(ui)) {
      errors.push('independent class status control');
    }
  }
  if (/(?:JSON\.stringify|\.update)\s*\(\s*\{[^{}]{0,400}\bclass_status\s*:/i.test(source)) errors.push('direct status payload');
  if (file.startsWith('pages/api/') &&
      /(?:cancelEnrolmentForLearnerOnRun|removeClassCalendarEvents)\s*\(/.test(source) &&
      !['admin/enrol-learner-tpg', 'admin/move-class-to-run', 'admin/remove-run-calendar', 'admin/remove-enrollment',
        'external/move-class', 'external/run-attendee'].some(name => file === 'pages/api/' + name + '.ts')) {
    errors.push('new cancellation side effect outside the service');
  }
  return errors;
}

function check() {
  const failures = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, child.name);
      if (child.isDirectory()) walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(file) && file !== __filename) {
        const name = path.relative(root, file).split(path.sep).join('/');
        for (const message of violations(name, fs.readFileSync(file, 'utf8'))) failures.push(name + ' — ' + message);
      }
    }
  }
  for (const dir of ['app', 'pages', 'src', 'lib', 'components', 'contexts', 'hooks', 'utils', 'layouts', 'integrations', 'scripts']) {
    walk(path.join(root, dir));
  }
  for (const file of screens) if (!fs.existsSync(path.join(root, file))) failures.push('Missing screen ' + file);
  if (failures.length) {
    console.error('Use ClassStatusControl and classStatusService for manual changes.\n' + failures.join('\n'));
    process.exitCode = 1;
  }
}

module.exports = { violations, screens };
if (require.main === module) check();
