import { EN_HOME, PAGE_COPY, TH_HOME } from '@/components/marketing/marketing-copy';
import {
  absoluteUrl,
  ORGANIZATION,
  PUBLIC_EVIDENCE_URL,
  SITE_MODIFIED,
  SITE_NAME,
  type SiteLocale,
} from '@/lib/seo/site';

export const dynamic = 'force-static';

/** The limits are written once, on the comparison page, and read from there. */
function limitations(locale: SiteLocale) {
  const section = PAGE_COPY['/wakatime-alternative'][locale].sections.find(
    ({ id }) => id === 'limitations'
  );
  return section?.blocks.flatMap((block) => (block.kind === 'bullets' ? block.items : [])) ?? [];
}

export function GET(): Response {
  return Response.json(
    {
      schemaVersion: 1,
      name: SITE_NAME,
      canonicalUrl: absoluteUrl('/'),
      publisher: ORGANIZATION.legalName,
      lastModified: SITE_MODIFIED,
      languages: {
        en: {
          summary: EN_HOME.heroLead,
          capabilities: EN_HOME.whatIs,
          limitations: limitations('en'),
        },
        th: {
          summary: TH_HOME.heroLead,
          capabilities: TH_HOME.whatIs,
          limitations: limitations('th'),
        },
      },
      evidence: [{ claim: 'Public code and evidence', url: PUBLIC_EVIDENCE_URL }],
    },
    { headers: { 'Cache-Control': 'public, max-age=3600' } }
  );
}
