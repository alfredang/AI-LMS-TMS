/**
 * The groups of roles API routes are opened to (withAuth `roles`). Machine keys
 * pass every role check.
 */

/** Back office: class, enrolment, grant and course screens of Admin, Training Provider, Developer and Finance. */
export const OFFICE_ROLES = ['admin', 'trainingProvider', 'developer', 'finance'];

/** Who writes course content. */
export const COURSE_EDITOR_ROLES = ['admin', 'trainingProvider', 'developer'];

/** Back office and trainers: everyone but a learner. */
export const TEACHING_ROLES = [...OFFICE_ROLES, 'payroll', 'trainer'];
