/**
 * Funding badges for Browse Courses. DB-free so it can be unit-tested.
 *
 * Two cached sources (lib/ssg/myskillsfutureListing.ts):
 * - `supportTags`: SSG funding tags in force, from the SSG course API
 *   (SFC, SFEC, MCES, Course Fee Grant, ETSS, Absentee Payroll, IBF STS, WSS ...);
 * - `keywordTags`: SkillsFuture initiative tags from MySkillsFuture search
 *   (PSEA, Free AI Sub).
 * Each source falls back to the funding flags staff set on the course while it
 * has not been read yet (null). UTAP is on neither: it comes from the course's
 * UTAP flag, which the NTUC e2i UTAP audit maintains.
 */

export interface FundingBadge {
  key: string;
  label: string;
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
  isWsqFunded?: boolean | null;
}

// Display order and wording. `support` / `keyword` say where MySkillsFuture lists it.
const BADGES: Array<FundingBadge & { support?: string[]; keyword?: string[] }> = [
  { key: 'SFC', label: 'SFC', title: 'SkillsFuture Credit can be used for this course', support: ['SFC'] },
  { key: 'SFEC', label: 'SFEC', title: 'SkillsFuture Enterprise Credit (for employers)', support: ['SFEC'] },
  { key: 'PSEA', label: 'PSEA', title: 'Post-Secondary Education Account can be used', keyword: ['PSEA'] },
  { key: 'UTAP', label: 'UTAP', title: 'NTUC Union Training Assistance Programme (for NTUC members)' },
  { key: 'MCES', label: 'MCES', title: 'SkillsFuture Mid-Career Enhanced Subsidy (Singapore Citizens aged 40 and above)', support: ['MCES'] },
  { key: 'CFG', label: 'Course Fee Grant', title: 'SSG course fee grant', support: ['Course Fee Grant'] },
  { key: 'IBF', label: 'IBF-STS', title: 'IBF Standards Training Scheme funding', support: ['IBF STS', 'IBF STS Course fee grant'] },
  { key: 'ETSS', label: 'ETSS', title: 'Enhanced Training Support for SMEs', support: ['ETSS'] },
  { key: 'AP', label: 'Absentee Payroll', title: 'Absentee Payroll funding for employers', support: ['Absentee Payroll'] },
  { key: 'WSS', label: 'Workfare', title: 'Workfare Skills Support', support: ['WSS'] },
  { key: 'FREE_AI', label: 'Free AI Subscription', title: 'MySkillsFuture lists this course for the free AI tool subscription (SkillsFuture initiative)', keyword: ['Free AI Sub'] },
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
    CFG: !!input.isWsqFunded,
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
  }).map(({ key, label, title }) => ({ key, label, title }));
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
