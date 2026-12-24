import { JsonLd } from '@/components/seo/json-ld';
import { breadcrumbSchema, faqSchema, graph, webPageSchema } from '@/lib/seo/schema';
import { createMarketingMetadata, SITE_NAME, type SiteLocale } from '@/lib/seo/site';

import { ComparisonSection } from './comparison-section';
import { CtaSection } from './cta-section';
import { FaqSection } from './faq-section';
import { EN_HOME, TH_HOME } from './marketing-copy';
import { PricingSection } from './pricing-section';
import { ProductShots } from './product-shots';
import { Section } from './prose';
import { QuickStartSection } from './quick-start-section';
import { TimeExperience } from './time/time-experience';

const HOME_COPY = { en: EN_HOME, th: TH_HOME } as const;

export function marketingHomeMetadata(locale: SiteLocale) {
  const copy = HOME_COPY[locale];
  const title = copy.title.replace('\n', ' ');
  return {
    ...createMarketingMetadata({
      description: copy.description,
      locale,
      path: '/',
      title,
    }),
    title: { absolute: title },
  };
}

export function MarketingHomePage({ locale = 'en' }: { locale?: SiteLocale }) {
  const copy = HOME_COPY[locale];
  return (
    <>
      {/*
        The time-ring experience opens the page. It carries indexable content too: the category
        eyebrow and answer paragraph (hero), the compatible-editor list (chapter 2), the worked
        example with its #worked-example id (chapter 3) and the product views with their
        #features anchor (chapter 5).
      */}
      <TimeExperience locale={locale} />
      {/*
        The light page. It scrolls over the same 3D scene, which turns to daylight as it
        begins, and each section tilts up out of depth as it arrives (see use-time-scroll).
      */}
      <div className="tx-day" id="tx-day">
        {/*
          What it is, what it looks like, how to start, what it costs, and the questions left.
          Everything longer lives on the topic page it belongs to: use cases on
          /developer-analytics, limits and the full table on /wakatime-alternative, and who
          publishes the site on /about.
        */}
        <div className="axis-briefing mkt-story-grid">
          <Section
            heading={locale === 'th' ? `${SITE_NAME} คืออะไร?` : `What is ${SITE_NAME}?`}
            id="what-is-atoaxis"
            reveal={false}
          >
            {copy.whatIs.map((paragraph) => (
              <p className="text-base leading-relaxed" key={paragraph}>
                {paragraph}
              </p>
            ))}
          </Section>
          <ProductShots locale={locale} />
        </div>
        <QuickStartSection locale={locale} />
        <ComparisonSection highlights locale={locale} />
        <PricingSection locale={locale} />
        <FaqSection
          entries={copy.faq}
          heading={locale === 'th' ? 'คำถามที่พบบ่อย' : 'Frequently asked questions'}
          locale={locale}
        />
        <CtaSection locale={locale} />
      </div>
      {/*
        JSON-LD is rendered last, after the visible content, and that position is load
        bearing rather than stylistic.

        Observed, not diagnosed: with this element rendered first, the production build of
        the English homepage emitted a hero without its primary "Join early access" button,
        in both the HTML and the RSC payload, while the Thai homepage was correct and the
        same component was correct on a route of its own. Moving this element after the
        content restores it; so does passing an empty graph. Turbopack and webpack builds
        behaved identically, `renderToStaticMarkup` never reproduced it, and payload size,
        keys, href collisions and the inline style prop were each ruled out. The mechanism
        is still unexplained.

        Position in the body does not affect how search engines read JSON-LD, so leaving it
        here costs nothing. If this is ever revisited, measure against the built
        `.next/server/app/index.html` — the dev server renders correctly either way, so it
        cannot be used to reproduce or to confirm a fix.
      */}
      <JsonLd
        data={graph(
          webPageSchema({
            path: '/',
            locale,
            name: copy.title.replace('\n', ' '),
            description: copy.description,
            sections: copy.tableOfContents.map(({ id, label }) => ({ id, name: label })),
          }),
          faqSchema(copy.faq),
          breadcrumbSchema([{ name: locale === 'th' ? 'หน้าหลัก' : 'Home', path: '/' }])
        )}
      />
    </>
  );
}
