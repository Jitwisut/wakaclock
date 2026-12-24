import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AnswerGuide } from '@/components/marketing/answer-guide';
import { webPageSchema } from '@/lib/seo/schema';
import { contentModified } from '@/lib/seo/site';
import * as site from '@/lib/seo/site';

describe('audit answer guides', () => {
  it('uses the documented site review date when a guide has no dedicated content date', () => {
    const dates = vi.spyOn(site, 'contentModified').mockReturnValue(undefined);
    try {
      const { container } = render(<AnswerGuide path="/teams" />);
      expect(container.querySelector('time')).toHaveAttribute('datetime', site.SITE_MODIFIED);
      expect(container.querySelector('time')).toHaveTextContent(site.SITE_MODIFIED);
    } finally {
      dates.mockRestore();
    }
  });
  it.each([
    '/teams',
    '/developer-analytics',
    '/wakatime-alternative',
    '/ai-coding-tracker',
    '/pricing',
    '/integrations',
    '/docs',
    '/about',
    '/contact',
    '/terms',
    '/privacy',
    '/join',
    '/docs/getting-started',
    '/integrations/vscode',
  ])('renders extractable facts, a comparison and attributed sources on %s', (path) => {
    const { container } = render(<AnswerGuide path={path} />);
    expect(container.querySelectorAll('dt')).toHaveLength(4);
    expect(container.querySelectorAll('dd')).toHaveLength(4);
    expect(container.querySelector('table caption')).not.toBeNull();
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      contentModified(path, 'en')
    );
    expect(container.querySelectorAll('a[href^="/"], a[href^="https://"]')).not.toHaveLength(0);
    expect(container.textContent).toContain('illustrative, not customer research');
  });

  it('renders a Thai answer, table and sources on a Thai page', () => {
    const { container } = render(<AnswerGuide locale="th" path="/pricing" />);

    expect(container.textContent).toContain('สรุปสาระสำคัญ');
    expect(container.querySelectorAll('dt')).toHaveLength(4);
    expect(container.querySelector('table caption')?.textContent).toContain('ราคา');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      contentModified('/pricing', 'th')
    );
    expect(container.textContent).toContain('ไม่ใช่งานวิจัยหรือข้อมูลลูกค้า');
  });

  it.each(['/wakatime-alternative', '/ai-coding-tracker'])(
    'renders a Thai guide with facts, table and sources on %s, without leaning on the shared English fallback',
    (path) => {
      const { container } = render(<AnswerGuide locale="th" path={path} />);

      expect(container.querySelectorAll('dt')).toHaveLength(4);
      expect(container.querySelector('table caption')?.textContent).toContain('ตีความ');
      expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
        contentModified(path, 'th')
      );
      expect(container.querySelectorAll('a[href^="/"]').length).toBeGreaterThan(0);
    }
  );

  it('leaves the homepage without a second summary of itself', () => {
    const { container } = render(<AnswerGuide path="/" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('does not render a guide for a Thai route with no dedicated guide', () => {
    const { container } = render(<AnswerGuide locale="th" path="/unsupported-fixture" />);
    expect(container.querySelector('#answer-guide')).toBeNull();
  });

  it('keeps the highest brand-keyword-density page from repeating "WakaTime" in its default sources', () => {
    const { container } = render(<AnswerGuide locale="th" path="/wakatime-alternative" />);
    const sourceLabels = Array.from(container.querySelectorAll('a')).map((a) => a.textContent);
    expect(sourceLabels.some((label) => label?.includes('WakaTime'))).toBe(false);
  });

  it('dates a page only from what the repository records, per language', () => {
    const page = { path: '/teams', name: 'Teams', description: 'Teams' };
    // English and Thai copy are edited separately, so each carries its own date.
    expect(webPageSchema({ ...page, locale: 'en' }).dateModified).toBe(
      contentModified('/teams', 'en')
    );
    expect(webPageSchema({ ...page, locale: 'th' }).dateModified).toBe(
      contentModified('/teams', 'th')
    );
    expect(contentModified('/teams', 'th')).not.toBe(contentModified('/teams', 'en'));

    // A route with no recorded date gets none — never today's date, never a guess.
    const undated = webPageSchema({ ...page, path: '/not-a-recorded-page', locale: 'th' });
    expect(undated).not.toHaveProperty('dateModified');
    expect(undated).not.toHaveProperty('datePublished');
  });
});
