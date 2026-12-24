import { CheckIcon, XIcon } from 'lucide-react';
import Link from 'next/link';

import { localizedPath, PRICING, type SiteLocale, WAKATIME } from '@/lib/seo/site';

const MUTED_STYLE = { color: 'var(--mkt-fg-muted)' };

/**
 * Feature comparison against WakaTime.
 *
 * The WakaTime figures and the date they were checked live in `WAKATIME` (lib/seo/site), so
 * the table, the pages and the FAQ cannot disagree. Rows where WakaTime is the stronger
 * product stay in: an earlier version left some out and was wrong.
 *
 * Re-verify before editing: WakaTime ships quickly and these facts will date.
 */
const PRIMARY_SOURCES = [
  { href: 'https://wakatime.com/pricing', label: 'WakaTime pricing' },
  { href: 'https://wakatime.com/faq', label: 'WakaTime FAQ' },
  { href: 'https://wakatime.com/help/editors', label: 'WakaTime editors' },
] as const;

type Localized = Readonly<Record<SiteLocale, string>>;
type Cell = { kind: 'no' } | { kind: 'text'; value: Localized } | { kind: 'yes' };

interface ComparisonRow {
  atoaxis: Cell;
  label: Localized;
  note?: Localized;
  wakatime: Cell;
}

const text = (en: string, th = en): Cell => ({ kind: 'text', value: { en, th } });

/** The first rows are the reasons to switch; the homepage shows only these. */
const HIGHLIGHT_ROWS = 4;

const ROWS: readonly ComparisonRow[] = [
  {
    label: { en: 'Complete history, paid yearly', th: 'ประวัติครบ จ่ายรายปี' },
    atoaxis: text(`$${PRICING.annualUsd} (planned)`, `$${PRICING.annualUsd} (ราคาที่วางไว้)`),
    wakatime: text(`$${WAKATIME.premiumAnnualUsd}`),
    note: {
      en: 'WakaTime needs Premium for complete history. AtoAxis checkout is not open yet.',
      th: 'WakaTime ต้องใช้แผน Premium จึงจะเห็นประวัติครบ ส่วน AtoAxis ยังไม่เปิดให้ชำระเงิน',
    },
  },
  {
    label: { en: 'Complete history, paid monthly', th: 'ประวัติครบ จ่ายรายเดือน' },
    atoaxis: text(`$${PRICING.monthlyUsd} (planned)`, `$${PRICING.monthlyUsd} (ราคาที่วางไว้)`),
    wakatime: text(`$${WAKATIME.premiumMonthlyUsd}`),
    note: {
      en: `WakaTime shows 1 week on Free and 2 weeks on Basic ($${WAKATIME.basicMonthlyUsd} a month).`,
      th: `WakaTime แสดง 1 สัปดาห์ในแผน Free และ 2 สัปดาห์ในแผน Basic ($${WAKATIME.basicMonthlyUsd} ต่อเดือน)`,
    },
  },
  {
    label: {
      en: 'Shows work nobody can be proven to have written',
      th: 'แยกงานที่ระบุไม่ได้ว่าใครเขียน',
    },
    atoaxis: { kind: 'yes' },
    wakatime: text('Not confirmed', 'ยังไม่ยืนยัน'),
    note: {
      en: 'AtoAxis keeps it as Unattributed, with the share of work it could trace. We have not confirmed whether WakaTime does the same.',
      th: 'AtoAxis แสดงเป็นกลุ่ม Unattributed (ยังไม่ทราบว่าใครเขียน) พร้อมบอกว่าระบุที่มาได้กี่เปอร์เซ็นต์ เรายังไม่ได้ยืนยันว่า WakaTime ทำแบบเดียวกันหรือไม่',
    },
  },
  {
    label: { en: 'Report of AI against human work', th: 'รายงานงานของ AI เทียบกับคน' },
    atoaxis: { kind: 'yes' },
    wakatime: text('Premium'),
    note: {
      en: 'Both have it. AtoAxis hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI come with our extension, coming soon.',
      th: 'มีทั้งคู่ hook ของ AtoAxis สำหรับ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI จะมากับ extension ที่จะเปิดเร็ว ๆ นี้',
    },
  },
  {
    label: {
      en: 'AI token usage and estimated cost',
      th: 'จำนวน token และค่าใช้จ่าย AI โดยประมาณ',
    },
    atoaxis: text('When known', 'เมื่อมีข้อมูล'),
    wakatime: text('Premium'),
    note: {
      en: 'AtoAxis shows cost only when the provider reports usage and the price is known.',
      th: 'AtoAxis แสดงค่าใช้จ่ายเฉพาะเมื่อผู้ให้บริการรายงานการใช้งานและทราบราคา',
    },
  },
  {
    label: { en: 'Editor plugins of its own', th: 'plugin ของตัวเองสำหรับ editor' },
    atoaxis: text('Coming soon', 'เร็ว ๆ นี้'),
    wakatime: text('90+'),
    note: {
      en: 'AtoAxis works with the WakaTime plugin you already have. Our own VS Code extension is coming soon.',
      th: 'AtoAxis ใช้กับ WakaTime plugin ที่คุณมีอยู่ได้เลย ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
    },
  },
  {
    label: { en: 'Team and organisation dashboards', th: 'dashboard สำหรับทีมและองค์กร' },
    atoaxis: { kind: 'no' },
    wakatime: { kind: 'yes' },
    note: { en: 'In development at AtoAxis.', th: 'AtoAxis กำลังพัฒนาอยู่' },
  },
  {
    label: { en: 'Free tier', th: 'แผนฟรี' },
    atoaxis: { kind: 'no' },
    wakatime: { kind: 'yes' },
  },
];

