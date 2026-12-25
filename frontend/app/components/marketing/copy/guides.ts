import { PRICING, SITE_NAME } from '@/lib/seo/site';

import { generic } from './guide';

export const guides = {
  '/integrations/vscode': generic(
    '/integrations/vscode',
    {
      badge: 'Coming soon: use your WakaTime plugin until then',
      title: 'VS Code time tracker extension',
      description:
        'A coding time tracker for VS Code, coming to the Marketplace as a Preview. Use your WakaTime plugin today or join Early Access to get the extension first.',
      lead: `The ${SITE_NAME} extension is coming soon. It tracks coding time in VS Code from metadata only: file, project, branch, language and editor, plus save, debug and build activity and keystroke counts. It never sends file contents. It buffers that activity and sends heartbeats through wakaclock-cli, and it needs VS Code 1.90 or newer and an API key from the dashboard.`,
      headings: [
        'What it tracks',
        'Requirements',
        'Installation',
        'How it works',
        'Settings',
        'Limitations',
      ],
      faqEntries: [
        {
          question: 'What does the extension actually track?',
          answer:
            'File, project, branch, language and editor metadata, plus save, debug and build activity and keystroke/character counts. It never sends file contents.',
        },
        {
          question: 'What do I need before installing it?',
          answer:
            'VS Code 1.90 or newer and an API key generated from the dashboard. The CLI ships inside the extension, so there is nothing else to install.',
        },
        {
          question: 'Where is my API key stored?',
          answer:
            "In VS Code's secret storage after running AtoAxis: Set API Key — never in settings.json, so it is never synced or committed with your editor config.",
        },
        {
          question: 'Why does the status bar show zero?',
          answer:
            'Read the status bar state. Connect means no API key is set yet, so run AtoAxis: Set API Key. Offline queued means activity is kept locally and sent once the server is reachable.',
        },
        {
          question: 'Does it track other apps or browser tabs?',
          answer:
            'No. It tracks file activity only, inside VS Code. There are no app, domain or URL heartbeats.',
        },
        {
          question: 'Which AI agents does it attribute?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI have bundled hooks. Cursor and Copilot need a provider-specific adapter first.',
        },
      ],
    },
    {
      badge: 'เร็ว ๆ นี้ ระหว่างนี้ใช้ WakaTime plugin เดิมได้',
      title: 'โปรแกรมจับเวลาเขียนโค้ดสำหรับ VS Code',
      description:
        'ส่วนขยาย AtoAxis สำหรับ VS Code ช่วยวัดเวลาเขียนโปรแกรม จะเปิดใน Marketplace แบบ Preview ระหว่างนี้ใช้ WakaTime plugin ได้ หรือสมัคร Early Access เพื่อใช้ก่อน',
      lead: `extension ของ ${SITE_NAME} จะเปิดเร็ว ๆ นี้ ตัว extension จับเวลาเขียนโค้ดใน VS Code จาก metadata เท่านั้น ได้แก่ ไฟล์ โปรเจกต์ branch ภาษา และ editor รวมถึงกิจกรรม save, debug, build และจำนวน keystroke โดยไม่ส่งเนื้อหาไฟล์ ตัว extension จะ buffer กิจกรรมแล้วส่ง heartbeat ผ่าน wakaclock-cli และต้องใช้ VS Code 1.90 ขึ้นไปกับ API key จาก dashboard`,
      headings: [
        'ข้อมูลที่ติดตาม',
        'สิ่งที่ต้องมี',
        'การติดตั้ง',
        'การทำงาน',
        'Settings',
        'ข้อจำกัด',
      ],
      faqEntries: [
        {
          question: 'extension ติดตามอะไรบ้าง?',
          answer:
            'Metadata ของไฟล์ โปรเจกต์ branch ภาษา และ editor รวมถึงกิจกรรม save, debug, build และ keystroke/character counts โดยไม่ส่งเนื้อหาไฟล์',
        },
        {
          question: 'ต้องมีอะไรก่อนติดตั้ง?',
          answer:
            'VS Code 1.90 ขึ้นไป และ API key ที่สร้างจาก dashboard ส่วน CLI มากับ extension แล้ว ไม่ต้องติดตั้งเพิ่ม',
        },
        {
          question: 'API key เก็บไว้ที่ไหน?',
          answer:
            'เก็บใน secret storage ของ VS Code หลังรันคำสั่ง AtoAxis: Set API Key ไม่เคยเก็บใน settings.json จึงไม่ถูก sync หรือ commit ไปกับ config อื่น',
        },
        {
          question: 'ทำไม status bar ถึงขึ้นศูนย์?',
          answer:
            'ให้ดูสถานะบน status bar ถ้าเป็น Connect แปลว่ายังไม่ได้ใส่ API key ให้รัน AtoAxis: Set API Key ถ้าเป็น Offline queued แปลว่าเก็บกิจกรรมไว้ในเครื่องแล้ว และจะส่งเมื่อติดต่อ server ได้',
        },
        {
          question: 'ติดตามแอปอื่นหรือ browser tab ด้วยหรือไม่?',
          answer:
            'ไม่ ติดตามเฉพาะกิจกรรมกับไฟล์ใน VS Code เท่านั้น ไม่มี heartbeat ประเภท app, domain หรือ URL',
        },
        {
          question: 'รองรับ AI agent ตัวใดบ้าง?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI มี hook ให้พร้อมใช้ ส่วน Cursor และ Copilot ต้องมี adapter เฉพาะของผู้ให้บริการก่อน',
        },
      ],
    }
  ),
  '/pricing': generic(
    '/pricing',
    {
      title: 'Developer time tracking pricing',
      description: `Review AtoAxis planned pricing: $${PRICING.monthlyUsd} monthly or $${PRICING.annualUsd} annually for complete coding history and developer analytics. Checkout is not open yet.`,
      lead: `AtoAxis plans one hosted developer time tracking plan at $${PRICING.monthlyUsd} per month or $${PRICING.annualUsd} per year. Checkout is not open during Early Access, so joining the list creates no charge.`,
      headings: ['What does the plan include?', 'When will billing become available?'],
      faqEntries: [
        {
          question: 'Is AtoAxis checkout open now?',
          answer:
            'No. Checkout is not open during Early Access, and joining the list does not create a subscription or charge.',
        },
        {
          question: 'What is the planned monthly price?',
          answer: `The published target is $${PRICING.monthlyUsd} per month for the complete hosted plan. Final terms will be shown before checkout opens.`,
        },
        {
          question: 'What is the planned annual price?',
          answer: `The published target is $${PRICING.annualUsd} per year, which is $${PRICING.monthlyUsd * 12 - PRICING.annualUsd} less than twelve planned monthly payments.`,
        },
        {
          question: 'What is intended to be included?',
          answer:
            'The planned plan includes unlimited projects and heartbeats, complete coding history, filterable analytics, AI attribution, project rules, WakaTime import, goals and supported leaderboards.',
        },
        {
          question: 'Is there a free tier?',
          answer:
            'A permanent free tier is not currently listed. Early Access has no active checkout, so no payment is collected today.',
        },
        {
          question: 'Will joining Early Access charge me?',
          answer:
            'No. Joining Early Access only records your interest. It does not start a paid plan or collect payment details.',
        },
      ],
    },
    {
      title: 'ราคา AtoAxis: แผน hosted เดียว ประวัติครบถ้วน',
      description: `ตรวจราคาเป้าหมายของ AtoAxis: $${PRICING.monthlyUsd} ต่อเดือน หรือ $${PRICING.annualUsd} ต่อปี พร้อมสิ่งที่รวมในแผนและสถานะ Early Access ซึ่งยังไม่เปิด checkout หรือเก็บเงิน`,
      lead: `${SITE_NAME} วางแผนเปิดแผน hosted เพียงแผนเดียวสำหรับติดตามเวลาเขียนโค้ด ราคา $${PRICING.monthlyUsd} ต่อเดือน หรือ $${PRICING.annualUsd} ต่อปี ช่วง Early Access ยังไม่เปิด checkout การลงชื่อจึงเป็นเพียงการแสดงความสนใจ ไม่เริ่มแผนแบบชำระเงินและไม่เก็บข้อมูลการชำระเงิน`,
      headings: ['สิ่งที่รวมในแผน', 'การเรียกเก็บเงินและสถานะ'],
      faqEntries: [
        {
          question: 'ตอนนี้ AtoAxis เปิด checkout แล้วหรือยัง?',
          answer:
            'ยัง ช่วง Early Access ยังไม่เปิด checkout และการเข้าร่วมรายการไม่สร้าง subscription หรือค่าใช้จ่าย',
        },
        {
          question: 'ราคารายเดือนที่วางไว้เท่าไร?',
          answer: `ราคาเป้าหมายที่ประกาศไว้คือ $${PRICING.monthlyUsd} ต่อเดือนสำหรับ hosted plan แบบครบชุด โดยจะแสดงเงื่อนไขสุดท้ายก่อนเปิด checkout`,
        },
        {
          question: 'ราคารายปีที่วางไว้เท่าไร?',
          answer: `ราคาเป้าหมายคือ $${PRICING.annualUsd} ต่อปี ซึ่งน้อยกว่าการจ่ายรายเดือนครบสิบสองครั้ง $${PRICING.monthlyUsd * 12 - PRICING.annualUsd}`,
        },
        {
          question: 'แผนนี้ตั้งใจรวมอะไรบ้าง?',
          answer:
            'แผนที่วางไว้รวมโปรเจกต์และ heartbeat ไม่จำกัด ประวัติทั้งหมด analytics, AI attribution, project rules, WakaTime import, goals และ leaderboards ที่รองรับ',
        },
        {
          question: 'มี free tier หรือไม่?',
          answer:
            'ขณะนี้ยังไม่ได้ประกาศ free tier แบบถาวร และในช่วง Early Access ยังไม่มี checkout จึงยังไม่มีการเก็บเงิน',
        },
        {
          question: 'เข้าร่วม Early Access แล้วจะถูกเรียกเก็บเงินหรือไม่?',
          answer:
            'ไม่ การเข้าร่วมเป็นเพียงการแจ้งความสนใจ ไม่เริ่มแผนแบบชำระเงินและไม่เก็บข้อมูลการชำระเงิน',
        },
      ],
    }
  ),
  '/privacy': generic(
    '/privacy',
    {
      title: 'Privacy and data collection',
      description:
        'See every field an AtoAxis heartbeat stores, what never leaves your machine, how long data is kept and how to delete your account history.',
      lead: `An ${SITE_NAME} heartbeat carries activity metadata and counts: file path, project and Git branch, language, editor, OS and machine, keystroke and line counts, AI fields and timestamps. It never carries source code, diffs, prompts, AI responses or transcript bodies. This page lists every stored field, how data travels, how long it is kept and how to delete it.`,
      headings: [
        'What is collected',
        'What is never collected',
        'File paths are sensitive',
        'AI-related data',
        'How data travels',
        'Retention and deletion',
        'Website analytics',
      ],
      faqEntries: [
        {
          question: 'What fields does a heartbeat actually contain?',
          answer:
            'File path and save state, project and Git branch, language, editor, OS and machine, line/cursor/keystroke/character counts, activity category, AI fields and timestamps.',
        },
        {
          question: 'Is my source code ever sent?',
          answer: 'No. There is no field for source code, diffs or patches.',
        },
        {
          question: 'Are AI prompts or responses stored?',
          answer:
            'No. AI heartbeats store a flag, the agent name and line counts. Provider-reported token usage may be stored as usage metadata; prompt and response text never is.',
        },
        {
          question: 'Why is the file path treated as sensitive?',
          answer:
            'A path can carry a client name, an unreleased product or your own name in a home directory. It is used to derive the project, language and file breakdown, and is never shown to anyone else.',
        },
        {
          question: 'How does data travel from my editor to the server?',
          answer:
            'The editor plugin hands activity to its local CLI, which sends it over HTTPS authenticated with your API key. Heartbeat data is not sent to third-party analytics or advertising services.',
        },
        {
          question: 'How long is my data retained?',
          answer:
            'Heartbeats are kept while the account is active rather than aged out after a window. Deletion of an account or its data can be requested by email.',
        },
        {
          question: 'What happens if I revoke my API key?',
          answer:
            'New data stops immediately; revoking a key does not delete data that already exists.',
        },
        {
          question: 'Does the website use analytics or cookies?',
          answer:
            'Only if you allow it. The public site asks before loading Google Analytics 4; if you decline, the script is never loaded and no analytics cookie is set. The dashboard and heartbeat data are never sent to it.',
        },
      ],
    },
    {
      title: 'Privacy และข้อมูลที่เก็บ',
      description:
        'ดูทุก field ที่ heartbeat ของ AtoAxis เก็บ สิ่งที่ไม่เคยออกจากเครื่องของคุณ เช่น source code ระยะเวลาเก็บข้อมูล และวิธีลบประวัติบัญชีของคุณ',
      lead: `heartbeat ของ ${SITE_NAME} มีเฉพาะ metadata และตัวเลขนับของกิจกรรม ได้แก่ file path โปรเจกต์และ Git branch ภาษา editor ระบบปฏิบัติการและเครื่อง จำนวน keystroke และบรรทัด field ของ AI และ timestamp ระบบไม่เก็บ source code, diff, prompt, response ของ AI หรือ transcript body หน้านี้ระบุทุก field ที่เก็บ เส้นทางของข้อมูล ระยะเวลาเก็บรักษา และวิธีลบ`,
      headings: [
        'ข้อมูลที่เก็บ',
        'สิ่งที่ไม่เคยเก็บ',
        'File path เป็นข้อมูลอ่อนไหว',
        'ข้อมูลที่เกี่ยวกับ AI',
        'ข้อมูลเดินทางอย่างไร',
        'การเก็บรักษาและลบ',
        'Website analytics',
      ],
      faqEntries: [
        {
          question: 'heartbeat มี field อะไรบ้าง?',
          answer:
            'File path และสถานะ save, project และ Git branch, language, editor, OS และ machine, line/cursor/keystroke/character counts, activity category, AI fields และ timestamp',
        },
        {
          question: 'ระบบส่ง source code ของฉันไปด้วยหรือไม่?',
          answer: 'ไม่ ไม่มี field สำหรับ source code, diff หรือ patch',
        },
        {
          question: 'เก็บ prompt หรือ response ของ AI หรือไม่?',
          answer:
            'ไม่ AI heartbeat เก็บเพียง flag ชื่อ agent และ line counts ส่วน provider-reported token usage อาจเก็บเป็น usage metadata แต่ไม่เก็บ prompt หรือ response text',
        },
        {
          question: 'ทำไม file path ถึงถือเป็นข้อมูลอ่อนไหว?',
          answer:
            'path อาจมีชื่อลูกค้า ชื่อผลิตภัณฑ์ที่ยังไม่เปิดตัว หรือชื่อคุณเองใน home directory ใช้เพื่อหาโปรเจกต์ ภาษา และ breakdown เท่านั้น และไม่ถูกแสดงให้ใครเห็น',
        },
        {
          question: 'ข้อมูลเดินทางจาก editor ไปยัง server อย่างไร?',
          answer:
            'plugin ของ editor ส่งกิจกรรมให้ CLI ในเครื่อง แล้ว CLI ส่งผ่าน HTTPS โดยยืนยันตัวตนด้วย API key ข้อมูล heartbeat ไม่ถูกส่งไปยัง analytics หรือโฆษณาของบุคคลที่สาม',
        },
        {
          question: 'เก็บข้อมูลไว้นานแค่ไหน?',
          answer:
            'heartbeat ถูกเก็บไว้ตราบเท่าที่บัญชียังใช้งานอยู่ ไม่ถูกตัดเมื่อพ้นช่วงเวลาหนึ่ง ขอลบบัญชีหรือข้อมูลได้ทางอีเมล',
        },
        {
          question: 'ถ้าเพิกถอน API key จะเกิดอะไรขึ้น?',
          answer: 'ข้อมูลใหม่จะหยุดทันที แต่การเพิกถอนไม่ลบข้อมูลที่มีอยู่แล้ว',
        },
        {
          question: 'เว็บไซต์ใช้ analytics หรือ cookie หรือไม่?',
          answer:
            'ใช้ก็ต่อเมื่อคุณอนุญาตเท่านั้น เว็บไซต์สาธารณะจะถามก่อนโหลด Google Analytics 4 ถ้าคุณไม่อนุญาต สคริปต์จะไม่ถูกโหลดและไม่มี analytics cookie ส่วน dashboard และข้อมูล heartbeat ไม่เคยถูกส่งไป',
        },
      ],
    }
  ),
  '/docs': generic(
    '/docs',
    {
      title: 'AtoAxis developer time tracking documentation',
      description:
        'Use AtoAxis documentation to connect an editor, verify coding activity, configure compatible integrations and understand heartbeat privacy boundaries.',
      lead: 'AtoAxis documentation explains how you connect an editor, verify your first heartbeat and understand the metadata used for developer time tracking.',
      headings: [
        'What is included in the documentation?',
        'How do you start tracking coding time?',
        'Where can you verify integrations and privacy?',
      ],
      faqEntries: [
        {
          question: 'Where should a new AtoAxis user start?',
          answer:
            'Start with Getting started, which covers the account, API key, editor connection and first verified heartbeat in order.',
        },
        {
          question: 'Where are editor settings documented?',
          answer:
            'The getting-started guide has the two settings every WakaTime plugin needs. The VS Code page covers our own extension, coming soon.',
        },
        {
          question: 'Where can I check exactly what a heartbeat contains?',
          answer:
            'The privacy guide lists the metadata fields that may be sent and the sensitive content that is never included.',
        },
        {
          question: 'Does the documentation cover AI coding activity?',
          answer:
            'Yes. The AI coding tracker guide explains supported agent hooks, attribution categories, token coverage and unknown cost handling.',
        },
        {
          question: 'Where is the coding-time calculation explained?',
          answer:
            'The coding-time guide explains duration blocks, the default idle timeout, short-gap bridging and why trailing gaps are not counted.',
        },
        {
          question: 'Where is the AI cost formula documented?',
          answer:
            'The AI cost methodology guide shows token classes, effective-dated provider/model prices, micro-USD arithmetic and unknown-cost handling.',
        },
        {
          question: 'Can I verify behavior against the implementation?',
          answer:
            'Yes. The documentation identifies the shipped CLI commands, configuration paths and integration boundaries, and the contact page can answer implementation questions that are not covered there.',
        },
      ],
    },
    {
      title: 'เอกสาร AtoAxis: คู่มือติดตามเวลาเขียนโค้ด',
      description:
        'เริ่มใช้ AtoAxis จากคู่มือเชื่อม editor และตรวจ heartbeat แรก อ่านวิธีคำนวณเวลา AI attribution การตั้งค่า integration และข้อมูลที่ส่งเพื่อใช้งานอย่างเข้าใจ',
      lead: `เอกสาร ${SITE_NAME} อธิบายวิธีเชื่อม editor ตรวจ heartbeat แรก และทำความเข้าใจ metadata ที่ใช้ติดตามเวลาเขียนโค้ด ผู้ใช้ใหม่ควรเริ่มที่คู่มือเริ่มต้นใช้งาน ซึ่งเรียงขั้นตอนตั้งแต่บัญชี API key การเชื่อม editor จนถึง heartbeat แรกที่ตรวจสอบแล้ว`,
      headings: [
        'เอกสารนี้มีอะไรบ้าง?',
        'เริ่มติดตามเวลาการเขียนโค้ดอย่างไร?',
        'ตรวจสอบ integration และ privacy ที่ไหน?',
      ],
      faqEntries: [
        {
          question: 'ผู้ใช้ AtoAxis ใหม่ควรเริ่มที่ไหน?',
          answer:
            'เริ่มจากคู่มือเริ่มต้นใช้งาน ซึ่งเรียงขั้นตอนตั้งแต่บัญชี API key การเชื่อม editor ไปจนถึงการยืนยัน heartbeat แรก',
        },
        {
          question: 'การตั้งค่า editor อยู่ในเอกสารใด?',
          answer:
            'คู่มือเริ่มต้นใช้งานมีสองค่าที่ WakaTime plugin ทุกตัวต้องแก้ ส่วนหน้า VS Code อธิบาย extension ของเราเองที่จะเปิดเร็ว ๆ นี้',
        },
        {
          question: 'ตรวจสอบได้ที่ไหนว่า heartbeat มีข้อมูลอะไร?',
          answer:
            'คู่มือ Privacy แสดง field ของ metadata ที่อาจส่ง และรายการข้อมูลอ่อนไหวที่ไม่อยู่ใน heartbeat',
        },
        {
          question: 'เอกสารครอบคลุม AI coding activity หรือไม่?',
          answer:
            'ครอบคลุม คู่มือ AI coding tracker อธิบาย agent hooks ที่รองรับ หมวด attribution, token coverage และการจัดการ cost ที่ไม่ทราบค่า',
        },
        {
          question: 'อธิบายวิธีคำนวณ coding time ที่ไหน?',
          answer:
            'ดูคู่มือวิธีคำนวณเวลาการเขียนโค้ด ซึ่งอธิบาย duration block, idle timeout, การเชื่อม gap สั้น และเหตุผลที่ไม่รวมเวลาหลัง event สุดท้าย',
        },
        {
          question: 'สูตรคำนวณค่าใช้จ่าย AI อยู่ที่ไหน?',
          answer:
            'ดูคู่มือวิธีคำนวณค่าใช้จ่าย AI ซึ่งแสดงประเภท token, ราคา provider/model ตามช่วงเวลา หน่วย micro-USD และการจัดการราคาที่ไม่ทราบ',
        },
        {
          question: 'ตรวจสอบข้อมูลกับ implementation ได้หรือไม่?',
          answer:
            'ได้ เอกสารระบุ CLI command, config path และขอบเขต integration ที่มีอยู่จริง ส่วนคำถามที่เอกสารยังไม่ครอบคลุมสามารถสอบถามผ่านหน้าติดต่อได้',
        },
      ],
    }
  ),
  '/docs/getting-started': generic(
    '/docs/getting-started',
    {
      title: 'Getting started with AtoAxis time tracking',
      description:
        'Create an AtoAxis API key, point your WakaTime plugin at AtoAxis with two settings, and confirm your first heartbeat appears in the dashboard.',
      lead: `To start tracking coding time with ${SITE_NAME}, generate an API key in the dashboard, set api_url and api_key in the settings file of the WakaTime plugin you already use, and confirm the first heartbeat on the dashboard Overview page. During Early Access, keys are issued to people on the list rather than at signup.`,
      headings: [
        'Requirements',
        'Create an API key',
        'Connect an editor',
        'Verify tracking',
        'Troubleshooting',
      ],
      faqEntries: [
        {
          question: 'What do I need before the first heartbeat?',
          answer: 'An editor with a WakaTime plugin, an AtoAxis API key and outbound HTTPS.',
        },
        {
          question: 'How do I get an API key?',
          answer:
            'Open Settings in the dashboard, find the API key panel and choose Generate key. During Early Access, keys are issued to people on the list rather than at signup.',
        },
        {
          question: 'How do I connect VS Code?',
          answer:
            'Use the WakaTime plugin for VS Code and change api_url and api_key in ~/.wakatime.cfg. Our own VS Code extension is coming soon.',
        },
        {
          question: 'How do I connect an editor that already has a WakaTime plugin?',
          answer:
            'Change api_url and api_key in that plugin’s existing settings file. AtoAxis implements the WakaTime heartbeat API, so no new extension is needed.',
        },
        {
          question: 'How do I verify tracking worked?',
          answer:
            'Edit and save a file, then open the dashboard Overview page. Today’s total appears once the first heartbeat has landed.',
        },
        {
          question: 'My total is not increasing — what should I check first?',
          answer:
            'Check api_url and api_key in ~/.wakatime.cfg, restart the editor, then read the log of your WakaTime plugin. Reading code without editing, saving or switching files produces no heartbeat by design.',
        },
      ],
    },
    {
      title: 'เริ่มต้นใช้งาน AtoAxis: ติดตามเวลาเขียนโค้ด',
      description:
        'สร้าง API key ของ AtoAxis แก้สองค่าใน WakaTime plugin เดิมให้ส่งมาที่ AtoAxis แล้วตรวจว่า heartbeat แรกขึ้นใน dashboard ก่อนเริ่มใช้งานจริง',
      lead: `เริ่มติดตามเวลาเขียนโค้ดกับ ${SITE_NAME} ได้ในสามขั้นตอน คือสร้าง API key ใน dashboard แก้ api_url และ api_key ในไฟล์ตั้งค่าของ WakaTime plugin ที่ใช้อยู่ และดูว่า heartbeat แรกขึ้นในหน้า Overview ของ dashboard ช่วง Early Access ระบบออก key ให้ผู้ที่อยู่ในรายชื่อ ไม่ได้ออกทันทีตอนลงทะเบียน`,
      headings: [
        'สิ่งที่ต้องเตรียม',
        'สร้าง API key',
        'เชื่อมต่อ editor',
        'ตรวจสอบ tracking',
        'แก้ปัญหาเบื้องต้น',
      ],
      faqEntries: [
        {
          question: 'ต้องมีอะไรก่อนส่ง heartbeat แรก?',
          answer: 'editor ที่มี WakaTime plugin, API key ของ AtoAxis และการเชื่อมต่อ HTTPS ขาออก',
        },
        {
          question: 'สร้าง API key ได้อย่างไร?',
          answer:
            'เปิดหน้า Settings ใน dashboard แล้วกด Generate key ที่แผง API key ช่วง Early Access เราออก key ให้เฉพาะผู้ที่อยู่ในรายชื่อ ไม่ได้ออกทันทีตอนสมัคร',
        },
        {
          question: 'เชื่อม VS Code อย่างไร?',
          answer:
            'ใช้ WakaTime plugin ของ VS Code แล้วแก้ api_url และ api_key ใน ~/.wakatime.cfg ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
        },
        {
          question: 'เชื่อม editor ที่มี WakaTime plugin อยู่แล้วอย่างไร?',
          answer:
            'แก้ api_url และ api_key ในไฟล์ settings ของ plugin เดิม เพราะ AtoAxis รองรับ WakaTime heartbeat API จึงไม่ต้องติดตั้ง extension ใหม่',
        },
        {
          question: 'ตรวจสอบได้อย่างไรว่า tracking ทำงาน?',
          answer:
            'แก้ไขและ save ไฟล์ แล้วเปิดหน้า Overview ใน dashboard ยอดของวันนี้จะขึ้นเมื่อ heartbeat แรกเข้าระบบ',
        },
        {
          question: 'ยอดไม่เพิ่มขึ้น ควรตรวจอะไรก่อน?',
          answer:
            'ดู api_url และ api_key ใน ~/.wakatime.cfg ปิดเปิด editor ใหม่ แล้วดู log ของ WakaTime plugin การอ่านโค้ดเฉย ๆ โดยไม่แก้ไข save หรือสลับไฟล์จะไม่เกิด heartbeat ตามการออกแบบ',
        },
      ],
    }
  ),
  '/docs/migrate-from-wakatime': generic(
    '/docs/migrate-from-wakatime',
    {
      title: 'Migrate from WakaTime to AtoAxis',
      description:
        'Move from WakaTime to AtoAxis: keep your WakaTime plugin, change two settings, then import your WakaTime heartbeat export without double-counting time.',
      lead: 'To move from WakaTime to AtoAxis, keep the WakaTime plugin you already use and change two lines in ~/.wakatime.cfg: api_url and api_key. New coding time then goes to AtoAxis. To bring your history, export your heartbeats from WakaTime and import the JSON file in the dashboard; the import resumes after interruptions and never counts the same heartbeat twice.',
      headings: [
        'Before you start',
        'Get an AtoAxis API key',
        'Point your WakaTime plugin at AtoAxis',
        'Check that the first heartbeat arrived',
        'Export your WakaTime history',
        'Import the export into AtoAxis',
        'What changes after you move',
      ],
      faqEntries: [
        {
          question: 'Do I need to uninstall the WakaTime plugin?',
          answer:
            'No. Keep it installed and change api_url and api_key in ~/.wakatime.cfg. AtoAxis implements the WakaTime heartbeat API, so the plugin works as before.',
        },
        {
          question: 'Can I import my full WakaTime history?',
          answer:
            'Yes, from a WakaTime data export of type heartbeats. Large exports are split into chunks in the browser and imported in order, and the import can be resumed with the same file.',
        },
        {
          question: 'Why was my WakaTime export rejected?',
          answer:
            'It most likely contains daily summaries instead of raw heartbeats. Summaries cannot be rebuilt into a timeline, so create a new export and choose heartbeats.',
        },
        {
          question: 'Will importing the same file twice double my time?',
          answer:
            'No. Each imported heartbeat gets an ID derived from its content, so heartbeats that were already imported are skipped and reported as skipped.',
        },
        {
          question: 'Does the imported history keep AI information?',
          answer:
            'Heartbeats that WakaTime marked as AI stay AI, but without an agent name, because the export does not say which tool made the change.',
        },
        {
          question: 'Can I switch back to WakaTime later?',
          answer:
            'Yes. Delete the api_url line and put your WakaTime key back in api_key. Data already in either account is not deleted.',
        },
      ],
    },
    {
      title: 'ย้ายจาก WakaTime มาใช้ AtoAxis',
      description:
        'วิธีย้ายจาก WakaTime มา AtoAxis ใช้ WakaTime plugin เดิม แก้ค่าตั้งค่าสองบรรทัด แล้ว import ประวัติ heartbeat จาก WakaTime โดยเวลาไม่ถูกนับซ้ำ',
      lead: 'การย้ายจาก WakaTime มา AtoAxis ไม่ต้องถอน plugin เดิม คุณแค่แก้สองบรรทัดใน ~/.wakatime.cfg คือ api_url และ api_key แล้วเวลาเขียนโค้ดใหม่จะเข้ามาที่ AtoAxis ส่วนประวัติเดิม ให้ export heartbeat จาก WakaTime แล้ว import ไฟล์ JSON ใน dashboard ระบบทำต่อได้ถ้าขาดกลางทาง และไม่นับ heartbeat เดิมซ้ำ',
      headings: [
        'ก่อนเริ่ม',
        'สร้าง API key ของ AtoAxis',
        'ชี้ WakaTime plugin มาที่ AtoAxis',
        'ตรวจว่า heartbeat แรกเข้าแล้ว',
        'export ประวัติจาก WakaTime',
        'import ไฟล์ export เข้า AtoAxis',
        'อะไรเปลี่ยนไปหลังย้าย',
      ],
      faqEntries: [
        {
          question: 'ต้องถอน WakaTime plugin ออกไหม?',
          answer:
            'ไม่ต้อง เก็บ plugin ไว้ตามเดิม แล้วแก้ api_url และ api_key ใน ~/.wakatime.cfg เพราะ AtoAxis รองรับ WakaTime heartbeat API plugin จึงทำงานได้เหมือนเดิม',
        },
        {
          question: 'import ประวัติ WakaTime ทั้งหมดได้ไหม?',
          answer:
            'ได้ ใช้ไฟล์ export ของ WakaTime แบบ heartbeats ไฟล์ใหญ่จะถูกแบ่งเป็นชิ้นใน browser แล้ว import ตามลำดับ และทำต่อได้ด้วยการเลือกไฟล์เดิมอีกครั้ง',
        },
        {
          question: 'ทำไมไฟล์ export ของ WakaTime ถึงถูกปฏิเสธ?',
          answer:
            'ส่วนใหญ่เป็นเพราะไฟล์มีแต่สรุปรายวัน (daily) ไม่มี heartbeat ดิบ ข้อมูลสรุปสร้าง timeline กลับคืนไม่ได้ ให้สร้าง export ใหม่แล้วเลือกแบบ heartbeats',
        },
        {
          question: 'import ไฟล์เดิมสองครั้ง เวลาจะเพิ่มเป็นสองเท่าไหม?',
          answer:
            'ไม่ heartbeat ที่ import แต่ละรายการมี ID ที่คำนวณจากเนื้อหาของมันเอง รายการที่ import ไปแล้วจึงถูกข้าม และแสดงเป็นจำนวนที่ถูกข้าม',
        },
        {
          question: 'ประวัติที่ import มายังมีข้อมูล AI อยู่ไหม?',
          answer:
            'heartbeat ที่ WakaTime ระบุว่าเป็นงาน AI จะยังนับเป็น AI แต่ไม่มีชื่อ agent เพราะไฟล์ export ไม่ได้บอกว่าเครื่องมือตัวไหนเป็นผู้แก้ไข',
        },
        {
          question: 'ย้ายกลับไป WakaTime ภายหลังได้ไหม?',
          answer:
            'ได้ ลบบรรทัด api_url แล้วใส่ key ของ WakaTime กลับใน api_key ข้อมูลที่อยู่ในทั้งสองบัญชีแล้วจะไม่ถูกลบ',
        },
      ],
    }
  ),
  '/about': generic(
    '/about',
    {
      title: 'About AtoAxis and the developer behind it',
      description:
        'AtoAxis is a WakaTime-compatible developer time tracker built by founder and developer Jitwisut Thobut. See why it exists and what works today.',
      lead: `${SITE_NAME} (spelled A-t-o-A-x-i-s) is a developer time-tracking product developed by team Atoaxis. It is not affiliated with similarly named products such as ATOSS, Atto or Axis ERP.`,
      headings: ['Why we are building it', 'Current status', 'Who builds it'],
      faqEntries: [
        {
          question: `Is ${SITE_NAME} affiliated with ATOSS, Atto or Axis ERP?`,
          answer: 'No. The name is spelled A-t-o-A-x-i-s and is unrelated to those products.',
        },
        {
          question: 'Who builds AtoAxis?',
          answer: 'Team Atoaxis designs, develops and operates the hosted service.',
        },
        {
          question: 'What is actually working today?',
          answer:
            'Heartbeats from any editor with a WakaTime plugin, and coding-time analytics by project, language, editor and branch.',
        },
        {
          question: 'What is not ready yet?',
          answer:
            'Our own VS Code extension (coming soon), billing and checkout, assigned team and organisation seats, and adapters for Cursor and Copilot.',
        },
      ],
    },
    {
      title: 'เกี่ยวกับ AtoAxis และผู้พัฒนาเครื่องมือนี้',
      description:
        'AtoAxis คือเครื่องมือติดตามเวลาเขียนโค้ดที่รองรับ WakaTime API พัฒนาโดย Jitwisut Thobut ผู้ก่อตั้งและนักพัฒนา ดูเหตุผลที่สร้างและสิ่งที่ใช้งานได้แล้ววันนี้',
      lead: `${SITE_NAME} (สะกด A-t-o-A-x-i-s) เป็นผลิตภัณฑ์ติดตามเวลาการเขียนโค้ดสำหรับนักพัฒนา พัฒนาขึ้น โดย team Atoaxis ไม่มีความเกี่ยวข้องกับผลิตภัณฑ์ชื่อคล้ายกันอย่าง ATOSS, Atto หรือ Axis ERP`,
      headings: ['เหตุผลที่สร้าง', 'สถานะปัจจุบัน', 'ผู้พัฒนา'],
      faqEntries: [
        {
          question: `${SITE_NAME} เกี่ยวข้องกับ ATOSS, Atto หรือ Axis ERP หรือไม่?`,
          answer: 'ไม่เกี่ยวข้อง สะกดว่า A-t-o-A-x-i-s และเป็นคนละผลิตภัณฑ์กัน',
        },
        {
          question: `ใครเป็นผู้พัฒนา ${SITE_NAME}?`,
          answer: 'พัฒนาขึ้น โดย team Atoaxis ซึ่งเป็นผู้ออกแบบ พัฒนา และดูแลบริการ hosted นี้',
        },
        {
          question: 'ตอนนี้ใช้งานได้จริงส่วนไหนบ้าง?',
          answer:
            'การรับ heartbeat จากทุก editor ที่มี WakaTime plugin และรายงานเวลาเขียนโค้ดแยกตามโปรเจกต์ ภาษา editor และ branch',
        },
        {
          question: 'ส่วนไหนยังไม่พร้อม?',
          answer:
            'VS Code extension ของเราเอง (เร็ว ๆ นี้) ระบบเรียกเก็บเงินและ checkout, team และ organisation seat ที่กำหนดให้ และ adapter สำหรับ Cursor และ Copilot',
        },
      ],
    }
  ),
  '/contact': generic(
    '/contact',
    {
      title: 'Contact AtoAxis about Early Access',
      description:
        'Ask AtoAxis about Early Access, editor compatibility, WakaTime migration, AI attribution or privacy. A real person on the team reads every message.',
      lead: `Use this page to ask the ${SITE_NAME} team about Early Access, editor compatibility, moving from WakaTime, AI attribution or privacy. A real person on the team building the product reads every message, not an automated support queue. Name the editor you use and whether it already has a WakaTime plugin to get the exact setting to change.`,
      headings: ['Topics we can help with'],
      emailFirst: 'Email us',
      faqEntries: [
        {
          question: 'Who reads this inbox?',
          answer: 'A real person on the team building the product, not an automated support queue.',
        },
        {
          question: 'Can you tell me if my editor is compatible?',
          answer:
            'Yes. Name the editor you use and whether it already has a WakaTime plugin, and you will get a direct answer with the setting to change.',
        },
        {
          question: 'Can I ask about a specific heartbeat field?',
          answer:
            'Yes, though the privacy page already lists every field a heartbeat can and cannot contain, and answers most of these questions faster than waiting for a reply.',
        },
        {
          question: 'Do you offer account-specific support here?',
          answer:
            'This inbox answers product questions. Early Access does not yet have a separate account support channel.',
        },
      ],
    },
    {
      title: 'ติดต่อ AtoAxis เรื่อง Early Access และการตั้งค่า',
      description:
        'สอบถาม AtoAxis เรื่อง Early Access การใช้กับ editor ของคุณ การย้ายจาก WakaTime, AI attribution หรือ privacy คนในทีมพัฒนาอ่านทุกข้อความด้วยตัวเอง',
      lead: `ใช้หน้านี้สอบถามทีม ${SITE_NAME} เรื่อง Early Access การใช้กับ editor ของคุณ การย้ายจาก WakaTime, AI attribution หรือ privacy คนในทีมที่พัฒนาผลิตภัณฑ์อ่านทุกข้อความเอง ไม่ใช่คิวระบบอัตโนมัติ หากบอกชื่อ editor ที่ใช้และมี WakaTime plugin อยู่แล้วหรือไม่ คุณจะได้คำตอบพร้อมค่าที่ต้องแก้`,
      headings: ['หัวข้อที่สอบถามได้'],
      emailFirst: 'ส่งอีเมลถึงเรา',
      faqEntries: [
        {
          question: 'ใครเป็นคนอ่านอีเมลนี้?',
          answer: 'คนในทีมที่พัฒนาผลิตภัณฑ์อ่านเองจริง ไม่ใช่คิวระบบอัตโนมัติ',
        },
        {
          question: 'ถามได้ไหมว่า editor ของฉันใช้ได้หรือเปล่า?',
          answer:
            'ได้ ระบุชื่อ editor และบอกว่ามี WakaTime plugin อยู่แล้วหรือไม่ จะได้คำตอบตรงพร้อม setting ที่ต้องแก้',
        },
        {
          question: 'ถามเรื่อง field ใน heartbeat ได้ไหม?',
          answer:
            'ได้ แต่หน้า privacy มีรายการ field ทั้งหมดอยู่แล้ว และตอบคำถามส่วนใหญ่ได้เร็วกว่าการรอคำตอบ',
        },
        {
          question: 'มีช่องทาง support สำหรับบัญชีโดยเฉพาะหรือไม่?',
          answer:
            'อีเมลนี้ตอบคำถามเกี่ยวกับผลิตภัณฑ์ ช่วง Early Access ยังไม่มีช่องทาง support แยกสำหรับบัญชี',
        },
      ],
    }
  ),
  '/terms': generic(
    '/terms',
    {
      title: 'AtoAxis terms for Early Access and hosted use',
      description:
        'Read the preliminary AtoAxis terms: what joining Early Access means, who owns the activity data you send, acceptable use and how to ask questions.',
      lead: `These preliminary terms cover the ${SITE_NAME} website and Early Access list. Joining Early Access registers interest only: no account is created and no payment is taken. You own the activity data you send; it is not sold, shared with advertisers or used as training material. One API key identifies one account, and these terms will be replaced before the product becomes payable.`,
      headings: ['Early Access', 'Hosted service and data', 'Acceptable use', 'Questions'],
      faqEntries: [
        {
          question: 'Does joining Early Access create a paid account?',
          answer: 'No. It registers interest only; no account is created and no payment is taken.',
        },
        {
          question: 'Who owns the activity data I send?',
          answer: 'You do. It is not sold, shared with advertisers, or used as training material.',
        },
        {
          question: 'Can I share one API key across a team?',
          answer:
            'No. One key identifies one account; sharing it is against the acceptable-use rules.',
        },
        {
          question: 'Will these terms change before launch?',
          answer:
            'Yes. These are preliminary terms and will be replaced before the product becomes payable.',
        },
      ],
    },
    {
      title: 'ข้อกำหนดการใช้งาน AtoAxis ช่วง Early Access',
      description:
        'อ่านข้อกำหนดเบื้องต้นของ AtoAxis: การเข้าร่วม Early Access หมายถึงอะไร ใครเป็นเจ้าของข้อมูลกิจกรรมที่คุณส่ง การใช้งานที่ยอมรับได้ และช่องทางสอบถาม',
      lead: `ข้อกำหนดเบื้องต้นนี้ครอบคลุมเว็บไซต์ ${SITE_NAME} และรายชื่อ Early Access การเข้าร่วม Early Access เป็นเพียงการแสดงความสนใจ ไม่มีการสร้างบัญชีและไม่มีการเรียกเก็บเงิน ข้อมูลกิจกรรมที่คุณส่งเป็นของคุณ ไม่ถูกขาย ไม่ถูกแบ่งให้ผู้โฆษณา และไม่ถูกใช้ฝึกโมเดล API key หนึ่งดวงระบุถึงบัญชีเดียว`,
      headings: ['Early Access', 'Hosted service และข้อมูล', 'การใช้งานที่ยอมรับได้', 'คำถาม'],
      faqEntries: [
        {
          question: 'เข้าร่วม Early Access สร้างบัญชีแบบชำระเงินหรือไม่?',
          answer: 'ไม่ เป็นเพียงการแสดงความสนใจ ไม่มีการสร้างบัญชีและไม่มีการเรียกเก็บเงิน',
        },
        {
          question: 'ข้อมูลกิจกรรมที่ส่งไปเป็นของใคร?',
          answer: 'เป็นของคุณ ไม่ถูกขาย ไม่ถูกแบ่งให้ผู้โฆษณา และไม่ถูกใช้เป็นข้อมูลฝึกโมเดล',
        },
        {
          question: 'แชร์ API key เดียวกันในทีมได้หรือไม่?',
          answer: 'ไม่ได้ key หนึ่งดวงระบุถึงบัญชีเดียว การแชร์ขัดกับกฎการใช้งานที่ยอมรับได้',
        },
        {
          question: 'ข้อกำหนดนี้จะเปลี่ยนก่อนเปิดตัวหรือไม่?',
          answer:
            'จะเปลี่ยน นี่เป็นข้อกำหนดเบื้องต้นและจะถูกแทนที่ก่อนที่ผลิตภัณฑ์จะเริ่มมีค่าใช้จ่าย',
        },
      ],
    }
  ),
};
