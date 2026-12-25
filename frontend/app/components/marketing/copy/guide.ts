import { type FaqEntry } from '@/lib/seo/schema';
import { SIGNUP_PATH, type SiteLocale } from '@/lib/seo/site';

import { genericBlocks } from './blocks';
import {
  faq,
  local,
  type MarketingLinkCopy,
  type MarketingPageCopy,
  type MarketingPageKey,
  related,
  section,
} from './model';

const vscodePath = '/integrations/vscode';
const setupPath = '/docs/getting-started';
const migrationPath = '/docs/migrate-from-wakatime';

const integrationsPath = '/integrations';

const GENERIC_BREADCRUMB_PARENTS: Partial<
  Record<MarketingPageKey, { en: string; path: MarketingPageKey; th: string }>
> = {
  [setupPath]: { en: 'Docs', path: '/docs', th: 'เอกสาร' },
  [migrationPath]: { en: 'Docs', path: '/docs', th: 'เอกสาร' },
  [vscodePath]: { en: 'Integrations', path: integrationsPath, th: 'การเชื่อมต่อ' },
};

// The remaining pages use the same strongly typed section model. Keeping their copy here,
// rather than in route files, prevents the Thai pages from silently becoming short adapters.
//
// Every `generic()` page now supplies its own `faqEntries` — real, specific answers written
// against this page's content — rather than the placeholder "see the section above" text a
// generated `faqCount` used to produce. Keep writing real entries for any new page.
const genericFaq = (
  locale: SiteLocale,
  entries: readonly FaqEntry[]
): NonNullable<MarketingPageCopy['faq']> =>
  faq(locale === 'en' ? 'Frequently asked questions' : 'คำถามที่พบบ่อย', entries);
