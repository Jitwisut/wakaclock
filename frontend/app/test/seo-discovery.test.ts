import { describe, expect, it } from 'vitest';

import { GET as getAiTxt } from '@/app/.well-known/ai.txt/route';
import { GET as getFaq } from '@/app/ai/faq.json/route';
import { GET as getSummary } from '@/app/ai/summary.json/route';
import { GET as getFeed } from '@/app/feed.xml/route';
import { GET as getFullText } from '@/app/llms-full.txt/route';
import { GET as getLlms } from '@/app/llms.txt/route';
import { EN_HOME, PAGE_COPY, TH_HOME } from '@/components/marketing/marketing-copy';
import { absoluteUrl, PRODUCT_ANSWER, PUBLIC_ROUTES } from '@/lib/seo/site';

describe('SEO and AI discovery routes', () => {
  it('keeps the homepage definition and bilingual FAQs in the full-text export', async () => {
    const body = await getFullText().text();
    expect(EN_HOME.whatIs[0]).toBe(PRODUCT_ANSWER);
    for (const copy of [EN_HOME, TH_HOME]) {
      expect(body).toContain(copy.heroLead);
      expect(body).toContain(copy.whatIs[0]);
      for (const entry of copy.faq) {
        expect(body).toContain(entry.question);
        expect(body).toContain(entry.answer);
      }
    }
  });
  it('exports the limits from the page that now holds them', async () => {
    const body = await getFullText().text();
    for (const locale of ['en', 'th'] as const) {
      const limits = PAGE_COPY['/wakatime-alternative'][locale].sections.find(
        ({ id }) => id === 'limitations'
      );
      const items = limits?.blocks.flatMap((block) =>
        block.kind === 'bullets' ? block.items : []
      );
      expect(items?.length).toBeGreaterThan(0);
      for (const item of items ?? []) expect(body).toContain(item);
    }
  });
  it('publishes a valid RSS feed with canonical item URLs', async () => {
    const response = getFeed();
    const xml = await response.text();

    expect(response.headers.get('content-type')).toContain('application/rss+xml');
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain('<atom:link');
    expect(xml).toContain('<guid isPermaLink="true">');
    // One dated entry per item, so a reader can order and de-duplicate them.
    const items = xml.match(/<item>/g) ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(xml.match(/<pubDate>[^<]+ GMT<\/pubDate>/g)).toHaveLength(items.length);
  });

  it('lists every public page in llms.txt, in both languages', async () => {
    const body = await getLlms().text();

    // A page in the sitemap but missing from this map is one an answer engine is never
    // told about. The closing parenthesis keeps /docs from matching /docs/getting-started.
    for (const route of PUBLIC_ROUTES) {
      expect(body, `${route} is missing from llms.txt`).toContain(`(${absoluteUrl(route)})`);
    }
    expect(body).toContain(absoluteUrl('/llms-full.txt'));
    expect(body).toContain(absoluteUrl('/ai/summary.json'));
  });

  it('publishes bilingual machine-readable summary and FAQ documents', async () => {
    const summary = (await getSummary().json()) as {
      languages: { en: { capabilities: string[] }; th: { limitations: string[] } };
      sourceRepository?: string;
    };
    const faq = (await getFaq().json()) as {
      languages: { en: unknown[]; th: unknown[] };
    };

    expect(summary.languages.en.capabilities.length).toBeGreaterThan(0);
    expect(summary.languages.th.limitations.length).toBeGreaterThan(0);
    expect(summary.sourceRepository).toBeUndefined();
    expect(faq.languages.en).toHaveLength(faq.languages.th.length);
  });

  it('links all machine-readable documents from ai.txt', async () => {
    const body = await getAiTxt().text();

    expect(body).toContain('/ai/summary.json');
    expect(body).toContain('/ai/faq.json');
    expect(body).toContain('/llms.txt');
  });
});
