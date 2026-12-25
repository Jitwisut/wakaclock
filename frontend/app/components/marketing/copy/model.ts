import { type FaqEntry } from '@/lib/seo/schema';
import { type SiteLocale } from '@/lib/seo/site';

export type Localized<T> = Readonly<Record<SiteLocale, T>>;

export type MarketingBlock =
  | { readonly after?: string; readonly before: string; readonly kind: 'email' }
  | { readonly items: readonly string[]; readonly kind: 'bullets' }
  | { readonly kind: 'code'; readonly label?: string; readonly value: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'subheading'; readonly text: string };

export interface MarketingSectionCopy {
  readonly blocks: readonly MarketingBlock[];
  readonly heading: string;
  readonly id: string;
}

export interface MarketingLinkCopy {
  readonly description: string;
  readonly href: string;
  readonly label: string;
}

export interface MarketingPageCopy {
  readonly badge?: string;
  readonly breadcrumbs: readonly { readonly name: string; readonly path: string }[];
  /** The table comes first on a comparison page: it is what the reader came for. */
  readonly component?: { readonly kind: 'comparison' | 'pricing' };
  readonly description: string;
  /** Shows the inbox as a button under the page title, before any prose. */
  readonly emailFirst?: string;
  readonly faq?: { readonly entries: readonly FaqEntry[]; readonly heading: string };
  /**
   * Emit HowTo structured data for this page. Steps are derived from the rendered
   * sections rather than written here, for the same reason the FAQ schema is built from
   * the visible entries: markup that is authored separately drifts away from the page it
   * claims to describe. Set it only on a page whose sections really are ordered steps.
   */
  readonly howTo?: { readonly description: string; readonly name: string };
  readonly lead: string;
  readonly metadataTitle: string;
  readonly related?: readonly {
    readonly heading?: string;
    readonly links: readonly MarketingLinkCopy[];
  }[];
  readonly schema?: 'organization';
  readonly sections: readonly MarketingSectionCopy[];
  readonly title: string;
}

export const MARKETING_PAGE_KEYS = [
  '/teams',
  '/wakatime-alternative',
  '/ai-coding-tracker',
  '/ai-cost-tracking',
  '/developer-analytics',
  '/integrations',
  '/integrations/vscode',
  '/pricing',
  '/privacy',
  '/docs',
  '/docs/getting-started',
  '/docs/migrate-from-wakatime',
  '/docs/how-coding-time-is-calculated',
  '/docs/ai-attribution-and-coverage',
  '/docs/ai-cost-methodology',
  '/about',
  '/contact',
  '/terms',
] as const;
export type MarketingPageKey = (typeof MARKETING_PAGE_KEYS)[number];

export const p = (text: string): MarketingBlock => ({ kind: 'paragraph', text });
export const bullets = (items: readonly string[]): MarketingBlock => ({ kind: 'bullets', items });
export const sub = (text: string): MarketingBlock => ({ kind: 'subheading', text });
export const code = (value: string, label?: string): MarketingBlock => ({
  kind: 'code',
  label,
  value,
});
export const email = (before: string, after?: string): MarketingBlock => ({
  kind: 'email',
  before,
  after,
});
export const section = (
  heading: string,
  id: string,
  blocks: readonly MarketingBlock[]
): MarketingSectionCopy => ({ heading, id, blocks });
export const faq = (heading: string, entries: readonly FaqEntry[]) => ({ heading, entries });
export const related = (links: readonly MarketingLinkCopy[], heading?: string) => ({
  heading,
  links,
});
export const local = (
  en: MarketingPageCopy,
  th: MarketingPageCopy
): Localized<MarketingPageCopy> => ({
  en,
  th,
});
