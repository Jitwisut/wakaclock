import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { AnswerGuide } from '@/components/marketing/answer-guide';
import { evidenceFor, externalReferences } from '@/components/marketing/answer-guide-more';
import { LocalizedMarketingPage } from '@/components/marketing/localized-page';
import { productTourSchema } from '@/components/marketing/product-tour';
import { founderSchema, webPageSchema } from '@/lib/seo/schema';
import { absoluteUrl, FOUNDER } from '@/lib/seo/site';

// Every marketing page has a trade-off today; this mock keeps the fallback honest for a
// page added later without one.
vi.mock('@/components/marketing/answer-guide-more', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/marketing/answer-guide-more')>()),
  tradeoffFor: () => undefined,
}));

it('puts the tour, and its video data, on one page only', () => {
  const graph = (path: '/developer-analytics' | '/pricing') => {
    const { container, unmount } = render(<LocalizedMarketingPage locale="en" path={path} />);
    const text = container.querySelector('script[type="application/ld+json"]')?.textContent ?? '';
    unmount();
    return text;
  };
  expect(graph('/pricing')).not.toContain('VideoObject');
  expect(graph('/developer-analytics')).toContain('VideoObject');
});

it('omits the trade-off block when a page has none', () => {
  const { container } = render(<AnswerGuide locale="en" path="/pricing" />);
  expect(container.querySelector('#answer-guide')).not.toBeNull();
  expect(container.textContent).not.toContain('Trade-offs to weigh');
});

it('has no external references or survey evidence for an unknown page', () => {
  expect(externalReferences('/not-a-page', 'en')).toEqual([]);
  expect(evidenceFor('/not-a-page', 'th')).toBeUndefined();
  expect(evidenceFor('/ai-coding-tracker', 'th')?.text).toContain('84%');
});

it('describes the founder as the author, inline and with the confirmed profile only', () => {
  expect(founderSchema()).toMatchObject({
    '@type': 'Person',
    name: FOUNDER.name,
    jobTitle: FOUNDER.jobTitle,
    sameAs: [...FOUNDER.sameAs],
    url: absoluteUrl('/about'),
  });
  const page = webPageSchema({ path: '/docs', locale: 'en', name: 'Docs', description: 'D' });
  expect(page.author).toMatchObject({ '@type': 'Person', name: FOUNDER.name });
  expect(page.reviewedBy).toEqual(page.author);
  expect(productTourSchema('th')).toMatchObject({ '@type': 'VideoObject', inLanguage: 'en' });
});
