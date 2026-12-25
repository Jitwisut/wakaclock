import { PRICING, SIGNUP_PATH, SITE_NAME, WAKATIME } from '@/lib/seo/site';

import { bullets, code, faq, local, p, related, section } from './model';

export const alternatives = {
  '/wakatime-alternative': local(
    {
      metadataTitle: 'WakaTime Alternative for Developer Time Tracking',
      description:
        'AtoAxis is a hosted WakaTime alternative with API compatibility, complete coding history, import support and transparent AI coverage.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'WakaTime alternative', path: '/wakatime-alternative' },
      ],
      title: 'WakaTime alternative for developer time tracking',
      lead: `${SITE_NAME} implements the WakaTime API, so an existing plugin can point to it with one config change. Complete history is planned at $${PRICING.annualUsd} a year here, against $${WAKATIME.premiumAnnualUsd} for WakaTime Premium. Work that cannot be traced to a person or an AI is shown separately instead of being counted as yours.`,
      sections: [
        section('What is an alternative?', 'what-is', [
          p(
            `${SITE_NAME} records coding time by project, language, branch, editor and operating system. Heartbeats also carry keystroke counts and optional AI attribution.`
          ),
        ]),
        section('Why developers compare tools', 'why', [
          p(
            'Compare history retention, protocol compatibility, language detail, privacy and the AI metrics you can prove from your provider.'
          ),
        ]),
        section('When to stay with WakaTime', 'stay-with-wakatime', [
          bullets([
            'You need the widest official editor plugin coverage',
            'You need automatic Cursor or Copilot integrations today',
            'You need assigned team seats, an organisation rollup or a free tier today',
            'You need token and cost reports that your provider already exposes',
          ]),
        ]),
        section('What AtoAxis does not do yet', 'limitations', [
          bullets([
            'Our own VS Code extension is coming soon; until then every editor connects through its WakaTime plugin',
            'AI hooks cover Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI; Cursor/Copilot need adapters',
            'Tokens and costs require provider usage plus a known price; unavailable coverage is not shown as zero',
            'Nothing outside a connected editor or the AI transcript agent is captured; there is no desktop or browser client',
            'Analytics are single-account; goals, leaderboards and a presence prototype are available where the server runs PostgreSQL, but full team and organisation dashboards remain in development',
            'The planned hosted product has no free tier',
          ]),
        ]),
        section('Switching is a config change', 'switching', [
          p(
            'Editors that use the WakaTime protocol can send to the hosted API without replacing their plugin.'
          ),
          code(
            '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_generated_api_key',
            '~/.wakatime.cfg'
          ),
          p('Create an API key in your account first. Our own VS Code extension is coming soon.'),
        ]),
        section('Who it is for', 'who-for', [
          p(
            'Individual developers who want complete history and explainable project analytics during Early Access. Assigned team seats and organisation-wide reporting are still in development.'
          ),
        ]),
        section('Getting started', 'getting-started', [
          p(
            'Join Early Access, create an account and generate an API key, then repoint your existing WakaTime plugin. Our own VS Code extension is coming soon.'
          ),
        ]),
      ],
      component: { kind: 'comparison' },
      related: [
        related([
          {
            href: SIGNUP_PATH,
            label: `Join ${SITE_NAME} early access`,
            description: 'Hosted launch updates and access',
          },
          {
            href: '/docs/migrate-from-wakatime',
            label: 'Migrate from WakaTime',
            description: 'Keep your plugin and import your WakaTime history',
          },
          {
            href: '/integrations/vscode',
            label: 'VS Code time tracking',
            description: 'What our own extension will do. Coming soon',
          },
          {
            href: '/pricing',
            label: `${SITE_NAME} pricing`,
            description: 'Planned monthly and annual billing',
          },
        ]),
      ],
      faq: faq('WakaTime alternative FAQ', [
        {
          question: `Is ${SITE_NAME} an alternative to WakaTime?`,
          answer: `${SITE_NAME} implements the WakaTime API and can import an export; fit depends on your editors and reports.`,
        },
        {
          question: 'Do I need to replace my plugin?',
          answer: 'No. Keep the WakaTime plugin you have and point it at the hosted API.',
        },
        {
          question: 'Can I keep my full WakaTime history?',
          answer: `Yes. Imported heartbeats land in the same dashboards as new activity, and every ${SITE_NAME} account keeps its complete coding history.`,
        },
        {
          question: 'How do I import my WakaTime export?',
          answer:
            'Export your heartbeats from WakaTime and import the JSON file in the dashboard. The import resumes after interruptions and never counts the same heartbeat twice. The Migrate from WakaTime guide at /docs/migrate-from-wakatime walks through each step.',
        },
        {
          question: 'Does it report AI tokens and cost?',
          answer:
            'Only when provider-reported usage and a known effective price are available; otherwise coverage is unknown.',
        },
        {
          question: 'Is it free?',
          answer:
            'Checkout is not open. Planned launch pricing is the paid hosted plan shown on the pricing page.',
        },
      ]),
    },
    {
      metadataTitle: 'ทางเลือก WakaTime สำหรับติดตามเวลานักพัฒนา',
      description:
        'เปรียบเทียบ AtoAxis กับระบบติดตามเวลาเดิม: รองรับ WakaTime API นำเข้าประวัติได้ เก็บประวัติครบ และแสดง AI attribution พร้อมข้อจำกัดที่ควรตรวจสอบก่อนย้าย',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'ทางเลือก WakaTime', path: '/wakatime-alternative' },
      ],
      title: 'ทางเลือก WakaTime ที่เก็บประวัติครบถ้วน',
      lead: `${SITE_NAME} รองรับ WakaTime API จึงเปลี่ยน config เพียงจุดเดียวเพื่อส่งข้อมูลจาก plugin เดิมได้ ประวัติครบวางราคาไว้ที่ $${PRICING.annualUsd} ต่อปี เทียบกับ WakaTime Premium ที่ $${WAKATIME.premiumAnnualUsd} ต่อปี และงานที่ระบุไม่ได้ว่าคนหรือ AI เขียนจะแสดงแยกไว้ ไม่ถูกนับเป็นของคุณ`,
      sections: [
        section('ทางเลือกหมายถึงอะไร', 'what-is', [
          p(
            `${SITE_NAME} เก็บเวลาตาม project, language, branch, editor และ operating system พร้อม keystroke counts และ AI attribution ที่ส่งมาอย่างชัดเจน`
          ),
        ]),
        section('เหตุผลที่นักพัฒนาเปรียบเทียบ', 'why', [
          p(
            'เปรียบเทียบการเก็บ history, API compatibility, รายละเอียดภาษา, privacy และ metrics ของ AI ที่พิสูจน์ได้จาก provider'
          ),
        ]),
        section('กรณีที่ควรใช้ WakaTime ต่อ', 'stay-with-wakatime', [
          bullets([
            'ต้องการ editor plugin ทางการจำนวนมาก',
            'ต้องการ Cursor หรือ Copilot อัตโนมัติในวันนี้',
            'ต้องการ team seat ที่กำหนดให้ organisation rollup หรือ free tier ทันที',
            'ต้องการ token และ cost ที่ provider รายงานอยู่แล้ว',
          ]),
        ]),
        section('AtoAxis ยังทำอะไรไม่ได้บ้าง', 'limitations', [
          bullets([
            'VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้ ระหว่างนี้ทุก editor เชื่อมต่อผ่าน WakaTime plugin',
            'AI hooks รองรับ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI ส่วน Cursor/Copilot ต้องมี adapter',
            'token และ cost แสดงเฉพาะเมื่อมี provider usage และราคาที่ตรวจสอบได้ ข้อมูลที่ไม่ครบจะแสดงว่าไม่พร้อมใช้งาน',
            'ไม่มีการเก็บกิจกรรมนอก editor ที่เชื่อมต่อหรือนอก AI transcript agent และยังไม่มี desktop หรือ browser client',
            'analytics อยู่ในขอบเขตบัญชีเดียว goals, leaderboards และ presence prototype ใช้ได้เมื่อ server รัน PostgreSQL แต่ team และ organisation dashboard เต็มรูปแบบยังอยู่ระหว่างพัฒนา',
            'แผน hosted ที่วางไว้ยังไม่มี free tier',
          ]),
        ]),
        section('เปลี่ยนด้วย config เดียว', 'switching', [
          p('editor ที่ใช้ WakaTime protocol ส่งเข้ามาที่ hosted API ได้โดยไม่ต้องเปลี่ยน plugin'),
          code(
            '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_generated_api_key',
            '~/.wakatime.cfg'
          ),
          p('สร้าง API key ในบัญชีก่อน ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้'),
        ]),
        section('เหมาะกับใคร', 'who-for', [
          p(
            'นักพัฒนารายบุคคลที่ต้องการ history ครบและ analytics ที่อธิบายได้ในช่วง Early Access ส่วน team seat ที่กำหนดให้และรายงานระดับองค์กรยังอยู่ระหว่างพัฒนา'
          ),
        ]),
        section('เริ่มต้นใช้งาน', 'getting-started', [
          p(
            'ลงทะเบียน Early Access สร้างบัญชีและ API key แล้วเปลี่ยนปลายทางของ WakaTime plugin เดิม ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้'
          ),
        ]),
      ],
      component: { kind: 'comparison' },
      related: [
        related([
          {
            href: SIGNUP_PATH,
            label: `เข้าร่วม ${SITE_NAME} early access`,
            description: 'ข่าวการเปิดใช้งาน hosted service',
          },
          {
            href: '/docs/migrate-from-wakatime',
            label: 'ย้ายจาก WakaTime',
            description: 'ใช้ plugin เดิมและนำเข้าประวัติ WakaTime',
          },
          {
            href: '/integrations/vscode',
            label: 'ติดตามเวลาบน VS Code',
            description: 'Extension ของเราเองจะทำอะไรได้บ้าง เปิดเร็ว ๆ นี้',
          },
          {
            href: '/pricing',
            label: `ราคา ${SITE_NAME}`,
            description: 'ราคาแบบรายเดือนและรายปีที่วางแผนไว้',
          },
        ]),
      ],
      faq: faq('คำถามที่พบบ่อยเรื่องทางเลือก WakaTime', [
        {
          question: `${SITE_NAME} ใช้แทน WakaTime ได้หรือไม่?`,
          answer: `${SITE_NAME} รองรับ WakaTime API และนำเข้า export ได้ ความเหมาะสมขึ้นกับ editor และรายงานที่ใช้`,
        },
        {
          question: 'ต้องเปลี่ยน plugin หรือไม่?',
          answer: 'ไม่ต้อง ใช้ WakaTime plugin เดิม แล้วเปลี่ยน api_url ให้ชี้มาที่ AtoAxis',
        },
        {
          question: 'เก็บประวัติ WakaTime ทั้งหมดไว้ได้หรือไม่?',
          answer: `ได้ heartbeat ที่นำเข้าจะอยู่ใน dashboard เดียวกับข้อมูลใหม่ และทุกบัญชี ${SITE_NAME} เก็บประวัติการเขียนโค้ดไว้ครบถ้วน`,
        },
        {
          question: 'นำเข้า WakaTime export อย่างไร?',
          answer:
            'export heartbeat จาก WakaTime แล้ว import ไฟล์ JSON ใน dashboard ระบบทำต่อได้ถ้าขาดกลางทาง และไม่นับ heartbeat เดิมซ้ำ ดูขั้นตอนทั้งหมดในคู่มือย้ายจาก WakaTime ที่ /th/docs/migrate-from-wakatime',
        },
        {
          question: 'มี AI token และ cost หรือไม่?',
          answer:
            'มีเฉพาะเมื่อ provider รายงาน usage และมีราคาที่ตรวจสอบได้ มิฉะนั้นจะแสดง coverage ว่าไม่พร้อมใช้งาน',
        },
        {
          question: 'ใช้ฟรีหรือไม่?',
          answer: 'checkout ยังไม่เปิด ราคาเปิดตัวที่วางแผนไว้ดูได้ในหน้าราคา',
        },
      ]),
    }
  ),
};
