import {
  bullets,
  code,
  faq,
  local,
  type MarketingLinkCopy,
  p,
  related,
  section,
  sub,
} from './model';

const vscodePath = '/integrations/vscode';
const vscodeTitle = 'VS Code integration';
const setupPath = '/docs/getting-started';

const baseRelated = (en: MarketingLinkCopy[], th: MarketingLinkCopy[], heading?: string) => ({
  en: [related(en, heading)],
  th: [related(th, heading)],
});

export const integrations = {
  '/integrations': local(
    {
      metadataTitle: 'Developer Time Tracking Integrations',
      description:
        'Connect any editor with a WakaTime plugin to AtoAxis by changing two settings. See supported AI agents, what is sent, and what is coming soon.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'Integrations', path: '/integrations' },
      ],
      title: 'Developer time tracking integrations',
      lead: 'Connect the editor you already use. Keep its WakaTime plugin and change two lines in ~/.wakatime.cfg, api_url and api_key, so it reports to AtoAxis. This works in VS Code too. Our own VS Code extension is coming soon.',
      sections: [
        section('Start with your WakaTime plugin', 'protocol', [
          p(
            'VS Code, JetBrains, Vim, Neovim and any other editor with a WakaTime plugin read the same settings file. Change two lines and new activity goes to AtoAxis.'
          ),
          code(
            '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_atoaxis_api_key',
            '~/.wakatime.cfg'
          ),
          sub('What that means in practice'),
          bullets([
            'No new extension to install: the plugin you already trust keeps running',
            'The plugin decides what it sends, so its own feature set is the ceiling, not ours',
            'Time, project, language, editor and branch arrive the same way they would from our own client',
            'Fields a plugin never sends, such as AI attribution, simply stay empty rather than being guessed',
          ]),
        ]),
        section('Coming soon: our own clients', 'first-party', [
          sub('VS Code extension'),
          p(
            'Buffers editor metadata, sends heartbeats through its bundled CLI and shows today’s coding time in the status bar.'
          ),
          sub('AI hooks'),
          p(
            'Its setup flow configures hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI without sending prompt or response content.'
          ),
          sub('Device authorization'),
          p(
            'A CLI or third-party integration can be authorized with a short code you approve in the dashboard, so it never has to be handed your API key. Approval grants only the scopes the integration asked for.'
          ),
        ]),
        section('What reaches the server, whichever client you use', 'payload', [
          p(
            'The heartbeat is the contract. Whether it came from our extension, a WakaTime plugin or your own script, the server accepts the same shape and derives the same analytics from it.'
          ),
          bullets([
            'File path, project and Git branch',
            'Detected language, editor, operating system and machine',
            'Line, cursor, keystroke and character counts',
            'Activity category, optional AI attribution fields and the timestamp',
          ]),
        ]),
        section('Not supported yet', 'not-supported', [
          p(
            'Stated plainly, because discovering a gap after switching is worse than reading about it now.'
          ),
          bullets([
            'Cursor and Copilot: their activity needs a provider-specific adapter before it can be attributed',
            'Zed: a language-server client exists but there is no installable Zed extension wrapping it yet',
            'Design and 3D tools: no Figma or Blender client is published',
            'No desktop or browser client, so work outside a connected editor is not captured at all',
          ]),
        ]),
      ],
      related: baseRelated(
        [
          {
            href: vscodePath,
            label: vscodeTitle,
            description: 'Installation, settings and supported events',
          },
          {
            href: setupPath,
            label: 'Getting started',
            description: 'Create an API key and verify tracking',
          },
        ],
        [
          {
            href: vscodePath,
            label: vscodeTitle,
            description: 'การติดตั้ง settings และ events ที่รองรับ',
          },
          {
            href: setupPath,
            label: 'เริ่มต้นใช้งาน',
            description: 'สร้าง API key และตรวจสอบ tracking',
          },
        ],
        'Start here'
      ).en,
      faq: faq('Integration questions', [
        {
          question: 'Which editor integration should I start with?',
          answer:
            'The WakaTime plugin for the editor you use, VS Code included. Point its api_url at AtoAxis and set your AtoAxis api_key. Our own VS Code extension is coming soon.',
        },
        {
          question: 'Which AI coding agents have bundled hooks?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI. The hooks are set up by our extension, which is coming soon.',
        },
        {
          question: 'Do integrations send source code or AI conversations?',
          answer:
            'No. Heartbeats contain metadata and counts. Source code, prompts and responses are not part of the heartbeat payload.',
        },
        {
          question: 'Can I use an existing WakaTime-compatible plugin?',
          answer:
            'Yes. Configure its api_url and api_key for AtoAxis. The fields available still depend on what that plugin sends.',
        },
        {
          question: 'Are Cursor and Copilot attributed yet?',
          answer:
            'No. Their activity needs provider-specific adapters, so AtoAxis does not claim attribution for them today.',
        },
      ]),
    },
    {
      metadataTitle: 'การเชื่อมต่อ Editor กับ AtoAxis',
      description:
        'เชื่อม editor ที่มี WakaTime plugin เข้ากับ AtoAxis ด้วยการแก้สองค่า ดู AI agent ที่รองรับ ข้อมูลที่ส่ง และสิ่งที่จะเปิดเร็ว ๆ นี้',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'Integrations', path: '/integrations' },
      ],
      title: 'การเชื่อมต่อ Editor กับ AtoAxis',
      lead: 'เชื่อมต่อ editor ที่คุณใช้อยู่ได้เลย ใช้ WakaTime plugin เดิม แล้วแก้สองบรรทัดใน ~/.wakatime.cfg คือ api_url และ api_key ให้ส่งมาที่ AtoAxis ใช้กับ VS Code ได้ด้วย ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
      sections: [
        section('เริ่มจาก WakaTime plugin ที่มีอยู่', 'protocol', [
          p(
            'VS Code, JetBrains, Vim, Neovim และ editor อื่นที่มี WakaTime plugin อ่านไฟล์ตั้งค่าเดียวกัน แก้สองบรรทัดแล้วกิจกรรมใหม่จะเข้ามาที่ AtoAxis'
          ),
          code(
            '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_atoaxis_api_key',
            '~/.wakatime.cfg'
          ),
          sub('ในทางปฏิบัติหมายความว่าอย่างไร'),
          bullets([
            'ไม่ต้องติดตั้ง extension ใหม่ plugin ที่คุณไว้ใจอยู่แล้วยังทำงานต่อได้',
            'plugin เป็นผู้ตัดสินว่าจะส่งอะไร ความสามารถของมันจึงเป็นเพดาน ไม่ใช่ของเรา',
            'เวลา, project, language, editor และ branch มาถึงเหมือนกับที่ client ของเราส่ง',
            'field ที่ plugin ไม่เคยส่ง เช่น AI attribution จะว่างไว้เฉย ๆ ไม่ถูกเดาขึ้นมา',
          ]),
        ]),
        section('เร็ว ๆ นี้: client ที่เราดูแลเอง', 'first-party', [
          sub('VS Code extension'),
          p(
            'พัก metadata จาก editor ไว้ ส่ง heartbeat ผ่าน CLI ที่มาในตัว และแสดงเวลาเขียนโค้ดวันนี้ใน status bar'
          ),
          sub('AI hooks'),
          p(
            'ขั้นตอนตั้งค่าสามารถติดตั้ง hook ของ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI โดยไม่ส่ง prompt หรือ response'
          ),
          sub('Device authorization'),
          p(
            'CLI หรือ integration ของบุคคลที่สามขออนุญาตได้ด้วยรหัสสั้น ๆ ที่คุณกดอนุมัติใน dashboard จึงไม่ต้องมอบ API key ให้ การอนุมัติให้เฉพาะ scope ที่ integration ร้องขอเท่านั้น'
          ),
        ]),
        section('ข้อมูลที่ไปถึง server ไม่ว่าจะใช้ client ตัวไหน', 'payload', [
          p(
            'heartbeat คือข้อตกลงกลาง ไม่ว่าจะมาจาก extension ของเรา, WakaTime plugin หรือสคริปต์ที่คุณเขียนเอง server รับโครงสร้างเดียวกันและสร้าง analytics แบบเดียวกันจากมัน'
          ),
          bullets([
            'File path, project และ Git branch',
            'ภาษาที่ตรวจพบ, editor, operating system และ machine',
            'จำนวนบรรทัด ตำแหน่ง cursor keystroke และ character',
            'ประเภทกิจกรรม, AI attribution fields ที่เลือกส่งได้ และ timestamp',
          ]),
        ]),
        section('สิ่งที่ยังไม่รองรับ', 'not-supported', [
          p('บอกไว้ตรง ๆ เพราะการมาพบช่องโหว่หลังย้ายระบบแล้วแย่กว่าการได้อ่านตั้งแต่ตอนนี้'),
          bullets([
            'Cursor และ Copilot: กิจกรรมของทั้งคู่ต้องมี adapter เฉพาะผู้ให้บริการก่อนจึงจะ attribute ได้',
            'Zed: มี language-server client อยู่แล้ว แต่ยังไม่มี extension ของ Zed ที่ติดตั้งได้มาห่อหุ้มมัน',
            'เครื่องมือออกแบบและงาน 3D: ยังไม่มี client สำหรับ Figma หรือ Blender',
            'ไม่มี client บน desktop หรือ browser งานที่ทำนอก editor ที่เชื่อมต่อไว้จึงไม่ถูกบันทึกเลย',
          ]),
        ]),
      ],
      related: baseRelated(
        [
          {
            href: vscodePath,
            label: vscodeTitle,
            description: 'การติดตั้ง settings และ events ที่รองรับ',
          },
          {
            href: setupPath,
            label: 'เริ่มต้นใช้งาน',
            description: 'สร้าง API key และตรวจสอบ tracking',
          },
        ],
        [
          {
            href: vscodePath,
            label: vscodeTitle,
            description: 'การติดตั้ง settings และ events ที่รองรับ',
          },
          {
            href: setupPath,
            label: 'เริ่มต้นใช้งาน',
            description: 'สร้าง API key และตรวจสอบ tracking',
          },
        ],
        'เริ่มต้นที่นี่'
      ).th,
      faq: faq('คำถามเรื่อง Integration', [
        {
          question: 'ควรเริ่มจาก editor integration ตัวไหน?',
          answer:
            'WakaTime plugin ของ editor ที่คุณใช้ รวมถึง VS Code ตั้ง api_url มาที่ AtoAxis และใส่ api_key ของ AtoAxis ส่วน VS Code extension ของเราเองจะเปิดเร็ว ๆ นี้',
        },
        {
          question: 'มี hook สำหรับ AI coding agent ตัวใดบ้าง?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI โดย hook ติดตั้งผ่าน extension ของเรา ซึ่งจะเปิดเร็ว ๆ นี้',
        },
        {
          question: 'Integration ส่ง source code หรือบทสนทนา AI หรือไม่?',
          answer:
            'ไม่ Heartbeat มีเฉพาะ metadata และ counts โดยไม่มี source code, prompt หรือ response อยู่ใน payload',
        },
        {
          question: 'ใช้ WakaTime-compatible plugin เดิมได้หรือไม่?',
          answer:
            'ได้ ตั้ง api_url และ api_key ของ plugin ให้ชี้มาที่ AtoAxis โดย field ที่มีจะยังขึ้นกับสิ่งที่ plugin นั้นส่ง',
        },
        {
          question: 'ตอนนี้รองรับ attribution ของ Cursor และ Copilot หรือยัง?',
          answer:
            'ยัง กิจกรรมของทั้งคู่ต้องใช้ adapter เฉพาะผู้ให้บริการ AtoAxis จึงยังไม่อ้างว่าแยก attribution ได้',
        },
      ]),
    }
  ),

  /**
   * The section hub a nested page belongs under.
   *
   * Without this, a nested page's breadcrumb jumped straight from Home to itself, so the
   * hub had no inbound link from its own child and nothing pointed at it except the
   * sitemap. The trail is rendered as real anchors and emitted as `BreadcrumbList`, so
   * adding the middle step gives the hub a crawl path from every page beneath it.
   */
};
