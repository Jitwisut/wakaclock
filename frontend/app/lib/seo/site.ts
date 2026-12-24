import type { Metadata } from 'next';

/**
 * Single source of truth for public site identity, canonical URLs, localized routes,
 * metadata and structured data.
 *
 * Every claim expressed here is verified against the product source:
 *   - heartbeat ingest + fields .... backend/api/src/handlers/v1/heartbeats.rs
 *   - analytics endpoints .......... backend/api/src/handlers/v1/mod.rs
 *   - AI attribution fields ........ backend/api/src/model/ai_stats.rs
 *   - keystroke metrics ............ backend/api/src/model/keystroke_stats.rs
 *   - AST language detection ....... backend/api/crates/wakaclock-ast
 *   - VS Code client ............... extensions/vscode
 *
 * Do not add capability copy here that is not backed by one of those paths.
 */

/**
 * Brand name. The product is marketed as "AtoAxis"; the underlying binary, config
 * path and editor setting keys still ship as `wakaclock-*` and are referenced
 * verbatim in installation docs so the documented commands actually run.
 */
export const SITE_NAME = 'AtoAxis';
export const SITE_TAGLINE = 'One timeline for everything you do.';
export const SITE_LOCALES = ['en', 'th'] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];
export const DEFAULT_LOCALE: SiteLocale = 'en';

/**
 * Canonical origin. Production builds must supply a real public URL — a canonical
 * pointing at localhost silently poisons every indexed page, so we fail loudly
 * instead of falling back.
 */
function resolveSiteUrl(): string {
  // NEXT_PUBLIC_APP_URL is the preferred value because it can point at a
  // custom production domain on any host. Netlify exposes URL/DEPLOY_PRIME_URL and
  // Vercel exposes VERCEL_PROJECT_PRODUCTION_URL/VERCEL_URL during a build, so
  // previews and first deploys on either provider still get a valid canonical
  // origin when the project variable has not been configured yet. Vercel's
  // variables carry a bare host with no protocol, so one is added below.
  const vercelHost =
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim() || process.env.VERCEL_URL?.trim();

  const configured =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.URL?.trim() ||
    process.env.DEPLOY_PRIME_URL?.trim() ||
    (vercelHost ? `https://${vercelHost}` : undefined);

  if (configured && !configured.includes('localhost')) {
    return configured.replace(/\/$/, '');
  }

  // Client components (the nav, the language switcher, the early-access form) import
  // this module for its other exports — SITE_NAME, localizedPath, the SiteLocale type —
  // which pulls this whole function, and this throw, into the browser bundle too. SITE_URL
  // itself is only ever read server-side (root layout metadata, manifest.ts, the JSON-LD
  // in lib/seo/schema.ts), so the guard below scopes the fail-loud check to a real Node
  // build/runtime. Without it, any preview deploy that hasn't set NEXT_PUBLIC_APP_URL yet
  // throws during module evaluation in the browser and takes down every page with a
  // client-side exception, instead of just missing a canonical tag server-side.
  if (typeof window === 'undefined' && process.env.NODE_ENV === 'production') {
    throw new Error(
      'NEXT_PUBLIC_APP_URL (or a hosting-provided public URL) must be set for production builds. ' +
        'Canonical URLs and structured data cannot be generated from a localhost origin.'
    );
  }

  return (configured ?? 'http://localhost:3000').replace(/\/$/, '');
}

export const SITE_URL = resolveSiteUrl();

export const SOCIAL_IMAGE_PATH = '/opengraph-image';
/** Public evidence for product claims; the implementation repository is private. */
export const PUBLIC_EVIDENCE_URL = '/docs';

export function localizedPath(locale: SiteLocale, path: string): string {
  let normalized = path;

  if (path === '/') {
    normalized = '';
  } else if (!path.startsWith('/')) {
    normalized = `/${path}`;
  }

  if (locale === DEFAULT_LOCALE) {
    return normalized || '/';
  }

  return normalized ? `/th${normalized}` : '/th';
}

/**
 * Where every "join" button on the site goes: one page, with the form at the top.
 *
 * Kept in one place so the whole site can switch at once. If the owner opens the trial to
 * everyone, point this at `/register` (and update the copy that says "waiting list").
 */
export const SIGNUP_PATH = '/join';

export function absoluteUrl(path: string): string {
  return new URL(path, `${SITE_URL}/`).toString();
}

/** Who builds the product — AtoAxis is developed by team Atoaxis. */
/**
 * The founder writes and reviews the marketing and documentation pages. Profile links are
 * only ones the owner has confirmed exist; add LinkedIn or Wikidata here once they do.
 */
