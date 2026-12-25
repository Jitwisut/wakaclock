import { bullets, code, faq, local, p, related, section } from './model';

export const methodology = {
  '/docs/ai-cost-methodology': local(
    {
      metadataTitle: 'AtoAxis AI cost methodology for coding agents',
      description:
        'See how AtoAxis estimates AI cost from reported token classes, provider and model price windows, and why unknown prices stay unknown.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'Docs', path: '/docs' },
        { name: 'AI cost methodology', path: '/docs/ai-cost-methodology' },
      ],
      title: 'AtoAxis AI cost methodology',
      lead: 'AtoAxis estimates usage cost from provider-reported token classes and the price that was effective when the event occurred. Missing prices produce an unknown estimate, not a zero.',
      sections: [
        section('What is recorded', 'usage', [
          p(
            'A usage event contains identifiers, provider and model names, an event time and numeric token counts. Input, output, cache-read and cache-write tokens remain separate because providers can price each class differently.'
          ),
          code(
            '{\n  "provider": "example-provider",\n  "model": "example-model",\n  "input_tokens": 1000000,\n  "output_tokens": 500000,\n  "token_source": "reported"\n}',
            'Illustrative usage event'
          ),
        ]),
        section('How the estimate is calculated', 'formula', [
          p(
            'For every token class that the provider reports, AtoAxis multiplies the count by that class rate per million tokens, divides by 1,000,000 and adds the result in micro-USD. A class that is absent does not block the estimate; a reported class without a known rate makes the event cost unknown so a partial total cannot look complete.'
          ),
          code(
            'Example rates (illustrative only):\ninput 1,000,000 × $3.00 / 1M = $3.00\noutput 500,000 × $15.00 / 1M = $7.50\nestimated total = $10.50 = 10,500,000 micro-USD',
            'Worked arithmetic — not a live price'
          ),
        ]),
        section('Provider, model and effective date', 'price-window', [
          p(
            'The lookup matches both provider and model. It then selects the price window whose effective-from and effective-to dates contain the event timestamp. A later price change therefore does not silently rewrite an older event, and the pricing version can be inspected with the result.'
          ),
          bullets([
            'The same model label at two providers is treated as two different price records.',
            'A provider or model with no matching price remains unpriced.',
            'A cache class with no rate makes cost unknown when that class is present.',
            'Historical events keep the rate effective at their own event time.',
          ]),
        ]),
        section('Why unknown is not zero', 'unknown', [
          p(
            'A zero could mean free usage, missing usage, an unpriced provider or a genuinely zero count. Those cases are not equivalent. AtoAxis reports token usage when it has it and leaves estimated cost unavailable when the price evidence is incomplete, with coverage explaining how much of the range is priced.'
          ),
        ]),
        section('Project totals and limitations', 'limits', [
          bullets([
            'Usage is grouped by project when the session provides an unambiguous project context.',
            'A session that spans several projects stays Unattributed instead of being copied into every project.',
            'An estimate is not an invoice: negotiated rates, subscriptions and provider-side adjustments may be outside the visible data.',
            'Prompt and response text are not required and are not stored in the usage event.',
          ]),
        ]),
        section('Review and verification', 'review', [
          p(
            'Use the AI cost tracking page for supported agents, then compare the dashboard token total, priced-token coverage and pricing version for the same range. Review owner: AtoAxis product team. Last reviewed: 20 September 2026.'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: '/ai-cost-tracking',
            label: 'AI cost and token tracking',
            description: 'Supported agents and project breakdowns',
          },
          {
            href: '/docs/ai-attribution-and-coverage',
            label: 'AI attribution and coverage',
            description: 'Interpret AI, human and Unattributed changes',
          },
          {
            href: '/pricing',
            label: 'Planned AtoAxis pricing',
            description: 'Hosted product pricing and Early Access status',
          },
        ]),
      ],
      faq: faq('AI cost methodology FAQ', [
        {
          question: 'Does the estimate equal my provider invoice?',
          answer:
            'No. It is based on reported usage and visible price rows; negotiated rates, subscriptions and provider adjustments may not be available.',
        },
        {
          question: 'What happens when a model price is unknown?',
          answer:
            'Token usage can remain visible, but the estimated cost is unavailable rather than reported as zero.',
        },
        {
          question: 'Why do cache tokens have their own fields?',
          answer:
            'Providers can price cache reads and writes differently from input and output, so combining them would hide the calculation.',
        },
        {
          question: 'Does AtoAxis store prompts to calculate cost?',
          answer:
            'No. The usage event needs numeric token counts and identifiers, not prompt or response text.',
        },
      ]),
    },
    {
      metadataTitle: 'วิธีคำนวณค่าใช้จ่าย AI ของ AtoAxis',
      description:
        'ดูวิธีที่ AtoAxis ประมาณค่าใช้จ่ายจาก token ที่ provider รายงานและราคาตามช่วงเวลา พร้อมเหตุผลที่ราคาที่ไม่รู้จะไม่กลายเป็นศูนย์',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'เอกสาร', path: '/docs' },
        { name: 'วิธีคำนวณค่าใช้จ่าย AI', path: '/docs/ai-cost-methodology' },
      ],
      title: 'วิธีคำนวณค่าใช้จ่าย AI ของ AtoAxis',
      lead: 'AtoAxis ประมาณค่าใช้จ่ายจาก token ที่ provider รายงานและราคาที่มีผลในเวลาที่ event เกิด หากหลักฐานราคาไม่ครบ ระบบจะรายงานว่าไม่ทราบ ไม่ใช่ศูนย์',
      sections: [
        section('ข้อมูลที่บันทึก', 'usage', [
          p(
            'Usage event มี identifier, ชื่อ provider และ model, เวลา event และจำนวน token แยก input, output, cache-read และ cache-write เพราะ provider อาจตั้งราคาแต่ละประเภทไม่เท่ากัน'
          ),
          code(
            '{\n  "provider": "example-provider",\n  "model": "example-model",\n  "input_tokens": 1000000,\n  "output_tokens": 500000,\n  "token_source": "reported"\n}',
            'usage event ตัวอย่าง'
          ),
        ]),
        section('สูตรประมาณค่าใช้จ่าย', 'formula', [
          p(
            'ทุก token class ที่ provider รายงานจะคูณกับ rate ต่อหนึ่งล้าน token หารด้วย 1,000,000 แล้วรวมเป็นหน่วย micro-USD class ที่ไม่มีการรายงานจะไม่ขัดขวางการคำนวณ แต่ถ้ามี class ที่รายงานแล้วไม่มี rate ระบบจะทำให้ cost ของ event นั้นเป็นไม่ทราบ เพื่อไม่ให้ยอดบางส่วนดูเหมือนครบ'
          ),
          code(
            'ตัวอย่างราคา (สมมติ ไม่ใช่ราคาปัจจุบัน):\ninput 1,000,000 × $3.00 / 1M = $3.00\noutput 500,000 × $15.00 / 1M = $7.50\nยอดประมาณ = $10.50 = 10,500,000 micro-USD',
            'ตัวอย่างการคำนวณ'
          ),
        ]),
        section('Provider, model และวันที่มีผล', 'price-window', [
          p(
            'ระบบจับคู่ทั้ง provider และ model แล้วเลือก price window ที่ effective-from และ effective-to ครอบคลุมเวลา event การเปลี่ยนราคาในภายหลังจึงไม่เขียนทับ event เก่า และผลลัพธ์ตรวจ pricing version ได้'
          ),
          bullets([
            'model ชื่อเหมือนกันแต่คนละ provider ถือเป็นราคาอีกชุดหนึ่ง',
            'provider หรือ model ที่ไม่มีราคา matching จะยังเป็น unpriced',
            'ถ้า cache class มีข้อมูลแต่ไม่มี rate cost จะเป็นไม่ทราบ',
            'event เก่าใช้ราคาที่มีผลในเวลาเกิด event นั้น',
          ]),
        ]),
        section('ทำไมไม่ทราบจึงไม่ใช่ศูนย์', 'unknown', [
          p(
            'เลขศูนย์อาจหมายถึงใช้ฟรี ไม่มีข้อมูล provider ไม่มีราคา หรือจำนวนเป็นศูนย์ ซึ่งไม่ใช่ความหมายเดียวกัน AtoAxis จึงแสดง token เมื่อมีข้อมูลและเว้น estimated cost เมื่อหลักฐานราคาไม่ครบ พร้อม coverage ว่าช่วงใดคิดราคาได้'
          ),
        ]),
        section('ยอดต่อโปรเจกต์และข้อจำกัด', 'limits', [
          bullets([
            'ระบบจัด usage ตาม project เมื่อ session ให้บริบทที่ชัดเจน',
            'session ที่แตะหลาย project จะคงเป็น Unattributed แทนการคัดลอกไปทุก project',
            'ยอดประมาณไม่ใช่ใบแจ้งหนี้ ราคา negotiated, subscription และการปรับฝั่ง provider อาจอยู่นอกข้อมูล',
            'ไม่ต้องและไม่เก็บ prompt หรือ response text เพื่อคำนวณ',
          ]),
        ]),
        section('ทบทวนและตรวจสอบ', 'review', [
          p(
            'ดูหน้าติดตามค่าใช้จ่าย AI สำหรับ agent ที่รองรับ แล้วเทียบ token total, priced-token coverage และ pricing version ในช่วงเวลาเดียวกัน ผู้ทบทวน: ทีมผลิตภัณฑ์ AtoAxis อัปเดตล่าสุด: 20 กันยายน 2026'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: '/ai-cost-tracking',
            label: 'ติดตาม token และค่าใช้จ่าย AI',
            description: 'agent ที่รองรับและยอดแยกตาม project',
          },
          {
            href: '/docs/ai-attribution-and-coverage',
            label: 'AI attribution และ coverage',
            description: 'อ่าน AI, human และ Unattributed',
          },
          {
            href: '/pricing',
            label: 'ราคา AtoAxis ที่วางแผนไว้',
            description: 'สถานะ hosted product และ Early Access',
          },
        ]),
      ],
      faq: faq('คำถามเรื่องวิธีคำนวณค่าใช้จ่าย AI', [
        {
          question: 'ยอดประมาณตรงกับใบแจ้งหนี้ provider หรือไม่?',
          answer:
            'ไม่ คำนวณจาก usage ที่รายงานและ price row ที่มองเห็น ราคา negotiated, subscription และการปรับฝั่ง provider อาจไม่มีในข้อมูล',
        },
        {
          question: 'ถ้าไม่รู้ราคา model จะเกิดอะไรขึ้น?',
          answer: 'ยังแสดง token ได้ แต่ estimated cost จะเป็นไม่ทราบ ไม่รายงานเป็นศูนย์',
        },
        {
          question: 'ทำไม cache token ต้องแยก field?',
          answer:
            'เพราะ provider อาจตั้งราคา cache read และ cache write ต่างจาก input และ output การรวมทันทีจะซ่อนที่มาของสูตร',
        },
        {
          question: 'ต้องเก็บ prompt เพื่อคำนวณหรือไม่?',
          answer: 'ไม่ ใช้จำนวน token และ identifier โดยไม่เก็บ prompt หรือ response text',
        },
      ]),
    }
  ),
};
