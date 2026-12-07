/**
 * Funding badges for Browse Courses. DB-free so it can be unit-tested.
 *
 * Two cached sources (lib/ssg/myskillsfutureListing.ts):
 * - `supportTags`: SSG funding tags in force, from the SSG course API
 *   (SFC, SFEC, MCES, Absentee Payroll, IBF STS ...; Course Fee Grant, ETSS and
 *   Workfare are read but not shown, as on the storefront);
 * - `keywordTags`: SkillsFuture initiative tags from MySkillsFuture search
 *   (PSEA, Free AI Sub).
 * Each source falls back to the funding flags staff set on the course while it
 * has not been read yet (null). UTAP is on neither: it comes from the course's
 * UTAP flag, which the NTUC e2i UTAP audit maintains.
 */

export interface FundingBadge {
  key: string;
  label: string;
  /** Storefront colour key: .fund-pill--<css>. */
  css: string;
  title: string;
}

export interface FundingBadgeInput {
  /** SSG funding tags in force; null = not read from SSG yet. */
  supportTags: string[] | null;
  /** MySkillsFuture initiative tags; null = not read yet. */
  keywordTags: string[] | null;
  isUtapEligible?: boolean | null;
  isSkillsFutureEligible?: boolean | null;
  isPseaEligible?: boolean | null;
  isMcesEligible?: boolean | null;
  isIbfFunded?: boolean | null;
}

// Same badges, order and colours as the storefront course pages (ai-mms
// MMD_CourseImage_Helper badge map + custom.css .course-badge--*): `css` is the
// colour key (.fund-pill--<css> in styles/globals.css). `support` / `keyword`
// say where the tag is read: the SSG funding tags or MySkillsFuture.
const BADGES: Array<FundingBadge & { support?: string[]; keyword?: string[] }> = [
  { key: 'SFC', label: 'SFC', css: 'sfc', title: 'SkillsFuture Credit can be used for this course', support: ['SFC'] },
  { key: 'PSEA', label: 'PSEA', css: 'psea', title: 'Post-Secondary Education Account can be used', keyword: ['PSEA'] },
  { key: 'UTAP', label: 'UTAP', css: 'utap', title: 'NTUC Union Training Assistance Programme (for NTUC members)' },
  { key: 'IBF', label: 'IBF', css: 'ibf', title: 'IBF Standards Training Scheme (IBF-STS) funding', support: ['IBF STS', 'IBF STS Course fee grant'] },
  { key: 'SFEC', label: 'SFEC', css: 'sfec', title: 'SkillsFuture Enterprise Credit (for employers)', support: ['SFEC'] },
  { key: 'AP', label: 'Absentee Payroll', css: 'ap', title: 'Absentee Payroll funding for employers', support: ['Absentee Payroll'] },
  { key: 'MCES', label: 'MCES', css: 'mces', title: 'SkillsFuture Mid-Career Enhanced Subsidy (Singapore Citizens aged 40 and above)', support: ['MCES'] },
  { key: 'FREE_AI', label: 'Free AI Subscription', css: 'aitools', title: 'MySkillsFuture lists this course for the free AI tool subscription (SkillsFuture initiative)', keyword: ['Free AI Sub'] },
  // Every badge reads exactly one source: `support` (SSG) or `keyword` (MySkillsFuture), except UTAP (course flag).
];

const norm = (s: string) => s.trim().toLowerCase();

export function fundingBadges(input: FundingBadgeInput): FundingBadge[] {
  const support = new Set((input.supportTags || []).map(norm));
  const keywords = new Set((input.keywordTags || []).map(norm));

  const fallback: Record<string, boolean> = {
    SFC: !!input.isSkillsFutureEligible,
    PSEA: !!input.isPseaEligible,
    MCES: !!input.isMcesEligible,
    IBF: !!input.isIbfFunded,
  };

  return BADGES.filter((b) => {
    if (b.key === 'UTAP') return !!input.isUtapEligible;
    if (b.support) {
      return input.supportTags === null ? !!fallback[b.key] : b.support.some((t) => support.has(norm(t)));
    }
    if (b.keyword) {
      return input.keywordTags === null ? !!fallback[b.key] : b.keyword.some((t) => keywords.has(norm(t)));
    }
    return false;
  }).map(({ key, label, css, title }) => ({ key, label, css, title }));
}

export type FundingValidityState = 'valid' | 'expiring' | 'expired' | 'unknown';

/** Funding is "expiring" within 3 months of its end date. `today` is YYYY-MM-DD (SGT). */
export function fundingValidityState(to: string | null, today: string): FundingValidityState {
  if (!to) return 'unknown';
  if (to < today) return 'expired';
  const [y, m, d] = today.split('-').map(Number);
  const soon = new Date(Date.UTC(y, m - 1 + 3, d)).toISOString().slice(0, 10);
  return to <= soon ? 'expiring' : 'valid';
}
