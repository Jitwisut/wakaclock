import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { localizedPath, type SiteLocale } from '@/lib/seo/site';

/**
 * The three steps between "interested" and "the dashboard has my data in it".
 *
 * Kept on the homepage rather than only in /docs because the most common reason a
 * developer does not adopt a tracker is not disagreeing with it — it is not knowing how
 * much setup it costs. The first step is the one that works for everybody today: editing the
 * settings file of a WakaTime plugin. Our own VS Code extension is mentioned only as coming
 * soon, until it is really in the Marketplace.
 */
const COPY = {
  en: {
    heading: 'Start in three steps',
    subtitle: 'Roughly five minutes. Nothing to deploy and nothing to configure on a server.',
    cta: 'Read the full setup guide',
    note: 'We email API keys to people on the Early Access list. Our own VS Code extension is coming soon.',
    steps: [
      {
        title: 'Point your WakaTime plugin at AtoAxis',
        body: 'Open ~/.wakatime.cfg, the settings file every WakaTime plugin reads, VS Code included. Set the server address under [settings].',
        command: 'api_url = https://api.atoaxis.com/api/v1',
      },
      {
        title: 'Add your API key',
        body: 'In the dashboard, open Settings and choose Generate key. Put it on the next line of the same file. One key covers every editor you use.',
        command: 'api_key = YOUR_API_KEY',
      },
      {
        title: 'Edit a file and check',
        body: 'Save any file, then open Overview in the dashboard. Today’s total appears once the first activity arrives.',
        command: 'Dashboard → Overview',
      },
    ],
  },
  th: {
    heading: 'เริ่มใช้งานในสามขั้นตอน',
    subtitle: 'ใช้เวลาราวห้านาที ไม่ต้อง deploy อะไร และไม่ต้องตั้งค่าอะไรบน server',
    cta: 'อ่านคู่มือการติดตั้งฉบับเต็ม',
    note: 'เราส่ง API key ทางอีเมลให้คนที่ลงชื่อ Early Access ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
    steps: [
      {
        title: 'ชี้ WakaTime plugin มาที่ AtoAxis',
        body: 'เปิดไฟล์ ~/.wakatime.cfg ซึ่งเป็นไฟล์ตั้งค่าที่ WakaTime plugin ทุกตัวอ่าน รวมถึงของ VS Code แล้วใส่ที่อยู่ server ใต้ [settings]',
        command: 'api_url = https://api.atoaxis.com/api/v1',
      },
      {
        title: 'ใส่ API key ของคุณ',
        body: 'เปิดหน้า Settings ใน dashboard แล้วกด Generate key ใส่ key ในบรรทัดถัดไปของไฟล์เดิม key เดียวใช้ได้กับทุก editor',
        command: 'api_key = YOUR_API_KEY',
      },
      {
        title: 'แก้ไฟล์แล้วดูผล',
        body: 'save ไฟล์ใดก็ได้ แล้วเปิดหน้า Overview ใน dashboard ยอดของวันนี้จะขึ้นเมื่อข้อมูลแรกเข้าระบบ',
        command: 'Dashboard → Overview',
      },
    ],
  },
} as const;

export function QuickStartSection({ locale = 'en' }: { locale?: SiteLocale }) {
  const copy = COPY[locale];

  return (
    <section className="axis-setup axis-section" id="quick-start">
      <div className="axis-section-heading mkt-reveal">
        <h2
          className="text-3xl font-semibold tracking-tight md:text-4xl"
          style={{ fontFamily: 'var(--font-mkt-display), var(--font-mkt-body), monospace' }}
        >
          {copy.heading}
        </h2>
        <p className="mx-auto mt-4 max-w-2xl text-base" style={{ color: 'var(--mkt-fg-muted)' }}>
          {copy.subtitle}
        </p>
      </div>

      <ol className="axis-setup-steps">
        {copy.steps.map((step, index) => (
          <li className="axis-setup-step mkt-reveal" key={step.title}>
            <span
              aria-hidden
              className="axis-step-number"
              style={{
                background: 'transparent',
                borderColor: 'var(--mkt-border)',
                color: 'var(--mkt-accent)',
                fontFamily: 'var(--font-mkt-display), var(--font-mkt-body), monospace',
              }}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <h3 className="text-base font-bold">{step.title}</h3>
            <div className="axis-step-detail">
              <p className="mt-2 flex-1 text-sm" style={{ color: 'var(--mkt-fg-muted)' }}>
                {step.body}
              </p>
              <code
                className="mkt-scanlines mt-4 block overflow-x-auto border-2 p-3 text-xs"
                style={{
                  background: 'var(--mkt-code-bg)',
                  borderColor: 'var(--mkt-border)',
                  color: 'var(--mkt-code-fg)',
                  fontFamily: 'var(--font-mkt-body), ui-monospace, monospace',
                }}
              >
                {step.command}
              </code>
            </div>
          </li>
        ))}
      </ol>

      <div className="axis-setup-footer">
        <Button asChild size="lg" variant="outline">
          <Link href={localizedPath(locale, '/docs/getting-started')}>{copy.cta}</Link>
        </Button>
        <p className="text-center text-xs" style={{ color: 'var(--mkt-fg-muted)' }}>
          {copy.note}
        </p>
      </div>
    </section>
  );
}
