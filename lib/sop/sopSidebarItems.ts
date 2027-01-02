/**
 * The Agentic Workflows entries of the Admin, Training Provider and Finance sidebars: one list for all three,
 * grouped by category (SOP_SIDEBAR_CATEGORIES); each sidebar loops over the categories, never its own list.
 *
 * User request, 2026-12-17: the sidebar shows a short name so every entry fits on one row
 * (e.g. "Web Registration"); the workflow page shows the full title (e.g. "Website Course
 * Registration Agentic Flow"). `label` is the sidebar name, `title` the page title, shown in the
 * sidebar as the hover tooltip. Keep `title` the same as the title in WorkflowGuidesView.tsx.
 */
export interface SopSidebarItem {
  id: string;
  label: string;
  title: string;
  icon: string;
}

export type SopSidebarCategory = 'admin' | 'training' | 'finance' | 'marketing' | 'general' | 'security';

/**
 * The Agentic Workflows categories, in sidebar and landing-page order, with the names they show
 * (user request, 2026-12-17: Admin became Enrollment & Grant, Training became Class Delivery, and
 * General, after Finance, holds Support Ticketing and SSG Process Steps). The ids stay as they were so
 * old `?sopCategory=admin` links still open the right category.
 */
export const SOP_SIDEBAR_CATEGORIES: { id: SopSidebarCategory; title: string }[] = [
  { id: 'admin', title: 'Enrollment & Grant' },
  { id: 'training', title: 'Class Delivery' },
  { id: 'finance', title: 'Finance' },
  // User request, 2026-12-21: the newsletter list on Hostinger Reach.
  { id: 'marketing', title: 'Marketing' },
  { id: 'general', title: 'General' },
  // User request, 2026-12-22: the Data Sanitisation Agentic Flow (learners' NRIC and phone masked after 6 months).
  { id: 'security', title: 'Security' },
];

/** Longest sidebar name that still fits on one row beside its icon. */
export const SOP_SIDEBAR_LABEL_MAX = 22;

export const SOP_SIDEBAR_ITEMS: Record<SopSidebarCategory, SopSidebarItem[]> = {
  admin: [
    { id: 'direct-application', label: 'Direct Application', title: 'Direct Application Agentic Flow', icon: '📋' },
    { id: 'storefront-order', label: 'Web Registration', title: 'Website Course Registration Agentic Flow', icon: '🛒' },
    { id: 'storefront-order-personal', label: 'Web Reg - Personal', title: 'Website Registration - Personal Subflow', icon: '👤' },
    { id: 'storefront-order-company', label: 'Web Reg - Company', title: 'Website Registration - Company Subflow', icon: '🏢' },
    // User request, 2027-01-02: moved here from Finance, with its supporting document checks.
    { id: 'swda-company-form', label: 'SWDA Company Form', title: 'SWDA Company Form Submission Agentic Flow', icon: '📑' },
    { id: 'tpg-enrolment', label: 'TPG Enrollment', title: 'TPG Enrollment Subflow', icon: '🏛️' },
    { id: 'enhanced-sfec', label: 'Enhanced SFEC', title: 'Enhanced SFEC Subflow', icon: '💳' },
    { id: 'class-reschedule', label: 'Reschedule', title: 'Reschedule Subflow', icon: '🔀' },
    { id: 'class-withdrawal', label: 'Withdrawal', title: 'Withdrawal Subflow', icon: '↩️' },
    { id: 'enrolment-cancellation', label: 'Cancellation', title: 'Enrollment Cancellation Agentic Flow', icon: '🚫' },
    { id: 'learner-cancellation', label: 'Learner Cancellation', title: 'Learner Cancellation Agentic Flow', icon: '💌' },
  ],
  training: [
    { id: 'class-creation', label: 'Class Creation', title: 'Class Creation Subflow', icon: '🗓️' },
    { id: 'trainer-invitation', label: 'Trainer Assignment', title: 'Trainer Assignment Agentic Flow', icon: '📨' },
    { id: 'trainer-assignment-subflow', label: 'Assignment Subflow', title: 'Trainer Assignment Subflow', icon: '🔁' },
    { id: 'trainer-ranking-subflow', label: 'Ranking Subflow', title: 'Trainer Ranking Subflow', icon: '⭐' },
    { id: 'class-processes', label: 'Pre Class Info', title: 'Pre Class Info Agentic Flow', icon: '📅' },
    { id: 'lesson-delivery', label: 'Delivery & Assessment', title: 'Delivery and Assessment Agentic Flow', icon: '📚' },
    { id: 'asr-signing', label: 'ASR Signing Subflow', title: 'Assessment Summary Record Signing Subflow', icon: '✍️' },
    { id: 'course-feedback', label: 'Course Feedback', title: 'Course Feedback Agentic Flow', icon: '💬' },
    { id: 'class-evaluation', label: 'Evaluation Subflow', title: 'Class Evaluation Subflow', icon: '📝' },
    { id: 'certificate', label: 'Certificate Subflow', title: 'Certificate Subflow', icon: '🎓' },
    // User request, 2026-12-29: the website's Certificate Request form.
    { id: 'certificate-request', label: 'Certificate Request', title: 'Certificate Request Agentic Flow', icon: '📜' },
  ],
  finance: [
    // User request, 2026-12-21: the website's SWDA Personal Form, sent to the TMS, ends in its invoice.
    { id: 'swda-personal-form', label: 'SWDA Personal Form', title: 'SWDA Personal Form Submission Agentic Flow', icon: '👤' },
    { id: 'proforma-invoice', label: 'Proforma Subflow', title: 'Proforma Invoice Subflow', icon: '🧾' },
    { id: 'personal-invoice', label: 'Invoice Subflow', title: 'Invoice Generation Subflow', icon: '📄' },
    { id: 'company-invoice', label: 'Company Invoice', title: 'Company Invoice Subflow', icon: '🏢' },
    // User request, 2027-01-02: the daily check of every open QuickBooks invoice's due date.
    { id: 'invoice-due-dates', label: 'Invoice Due Dates', title: 'Invoice Due Date Check Agentic Flow', icon: '📆' },
    { id: 'receipt', label: 'Receipt', title: 'Receipt Agentic Flow', icon: '🧾' },
    { id: 'billing-history', label: 'Billing History', title: 'Billing History Agentic Flow', icon: '💰' },
    { id: 'payroll', label: 'Payroll', title: 'Trainer Payroll Agentic Flow', icon: '💵' },
  ],
  marketing: [
    { id: 'reach-subscriber', label: 'Upload Subscribers', title: 'Upload Reach Subscribers Subflow', icon: '📣' },
  ],
  general: [
    { id: 'support-ticketing', label: 'Support Ticketing', title: 'Support Ticketing Agentic Flow', icon: '🎫' },
    { id: 'ssg-process-steps', label: 'SSG Process Steps', title: 'SSG Process Steps Agentic Flow', icon: '🏛️' },
  ],
  security: [
    { id: 'data-sanitisation', label: 'Data Sanitisation', title: 'Data Sanitisation Agentic Flow', icon: '🛡️' },
  ],
};

/** Classes for a sidebar workflow link: one row, cut with an ellipsis rather than wrapped. */
export const SOP_SIDEBAR_LINK_CLASS =
  'flex items-center gap-2 rounded-md px-3 py-2 ml-4 text-sm text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface transition-colors whitespace-nowrap min-w-0';