export const FOUNDER = {
  name: 'Jitwisut Thobut',
  jobTitle: 'Founder & developer',
  thJobTitle: 'ผู้ก่อตั้งและนักพัฒนา',
  sameAs: ['https://github.com/Jitwisut'],
} as const;

export const ORGANIZATION = {
  email: 'hello@atoaxis.com',
  // The product name is also used as the publisher identity in structured data.
  legalName: SITE_NAME,
  logo: absoluteUrl('/atoaxis-mark-512.png'),
  name: SITE_NAME,
  sameAs: FOUNDER.sameAs,
  url: SITE_URL,
} as const;

/** Commercial terms planned for launch; checkout is not enabled in Early Access. */
export const PRICING = {
  monthlyUsd: 12,
  annualUsd: 99,
  currency: 'USD',
  status: 'planned',
} as const;

/**
 * WakaTime's public offer, in one place so every page quotes the same figures and date.
 * WakaTime changes often: re-check https://wakatime.com/pricing before editing, and move
 * `checked` and `nextReview` together.
 */
export const WAKATIME = {
  basicMonthlyUsd: 9,
  checked: { en: 'December 2026', th: 'ธันวาคม 2026' },
  nextReview: { en: 'January 2027', th: 'มกราคม 2027' },
  premiumAnnualUsd: 153.96,
  premiumMonthlyUsd: 14,
} as const;

/** Shared availability wording used by page copy and machine-readable discovery files. */
export const PRODUCT_STATUS = {
  access: 'invite-only',
  billing: 'not-open',
  en: {
    label: 'Invite-only Early Access',
    signup:
      'Joining the list records interest; it does not create an account or charge a payment method.',
  },
  th: {
    label: 'Early Access แบบเชิญ',
    signup: 'การลงชื่อคือการแสดงความสนใจ ยังไม่สร้างบัญชีและไม่มีการเรียกเก็บเงิน',
  },
} as const;

/**
 * The concise product definition. Reused verbatim by the homepage's
 * "What is AtoAxis?" section, software schema and discovery documents so search
 * engines and answer engines extract one consistent definition.
 *
 * Note for future edits: this product is a hosted service. Earlier drafts described it
 * as customer-operated infrastructure — that was wrong and every page was corrected. Do not
 * reintroduce customer-operated infrastructure language, and do not claim the customer owns or
 * can query the database.
 */
export const PRODUCT_ANSWER =
  `${SITE_NAME} is a hosted developer time tracking and AI coding analytics service. ` +
  'It turns editor heartbeats into coding-time reports by project, language, branch and editor, ' +
  'keeps your complete coding history, and supports the WakaTime API. Connected integrations ' +
  'report AI, human and Unattributed changes with attribution coverage. Heartbeats contain ' +
  'activity metadata and counts, not source code. Access is currently invite-only Early Access.';

/**
 * Capabilities that are designed but NOT built. Anything listed here must be described
 * in the future tense and visibly labelled as upcoming wherever it appears — never in
 * `PRODUCT_ANSWER`, never in SoftwareApplication structured data, and never answered
 * "yes" in an FAQ. The whole site was audited once to remove claims the code could not
 * back; this constant exists so the next person does not have to do it again.
 *
 * The team/presence work in the repository is prototype-level only. It must not be
 * described as a production capability until persistence, permissions, analytics and
 * billing are complete.
 */
export const IN_DEVELOPMENT = {
  teamPresence: 'Team presence with animated avatars (Early Access)',
  subTeams: 'Sub-teams within an organisation (Early Access)',
  coworkingSessions: 'Drag-to-join co-working sessions (Early Access)',
} as const;

export const EN_PUBLIC_ROUTES = [
  '/',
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
  '/join',
] as const;

export const TH_PUBLIC_ROUTES = EN_PUBLIC_ROUTES.map((route) => localizedPath('th', route));

export interface PublicRouteDefinition {
  lastModified?: string;
  locale: SiteLocale;
  path: string;
}

/**
 * Dates a page's content actually changed, in ISO form.
 *
 * Only pages with a known editorial date appear here. A crawler treats `lastmod` as a
 * claim it can check, so a generated "now" on every page — or a date copied from a
 * deploy rather than from the copy — teaches it to ignore the field entirely. Add an
 * entry when you change that page's words, not when you touch its component.
 */