function CellContent({ cell, locale }: { cell: Cell; locale: SiteLocale }) {
  if (cell.kind === 'yes') {
    return (
      <CheckIcon
        aria-label={locale === 'th' ? 'มี' : 'Yes'}
        className="mx-auto size-5"
        style={{ color: 'var(--mkt-accent)' }}
      />
    );
  }
  if (cell.kind === 'no') {
    return (
      <XIcon aria-label={locale === 'th' ? 'ไม่มี' : 'No'} className="mx-auto size-5 opacity-40" />
    );
  }

  return <span className="text-sm font-medium">{cell.value[locale]}</span>;
}

const COPY = {
  en: {
    title: 'AtoAxis compared with WakaTime',
    intro:
      'What costs less here, and where WakaTime is ahead. Check their current pages before deciding.',
    capability: 'Capability',
    caption: `Feature comparison between AtoAxis and WakaTime, checked ${WAKATIME.checked.en}`,
    note: `WakaTime details checked in ${WAKATIME.checked.en}.`,
    trademark:
      'WakaTime is a trademark of its respective owner and is not affiliated with AtoAxis.',
    source: 'Sources',
    review: 'Next review',
    more: 'See the full comparison',
  },
  th: {
    title: 'เปรียบเทียบ AtoAxis กับ WakaTime',
    intro:
      'ดูว่าที่นี่ถูกกว่าตรงไหน และ WakaTime ทำได้ดีกว่าตรงไหน ควรดูหน้าปัจจุบันของเขาก่อนตัดสินใจ',
    capability: 'ความสามารถ',
    caption: `ตารางเปรียบเทียบ AtoAxis และ WakaTime ตรวจเมื่อ${WAKATIME.checked.th}`,
    note: `ข้อมูลของ WakaTime ตรวจเมื่อ${WAKATIME.checked.th}`,
    trademark: 'WakaTime เป็นเครื่องหมายการค้าของเจ้าของ และไม่เกี่ยวข้องกับ AtoAxis',
    source: 'แหล่งข้อมูล',
    review: 'ตรวจครั้งถัดไป',
    more: 'ดูตารางเปรียบเทียบทั้งหมด',
  },
} as const;

