import { PRICING, PRODUCT_ANSWER, SITE_NAME, WAKATIME } from '@/lib/seo/site';

export const EN_HOME = {
  badge: 'Developer time tracking · AI coding analytics',
  title: 'AtoAxis — Developer Time Tracking & AI Coding Analytics',
  headline: ['Your coding time.', 'The whole picture.'],
  highlights: ['Complete history', 'WakaTime compatible', 'No source code uploaded'],
  tagline: 'Developer time tracking that makes every session make sense.',
  // Kept under ~155 characters so search engines show it whole rather than truncating
  // mid-claim. "your" is deliberate: the second person reads as an answer to the visitor.
  description: `${SITE_NAME} tracks coding time, projects and AI contributions. Keep your complete history, connect WakaTime plugins and review attribution coverage.`,
  /**
   * The visible opening paragraph, deliberately separate from `description` above.
   *
   * They used to be the same string, which put them in direct conflict: a meta
   * description has to stay near 155 characters to avoid truncation in a result, while
   * the first paragraph on the page is what an answer engine lifts as a snippet and is
   * useless when it is one line long. Keeping two fields lets each be the right length.
   */
  heroLead: `${SITE_NAME} tracks your coding time by project, language and editor, with AI contributions shown alongside your work. Keep your complete history, connect your existing WakaTime plugin, and see where attribution is known or still missing.`,
  /**
   * Split into paragraphs rather than held as one block of prose. The section as a whole
   * is meant to stand on its own — a reader or an answer engine arriving here cold gets
   * the definition, the compatibility story and the privacy boundary without reading
   * anything above it — while each paragraph stays short enough to quote by itself.
   */
  /**
   * The first entry shares the concise product definition used in structured data
   * and discovery documents. It stands alone as a complete answer to "what is AtoAxis", opening with the
   * definition, for a reader or an answer engine that quotes only this one paragraph. The
   * second stays short — it is a boundary statement (what heartbeats do NOT contain), and
   * padding it would just be filler.
   */
  whatIs: [
    PRODUCT_ANSWER,
    'AtoAxis heartbeat payloads contain activity metadata and counts, not source code, prompts or AI responses. Connected AI providers have their own data policies.',
  ],
  /** Jump links. Each `id` must match an id rendered on the homepage. */
  tableOfContents: [
    { id: 'what-is-atoaxis', label: `What is ${SITE_NAME}?` },
    { id: 'quick-start', label: 'How to start' },
    { id: 'worked-example', label: 'Worked dashboard example' },
    { id: 'compare', label: 'Compared with WakaTime' },
    { id: 'pricing', label: 'Pricing' },
    { id: 'faq', label: 'Frequently asked questions' },
  ],
  faq: [
    {
      question: `What is ${SITE_NAME}?`,
      answer: `${SITE_NAME} turns editor heartbeats into coding-time, project, language, branch and editor analytics while keeping source code and conversation content out of the heartbeat.`,
    },
    {
      question: `How does ${SITE_NAME} track coding activity?`,
      answer:
        'The editor sends metadata heartbeats and the server groups nearby heartbeats into duration blocks for daily and weekly totals.',
    },
    {
      question: `Is ${SITE_NAME} a WakaTime alternative?`,
      answer: `${SITE_NAME} implements the WakaTime API and can import a WakaTime export. Fit depends on the editors and reports you need.`,
    },
    {
      question: 'Which editors are supported?',
      answer:
        'Any editor that has a WakaTime plugin, including VS Code, JetBrains, Vim and Neovim: change two lines in its settings file. Our own VS Code extension is coming soon.',
    },
    {
      question: 'Does it track AI coding tools?',
      answer:
        'Yes. Hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI record which agent wrote a change. They are set up by our extension, which is coming soon. Cursor and Copilot need adapters first.',
    },
    {
      question: `How is ${SITE_NAME} different from WakaTime?`,
      answer: `Mainly price for a complete history: $${PRICING.annualUsd} a year planned here, against $${WAKATIME.premiumAnnualUsd} for WakaTime Premium. WakaTime Premium also reports AI against human work. What we add is a separate Unattributed class: changes without proof of who wrote them are shown as unknown instead of being counted as yours. WakaTime supports far more editors and has team features today.`,
    },
    {
      question: 'How is coding time calculated?',
      answer:
        'Close heartbeats form duration blocks and a long gap closes one. Idle gaps are excluded.',
    },
    {
      question: 'Does it store source code?',
      answer:
        'No. Heartbeats contain file metadata and counts, not source contents, prompts or AI responses.',
    },
    {
      question: 'What is not ready yet?',
      answer:
        'Our own VS Code extension, checkout, team seats, adapters for Cursor and Copilot, and a desktop or browser client. There is no free tier planned.',
    },
    {
      question: `How much does ${SITE_NAME} cost?`,
      answer: `Planned launch pricing is $${PRICING.monthlyUsd}/month or $${PRICING.annualUsd}/year. Checkout is not open during Early Access.`,
    },
  ],
} as const;

