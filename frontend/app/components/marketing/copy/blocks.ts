import { PRICING, type SiteLocale } from '@/lib/seo/site';

import { bullets, code, email, type MarketingBlock, type MarketingPageKey, p, sub } from './model';

/**
 * Hand-written blocks for the sections a reader actually follows step by step, keyed by
 * `path#sectionIndex`. Missing entries fail the build.
 *
 * Commands, setting keys and file paths are quoted verbatim from the shipped code —
 * `backend/api/crates/wakaclock-cli/src/main.rs` (subcommands),
 * `backend/api/crates/wakaclock-core/src/config.rs` (`~/.wakaclock/config.toml` keys) and
 * `extensions/vscode/package.json` (command titles and settings). The product is marketed
 * as AtoAxis while the binary, config directory and setting keys still ship as
 * `wakaclock-*`, so the instructions say `wakaclock` wherever the reader must type it.
 */
const DOC_BLOCKS = new Map<string, (en: boolean) => MarketingBlock[]>([
  [
    '/docs#0',
    (en) => [
      p(
        en
          ? 'Start with Getting started: it takes an account from zero to a first verified heartbeat. The other pages answer questions that come up afterwards.'
          : 'เริ่มที่หน้าเริ่มต้นใช้งาน ซึ่งพาจากบัญชีเปล่าไปจนถึง heartbeat แรกที่ยืนยันแล้ว ส่วนหน้าอื่นตอบคำถามที่ตามมาภายหลัง'
      ),
      bullets(
        en
          ? [
              'Getting started: requirements, API key, editor setup, verification',
              'Migrate from WakaTime: keep your plugin, change two settings, import your history',
              'How coding time is calculated: heartbeat intervals, idle timeout and duration examples',
              'AI attribution and coverage: evidence for AI, human and Unattributed changes',
              'AI cost methodology: token classes, effective prices and unknown estimates',
              'VS Code extension (coming soon): what it sends, its settings and its limits',
              'AI coding tracker: how Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI activity is attributed',
              'Privacy: the exact heartbeat fields, and the fields that do not exist',
            ]
          : [
              'เริ่มต้นใช้งาน: สิ่งที่ต้องเตรียม, API key, การตั้งค่า editor และการตรวจสอบ',
              'ย้ายจาก WakaTime: ใช้ plugin เดิม แก้สองค่า แล้ว import ประวัติ',
              'วิธีคำนวณเวลาการเขียนโค้ด: heartbeat, idle timeout และตัวอย่าง duration',
              'AI attribution และ coverage: หลักฐานของ AI, human และ Unattributed',
              'วิธีคำนวณค่าใช้จ่าย AI: ประเภท token ราคา effective และยอดที่ไม่ทราบ',
              'VS Code extension (เร็ว ๆ นี้): ส่งอะไร มี settings อะไร และมีข้อจำกัดอะไร',
              'AI coding tracker: วิธี attribute งานจาก Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI',
              'Privacy: field ใน heartbeat ทั้งหมด และ field ที่ไม่มีอยู่จริง',
            ]
      ),
    ],
  ],

  [
    '/docs#1',
    (en) => [
      p(
        en
          ? 'Use the getting-started guide when you are connecting the service for the first time. It explains the account, API key and client requirements before it asks you to change editor settings. The guide then follows the data path from your editor to the first heartbeat visible in the dashboard, so each step has a result you can check before moving on.'
          : 'ใช้คู่มือเริ่มต้นใช้งานเมื่อต้องการเชื่อมบริการเป็นครั้งแรก คู่มืออธิบายบัญชี API key และ client ที่ต้องมีก่อนแก้ settings ของ editor จากนั้นจะพาตรวจเส้นทางข้อมูลตั้งแต่ editor จนเห็น heartbeat แรกใน dashboard ทำให้ตรวจผลแต่ละขั้นตอนได้ก่อนทำขั้นตอนต่อไป'
      ),
      code(
        '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_atoaxis_api_key',
        '~/.wakatime.cfg'
      ),
      p(
        en
          ? 'Keep the key out of repositories and shared terminal logs. If the first record does not appear, check api_url and api_key, then restart the editor before installing another client. Changing one variable at a time makes the failing boundary easier to identify.'
          : 'อย่าเก็บ key ไว้ใน repository หรือ terminal log ที่แชร์ร่วมกัน หากข้อมูลแรกยังไม่ปรากฏ ให้ตรวจ api_url และ api_key แล้วเปิด editor ใหม่ ก่อนติดตั้ง client เพิ่ม การเปลี่ยนทีละจุดช่วยให้หาขอบเขตที่มีปัญหาได้ง่ายขึ้น'
      ),
    ],
  ],

  [
    '/docs#2',
    (en) => [
      p(
        en
          ? 'Read the integrations overview to choose a client path, then open the VS Code page to see what our own extension, coming soon, will add. Editors with an existing WakaTime plugin use the same heartbeat protocol, but the plugin decides which optional fields it sends. Read the privacy page for a field-by-field account of metadata that may reach the service and content that never belongs in a heartbeat.'
          : 'อ่านภาพรวม integrations เพื่อเลือกวิธีเชื่อม client จากนั้นเปิดหน้า VS Code เพื่อดูว่า extension ของเราเองที่จะเปิดเร็ว ๆ นี้ทำอะไรได้ Editor ที่มี WakaTime plugin ใช้ heartbeat protocol เดียวกัน แต่ plugin เป็นผู้กำหนด optional fields ที่ส่ง อ่านหน้า privacy เพื่อดู metadata ที่อาจถึงบริการและข้อมูลที่ไม่ควรอยู่ใน heartbeat'
      ),
      bullets(
        en
          ? [
              'Integration evidence: client settings, commands and known limitations',
              'Privacy evidence: heartbeat fields, transport and deletion boundaries',
              'AI evidence: supported hooks, attribution classes and coverage limits',
            ]
          : [
              'หลักฐาน integration: settings, commands และข้อจำกัดของ client',
              'หลักฐาน privacy: fields ใน heartbeat การรับส่ง และขอบเขตการลบ',
              'หลักฐาน AI: hooks ที่รองรับ กลุ่ม attribution และข้อจำกัดของ coverage',
            ]
      ),
    ],
  ],

  [
    '/integrations/vscode#2',
    (en) => [
      p(
        en
          ? 'The extension is coming to the Marketplace as a Preview, and Early Access members get it first. Until then, any editor with a WakaTime plugin can report to AtoAxis by changing ~/.wakatime.cfg.'
          : 'Extension นี้กำลังจะเปิดใน Marketplace แบบ Preview สมาชิก Early Access จะได้ใช้ก่อน ระหว่างนี้ editor ที่มี WakaTime plugin ส่งข้อมูลเข้า AtoAxis ได้เลยโดยแก้ ~/.wakatime.cfg'
      ),
      p(
        en
          ? 'Once it is out, your key goes into VS Code secret storage, not settings.json, so it is never synced or committed with the rest of your editor configuration.'
          : 'เมื่อเปิดให้ใช้แล้ว key จะถูกเก็บใน secret storage ของ VS Code ไม่ใช่ settings.json จึงไม่ถูก sync หรือ commit ไปพร้อมกับ config อื่นของ editor'
      ),
    ],
  ],

  [
    '/docs/getting-started#0',
    (en) => [
      p(
        en
          ? 'Three pieces have to be in place before the first heartbeat: an editor with a WakaTime plugin, a key that identifies your account, and an internet connection. During Early Access, keys are issued to people on the list rather than at signup.'
          : 'ก่อนส่ง heartbeat แรกต้องมีสามอย่างพร้อม คือ editor ที่มี WakaTime plugin, key ที่ระบุบัญชีของคุณ และอินเทอร์เน็ต ช่วง Early Access เราออก key ให้เฉพาะผู้ที่อยู่ในรายชื่อ ไม่ได้ออกให้ทันทีตอนสมัคร'
      ),
      bullets(
        en
          ? [
              'Any editor with a WakaTime plugin: VS Code, JetBrains, Vim, Neovim and others. The plugin brings its own wakatime-cli, so there is nothing else to install',
              'An AtoAxis account plus an API key generated from the dashboard',
              'Outbound HTTPS to api.atoaxis.com. The plugin controls what happens to activity while you are offline',
            ]
          : [
              'editor ใดก็ได้ที่มี WakaTime plugin เช่น VS Code, JetBrains, Vim และ Neovim ตัว plugin มี wakatime-cli มาให้แล้ว ไม่ต้องติดตั้งอะไรเพิ่ม',
              'บัญชี AtoAxis และ API key ที่สร้างจาก dashboard',
              'การเชื่อมต่อ HTTPS ขาออกไปที่ api.atoaxis.com ส่วนกิจกรรมตอน offline จัดการโดย plugin ที่คุณใช้',
            ]
      ),
    ],
  ],

  [
    '/docs/getting-started#1',
    (en) => [
      p(
        en
          ? 'The API key authenticates every heartbeat your machines send. One key covers every editor and every AI hook on that account.'
          : 'API key ใช้ยืนยันตัวตนของทุก heartbeat ที่เครื่องคุณส่ง key เดียวครอบคลุมทั้ง editor ทุกตัวและ AI hook ทุกตัวในบัญชีนั้น'
      ),
      bullets(
        en
          ? [
              'Open Settings in the dashboard and find the API key panel',
              'Choose Generate key',
              'Copy the key. The dashboard keeps displaying it, so there is never a reason to regenerate just to read it again',
              'Regenerating replaces the old key immediately, so every machine still using the old one stops being accepted',
            ]
          : [
              'เปิดหน้า Settings ใน dashboard แล้วมองหาแผง API key',
              'กด Generate key',
              'คัดลอก key เก็บไว้ dashboard ยังแสดง key เดิมให้ดูได้เสมอ จึงไม่ต้อง regenerate เพียงเพื่อดูค่าอีกครั้ง',
              'การ regenerate จะแทนที่ key เดิมทันที เครื่องที่ยังใช้ key เก่าจะถูกปฏิเสธ',
            ]
      ),
    ],
  ],

  [
    '/docs/getting-started#2',
    (en) => [
      sub(en ? 'Your WakaTime plugin' : 'WakaTime plugin ที่มีอยู่'),
      p(
        en
          ? 'Every WakaTime plugin, VS Code included, reads one settings file in your home folder: ~/.wakatime.cfg on macOS and Linux, %USERPROFILE%\\.wakatime.cfg on Windows. Set two values and save it. Do not have a plugin yet? Install the WakaTime plugin for your editor first.'
          : 'WakaTime plugin ทุกตัวรวมถึงของ VS Code อ่านไฟล์ตั้งค่าเดียวกันใน home folder คือ ~/.wakatime.cfg บน macOS และ Linux หรือ %USERPROFILE%\\.wakatime.cfg บน Windows แก้สองค่านี้แล้ว save ถ้ายังไม่มี plugin ให้ติดตั้ง WakaTime plugin ของ editor คุณก่อน'
      ),
      code(
        '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_generated_api_key',
        '~/.wakatime.cfg'
      ),
      p(
        en
          ? 'Nothing else changes: AtoAxis implements the WakaTime heartbeat API, so the plugin keeps working as before.'
          : 'อย่างอื่นไม่ต้องเปลี่ยน เพราะ AtoAxis รองรับ WakaTime heartbeat API plugin เดิมจึงทำงานได้เหมือนเดิม'
      ),
      sub(en ? 'Coming soon: our VS Code extension' : 'เร็ว ๆ นี้: VS Code extension ของเราเอง'),
      p(
        en
          ? 'It is not in the Marketplace yet. It will come first to Early Access members as a Preview.'
          : 'ตอนนี้ยังไม่มีใน Marketplace จะเปิดแบบ Preview ให้สมาชิก Early Access ใช้ก่อน'
      ),
    ],
  ],

  [
    '/docs/getting-started#3',
    (en) => [
      p(
        en
          ? 'Edit and save a file in any project, then open Overview in the dashboard. Today’s total appears once the first heartbeat has landed.'
          : 'แก้ไขและ save ไฟล์ในโปรเจกต์ใดก็ได้ แล้วเปิดหน้า Overview ใน dashboard ยอดของวันนี้จะขึ้นเมื่อ heartbeat แรกเข้าระบบ'
      ),
      bullets(
        en
          ? [
              'Check that the project and language match the file you edited',
              'Import WakaTime history in the dashboard also has a Check heartbeat and project button, with the time of the latest heartbeat',
              'Some plugins read their settings only at startup. If nothing arrives, restart the editor once',
            ]
          : [
              'ดูว่าชื่อโปรเจกต์และภาษาตรงกับไฟล์ที่คุณเพิ่งแก้',
              'หน้า Import WakaTime history ใน dashboard มีปุ่ม Check heartbeat and project ที่บอกเวลาของ heartbeat ล่าสุดด้วย',
              'plugin บางตัวอ่านค่าตั้งค่าตอนเปิดโปรแกรมเท่านั้น ถ้าข้อมูลยังไม่เข้า ให้ปิดเปิด editor ใหม่หนึ่งครั้ง',
            ]
      ),
    ],
  ],

  [
    '/docs/getting-started#4',
    (en) => [
      p(
        en
          ? 'Almost every first-run problem is one of these five, and each has a check that tells you which one it is.'
          : 'ปัญหาตอนเริ่มใช้งานเกือบทั้งหมดเป็นหนึ่งในห้าข้อนี้ และแต่ละข้อมีวิธีตรวจที่บอกได้ว่าเป็นข้อไหน'
      ),
      bullets(
        en
          ? [
              'Nothing arrives: check that api_url and api_key are both under [settings] in ~/.wakatime.cfg, then restart the editor',
              'Reading code is not counted: only edits, saves and file switches produce heartbeats, and gaps at or beyond the idle timeout are excluded on purpose',
              'The total stopped rising: read the log of your WakaTime plugin. If you generated a new key, the old one stops working at once, so update every machine',
              'One project counted twice: two checkouts of the same repository are two project names until you merge them under Settings, with project rules or a manual merge',
              'AI work missing: a WakaTime plugin may not report which agent wrote a change. Our hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI arrive with our extension, coming soon. Cursor and Copilot have no adapter yet',
            ]
          : [
              'ข้อมูลไม่เข้าเลย ให้ดูว่า api_url และ api_key อยู่ใต้ [settings] ใน ~/.wakatime.cfg ทั้งคู่ แล้วปิดเปิด editor ใหม่',
              'อ่านโค้ดเฉย ๆ ไม่ถูกนับ เพราะ heartbeat เกิดจากการแก้ไข การ save และการสลับไฟล์เท่านั้น ช่วงที่ไม่มีกิจกรรมถึงเกณฑ์ idle จะไม่ถูกนับโดยตั้งใจ',
              'ยอดหยุดเพิ่ม ให้ดู log ของ WakaTime plugin ถ้าคุณเพิ่งสร้าง key ใหม่ key เก่าจะใช้ไม่ได้ทันที ต้องอัปเดตทุกเครื่อง',
              'โปรเจกต์เดียวถูกนับสองชื่อ เกิดจาก checkout สองที่ของ repository เดียวกัน ให้รวมเข้าด้วยกันที่หน้า Settings ผ่าน project rules หรือการ merge เอง',
              'ไม่เห็นงานฝั่ง AI เพราะ WakaTime plugin อาจไม่ได้บอกว่า agent ตัวไหนเป็นผู้แก้ hook ของเราสำหรับ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI จะมาพร้อม extension ที่จะเปิดเร็ว ๆ นี้ ส่วน Cursor และ Copilot ยังไม่มี adapter',
            ]
      ),
    ],
  ],

  // Migration guide. Facts are taken from the shipped import path, not from memory:
  // `backend/api/src/services/wakatime_import.rs` (raw heartbeats only, 1 MiB and 10,000
  // records per upload, content-derived IDs so a re-upload is skipped, WakaTime AI flags kept
  // without an agent name) and `app/dashboard/(auth)/wakaclock/import/page.tsx` (connection
  // check, chunked resumable upload, before/after totals). The WakaTime side — an export of
  // type `heartbeats` rather than `daily`, created at wakatime.com/settings — is from
  // wakatime.com/developers, checked 2026-09-28.
  [
    '/docs/migrate-from-wakatime#0',
    (en) => [
      p(
        en
          ? 'Moving has two independent parts. Live tracking takes two lines in the settings file of the WakaTime plugin you already use. Your history moves separately, as a WakaTime data export you import into the dashboard. You can do either one first, and nothing in your WakaTime account is deleted by either.'
          : 'การย้ายมีสองส่วนที่แยกจากกัน ส่วนแรกคือการติดตามเวลาต่อจากนี้ ซึ่งแก้แค่สองบรรทัดในไฟล์ตั้งค่าของ WakaTime plugin ที่คุณใช้อยู่ ส่วนที่สองคือประวัติเดิม ซึ่งย้ายมาด้วยไฟล์ export ของ WakaTime แล้ว import เข้า dashboard คุณจะทำส่วนไหนก่อนก็ได้ และทั้งสองส่วนไม่ลบข้อมูลใดในบัญชี WakaTime ของคุณ'
      ),
      bullets(
        en
          ? [
              'Your editor with its WakaTime plugin, left installed exactly as it is',
              'An AtoAxis account and API key. During Early Access, keys are issued to people on the list',
              'Optional: your WakaTime history as a data export that contains raw heartbeats',
            ]
          : [
              'editor ของคุณพร้อม WakaTime plugin เดิม ไม่ต้องถอนหรือติดตั้งอะไรใหม่',
              'บัญชี AtoAxis และ API key ช่วง Early Access เราออก key ให้เฉพาะผู้ที่อยู่ในรายชื่อ',
              'ถ้าต้องการย้ายประวัติด้วย: ไฟล์ export ของ WakaTime แบบที่มี heartbeat ดิบ',
            ]
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#1',
    (en) => [
      p(
        en
          ? 'One AtoAxis key replaces your WakaTime key in the plugin. The same key also covers every other editor and AI hook on your account.'
          : 'key ของ AtoAxis หนึ่งตัวจะใช้แทน key ของ WakaTime ใน plugin และ key เดียวกันนี้ใช้ได้กับ editor และ AI hook ทุกตัวในบัญชีของคุณ'
      ),
      bullets(
        en
          ? [
              'Open Settings in the dashboard and find the API key panel',
              'Choose Generate key and copy it',
              'Regenerating later replaces the old key at once, so update every machine when you do',
            ]
          : [
              'เปิดหน้า Settings ใน dashboard แล้วไปที่แผง API key',
              'กด Generate key แล้วคัดลอกไว้',
              'ถ้า regenerate ภายหลัง key เก่าจะใช้ไม่ได้ทันที คุณต้องอัปเดตทุกเครื่องที่ใช้อยู่',
            ]
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#2',
    (en) => [
      p(
        en
          ? 'Every WakaTime plugin reads the same settings file in your home folder: ~/.wakatime.cfg on macOS and Linux, %USERPROFILE%\\.wakatime.cfg on Windows. Set two values and save it.'
          : 'WakaTime plugin ทุกตัวอ่านไฟล์ตั้งค่าเดียวกันใน home folder ของคุณ คือ ~/.wakatime.cfg บน macOS และ Linux หรือ %USERPROFILE%\\.wakatime.cfg บน Windows ให้แก้สองค่านี้แล้ว save'
      ),
      code(
        '[settings]\napi_url = https://api.atoaxis.com/api/v1\napi_key = your_atoaxis_api_key',
        '~/.wakatime.cfg'
      ),
      bullets(
        en
          ? [
              'No AtoAxis extension is needed for this editor. AtoAxis implements the WakaTime heartbeat API, so the plugin keeps working as before',
              'A plugin sends to one server, so from now on new activity goes to AtoAxis instead of WakaTime',
              'Some plugins cache their settings until the editor restarts. If nothing arrives, restart the editor once',
              'Our own VS Code extension, which will add AI hook setup, is coming soon',
            ]
          : [
              'editor นี้ไม่ต้องติดตั้ง extension ของ AtoAxis เพราะ AtoAxis รองรับ WakaTime heartbeat API plugin จึงทำงานได้เหมือนเดิม',
              'plugin ส่งข้อมูลไปได้ทีละ server ดังนั้นกิจกรรมใหม่จะไปที่ AtoAxis แทน WakaTime ตั้งแต่ตอนนี้',
              'plugin บางตัวจำค่าตั้งค่าไว้จนกว่าจะปิดเปิด editor ใหม่ ถ้าข้อมูลยังไม่เข้า ให้ restart editor หนึ่งครั้ง',
              'VS Code extension ของเราเอง ซึ่งจะช่วยตั้งค่า AI hook ให้ จะเปิดเร็ว ๆ นี้',
            ]
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#3',
    (en) => [
      p(
        en
          ? 'Edit and save a file in any project, then open Import WakaTime history in the dashboard and choose Check heartbeat and project. It shows today’s heartbeat count, the time of the latest heartbeat and the projects seen today.'
          : 'แก้ไขและ save ไฟล์ในโปรเจกต์ใดก็ได้ แล้วเปิดหน้า Import WakaTime history ใน dashboard และกด Check heartbeat and project ระบบจะแสดงจำนวน heartbeat ของวันนี้ เวลาของ heartbeat ล่าสุด และโปรเจกต์ที่เห็นในวันนี้'
      ),
      bullets(
        en
          ? [
              'If the latest heartbeat is older than your test edit, check the plugin log and restart the editor',
              'Reading code without editing, saving or switching files produces no heartbeat by design',
              'The Overview page shows the same total once the first heartbeat has landed',
            ]
          : [
              'ถ้า heartbeat ล่าสุดเก่ากว่าการแก้ไขที่คุณเพิ่งทำ ให้ดู log ของ plugin แล้ว restart editor',
              'การอ่านโค้ดเฉย ๆ โดยไม่แก้ไข save หรือสลับไฟล์ จะไม่สร้าง heartbeat ตามการออกแบบ',
              'หน้า Overview จะแสดงยอดเดียวกันทันทีที่ heartbeat แรกเข้าระบบ',
            ]
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#4',
    (en) => [
      p(
        en
          ? 'Create the export at wakatime.com/settings, or through the WakaTime API. Choose the export of heartbeats, not daily summaries: a summary cannot be turned back into a timeline, so the importer rejects it.'
          : 'สร้างไฟล์ export ที่ wakatime.com/settings หรือผ่าน WakaTime API โดยเลือกแบบ heartbeats ไม่ใช่ daily summaries เพราะข้อมูลสรุปรายวันสร้าง timeline กลับคืนไม่ได้ ระบบ import จึงไม่รับไฟล์แบบนั้น'
      ),
      code(
        'POST https://wakatime.com/api/v1/users/current/data_dumps\n{ "type": "heartbeats" }',
        'WakaTime API'
      ),
      p(
        en
          ? 'WakaTime prepares the file in the background and gives each export an expiry date, so download it once it is ready. Keep the JSON file as it is; there is no need to edit or split it yourself.'
          : 'WakaTime จะเตรียมไฟล์ให้เบื้องหลัง และลิงก์ดาวน์โหลดแต่ละไฟล์มีวันหมดอายุ จึงควรดาวน์โหลดทันทีที่พร้อม เก็บไฟล์ JSON ไว้ตามเดิม ไม่ต้องแก้ไขหรือแบ่งไฟล์เอง'
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#5',
    (en) => [
      p(
        en
          ? 'Open Import WakaTime history in the dashboard, choose the JSON file and select Review and import history. The browser splits a large export into chunks, strips fields the import does not use, and uploads the chunks in order.'
          : 'เปิดหน้า Import WakaTime history ใน dashboard เลือกไฟล์ JSON แล้วกด Review and import history browser จะแบ่งไฟล์ใหญ่เป็นชิ้น ตัด field ที่การ import ไม่ได้ใช้ออก แล้วอัปโหลดทีละชิ้นตามลำดับ'
      ),
      bullets(
        en
          ? [
              'Interrupted? Select the same file again and the import resumes from the chunks already received',
              'Importing the same file twice does not count its time twice: already imported heartbeats are skipped',
              'When it finishes, the page shows your all-time total before and after, plus how many records were skipped and why',
              'A small export, up to 1 MiB and 10,000 heartbeats, can also go through Settings → Maintenance',
            ]
          : [
              'ถ้าการ import ขาดกลางทาง ให้เลือกไฟล์เดิมอีกครั้ง ระบบจะทำต่อจากชิ้นที่ได้รับแล้ว',
              'import ไฟล์เดิมซ้ำจะไม่ทำให้เวลาถูกนับซ้ำ เพราะ heartbeat ที่ import แล้วจะถูกข้าม',
              'เมื่อเสร็จ หน้าเว็บจะแสดงยอดเวลารวมทั้งหมดก่อนและหลัง import พร้อมจำนวนรายการที่ถูกข้ามและเหตุผล',
              'ไฟล์ขนาดเล็กไม่เกิน 1 MiB และไม่เกิน 10,000 heartbeat จะ import ผ่าน Settings → Maintenance ก็ได้',
            ]
      ),
    ],
  ],
  [
    '/docs/migrate-from-wakatime#6',
    (en) => [
      p(
        en
          ? 'Your old and new activity now sit on one timeline, and every account keeps its complete history rather than a recent window. A few things behave differently from WakaTime, and it is better to know them before you compare totals.'
          : 'ตอนนี้กิจกรรมเก่าและใหม่ของคุณอยู่บน timeline เดียวกัน และทุกบัญชีเก็บประวัติครบถ้วน ไม่ใช่แค่ช่วงล่าสุด มีบางอย่างที่ทำงานต่างจาก WakaTime ซึ่งควรรู้ไว้ก่อนเทียบยอดเวลา'
      ),
      bullets(
        en
          ? [
              'Imported AI work stays AI but has no agent name: a WakaTime export shows that AI was involved, not which tool, so AtoAxis does not guess one',
              'Two checkouts of one repository may appear as two projects; join them under Settings with project rules or a manual merge',
              'AI hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI are set up separately from the WakaTime plugin',
              'To go back, delete the api_url line and put your WakaTime key back in api_key. Nothing in either account is lost',
            ]
          : [
              'งาน AI ที่ import มายังนับเป็น AI แต่ไม่มีชื่อ agent เพราะ export ของ WakaTime บอกได้แค่ว่ามี AI เกี่ยวข้อง ไม่ได้บอกว่าเป็นเครื่องมือตัวไหน AtoAxis จึงไม่เดาให้',
              'checkout สองที่ของ repository เดียวกันอาจแสดงเป็นสองโปรเจกต์ ให้รวมกันที่หน้า Settings ด้วย project rules หรือการ merge เอง',
              'AI hook ของ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI ตั้งค่าแยกจาก WakaTime plugin',
              'ถ้าต้องการย้ายกลับ ให้ลบบรรทัด api_url แล้วใส่ key ของ WakaTime กลับใน api_key ข้อมูลในทั้งสองบัญชีไม่หายไปไหน',
            ]
      ),
    ],
  ],
  [
    '/pricing#1',
    (en) => [
      p(
        en
          ? 'Nothing can be charged today: no payment provider is connected, and the checkout does not exist yet. Early Access is a list, and joining it is not a purchase or a commitment to buy.'
          : 'ตอนนี้ยังเรียกเก็บเงินไม่ได้เลย เพราะยังไม่ได้เชื่อมต่อผู้ให้บริการชำระเงินและยังไม่มีหน้า checkout การเข้าร่วม Early Access เป็นเพียงการลงชื่อ ไม่ใช่การซื้อและไม่ใช่ข้อผูกมัดว่าจะต้องซื้อ'
      ),
      bullets(
        en
          ? [
              'One plan. There is no cheaper tier that hides your older history behind an upgrade',
              'No free tier is planned at launch, which is stated here rather than discovered at checkout',
              'Prices are shown in USD and are the planned launch prices, not a promotional rate',
              'Early Access members are told before anything becomes payable',
            ]
          : [
              'มีแผนเดียว ไม่มี tier ราคาถูกกว่าที่ซ่อนประวัติเก่าของคุณไว้หลังการอัปเกรด',
              'ตอนเปิดตัวจะไม่มี free tier ซึ่งเราบอกไว้ตรงนี้ ไม่ใช่ให้ไปเจอเอาตอน checkout',
              'ราคาแสดงเป็น USD และเป็นราคาที่วางไว้ตอนเปิดตัว ไม่ใช่ราคาโปรโมชัน',
              'สมาชิก Early Access จะได้รับแจ้งก่อนที่จะมีอะไรต้องจ่าย',
            ]
      ),
    ],
  ],
  [
    '/privacy#2',
    (en) => [
      p(
        en
          ? 'A file path is the field most likely to say more than you intended. It can carry a client name, an unreleased product, or your own name in a home directory, which is why it is called out separately here rather than filed under "metadata".'
          : 'file path คือ field ที่มีโอกาสบอกมากกว่าที่คุณตั้งใจมากที่สุด มันอาจมีชื่อลูกค้า ชื่อผลิตภัณฑ์ที่ยังไม่เปิดตัว หรือชื่อของคุณเองใน home directory เราจึงพูดถึงมันแยกออกมา แทนที่จะเหมารวมไว้ใต้คำว่า "metadata"'
      ),
      bullets(
        en
          ? [
              'The path is used to derive the project, the language and the file-level breakdown',
              'It is stored as your editor reported it, and is not parsed for meaning beyond that',
              'It is never shown to anyone else: analytics are scoped to a single account',
              'Deleting the account deletes the paths with it',
            ]
          : [
              'path ถูกใช้เพื่อหาโปรเจกต์ ภาษา และ breakdown ระดับไฟล์',
              'เก็บตามที่ editor ส่งมา และไม่ถูกตีความอะไรมากไปกว่านั้น',
              'ไม่ถูกแสดงให้ใครเห็น เพราะ analytics อยู่ในขอบเขตบัญชีเดียว',
              'การลบบัญชีจะลบ path เหล่านั้นไปด้วย',
            ]
      ),
    ],
  ],
  [
    '/privacy#4',
    (en) => [
      p(
        en
          ? 'One path in, one path out. The editor extension does not talk to the server at all: it hands activity to the local CLI, and the CLI is the only thing that makes a network request.'
          : 'ขาเข้าทางเดียว ขาออกทางเดียว extension ของ editor ไม่ได้ติดต่อ server เลย แต่ส่งข้อมูลกิจกรรมให้ CLI ในเครื่อง และมีเพียง CLI เท่านั้นที่เรียกออกเครือข่าย'
      ),
      bullets(
        en
          ? [
              'Editor activity is buffered in memory, then handed to wakaclock-cli on the same machine',
              'The CLI sends it over HTTPS, authenticated with your API key',
              'If the request fails the heartbeat is queued in a local SQLite file and retried later',
              'Heartbeat data is not sent to any third-party analytics or advertising service',
              'Only this public website can load Google Analytics, and only if you allow it (see "Website analytics"); the dashboard and the heartbeat pipeline never do',
            ]
          : [
              'กิจกรรมใน editor ถูกพักไว้ในหน่วยความจำ แล้วส่งต่อให้ wakaclock-cli บนเครื่องเดียวกัน',
              'CLI ส่งข้อมูลผ่าน HTTPS โดยยืนยันตัวตนด้วย API key ของคุณ',
              'ถ้าส่งไม่สำเร็จ heartbeat จะถูกคิวไว้ในไฟล์ SQLite ในเครื่องแล้วลองใหม่ภายหลัง',
              'ข้อมูล heartbeat ไม่ถูกส่งไปยังบริการ analytics หรือโฆษณาของบุคคลที่สามใด ๆ',
              'มีเพียงเว็บไซต์สาธารณะนี้ที่อาจโหลด Google Analytics และจะโหลดก็ต่อเมื่อคุณอนุญาตเท่านั้น (ดู "Website analytics") ส่วน dashboard และเส้นทางของ heartbeat ไม่เคยใช้',
            ]
      ),
    ],
  ],
  [
    '/privacy#5',
    (en) => [
      p(
        en
          ? 'Complete history is the product, so heartbeats are kept for as long as the account exists rather than aged out after a window. That is a deliberate trade: you get last year back, and in exchange the data has to be deletable on request.'
          : 'ประวัติที่ครบถ้วนคือตัวผลิตภัณฑ์ heartbeat จึงถูกเก็บไว้ตราบเท่าที่บัญชียังอยู่ ไม่ถูกตัดทิ้งเมื่อพ้นช่วงเวลาหนึ่ง นี่คือการแลกที่ตั้งใจ คุณได้ข้อมูลปีที่แล้วกลับมา และแลกกับสิ่งนั้น ข้อมูลต้องลบได้เมื่อคุณขอ'
      ),
      bullets(
        en
          ? [
              'Heartbeats are retained while the account is active, not trimmed to a recent window',
              'Aggregates are derived from the raw data, so deleting the raw data removes them too',
              'Deletion of an account or its data can be requested by email',
              'Revoking an API key stops new data immediately without deleting what exists',
            ]
          : [
              'heartbeat ถูกเก็บไว้ตลอดที่บัญชียังใช้งานอยู่ ไม่ถูกตัดให้เหลือเฉพาะช่วงล่าสุด',
              'ค่า aggregate สร้างจากข้อมูลดิบ การลบข้อมูลดิบจึงลบค่าเหล่านั้นไปด้วย',
              'ขอลบบัญชีหรือข้อมูลได้ทางอีเมล',
              'การเพิกถอน API key จะหยุดข้อมูลใหม่ทันที โดยไม่ลบข้อมูลที่มีอยู่แล้ว',
            ]
      ),
    ],
  ],
  [
    '/privacy#6',
    (en) => [
      p(
        en
          ? 'The public website (atoaxis.com and its Thai pages) can use Google Analytics 4 to count visits and see which links bring people here. It stays off until you choose "Allow analytics" in the privacy prompt; choosing "Decline" means the Google script is never loaded.'
          : 'เว็บไซต์สาธารณะ (atoaxis.com และหน้าภาษาไทย) อาจใช้ Google Analytics 4 เพื่อนับจำนวนผู้เข้าชมและดูว่าลิงก์ใดพาคนมาที่นี่ โดยจะปิดอยู่จนกว่าคุณจะเลือก "อนุญาต analytics" ในหน้าต่างตัวเลือกความเป็นส่วนตัว ถ้าเลือก "ไม่อนุญาต" สคริปต์ของ Google จะไม่ถูกโหลดเลย'
      ),
      bullets(
        en
          ? [
              "Your choice is remembered in this browser's local storage; no analytics cookie is set before you allow it",
              'If you allow it, Google receives the page address, the referring link and standard browser and device details, and sets its own analytics cookies',
              "To change your choice, clear this site's stored data in your browser and the prompt appears again",
              'The dashboard, the CLI, editor extensions and heartbeat data are never sent to Google Analytics',
              'An Early Access signup also records which campaign link you arrived from (for example utm_source=reddit), stored with your email so we can tell which channels work',
            ]
          : [
              'ตัวเลือกของคุณถูกจำไว้ใน local storage ของเบราว์เซอร์นี้ และจะไม่มี analytics cookie ใด ๆ ก่อนที่คุณจะอนุญาต',
              'หากคุณอนุญาต Google จะได้รับที่อยู่หน้าเว็บ ลิงก์ที่พาคุณมา และข้อมูลพื้นฐานของเบราว์เซอร์และอุปกรณ์ และจะตั้ง analytics cookie ของ Google เอง',
              'หากต้องการเปลี่ยนตัวเลือก ให้ล้างข้อมูลที่เว็บไซต์นี้เก็บไว้ในเบราว์เซอร์ แล้วหน้าต่างตัวเลือกจะแสดงอีกครั้ง',
              'dashboard, CLI, extension ของ editor และข้อมูล heartbeat ไม่เคยถูกส่งไปยัง Google Analytics',
              'การสมัคร Early Access จะบันทึกด้วยว่าคุณมาจากลิงก์แคมเปญใด (เช่น utm_source=reddit) เก็บไว้คู่กับอีเมลของคุณ เพื่อให้เรารู้ว่าช่องทางใดได้ผล',
            ]
      ),
    ],
  ],
  [
    '/about#0',
    (en) => [
      p(
        en
          ? 'Two things changed at once. Coding-time tools started charging for your own history behind an upgrade, and a growing share of the code in a working day stopped being typed by a person at all. A tracker that answers "how long" but not "who wrote this" is now answering half the question.'
          : 'มีสองอย่างเปลี่ยนไปพร้อมกัน เครื่องมือติดตามเวลาเริ่มคิดเงินเพื่อให้คุณดูประวัติของตัวเอง และสัดส่วนของโค้ดในหนึ่งวันทำงานที่ไม่ได้พิมพ์โดยคนก็เพิ่มขึ้นเรื่อย ๆ เครื่องมือที่ตอบได้แค่ "ใช้เวลาเท่าไร" แต่ตอบไม่ได้ว่า "ใครเขียน" จึงตอบได้เพียงครึ่งเดียวของคำถาม'
      ),
      bullets(
        en
          ? [
              'Your complete history belongs in the base plan, not behind a higher tier',
              'AI-written and hand-written work are different quantities and should be counted separately',
              'A metric that cannot be established should say so instead of rendering as zero',
              'Metadata is enough to answer these questions; source code and prompts are not needed',
            ]
          : [
              'ประวัติทั้งหมดของคุณควรอยู่ในแผนหลัก ไม่ใช่ซ่อนไว้หลัง tier ที่แพงกว่า',
              'โค้ดที่ AI เขียนกับที่คนเขียนเป็นคนละปริมาณ และควรถูกนับแยกกัน',
              'metric ที่ยืนยันไม่ได้ควรบอกตรง ๆ ว่าไม่รู้ แทนที่จะแสดงเป็นเลขศูนย์',
              'แค่ metadata ก็ตอบคำถามเหล่านี้ได้ ไม่จำเป็นต้องใช้ source code หรือ prompt',
            ]
      ),
    ],
  ],
  [
    '/about#1',
    (en) => [
      p(
        en
          ? 'Early Access, and the boundary is worth stating plainly: the ingestion and analytics path is built and running, while billing and full team seats are not. Nothing on this site describes a feature that does not exist yet in the present tense.'
          : 'ตอนนี้อยู่ในช่วง Early Access และควรบอกขอบเขตให้ชัด ส่วนของการรับข้อมูลและ analytics สร้างเสร็จและทำงานอยู่จริง ส่วนระบบเรียกเก็บเงินและ team seat เต็มรูปแบบยังไม่เสร็จ ไม่มีข้อความไหนบนเว็บนี้ที่พูดถึงฟีเจอร์ที่ยังไม่มีอยู่ในรูปปัจจุบันกาล'
      ),
      bullets(
        en
          ? [
              'Working: heartbeat ingestion, duration blocks, project, language, editor and branch analytics',
              'Working: WakaTime-protocol compatibility, so any editor with a WakaTime plugin can report here, VS Code included',
              'Coming soon: our own VS Code extension, with hooks for Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI',
              'Working where the server runs PostgreSQL: goals, leaderboards, and a presence prototype with recorded co-working sessions',
              'Not yet: billing and checkout, assigned team and organisation seats, adapters for Cursor and Copilot',
            ]
          : [
              'ใช้งานได้แล้ว: การรับ heartbeat, duration block และ analytics ของ project, language, editor และ branch',
              'ใช้งานได้แล้ว: รองรับ WakaTime protocol editor ที่มี WakaTime plugin จึงส่งข้อมูลมาได้ทุกตัว รวมถึง VS Code',
              'เร็ว ๆ นี้: VS Code extension ของเราเอง พร้อม hook สำหรับ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI',
              'ใช้งานได้เมื่อ server รัน PostgreSQL: goals, leaderboards และ presence prototype ที่มี co-working session บันทึกไว้',
              'ยังไม่มี: ระบบเรียกเก็บเงินและ checkout, team และ organisation seat ที่กำหนดให้ และ adapter สำหรับ Cursor และ Copilot',
            ]
      ),
    ],
  ],
  [
    '/contact#0',
    (en) => [
      p(
        en
          ? 'A real person reads this inbox, so a specific message gets a specific answer. The questions below are the ones we can answer properly today.'
          : 'มีคนอ่านกล่องข้อความนี้จริง คำถามที่เจาะจงจึงได้คำตอบที่เจาะจง หัวข้อด้านล่างคือเรื่องที่เราตอบได้ดีในตอนนี้'
      ),
      bullets(
        en
          ? [
              'Early Access: when keys are issued and what happens after you join the list',
              'Editors: whether a specific editor can reach the hosted API through its WakaTime plugin',
              'AI tracking: which agents have hooks today and what an adapter would need to supply',
              'Privacy: exactly which fields a heartbeat carries, and how to have data deleted',
              'Migration: importing an existing WakaTime export into the same dashboard',
            ]
          : [
              'Early Access: จะออก key เมื่อไร และหลังลงชื่อแล้วจะเกิดอะไรขึ้น',
              'Editor: editor ที่คุณใช้ส่งข้อมูลมาที่ hosted API ผ่าน WakaTime plugin ได้หรือไม่',
              'การติดตาม AI: ตอนนี้ agent ตัวใดมี hook แล้ว และ adapter ตัวใหม่ต้องส่งอะไรมาบ้าง',
              'ความเป็นส่วนตัว: heartbeat มี field อะไรบ้าง และขอให้ลบข้อมูลได้อย่างไร',
              'การย้ายระบบ: การ import ไฟล์ export ของ WakaTime เข้ามาใน dashboard เดียวกัน',
            ]
      ),
    ],
  ],
  [
    '/terms#0',
    (en) => [
      p(
        en
          ? 'This site is an Early Access website for a product that has not launched. Joining the list registers interest and nothing else: no account is created, no payment is taken, and no service level is promised.'
          : 'เว็บนี้เป็นเว็บ Early Access ของผลิตภัณฑ์ที่ยังไม่เปิดตัว การลงชื่อคือการแสดงความสนใจเท่านั้น ไม่มีการสร้างบัญชี ไม่มีการเรียกเก็บเงิน และไม่มีการรับประกันระดับการให้บริการ'
      ),
      bullets(
        en
          ? [
              'Joining the list is not a purchase and creates no obligation on either side',
              'Features described as planned or in development may change or be dropped',
              'Availability during Early Access is best effort and can be interrupted without notice',
              'These are preliminary terms and will be replaced before the product becomes payable',
            ]
          : [
              'การลงชื่อไม่ใช่การซื้อ และไม่สร้างข้อผูกมัดกับทั้งสองฝ่าย',
              'ฟีเจอร์ที่ระบุว่าวางแผนไว้หรืออยู่ระหว่างพัฒนาอาจเปลี่ยนแปลงหรือถูกยกเลิกได้',
              'ความพร้อมใช้งานช่วง Early Access เป็นแบบ best effort และอาจหยุดชะงักโดยไม่แจ้งล่วงหน้า',
              'นี่เป็นข้อกำหนดเบื้องต้น และจะถูกแทนที่ก่อนที่ผลิตภัณฑ์จะเริ่มมีค่าใช้จ่าย',
            ]
      ),
    ],
  ],
  [
    '/terms#1',
    (en) => [
      p(
        en
          ? 'The service is hosted and operated by us; there is nothing for you to deploy or maintain. The data you send stays scoped to your own account and is not sold, shared or used to train anything.'
          : 'บริการนี้เราเป็นผู้โฮสต์และดูแลเอง คุณไม่ต้อง deploy หรือดูแลอะไรทั้งสิ้น ข้อมูลที่คุณส่งมาอยู่ในขอบเขตบัญชีของคุณเอง ไม่ถูกขาย ไม่ถูกแบ่งปัน และไม่ถูกใช้ฝึกโมเดลใด ๆ'
      ),
      bullets(
        en
          ? [
              'You keep ownership of the activity data your machines send',
              'Data is not sold, shared with advertisers, or used as training material',
              'Heartbeats carry metadata and counts, never source code, prompts or responses',
              'You can request deletion of your data by email',
            ]
          : [
              'ข้อมูลกิจกรรมที่เครื่องของคุณส่งมายังเป็นของคุณ',
              'ข้อมูลไม่ถูกขาย ไม่ถูกแบ่งให้ผู้โฆษณา และไม่ถูกใช้เป็นข้อมูลฝึกโมเดล',
              'heartbeat มีเพียง metadata และตัวเลข ไม่มี source code, prompt หรือ response',
              'ขอลบข้อมูลของคุณได้ทางอีเมล',
            ]
      ),
    ],
  ],
  [
    '/terms#2',
    (en) => [
      p(
        en
          ? 'The rules here are short because there are only a few ways to misuse a heartbeat API, and all of them make the numbers meaningless for everyone.'
          : 'กฎในส่วนนี้สั้น เพราะมีไม่กี่วิธีที่จะใช้ heartbeat API ในทางที่ผิด และทุกวิธีล้วนทำให้ตัวเลขไม่มีความหมายสำหรับทุกคน'
      ),
      bullets(
        en
          ? [
              'Do not send fabricated activity or activity that is not yours',
              'Do not share one API key across people; it identifies one account',
              'Do not attempt to read another account’s data or bypass the rate limits',
              'Do not use the service where doing so would break a law that applies to you',
            ]
          : [
              'อย่าส่งกิจกรรมที่ปลอมขึ้นหรือกิจกรรมที่ไม่ใช่ของคุณ',
              'อย่าใช้ API key เดียวร่วมกันหลายคน เพราะมันระบุถึงบัญชีเดียว',
              'อย่าพยายามอ่านข้อมูลของบัญชีอื่นหรือหลบเลี่ยง rate limit',
              'อย่าใช้บริการนี้ในกรณีที่การใช้งานจะขัดต่อกฎหมายที่บังคับใช้กับคุณ',
            ]
      ),
    ],
  ],
  [
    '/integrations/vscode#1',
    (en) => [
      bullets(
        en
          ? [
              'VS Code 1.90 or newer',
              'Nothing else to install: the extension ships the CLI for your operating system and checks it against a SHA-256 manifest before it runs',
              'An API key, stored through AtoAxis: Set API Key rather than in settings.json',
            ]
          : [
              'VS Code 1.90 ขึ้นไป',
              'ไม่ต้องติดตั้งอะไรเพิ่ม extension มี CLI สำหรับระบบปฏิบัติการของคุณมาในตัว และตรวจกับ SHA-256 manifest ก่อนรันทุกครั้ง',
              'API key ที่บันทึกผ่านคำสั่ง AtoAxis: Set API Key ไม่ใช่เก็บใน settings.json',
            ]
      ),
    ],
  ],

  [
    '/integrations/vscode#3',
    (en) => [
      bullets(
        en
          ? [
              'Typing updates an in-memory buffer for the file you are in',
              'Saving flushes that buffer immediately and marks the heartbeat as a write',
              'Switching files flushes the file you left, so its seconds are not attributed to the next one',
              'A timer re-checks buffers on a fixed interval without bypassing the same-file heartbeat cadence',
              'One global activity timeline is kept, so moving between files cannot count the same seconds twice',
            ]
          : [
              'การพิมพ์จะอัปเดต buffer ในหน่วยความจำของไฟล์ที่กำลังทำงานอยู่',
              'การ save จะ flush buffer นั้นทันทีและทำเครื่องหมาย heartbeat เป็น write',
              'การสลับไฟล์จะ flush ไฟล์ที่เพิ่งออกมา เวลาของไฟล์นั้นจึงไม่ถูกโอนไปให้ไฟล์ถัดไป',
              'มี timer คอยตรวจ buffer ตามรอบคงที่ โดยไม่ข้ามรอบ heartbeat ของไฟล์เดิม',
              'ระบบเก็บ timeline กิจกรรมรวมไว้ชุดเดียว การสลับไฟล์จึงไม่ทำให้วินาทีเดียวกันถูกนับซ้ำ',
            ]
      ),
    ],
  ],

  [
    '/integrations/vscode#4',
    (en) => [
      code(
        '{\n  "wakaclock.statusBarEnabled": true,\n  "wakaclock.trackDebugSessions": true,\n  "wakaclock.trackBuildTasks": true\n}',
        'settings.json'
      ),
      bullets(
        en
          ? [
              'wakaclock.cliPath: advanced development override only; leave it empty to use the bundled, verified CLI',
              'wakaclock.statusBarEnabled: show today’s total in the status bar',
              'wakaclock.trackDebugSessions: emit debugging heartbeats when a debug session starts and stops',
              'wakaclock.trackBuildTasks: emit building heartbeats when a task starts and stops',
              'wakaclock.debugLogging: verbose logging in the extension host console',
            ]
          : [
              'wakaclock.cliPath: ใช้แทน CLI ตอนพัฒนาเท่านั้น ปล่อยว่างไว้เพื่อใช้ CLI ที่มากับ extension และผ่านการตรวจแล้ว',
              'wakaclock.statusBarEnabled: แสดงยอดรวมของวันนี้บน status bar',
              'wakaclock.trackDebugSessions: ส่ง heartbeat ประเภท debugging เมื่อเริ่มและจบ debug session',
              'wakaclock.trackBuildTasks: ส่ง heartbeat ประเภท building เมื่อเริ่มและจบ task',
              'wakaclock.debugLogging: เปิด log แบบละเอียดใน extension host console',
            ]
      ),
    ],
  ],

  [
    '/integrations/vscode#5',
    (en) => [
      bullets(
        en
          ? [
              'File activity only, with no app, domain or url heartbeats',
              'AI hooks cover Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI; Cursor and Copilot need provider-specific adapters',
              'The extension delivers heartbeats through its bundled CLI rather than talking to the server directly',
              'Native builds are per platform; an unsupported platform shows a clear CLI-unavailable status instead of running an unverified file',
            ]
          : [
              'ส่งเฉพาะกิจกรรมกับไฟล์ ไม่มี heartbeat ประเภท app, domain หรือ url',
              'AI hook ครอบคลุม Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI ส่วน Cursor และ Copilot ต้องมี adapter เฉพาะของผู้ให้บริการ',
              'extension ส่ง heartbeat ผ่าน CLI ที่มาในตัว ไม่ได้ติดต่อ server โดยตรง',
              'มี build แยกตามแพลตฟอร์ม ถ้าแพลตฟอร์มไม่รองรับจะแสดงสถานะว่าใช้ CLI ไม่ได้อย่างชัดเจน แทนการรันไฟล์ที่ไม่ได้ตรวจสอบ',
            ]
      ),
    ],
  ],
  [
    '/integrations/vscode#0',
    (en) => [
      bullets(
        en
          ? [
              'File, project, branch, language and editor metadata',
              'Save, debug and build activity',
              'Keystroke and character counts',
              'Optional AI attribution fields',
            ]
          : [
              'Metadata ของ file, project, branch, language และ editor',
              'กิจกรรม save, debug และ build',
              'Keystroke และ character counts',
              'AI attribution fields ที่เลือกใช้ได้',
            ]
      ),
    ],
  ],
  [
    '/about#2',
    (en) => [email(en ? 'For product questions, contact ' : 'ติดต่อเรื่องผลิตภัณฑ์ได้ที่ ', '.')],
  ],
  [
    '/terms#3',
    (en) => [
      email(
        en ? 'Contact ' : 'ติดต่อ ',
        en ? ' with questions about these terms.' : ' หากมีคำถามเกี่ยวกับข้อกำหนด'
      ),
    ],
  ],
  [
    '/privacy#0',
    (en) => [
      p(en ? 'The heartbeat schema can include:' : 'Heartbeat schema อาจมีข้อมูลเหล่านี้:'),
      bullets(
        en
          ? [
              'File path and save state',
              'Project and Git branch',
              'Language, editor, operating system and machine',
              'Line, cursor, keystroke and character counts',
              'Activity category, AI fields and timestamps',
            ]
          : [
              'File path และสถานะ save',
              'Project และ Git branch',
              'Language, editor, operating system และ machine',
              'Line, cursor, keystroke และ character counts',
              'Activity category, AI fields และ timestamp',
            ]
      ),
    ],
  ],
  [
    '/privacy#1',
    (en) => [
      p(en ? 'There is no field for:' : 'ไม่มี field สำหรับ:'),
      bullets(
        en
          ? [
              'Source code, diffs or patches',
              'AI prompts, responses or transcript bodies',
              'Passwords, environment variables or secrets',
              'Screenshots or recordings',
            ]
          : [
              'Source code, diff หรือ patch',
              'AI prompt, response หรือ transcript body',
              'Password, environment variable หรือ secret',
              'Screenshot หรือ recording',
            ]
      ),
    ],
  ],
  [
    '/privacy#3',
    (en) => [
      p(
        en
          ? 'AI heartbeats store the flag, agent name and line counts. Provider-reported token usage may be stored as usage metadata; prompt and response text never is.'
          : 'AI heartbeat เก็บ flag ชื่อ agent และ line counts ส่วน provider-reported token usage อาจเก็บเป็น usage metadata แต่ไม่เก็บ prompt หรือ response text'
      ),
      sub(en ? 'Cost coverage' : 'ความครอบคลุมของ cost'),
      p(
        en
          ? 'Estimated cost is null when provider pricing is unknown, and coverage metadata explains why.'
          : 'estimated cost เป็น null เมื่อไม่รู้ราคา provider และ coverage metadata จะบอกเหตุผล'
      ),
    ],
  ],
  [
    '/pricing#0',
    (en) => [
      p(
        en
          ? `The planned plan is designed as one complete product rather than a ladder of feature gates. At $${PRICING.monthlyUsd} per month or $${PRICING.annualUsd} per year, it is intended to include the full coding history, analysis views and import tools described below. These are planned Early Access terms; checkout is not open and joining the list does not create a subscription.`
          : `แผนที่วางไว้เป็นผลิตภัณฑ์แบบครบชุด ไม่ได้แบ่งฟีเจอร์สำคัญไว้ตามระดับราคา ราคาเป้าหมายคือ $${PRICING.monthlyUsd} ต่อเดือน หรือ $${PRICING.annualUsd} ต่อปี โดยตั้งใจให้รวมประวัติการเขียนโค้ดทั้งหมด หน้าวิเคราะห์ และเครื่องมือนำเข้าตามรายการด้านล่าง ขณะนี้ยังเป็นเงื่อนไขช่วง Early Access ระบบ checkout ยังไม่เปิด และการเข้าร่วมรายการยังไม่ก่อให้เกิดการสมัครสมาชิก`
      ),
      bullets(
        en
          ? [
              'Unlimited projects and heartbeats',
              'Complete coding history',
              'Filterable analytics with timeline, heatmap, projects and drilldown views',
              'AI versus human attribution fields',
              'Project rules, merges and WakaTime import',
              'Goals and opt-in leaderboards where the server runs PostgreSQL',
            ]
          : [
              'โปรเจกต์และ heartbeat ไม่จำกัด',
              'coding history ครบถ้วน',
              'analytics ที่กรองได้ พร้อมมุมมอง timeline, heatmap, projects และ drilldown',
              'AI เทียบ human attribution fields',
              'project rules, merge และ WakaTime import',
              'Goals และ leaderboards แบบ opt-in เมื่อ server รัน PostgreSQL',
            ]
      ),
    ],
  ],
]);

// Every authored section has an explicit block factory. Missing section copy now
// fails during the build instead of silently generating placeholder prose.
export const genericBlocks = (
  path: MarketingPageKey,
  index: number,
  locale: SiteLocale
): MarketingBlock[] => DOC_BLOCKS.get(`${path}#${index}`)!(locale === 'en');