export function ComparisonSection({
  highlights = false,
  locale = 'en',
}: {
  /** Only the first rows, with a link to the full table: for pages that are not about this. */
  highlights?: boolean;
  locale?: SiteLocale;
}) {
  const copy = COPY[locale];
  const rows = highlights ? ROWS.slice(0, HIGHLIGHT_ROWS) : ROWS;
  return (
    <section className="mkt-reveal mx-auto max-w-4xl px-4 py-20 md:px-6" id="compare">
      <div className="mb-10 text-center">
        <h2
          className="text-3xl font-semibold tracking-tight md:text-4xl"
          style={{ fontFamily: 'var(--font-mkt-display), var(--font-mkt-body), monospace' }}
        >
          {copy.title}
        </h2>
        <p className="mx-auto mt-4 max-w-2xl text-base" style={MUTED_STYLE}>
          {copy.intro}
        </p>
      </div>

      {/* Overflow regions need focus so keyboard users can scroll the full table. */}
      {/* eslint-disable jsx-a11y/no-noninteractive-tabindex */}
      <div
        aria-label={copy.caption}
        className="mkt-pixel-shadow overflow-x-auto border-[3px]"
        role="region"
        style={{ borderColor: 'var(--mkt-border)', background: 'var(--mkt-bg-elevated)' }}
        tabIndex={0}
      >
        {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
        {/* Fixed columns on a phone, so both prices are on screen without scrolling sideways. */}
        <table className="w-full table-fixed text-sm sm:table-auto">
          <caption className="sr-only">{copy.caption}</caption>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--mkt-border)' }}>
              <th
                className="w-[46%] p-2.5 text-left font-medium sm:w-auto sm:p-4"
                scope="col"
                style={MUTED_STYLE}
              >
                {copy.capability}
              </th>
              <th
                className="p-2.5 text-center font-semibold sm:p-4"
                scope="col"
                style={{
                  color: 'var(--mkt-accent)',
                  fontFamily: 'var(--font-mkt-display), var(--font-mkt-body), monospace',
                }}
              >
                AtoAxis
              </th>
              <th className="p-2.5 text-center font-medium sm:p-4" scope="col" style={MUTED_STYLE}>
                WakaTime
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label.en} style={{ borderBottom: '1px solid var(--mkt-border)' }}>
                <th className="p-2.5 text-left font-normal sm:p-4" scope="row">
                  {row.label[locale]}
                  {row.note ? (
                    <span className="mt-1 block text-xs" style={MUTED_STYLE}>
                      {row.note[locale]}
                    </span>
                  ) : null}
                </th>
                <td
                  className="p-2.5 text-center sm:p-4"
                  style={{ background: 'var(--mkt-accent-soft)' }}
                >
                  <CellContent cell={row.atoaxis} locale={locale} />
                </td>
                <td className="p-2.5 text-center sm:p-4">
                  <CellContent cell={row.wakatime} locale={locale} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-4 text-center text-xs" style={MUTED_STYLE}>
        {copy.note} {copy.trademark}
      </p>
      <p className="mt-2 text-center text-xs" style={MUTED_STYLE}>
        {copy.source}:{' '}
        {PRIMARY_SOURCES.map((source, index) => (
          <span key={source.href}>
            {index > 0 ? ', ' : null}
            <a
              className="underline underline-offset-4"
              href={source.href}
              rel="noreferrer"
              target="_blank"
            >
              {source.label}
            </a>
          </span>
        ))}
        . {copy.review}: {WAKATIME.nextReview[locale]}.
      </p>
      {highlights ? (
        <p className="mt-6 text-center text-sm">
          <Link
            className="underline underline-offset-4"
            href={localizedPath(locale, '/wakatime-alternative')}
          >
            {copy.more}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