export const generic = (
  path: MarketingPageKey,
  en: {
    badge?: string;
    description: string;
    emailFirst?: string;
    faqEntries: readonly FaqEntry[];
    headings: string[];
    lead: string;
    title: string;
  },
  th: {
    badge?: string;
    description: string;
    emailFirst?: string;
    faqEntries: readonly FaqEntry[];
    headings: string[];
    lead: string;
    title: string;
  }
) => {
  const parent = GENERIC_BREADCRUMB_PARENTS[path];
  const make = (value: typeof en, locale: SiteLocale): MarketingPageCopy => ({
    metadataTitle: value.title,
    description: value.description,
    breadcrumbs: [
      { name: locale === 'en' ? 'Home' : 'หน้าหลัก', path: '/' },
      ...(parent ? [{ name: parent[locale], path: parent.path }] : []),
      { name: value.title, path },
    ],
    title: value.title,
    lead: value.lead,
    sections: value.headings.map((heading, index) =>
      section(
        heading,
        `${path.slice(1).replaceAll('/', '-')}-${index + 1}`,
        genericBlocks(path, index, locale)
      )
    ),
    badge: value.badge,
    emailFirst: value.emailFirst,
    howTo:
      path === setupPath || path === migrationPath
        ? { name: value.title, description: value.description }
        : undefined,
    component: path === '/pricing' ? { kind: 'pricing' } : undefined,
    schema: path === '/about' ? 'organization' : undefined,
    related: genericRelated(path, locale),
    faq: genericFaq(locale, value.faqEntries),
  });
  return local(make(en, 'en'), make(th, 'th'));
};
const genericRelated = (path: MarketingPageKey, locale: SiteLocale) => {
  const text = (en: string, th: string) => (locale === 'en' ? en : th);
  const links: Record<string, MarketingLinkCopy[]> = {
    [vscodePath]: [
      {
        href: integrationsPath,
        label: text('All editor integrations', 'การเชื่อมต่อ editor ทั้งหมด'),
        description: text(
          'WakaTime-compatible editors and AI hooks',
          'editor ที่รองรับ WakaTime และ AI hooks'
        ),
      },
      {
        href: setupPath,
        label: text('Getting started', 'เริ่มต้นใช้งาน'),
        description: text(
          'Account, API key and first heartbeat',
          'บัญชี API key และ heartbeat แรก'
        ),
      },
      {
        href: '/privacy',
        label: 'Privacy',
        description: text('Metadata-only collection', 'การเก็บ metadata เท่านั้น'),
      },
    ],
    '/privacy': [
      {
        href: '/ai-coding-tracker',
        label: 'AI coding activity',
        description: text('Attribution and usage coverage', 'attribution และ coverage ของ usage'),
      },
    ],
    // A hub is only worth crawling if it points at everything under it. These mirror the
    // Documentation section of /llms.txt so the two inventories stay in step.
    '/docs': [
      {
        href: setupPath,
        label: text('Getting started', 'เริ่มต้นใช้งาน'),
        description: text('Connect an editor', 'เชื่อม editor'),
      },
      {
        href: migrationPath,
        label: text('Migrate from WakaTime', 'ย้ายจาก WakaTime'),
        description: text(
          'Keep your plugin and import your history',
          'ใช้ plugin เดิมและ import ประวัติ'
        ),
      },
      {
        href: '/docs/how-coding-time-is-calculated',
        label: text('How coding time is calculated', 'วิธีคำนวณเวลาการเขียนโค้ด'),
        description: text(
          'Heartbeats, idle gaps and duration blocks',
          'heartbeat, idle gap และ duration block'
        ),
      },
      {
        href: '/docs/ai-attribution-and-coverage',
        label: text('AI attribution and coverage', 'AI attribution และ coverage'),
        description: text(
          'Evidence behind AI and human totals',
          'หลักฐานเบื้องหลังยอด AI และ human'
        ),
      },
      {
        href: '/docs/ai-cost-methodology',
        label: text('AI cost methodology', 'วิธีคำนวณค่าใช้จ่าย AI'),
        description: text('Token prices and unknown estimates', 'ราคา token และยอดที่ไม่ทราบ'),
      },
      {
        href: integrationsPath,
        label: text('Editor integrations', 'การเชื่อมต่อ editor'),
        description: text(
          'First-party and WakaTime-compatible clients',
          'client ของเราเองและที่รองรับ WakaTime'
        ),
      },
      {
        href: vscodePath,
        label: 'VS Code integration',
        description: text('Extension settings and commands', 'settings และ commands ของ extension'),
      },
      {
        href: '/privacy',
        label: text('Privacy and data collection', 'Privacy และข้อมูลที่เก็บ'),
        description: text('Every field a heartbeat stores', 'ทุก field ที่ heartbeat เก็บ'),
      },
    ],
    [setupPath]: [
      {
        href: '/docs',
        label: text('All documentation', 'เอกสารทั้งหมด'),
        description: text(
          'Setup, integration and privacy guides',
          'คู่มือ setup, integration และ privacy'
        ),
      },
      {
        href: vscodePath,
        label: 'VS Code integration',
        description: text('Extension settings', 'settings ของ extension'),
      },
      {
        href: migrationPath,
        label: text('Migrate from WakaTime', 'ย้ายจาก WakaTime'),
        description: text(
          'Keep your plugin and import your history',
          'ใช้ plugin เดิมและ import ประวัติ'
        ),
      },
    ],
    [migrationPath]: [
      {
        href: '/wakatime-alternative',
        label: text('AtoAxis vs WakaTime', 'เทียบ AtoAxis กับ WakaTime'),
        description: text(
          'What differs before you decide to move',
          'สิ่งที่ต่างกันก่อนตัดสินใจย้าย'
        ),
      },
      {
        href: setupPath,
        label: text('Getting started', 'เริ่มต้นใช้งาน'),
        description: text('API key, CLI and first heartbeat', 'API key, CLI และ heartbeat แรก'),
      },
      {
        href: '/docs/how-coding-time-is-calculated',
        label: text('How coding time is calculated', 'วิธีคำนวณเวลาการเขียนโค้ด'),
        description: text(
          'Why totals can differ between tools',
          'ทำไมยอดเวลาของแต่ละเครื่องมืออาจต่างกัน'
        ),
      },
      {
        href: integrationsPath,
        label: text('Editor integrations', 'การเชื่อมต่อ editor'),
        description: text(
          'Editors that work through the WakaTime protocol',
          'editor ที่ใช้งานผ่าน WakaTime protocol'
        ),
      },
    ],
    '/about': [
      {
        href: SIGNUP_PATH,
        label: text('Join early access', 'เข้าร่วม Early Access'),
        description: text('Follow launch progress', 'ติดตามความคืบหน้าการเปิดตัว'),
      },
    ],
    '/terms': [
      {
        href: '/privacy',
        label: 'Privacy',
        description: text('Data collection and deletion', 'ข้อมูลที่เก็บและการลบ'),
      },
    ],
    '/pricing': [
      {
        href: SIGNUP_PATH,
        label: text('Join early access', 'เข้าร่วม Early Access'),
        description: text('Launch updates', 'ข่าวการเปิดตัว'),
      },
    ],
  };
  return links[path] ? [related(links[path])] : undefined;
};