const AUDIT_REVIEW_DATE = '2026-09-11';
const NEW_GUIDES_DATE = '2026-09-20';
const THAI_SEO_UPDATE_DATE = '2026-09-23';
const MIGRATION_GUIDE_DATE = '2026-09-28';
/** Search-keyword pass: home subtitle, AI tracker/cost, WakaTime and VS Code headings and FAQs. */
const SEARCH_KEYWORDS_DATE = '2026-10-22';
/** Answer-first opening paragraphs rewritten on the pages whose lead was a single line. */
const ANSWER_LEADS_DATE = '2026-11-12';
/** Signup path, setup order, WakaTime facts and a shorter homepage, after the site review. */
const SITE_REVIEW_DATE = '2026-12-24';
const ROUTE_CONTENT_DATES: Readonly<Record<string, string>> = {
  '/': SITE_REVIEW_DATE,
  '/teams': AUDIT_REVIEW_DATE,
  '/developer-analytics': SITE_REVIEW_DATE,
  '/ai-coding-tracker': SEARCH_KEYWORDS_DATE,
  '/wakatime-alternative': SITE_REVIEW_DATE,
  '/pricing': AUDIT_REVIEW_DATE,
  '/integrations': SITE_REVIEW_DATE,
  '/docs': SITE_REVIEW_DATE,
  '/ai-cost-tracking': SEARCH_KEYWORDS_DATE,
  '/docs/how-coding-time-is-calculated': NEW_GUIDES_DATE,
  '/docs/ai-attribution-and-coverage': NEW_GUIDES_DATE,
  '/docs/ai-cost-methodology': NEW_GUIDES_DATE,
  '/about': SITE_REVIEW_DATE,
  '/contact': SITE_REVIEW_DATE,
  '/terms': ANSWER_LEADS_DATE,
  '/privacy': ANSWER_LEADS_DATE,
  '/docs/getting-started': SITE_REVIEW_DATE,
  '/docs/migrate-from-wakatime': SITE_REVIEW_DATE,
  '/integrations/vscode': SITE_REVIEW_DATE,
  '/join': SITE_REVIEW_DATE,
};
/** Thai route-specific content dates, including guides authored in both languages. */
const TH_ROUTE_CONTENT_DATES: Readonly<Record<string, string>> = {
  '/': SITE_REVIEW_DATE,
  '/about': SITE_REVIEW_DATE,
  '/wakatime-alternative': SITE_REVIEW_DATE,
  '/ai-coding-tracker': SEARCH_KEYWORDS_DATE,
  '/ai-cost-tracking': SEARCH_KEYWORDS_DATE,
  '/integrations/vscode': SITE_REVIEW_DATE,
  '/developer-analytics': SITE_REVIEW_DATE,
  '/teams': THAI_SEO_UPDATE_DATE,
  '/pricing': ANSWER_LEADS_DATE,
  '/integrations': SITE_REVIEW_DATE,
  '/docs': SITE_REVIEW_DATE,
  '/docs/getting-started': SITE_REVIEW_DATE,
  '/contact': SITE_REVIEW_DATE,
  '/terms': ANSWER_LEADS_DATE,
  '/docs/how-coding-time-is-calculated': NEW_GUIDES_DATE,
  '/docs/ai-attribution-and-coverage': NEW_GUIDES_DATE,
  '/docs/ai-cost-methodology': NEW_GUIDES_DATE,
  '/docs/migrate-from-wakatime': SITE_REVIEW_DATE,
  '/privacy': ANSWER_LEADS_DATE,
  // The FAQ on the Thai campaign page was punctuated as questions on this date.
  '/join': SITE_REVIEW_DATE,
};

/**
 * The day each page was first published, taken from the commit that added its route.
 *
 * `datePublished` and `dateModified` are a pair: with only the second, a reader cannot
 * tell a page revised last week from one written last week. These are facts from the
 * repository history, not estimates — add a page's real first-publication date here when
 * the route is created, and never back-date or "refresh" one.
 *
 * The three September guides use the day their copy was written (`NEW_GUIDES_DATE`), one
 * day before the commit that shipped them, so a page is never published after the content
 * date it already shows.
 */
const FIRST_SITE_DATE = '2026-08-12';
const AUDIT_EXPANSION_DATE = '2026-08-23';
const ROUTE_PUBLISHED_DATES: Readonly<Record<string, string>> = {
  '/': FIRST_SITE_DATE,
  '/teams': '2026-08-13',
  '/wakatime-alternative': FIRST_SITE_DATE,
  '/ai-coding-tracker': FIRST_SITE_DATE,
  '/ai-cost-tracking': AUDIT_EXPANSION_DATE,
  '/developer-analytics': FIRST_SITE_DATE,
  '/integrations': FIRST_SITE_DATE,
  '/integrations/vscode': FIRST_SITE_DATE,
  '/pricing': FIRST_SITE_DATE,
  '/privacy': FIRST_SITE_DATE,
  '/docs': FIRST_SITE_DATE,
  '/docs/getting-started': FIRST_SITE_DATE,
  '/docs/migrate-from-wakatime': MIGRATION_GUIDE_DATE,
  '/docs/how-coding-time-is-calculated': NEW_GUIDES_DATE,
  '/docs/ai-attribution-and-coverage': NEW_GUIDES_DATE,
  '/docs/ai-cost-methodology': NEW_GUIDES_DATE,
  '/about': AUDIT_EXPANSION_DATE,
  '/contact': AUDIT_EXPANSION_DATE,
  '/terms': AUDIT_EXPANSION_DATE,
  '/join': AUDIT_EXPANSION_DATE,
};
/** Thai pages launched together on one day; the guides added later shipped in both languages. */
const TH_LATER_GUIDES: ReadonlySet<string> = new Set([
  '/docs/migrate-from-wakatime',
  '/docs/how-coding-time-is-calculated',
  '/docs/ai-attribution-and-coverage',
  '/docs/ai-cost-methodology',
]);

