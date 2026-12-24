import type { MarketingPageCopy } from './marketing-copy';

/** English terms the Thai pages keep, because the product and its API use them. */
const TERMS = [
  {
    term: 'heartbeat',
    match: /heartbeat/i,
    meaning: 'สัญญาณสั้น ๆ ที่ editor ส่งมาเมื่อคุณพิมพ์หรือบันทึกไฟล์',
  },
  {
    term: 'attribution',
    match: /attribut/i,
    meaning: 'การระบุว่าโค้ดส่วนนั้นคนหรือ AI เป็นผู้เขียน',
  },
  {
    term: 'coverage',
    match: /coverage/i,
    meaning: 'สัดส่วนของงานที่ระบุผู้เขียนได้ เทียบกับงานทั้งหมด',
  },
] as const;

/** Explains, before the first section, whichever of those terms this Thai page uses. */
export function TermsNote({ copy }: { copy: MarketingPageCopy }) {
  const text = JSON.stringify([copy.lead, copy.sections, copy.faq]);
  const used = TERMS.filter(({ match }) => match.test(text));
  if (used.length === 0) return null;
  return (
    <dl aria-label="คำที่ใช้ในหน้านี้" className="mkt-terms">
      {used.map(({ meaning, term }) => (
        <div key={term}>
          <dt lang="en">{term}</dt>
          <dd>{meaning}</dd>
        </div>
      ))}
    </dl>
  );
}
