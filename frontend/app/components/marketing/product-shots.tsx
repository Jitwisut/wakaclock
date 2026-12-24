import Image from 'next/image';

import type { SiteLocale } from '@/lib/seo/site';

/** One width and height for all three, so the row never shifts while they load. */
const WIDTH = 1600;
const HEIGHT = 1000;

const SHOTS = [
  {
    src: '/media/dashboard-today.webp',
    en: { title: 'Today', body: 'Total time for the day, session by session.' },
    th: { title: 'วันนี้', body: 'เวลารวมของวัน แยกเป็นช่วงที่ทำงาน' },
  },
  {
    src: '/media/dashboard-projects.webp',
    en: { title: 'By project', body: 'Where the hours went, project by project.' },
    th: { title: 'แยกตามโปรเจกต์', body: 'ชั่วโมงที่ใช้ไปกับแต่ละโปรเจกต์' },
  },
  {
    src: '/media/dashboard-human-ai.webp',
    en: {
      title: 'You and AI',
      body: 'Work by you, work by AI, and work with no proof of either.',
    },
    th: { title: 'คุณกับ AI', body: 'งานที่คุณทำ งานที่ AI ทำ และงานที่ยังไม่ทราบว่าใครเขียน' },
  },
] as const;

const NOTE = {
  en: 'Screens from the AtoAxis dashboard, filled with sample data. Not a customer’s account.',
  th: 'หน้าจอจริงจาก dashboard ของ AtoAxis ใส่ข้อมูลตัวอย่าง ไม่ใช่บัญชีของลูกค้า',
} as const;

/**
 * Three screenshots of the real dashboard UI. The data in them is made up, and the caption
 * says so: replace them with a consenting account's screens when there is one.
 */
export function ProductShots({ locale }: { locale: SiteLocale }) {
  return (
    <figure className="mkt-shots" id="screens">
      <ul>
        {SHOTS.map((shot) => (
          <li key={shot.src}>
            <Image
              alt={`${shot[locale].title}: ${shot[locale].body}`}
              height={HEIGHT}
              sizes="(max-width: 767px) 92vw, 400px"
              src={shot.src}
              width={WIDTH}
            />
            <h3>{shot[locale].title}</h3>
            <p>{shot[locale].body}</p>
          </li>
        ))}
      </ul>
      <figcaption>{NOTE[locale]}</figcaption>
    </figure>
  );
}