export function contentPublished(path: string, locale: SiteLocale): string | undefined {
  const english = ROUTE_PUBLISHED_DATES[path];
  if (locale === 'en' || !english) return english;
  return TH_LATER_GUIDES.has(path) ? english : AUDIT_EXPANSION_DATE;
}

export function contentModified(path: string, locale: SiteLocale): string | undefined {
  // The September 11 audit updated English copy only, so Thai pages carry their own dates.
  if (locale === 'th') return TH_ROUTE_CONTENT_DATES[path];
  return ROUTE_CONTENT_DATES[path];
}

/**
 * The newest date above, used as the site-wide `dateModified` in structured data.
 *
 * Deliberately derived rather than hand-written: a second literal would be a second thing
 * to forget. Answer engines read `dateModified` as the freshness signal for the entity,
 * not for one URL, so the most recent editorial change on the site is the honest value.
 */
export const SITE_MODIFIED = [
  ...Object.values(ROUTE_CONTENT_DATES),
  ...Object.values(TH_ROUTE_CONTENT_DATES),
]
  .sort()
  .at(-1) as string;

/** Locale-aware route inventory. Add a real content date only when the page changes. */
export const PUBLIC_ROUTE_DEFINITIONS: readonly PublicRouteDefinition[] = SITE_LOCALES.flatMap(
  (locale) =>
    EN_PUBLIC_ROUTES.map((path) => ({
      locale,
      path: localizedPath(locale, path),
      // Left undefined, not defaulted, for a route with no recorded content date.
      lastModified: contentModified(path, locale),
    }))
);

/**
 * The date shown beside a page's byline and in the feed. A page with its own recorded
 * content date uses it; one without falls back to the site-wide date rather than to none,
 * because a visible "Reviewed" line cannot be left blank.
 */
export function reviewedDate(path: string, locale: SiteLocale): string {
  return contentModified(path, locale) ?? SITE_MODIFIED;
}

/** Canonical public URL paths, including both language variants. */
export const PUBLIC_ROUTES = [...EN_PUBLIC_ROUTES, ...TH_PUBLIC_ROUTES] as readonly string[];

export function createMarketingMetadata({
  description,
  locale = DEFAULT_LOCALE,
  path,
  title,
}: {
  description: string;
  locale?: SiteLocale;
  path: string;
  title: string;
}): Metadata {
  const canonicalPath = localizedPath(locale, path);
  const englishPath = localizedPath('en', path);
  const thaiPath = localizedPath('th', path);
  const displayTitle = title.includes(SITE_NAME) ? title : `${title} | ${SITE_NAME}`;

  return {
    // The root layout appends the site name through its title template. Titles that
    // already name AtoAxis must be absolute or Next renders "AtoAxis … | AtoAxis".
    title: title.includes(SITE_NAME) ? { absolute: title } : title,
    description,
    authors: [{ name: `${FOUNDER.name}, ${FOUNDER.jobTitle}`, url: absoluteUrl('/about') }],
    alternates: {
      canonical: canonicalPath,
      languages: {
        en: englishPath,
        th: thaiPath,
        'x-default': englishPath,
      },
      types: {
        'application/rss+xml': '/feed.xml',
      },
    },
    openGraph: {
      type: 'website',
      locale: locale === 'th' ? 'th_TH' : 'en_US',
      alternateLocale: [locale === 'th' ? 'en_US' : 'th_TH'],
      siteName: SITE_NAME,
      title: displayTitle,
      description,
      url: canonicalPath,
      images: [
        {
          alt: `${SITE_NAME} — ${title}`,
          height: 630,
          url: SOCIAL_IMAGE_PATH,
          width: 1200,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: displayTitle,
      description,
      images: [SOCIAL_IMAGE_PATH],
    },
  };
}

/** Route prefixes that must never be crawled or listed in the sitemap. */
export const PRIVATE_ROUTE_PREFIXES = ['/dashboard', '/api', '/auth'] as const;