export const TH_HOME = {
  badge: 'ประวัติครบถ้วน และรองรับ WakaTime API',
  title: 'AtoAxis — โปรแกรมจับเวลาเขียนโค้ด และวิเคราะห์การใช้ AI',
  headline: ['ทุกเวลาที่เขียนโค้ด', 'เห็นภาพชัดกว่าเดิม'],
  highlights: ['เก็บประวัติครบ', 'รองรับ WakaTime', 'ไม่อัปโหลดโค้ด'],
  tagline: 'โปรแกรมจับเวลาเขียนโค้ด ที่ช่วยให้เข้าใจงานของคุณในไทม์ไลน์เดียว',
  // Same length budget as the English description above.
  description: `${SITE_NAME} โปรแกรมจับเวลาเขียนโค้ด แยกตามโปรเจกต์และภาษา พร้อมสัดส่วนงานจาก AI รองรับ WakaTime เก็บประวัติครบ และแสดงความครอบคลุมของข้อมูลผู้เขียน`,
  heroLead: `${SITE_NAME} ช่วยติดตามเวลาเขียนโค้ด แยกตามโปรเจกต์ ภาษา และ editor พร้อมดูสัดส่วนงานจาก AI ในไทม์ไลน์เดียว เชื่อมต่อ WakaTime plugin เดิม เก็บประวัติครบถ้วน และเห็นชัดว่าข้อมูลส่วนใดยังระบุผู้เขียนไม่ได้`,
  whatIs: [
    `${SITE_NAME} คือบริการติดตามเวลาเขียนโค้ดและวิเคราะห์การใช้ AI สำหรับนักพัฒนา เราเปลี่ยน heartbeat จาก editor ของคุณ เป็นรายงานแยกตามโปรเจกต์ ภาษา branch และ editor`,
    'ระบบรองรับ WakaTime API และเก็บประวัติการเขียนโค้ดของคุณครบถ้วน integration ที่เชื่อมต่อจะรายงานการแก้ไขจาก AI มนุษย์ และส่วนที่ยังระบุไม่ได้ พร้อมบอกความครอบคลุมของข้อมูล ตอนนี้เราเปิด Early Access แบบเชิญ',
    'ถ้าคุณเคยใช้ WakaTime มาก่อน คุณชี้ plugin เดิมมาที่ AtoAxis ได้เลย ไม่ต้องติดตั้ง editor ใหม่ และนำเข้า WakaTime export เพื่อดูประวัติเดิมต่อใน dashboard เดียวกันได้',
    'Heartbeat ที่ส่งไปยัง AtoAxis มีเฉพาะ metadata และตัวเลข ไม่ส่ง source code, prompt หรือคำตอบของ AI ส่วนผู้ให้บริการ AI ที่คุณเชื่อมต่อมีนโยบายข้อมูลของตนเอง',
  ],
  tableOfContents: [
    { id: 'what-is-atoaxis', label: `${SITE_NAME} คืออะไร?` },
    { id: 'quick-start', label: 'เริ่มใช้งานอย่างไร' },
    { id: 'worked-example', label: 'ตัวอย่างการอ่าน dashboard' },
    { id: 'compare', label: 'เทียบกับ WakaTime' },
    { id: 'pricing', label: 'ราคา' },
    { id: 'faq', label: 'คำถามที่พบบ่อย' },
  ],
  faq: [
    {
      question: `${SITE_NAME} คืออะไร?`,
      answer: `${SITE_NAME} เปลี่ยน editor heartbeat เป็น analytics ของเวลา โปรเจกต์ ภาษา branch และ editor โดยไม่เก็บ source code หรือเนื้อหาการสนทนา`,
    },
    {
      question: `${SITE_NAME} ติดตาม activity อย่างไร?`,
      answer:
        'editor ส่ง heartbeat ที่มี metadata แล้วระบบรวมเหตุการณ์ที่เกิดใกล้กันเป็น duration block สำหรับสรุปรายวันและรายสัปดาห์',
    },
    {
      question: `${SITE_NAME} ใช้แทน WakaTime ได้หรือไม่?`,
      answer: `${SITE_NAME} รองรับ WakaTime API และนำเข้า export ได้ ความเหมาะสมขึ้นกับ editor และรายงานที่คุณใช้`,
    },
    {
      question: 'รองรับ editor ใดบ้าง?',
      answer:
        'ทุก editor ที่มี WakaTime plugin เช่น VS Code, JetBrains, Vim และ Neovim แค่แก้สองบรรทัดในไฟล์ตั้งค่าของ plugin เดิม ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
    },
    {
      question: 'ติดตาม AI coding ได้หรือไม่?',
      answer:
        'ได้ มี hook ของ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI ที่บันทึกว่า agent ตัวไหนเป็นผู้แก้โค้ด (เรียกว่า attribution) โดยติดตั้งผ่าน extension ของเราที่จะเปิดเร็ว ๆ นี้ ส่วน Cursor และ Copilot ต้องมี adapter ก่อน',
    },
    {
      question: `${SITE_NAME} ต่างจาก WakaTime อย่างไร?`,
      answer: `หลัก ๆ คือราคาของประวัติครบ ที่นี่วางไว้ $${PRICING.annualUsd} ต่อปี ส่วน WakaTime Premium อยู่ที่ $${WAKATIME.premiumAnnualUsd} ต่อปี WakaTime Premium มีรายงาน AI เทียบคนเหมือนกัน สิ่งที่เราเพิ่มคือกลุ่ม "ยังไม่ทราบว่าใครเขียน" (Unattributed) งานที่ไม่มีหลักฐานจะแสดงว่าไม่ทราบ ไม่ถูกนับเป็นของคุณ ส่วน WakaTime รองรับ editor มากกว่ามาก และมีฟีเจอร์สำหรับทีมแล้ว`,
    },
    {
      question: 'คำนวณ coding time อย่างไร?',
      answer:
        'heartbeat ที่เกิดใกล้กันจะเป็น duration block ช่วงว่างที่นานพอจะปิด block และไม่นับเป็นเวลาทำงาน',
    },
    {
      question: 'เก็บ source code หรือไม่?',
      answer:
        'ไม่เก็บ heartbeat มีเพียง file metadata และ counts ไม่มี source contents, prompt หรือ AI response',
    },
    {
      question: 'มีอะไรที่ยังไม่พร้อมบ้าง?',
      answer:
        'VS Code extension ของเราเอง ระบบชำระเงิน ที่นั่งสำหรับทีม adapter ของ Cursor และ Copilot และ client บน desktop หรือ browser ทั้งนี้ยังไม่มีแผนทำ free tier',
    },
    {
      question: `${SITE_NAME} ราคาเท่าไร?`,
      answer: `ราคาเปิดตัวที่วางไว้คือ $${PRICING.monthlyUsd}/เดือน หรือ $${PRICING.annualUsd}/ปี แต่ checkout ยังไม่เปิดในช่วง Early Access`,
    },
  ],
} as const;
