import { SITE_NAME } from '@/lib/seo/site';

import { alternatives } from './copy/alternatives';
import { costs } from './copy/costs';
import { guides } from './copy/guides';
import { integrations } from './copy/integrations';
import { methodology } from './copy/methodology';
import {
  bullets,
  code,
  faq,
  local,
  type Localized,
  type MarketingPageCopy,
  type MarketingPageKey,
  p,
  related,
  section,
  sub,
} from './copy/model';
import { developerAnalytics, teams } from './copy/product';

export { EN_HOME, TH_HOME } from './copy/home';
export {
  type Localized,
  MARKETING_PAGE_KEYS,
  type MarketingBlock,
  type MarketingLinkCopy,
  type MarketingPageCopy,
  type MarketingPageKey,
  type MarketingSectionCopy,
} from './copy/model';

const trackerPath = '/ai-coding-tracker';
const costPath = '/ai-cost-tracking';
const attributionExample =
  '{\n  "is_ai_generated": true,\n  "ai_agent": "your-agent-name",\n  "ai_lines_added": 42,\n  "ai_lines_deleted": 3\n}';

export const PAGE_COPY: Record<MarketingPageKey, Localized<MarketingPageCopy>> = {
  '/developer-analytics': developerAnalytics,
  '/teams': teams,
  ...alternatives,
  [trackerPath]: local(
    {
      metadataTitle: 'AI Coding Tracker: Claude Code, Codex & Gemini CLI',
      description:
        'Track Claude Code, Codex CLI and Gemini CLI work: agent names, AI and human line counts with coverage. No prompts, responses or source code stored.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'AI coding tracker', path: trackerPath },
      ],
      title: 'AI coding activity tracking',
      lead: `${SITE_NAME} records AI-assisted work alongside ordinary coding. Agent names and AI line counts are supplied by a hook or client and aggregated per agent and day; unproven activity remains Unattributed rather than being guessed as human.`,
      sections: [
        section('Why time alone is incomplete', 'why', [
          p(
            'Elapsed editor time cannot distinguish a hand-typed function from a large accepted AI suggestion. Attribution keeps both signals visible.'
          ),
        ]),
        section(`How ${SITE_NAME} tracks AI work`, 'how', [
          p('A client posts explicit AI metadata with the heartbeat.'),
          code(attributionExample, 'POST /api/v1/heartbeats.bulk'),
          p('The server aggregates line counts, human keystrokes, agent totals and daily series.'),
        ]),
        section('Supported AI tools', 'supported-tools', [
          p(
            'Bundled hooks cover Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI. Cursor and Copilot need provider-specific adapters.'
          ),
          sub('How fields are populated'),
          bullets([
            'Verified bundled hooks post an event id and provider metadata',
            'Your own wrapper can post the AI fields directly',
            'WakaTime imports with an AI category remain AI-attributed',
          ]),
        ]),
        section('AI, human and unattributed', 'attribution-classes', [
          p(
            'Every line change lands in one of three classes, and the third one is the point. A tool that only has "AI" and "human" has to guess when it cannot tell, and a guess in a metric you will use to make decisions is worse than an admission.'
          ),
          bullets([
            'AI: a hook or client named the agent that made the change',
            'Human: the editor observed the keystrokes and characters',
            'Unattributed: the change arrived without proof of either, and is reported as its own quantity',
          ]),
          p(
            'Unattributed is normal, not an error. Pasting from a browser, a refactor run by a tool without a hook, or a merge all produce real work that nothing can honestly attribute. Its share is visible so you can decide whether it is small enough to ignore.'
          ),
        ]),
        section('What percentage of my code is written by AI?', 'ai-share', [
          p(
            'Each project in the dashboard shows AI-attributed line changes as a share of every line change observed for the selected dates: AI, human and Unattributed together. With nothing to measure, the figure is unavailable rather than 0%. It measures line changes, not time saved, correctness or value, so read it next to the attribution coverage.'
          ),
        ]),
        section('Agents that edit outside the editor', 'outside-editor', [
          p(
            'A terminal agent has no editor events to hook. When Claude Code rewrites six files while VS Code is closed, an editor plugin sees nothing, so a per-user agent reads each tool’s own local transcript instead and turns new events into AI-attributed heartbeats.'
          ),
          bullets([
            'The agent runs as a per-user service and checks active transcripts on a short interval',
            'It reads local transcript files only, and sends identifiers and line counts from them',
            'Work done with the editor closed is still recorded, with the same attribution',
            'A saved cursor tracks what has been read, so restarting it does not re-send events',
          ]),
        ]),
        section('Turning it on', 'setup', [
          p(
            'The VS Code setup flow detects which agents are installed and registers hooks for them. It never edits another tool’s configuration without asking first.'
          ),
          code(
            'Command Palette: AtoAxis: Show AI Tracking Status\nCommand Palette: AtoAxis: Set Up AI Tracking\nCommand Palette: AtoAxis: Repair AI Integrations',
            'VS Code'
          ),
          p('The same state is readable, and the same work is doable, from the terminal.'),
          code(
            'wakaclock-cli ai status              # what each agent looks like right now\nwakaclock-cli ai sync --dry-run      # parse without sending or advancing anything\nwakaclock-cli agent status           # is the always-on transcript service running',
            'Terminal'
          ),
        ]),
        section('AI metrics and coverage', 'compare-wakatime', [
          p(
            'Token usage and estimated cost are not invented. They appear only when provider-reported tokens and a versioned effective price are available; subscription activity without authoritative pricing is null with coverage metadata.'
          ),
          sub('What coverage means here'),
          bullets([
            'Token totals separate input, output and cache reads and writes when the provider reports them',
            'Estimated spend needs both the usage and a price that was in effect at the time',
            'Each of attribution, tokens and cost carries its own coverage percentage',
            'A missing value is null with its coverage, never a zero that reads like a measurement',
          ]),
        ]),
        section('What is recorded', 'what-is-recorded', [
          bullets([
            'AI flag, agent name and AI lines added/deleted',
            'Human keystrokes and character counts',
            'Project, branch, language, file path and timestamps',
          ]),
          sub('What is never recorded'),
          bullets(['Prompts or model responses', 'Source file contents, patches or transcripts']),
        ]),
        section('Privacy', 'privacy', [
          p(
            'AI attribution uses the same metadata-only pipeline as ordinary heartbeats. No conversation body is stored.'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: costPath,
            label: 'AI cost and token tracking',
            description: 'What each agent consumed, and what it is estimated to cost',
          },
          {
            href: '/privacy',
            label: 'Heartbeat privacy',
            description: 'Fields stored and fields that never leave the editor',
          },
          {
            href: '/developer-analytics',
            label: 'Developer analytics',
            description: 'Daily AI, human and unattributed metrics',
          },
          {
            href: '/docs/getting-started',
            label: 'Getting started',
            description: 'Connect an editor before sending activity',
          },
        ]),
      ],
      faq: faq('AI tracking FAQ', [
        {
          question: 'What is AI coding activity tracking?',
          answer:
            'It separates AI-attributed lines from duration and human keystrokes using client-supplied metadata.',
        },
        {
          question: `Does ${SITE_NAME} support Claude Code, Codex, Gemini, Kilo Code and Kimi Code CLI?`,
          answer: 'Bundled hooks support all five; Cursor and Copilot require adapters.',
        },
        {
          question: 'Are prompts or responses stored?',
          answer: 'No. Only identifiers and counts are accepted.',
        },
        {
          question: 'Are token and cost metrics available?',
          answer:
            'Only with provider-reported usage and a known effective price; otherwise they are unknown.',
        },
        {
          question: 'What percentage of my code is written by AI?',
          answer: `${SITE_NAME} shows AI-attributed line changes as a share of all observed line changes per project, next to human and Unattributed lines and the attribution coverage. It measures line changes, not time saved or code quality.`,
        },
        {
          question: 'What happens to unproven activity?',
          answer: 'It is classified as Unattributed rather than guessed as Human.',
        },
        {
          question: 'Can I import WakaTime AI activity?',
          answer: 'Yes. Heartbeats with an AI category keep their attribution.',
        },
      ]),
    },
    {
      metadataTitle: 'ติดตาม AI Coding: Claude Code, Codex, Gemini CLI',
      description:
        'AI เขียนโค้ดกี่เปอร์เซ็นต์? ติดตาม Claude Code, Codex CLI และ Gemini CLI ด้วยชื่อ agent บรรทัด AI/human และ coverage ไม่เก็บ prompt หรือ source code',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'AI coding tracker', path: trackerPath },
      ],
      title: 'ติดตาม AI coding activity',
      lead: `${SITE_NAME} บันทึกงานที่มี AI ช่วยไว้ใน timeline เดียวกับงานทั่วไป โดย hook หรือ client ส่งชื่อ agent และ AI line counts แล้วระบบรวมตาม agent และวัน กิจกรรมที่พิสูจน์ไม่ได้จะเป็น Unattributed ไม่เดาเป็น Human`,
      sections: [
        section('ทำไมเวลาอย่างเดียวไม่พอ', 'why', [
          p(
            'เวลาใน editor แยกไม่ได้ว่าฟังก์ชันถูกพิมพ์เองหรือรับ suggestion ขนาดใหญ่จาก AI การมี attribution ทำให้เห็นสองสัญญาณพร้อมกัน'
          ),
        ]),
        section(`${SITE_NAME} ติดตามงาน AI อย่างไร`, 'how', [
          p('client ส่ง AI metadata ที่ระบุชัดไปพร้อม heartbeat'),
          code(attributionExample, 'POST /api/v1/heartbeats.bulk'),
          p('server รวม line counts, human keystrokes, agent totals และ daily series'),
        ]),
        section('เครื่องมือ AI ที่รองรับ', 'supported-tools', [
          p(
            'bundled hooks รองรับ Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI ส่วน Cursor/Copilot ต้องมี adapter ของ provider'
          ),
          sub('วิธีเติมข้อมูล'),
          bullets([
            'bundled hook ส่ง event id และ provider metadata ที่ตรวจสอบได้',
            'wrapper ของคุณส่ง AI fields ได้โดยตรง',
            'WakaTime import ที่มี AI category จะคง attribution',
          ]),
        ]),
        section('AI, human และ unattributed', 'attribution-classes', [
          p(
            'ทุกการเปลี่ยนแปลงบรรทัดถูกจัดเข้าหนึ่งในสามกลุ่ม และกลุ่มที่สามคือหัวใจ เครื่องมือที่มีแค่ "AI" กับ "human" จำเป็นต้องเดาเมื่อแยกไม่ออก และการเดาใน metric ที่คุณจะใช้ตัดสินใจนั้นแย่กว่าการยอมรับตรง ๆ ว่าไม่รู้'
          ),
          bullets([
            'AI: hook หรือ client ระบุชื่อ agent ที่ทำการเปลี่ยนแปลงนั้น',
            'Human: editor เห็น keystroke และ character ที่พิมพ์จริง',
            'Unattributed: การเปลี่ยนแปลงที่ไม่มีหลักฐานทั้งสองฝั่ง และถูกรายงานเป็นค่าของตัวเอง',
          ]),
          p(
            'Unattributed เป็นเรื่องปกติ ไม่ใช่ข้อผิดพลาด การวางโค้ดจาก browser การ refactor ด้วยเครื่องมือที่ไม่มี hook หรือการ merge ล้วนเป็นงานจริงที่ไม่มีใครระบุที่มาได้อย่างซื่อตรง ระบบจึงแสดงสัดส่วนของมันไว้ให้คุณตัดสินเองว่าน้อยพอจะมองข้ามหรือไม่'
          ),
        ]),
        section('AI เขียนโค้ดกี่เปอร์เซ็นต์ในโปรเจกต์ของคุณ', 'ai-share', [
          p(
            'แต่ละโปรเจกต์ใน dashboard แสดงบรรทัดที่เปลี่ยนโดย AI เป็นสัดส่วนของการเปลี่ยนแปลงบรรทัดทั้งหมดที่ระบบเห็นในช่วงวันที่เลือก ทั้ง AI, human และ Unattributed รวมกัน ถ้าไม่มีข้อมูลให้วัด ตัวเลขจะแสดงว่าไม่พร้อมใช้งานแทน 0% ตัวเลขนี้วัดการเปลี่ยนแปลงบรรทัด ไม่ใช่เวลาที่ประหยัดได้ ความถูกต้อง หรือคุณค่าของงาน จึงควรอ่านคู่กับ attribution coverage'
          ),
        ]),
        section('Agent ที่แก้ไฟล์นอก editor', 'outside-editor', [
          p(
            'agent ที่ทำงานบน terminal ไม่มี event ของ editor ให้ hook เมื่อ Claude Code แก้ไฟล์หกไฟล์ตอนที่ปิด VS Code อยู่ plugin ของ editor จะไม่เห็นอะไรเลย ระบบจึงใช้ agent ประจำเครื่องอ่าน transcript ในเครื่องของเครื่องมือแต่ละตัวแทน แล้วแปลง event ใหม่เป็น heartbeat ที่ระบุว่าเป็น AI'
          ),
          bullets([
            'agent ทำงานเป็น service ของผู้ใช้และตรวจ transcript ที่ยัง active เป็นระยะสั้น ๆ',
            'อ่านเฉพาะไฟล์ transcript ในเครื่อง แล้วส่งเพียงตัวระบุและจำนวนบรรทัดจากไฟล์นั้น',
            'งานที่ทำตอนปิด editor ยังถูกบันทึกด้วย attribution แบบเดียวกัน',
            'มี cursor บันทึกว่าอ่านถึงไหนแล้ว การรีสตาร์ทจึงไม่ส่ง event ซ้ำ',
          ]),
        ]),
        section('วิธีเปิดใช้งาน', 'setup', [
          p(
            'ขั้นตอนตั้งค่าใน VS Code จะตรวจว่ามี agent ตัวใดติดตั้งอยู่แล้วลง hook ให้ตัวนั้น และจะไม่แก้ config ของเครื่องมืออื่นโดยไม่ถามก่อน'
          ),
          code(
            'Command Palette: AtoAxis: Show AI Tracking Status\nCommand Palette: AtoAxis: Set Up AI Tracking\nCommand Palette: AtoAxis: Repair AI Integrations',
            'VS Code'
          ),
          p('สถานะเดียวกันนี้อ่านได้และสั่งงานได้จาก terminal เช่นกัน'),
          code(
            'wakaclock-cli ai status              # ตอนนี้ agent แต่ละตัวอยู่ในสถานะใด\nwakaclock-cli ai sync --dry-run      # อ่านและแสดงผลโดยไม่ส่งและไม่เลื่อน cursor\nwakaclock-cli agent status           # service อ่าน transcript ทำงานอยู่หรือไม่',
            'Terminal'
          ),
        ]),
        section('AI metrics และ coverage', 'compare-wakatime', [
          p(
            'ระบบไม่สร้าง token usage หรือ estimated cost ขึ้นเอง จะแสดงเมื่อ provider รายงาน token และมีราคาที่มีผลใช้งานเท่านั้น หากเป็น subscription ที่ไม่มีราคายืนยัน ค่า cost จะเป็น null พร้อม coverage metadata'
          ),
          sub('coverage ในที่นี้หมายถึงอะไร'),
          bullets([
            'ยอด token แยก input, output และ cache อ่าน/เขียน เมื่อ provider รายงานมา',
            'estimated spend ต้องมีทั้งข้อมูลการใช้งานและราคาที่มีผลอยู่ ณ เวลานั้น',
            'attribution, token และ cost ต่างมีเปอร์เซ็นต์ coverage ของตัวเอง',
            'ค่าที่ไม่มีจะเป็น null พร้อม coverage ไม่ใช่เลขศูนย์ที่ดูเหมือนผลการวัด',
          ]),
        ]),
        section('ข้อมูลที่บันทึก', 'what-is-recorded', [
          bullets([
            'AI flag, ชื่อ agent และ AI lines เพิ่ม/ลบ',
            'Human keystrokes และ character counts',
            'Project, branch, language, file path และ timestamp',
          ]),
          sub('สิ่งที่ไม่เคยบันทึก'),
          bullets(['Prompt หรือ model response', 'Source file, patch หรือ transcript body']),
        ]),
        section('Privacy', 'privacy', [
          p(
            'AI attribution ใช้ pipeline แบบ metadata เดียวกับ heartbeat ปกติ ไม่มี conversation body'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: costPath,
            label: 'ติดตาม token และค่าใช้จ่าย AI',
            description: 'agent ใช้ token ไปเท่าไร และประมาณค่าใช้จ่ายเท่าไร',
          },
          {
            href: '/privacy',
            label: 'Privacy ของ heartbeat',
            description: 'fields ที่เก็บและสิ่งที่ไม่ออกจาก editor',
          },
          {
            href: '/developer-analytics',
            label: 'Developer analytics',
            description: 'metrics รายวันของ AI, human และ unattributed',
          },
          {
            href: '/docs/getting-started',
            label: 'เริ่มต้นใช้งาน',
            description: 'เชื่อม editor ก่อนส่ง activity',
          },
        ]),
      ],
      faq: faq('คำถามที่พบบ่อยเรื่อง AI tracking', [
        {
          question: 'AI coding activity คืออะไร?',
          answer:
            'การแยกงานที่มี AI ช่วยออกจากเวลาและ keystrokes ของมนุษย์โดยใช้ metadata ที่ client รายงาน',
        },
        {
          question: 'รองรับ Claude Code, Codex, Gemini, Kilo Code และ Kimi Code CLI หรือไม่?',
          answer: 'มี bundled hooks สำหรับทั้งห้ารายการ ส่วน Cursor/Copilot ต้องมี adapter',
        },
        {
          question: 'เก็บ prompt หรือ response หรือไม่?',
          answer: 'ไม่เก็บ schema มีเฉพาะ identifiers และ counts',
        },
        {
          question: 'token และ cost แสดงหรือไม่?',
          answer:
            'แสดงเมื่อ provider รายงาน tokens และมีราคาที่มีผลใช้งานชัดเจน มิฉะนั้นเป็น unknown',
        },
        {
          question: 'ดูได้ไหมว่า AI เขียนโค้ดกี่เปอร์เซ็นต์?',
          answer: `ได้ ${SITE_NAME} แสดงสัดส่วนบรรทัดที่เปลี่ยนโดย AI เทียบกับการเปลี่ยนแปลงบรรทัดทั้งหมดในแต่ละโปรเจกต์ พร้อมยอด human, Unattributed และ attribution coverage ตัวเลขนี้วัดการเปลี่ยนแปลงบรรทัด ไม่ใช่เวลาที่ประหยัดหรือคุณภาพโค้ด`,
        },
        {
          question: 'กิจกรรมที่พิสูจน์ไม่ได้ถูกนับเป็นอะไร?',
          answer: 'จัดเป็น Unattributed ไม่เดาเป็น Human',
        },
        {
          question: 'นำเข้าจาก WakaTime ได้หรือไม่?',
          answer: 'ได้ heartbeat ที่มี AI category จะคง attribution ไว้',
        },
      ]),
    }
  ),

  ...integrations,
  ...guides,
  ...costs,
  '/docs/ai-attribution-and-coverage': local(
    {
      metadataTitle: 'AtoAxis AI attribution and coverage',
      description:
        'Understand how AtoAxis separates AI, human and Unattributed line changes and reports the evidence coverage behind each total.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'Docs', path: '/docs' },
        { name: 'AI attribution and coverage', path: '/docs/ai-attribution-and-coverage' },
      ],
      title: 'AtoAxis AI attribution and coverage',
      lead: 'AtoAxis keeps AI, human and Unattributed changes separate. Coverage tells you how much of the observed change set has evidence instead of turning uncertainty into a confident zero.',
      sections: [
        section('The three attribution buckets', 'buckets', [
          bullets([
            'AI: a hook or client explicitly marks the activity as AI-assisted and can provide an agent name and line counts.',
            'Human: the editor reports hand-typed keystrokes or characters and the corresponding measured changes.',
            'Unattributed: the system has observed a change but cannot prove which source produced it.',
          ]),
          p(
            'The buckets are mutually exclusive in the canonical totals. Unattributed is evidence that is missing, not a synonym for human work and not a reason to guess.'
          ),
        ]),
        section('Where evidence comes from', 'evidence', [
          p(
            'AI attribution comes from explicit fields supplied by a supported hook or client, such as an agent name, is_ai_generated flag and line counts. Human attribution uses editor activity fields such as keystrokes and characters. A compatible editor can send time without sending every attribution field, so missing fields remain visible.'
          ),
          code(attributionExample, 'Illustrative heartbeat fields'),
        ]),
        section('What coverage means', 'coverage', [
          p(
            'Line coverage is calculated from the same canonical totals: attributed AI and human line changes divided by attributed plus Unattributed line changes. The response also exposes the denominators and an explicit status. With no activity, the percentage is unavailable rather than a misleading 0%.'
          ),
          code(
            'Illustrative change set: 40 AI + 35 human + 25 Unattributed = 100 lines\nAttributed line coverage: (40 + 35) / 100 = 75%',
            'Worked example — not customer data'
          ),
          p(
            'Data coverage is a separate question from the AI share. A result can have a high AI percentage among known lines while still having incomplete evidence for the whole period. Read both the line totals and the coverage status.'
          ),
        ]),
        section('How to compare agents', 'compare', [
          bullets([
            'Compare agents only over the same date range, project filters and evidence status.',
            'Check whether a tool has a bundled hook or a provider-specific adapter before expecting automatic attribution.',
            'Do not treat line counts as correctness, maintainability, time saved or business value.',
            'Keep Unattributed visible when a tool reports activity without attribution metadata.',
          ]),
        ]),
        section('Privacy boundary', 'privacy', [
          p(
            'Attribution carries labels, identifiers and numeric counts. It does not require sending source code, prompts or AI response text. Provider usage can add token metadata, but the text of the transcript remains outside the usage event.'
          ),
        ]),
        section('Review and verification', 'review', [
          p(
            'Use the AI coding tracker page for supported hooks and the dashboard analytics response for the denominators behind a result. Review owner: AtoAxis product team. Last reviewed: 20 September 2026.'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: trackerPath,
            label: 'AI coding activity tracking',
            description: 'Supported hooks and attribution limits',
          },
          {
            href: costPath,
            label: 'AI cost and token tracking',
            description: 'Usage fields and estimated cost coverage',
          },
          {
            href: '/privacy',
            label: 'Privacy and data collection',
            description: 'The heartbeat payload boundary',
          },
        ]),
      ],
      faq: faq('AI attribution FAQ', [
        {
          question: 'Does Unattributed mean human?',
          answer:
            'No. Unattributed means the available evidence cannot establish AI or human attribution.',
        },
        {
          question: 'How is line coverage calculated?',
          answer:
            'Attributed AI and human line changes are divided by attributed plus Unattributed line changes from the canonical totals.',
        },
        {
          question: 'Can AtoAxis infer AI activity from line count alone?',
          answer:
            'No. AI attribution requires explicit metadata from a supported hook or client; unsupported evidence stays Unattributed.',
        },
        {
          question: 'Are prompts stored for attribution?',
          answer:
            'No. Attribution uses labels, identifiers and counts, not prompt or response text.',
        },
      ]),
    },
    {
      metadataTitle: 'AtoAxis แยก AI attribution และ coverage อย่างไร',
      description:
        'ดูว่า AtoAxis แยกการเปลี่ยนแปลงโค้ดเป็น AI, human และ Unattributed อย่างไร พร้อม coverage ของหลักฐานเบื้องหลังทุกยอด เพื่อไม่ให้งานที่ไม่มีหลักฐานถูกนับผิด',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'เอกสาร', path: '/docs' },
        { name: 'AI attribution และ coverage', path: '/docs/ai-attribution-and-coverage' },
      ],
      title: 'AtoAxis แยก AI attribution และ coverage อย่างไร',
      lead: 'AtoAxis แยกการเปลี่ยนแปลงเป็น AI, human และ Unattributed พร้อมบอก coverage ของหลักฐาน แทนการเปลี่ยนข้อมูลที่ไม่แน่ใจให้เป็นศูนย์อย่างมั่นใจเกินจริง',
      sections: [
        section('สามกลุ่มของ attribution', 'buckets', [
          bullets([
            'AI: hook หรือ client ระบุชัดว่าเป็นงานที่ AI ช่วย และอาจส่งชื่อ agent กับจำนวนบรรทัด',
            'Human: editor รายงาน keystroke หรือ character ที่พิมพ์เองและการเปลี่ยนแปลงที่วัดได้',
            'Unattributed: ระบบเห็นการเปลี่ยนแปลงแต่พิสูจน์ไม่ได้ว่าเกิดจากแหล่งใด',
          ]),
          p(
            'ยอด canonical ทำให้ทั้งสามกลุ่มไม่ทับกัน Unattributed คือหลักฐานที่ขาด ไม่ใช่คำพ้องกับ human และไม่ใช่เหตุผลให้ระบบเดา'
          ),
        ]),
        section('หลักฐานมาจากไหน', 'evidence', [
          p(
            'AI attribution มาจาก field ที่ hook หรือ client ที่รองรับส่งมาโดยตรง เช่น ชื่อ agent, is_ai_generated และ line counts ส่วน human attribution ใช้ข้อมูลกิจกรรมจาก editor เช่น keystroke และ character editor ที่รองรับ protocol อาจส่งเวลาได้โดยไม่ส่ง attribution ครบ field ที่ไม่มีจึงคงเป็นข้อมูลที่ขาด'
          ),
          code(attributionExample, 'field ตัวอย่าง'),
        ]),
        section('Coverage หมายถึงอะไร', 'coverage', [
          p(
            'Line coverage คำนวณจากยอด canonical ชุดเดียวกัน คือ line change ของ AI และ human ที่มีหลักฐาน หารด้วยยอดที่มีหลักฐานรวมกับ Unattributed response ยังแสดง denominator และ status และถ้าไม่มี activity จะไม่สร้างเปอร์เซ็นต์ 0% ปลอม'
          ),
          code(
            'ตัวอย่างสมมติ: AI 40 + human 35 + Unattributed 25 = 100 บรรทัด\nline coverage: (40 + 35) / 100 = 75%',
            'ตัวอย่าง ไม่ใช่ข้อมูลลูกค้า'
          ),
          p(
            'AI share ในบรรทัดที่รู้ กับ coverage ของหลักฐานทั้งช่วงเวลาเป็นคนละเรื่อง จึงควรอ่านทั้งยอดและ status'
          ),
        ]),
        section('เปรียบเทียบ agent อย่างไร', 'compare', [
          bullets([
            'ใช้ช่วงเวลาและ filter project เดียวกันก่อนเทียบ agent',
            'ตรวจว่าเครื่องมือมี bundled hook หรือ adapter เฉพาะ provider ก่อนคาดหวัง attribution อัตโนมัติ',
            'อย่าแปลจำนวนบรรทัดเป็นความถูกต้อง คุณภาพ เวลาที่ประหยัด หรือคุณค่าทางธุรกิจ',
            'เก็บ Unattributed ให้เห็นเมื่อเครื่องมือส่ง activity แต่ไม่มี metadata ของ attribution',
          ]),
        ]),
        section('ขอบเขตความเป็นส่วนตัว', 'privacy', [
          p(
            'Attribution ส่ง label, identifier และจำนวน ไม่ต้องส่ง source code, prompt หรือข้อความตอบของ AI Provider usage อาจเพิ่ม token metadata แต่ไม่ส่งข้อความ transcript'
          ),
        ]),
        section('ทบทวนและตรวจสอบ', 'review', [
          p(
            'ดูหน้าติดตาม AI coding activity สำหรับ hook ที่รองรับ และดู denominator ใน dashboard analytics เมื่อต้องการตรวจยอด ผู้ทบทวน: ทีมผลิตภัณฑ์ AtoAxis อัปเดตล่าสุด: 20 กันยายน 2026'
          ),
        ]),
      ],
      related: [
        related([
          {
            href: trackerPath,
            label: 'ติดตาม AI coding activity',
            description: 'hook ที่รองรับและข้อจำกัดของ attribution',
          },
          {
            href: costPath,
            label: 'ติดตาม token และค่าใช้จ่าย AI',
            description: 'field ของ usage และ coverage ของค่าใช้จ่าย',
          },
          {
            href: '/privacy',
            label: 'Privacy และข้อมูลที่เก็บ',
            description: 'ขอบเขตข้อมูลใน heartbeat',
          },
        ]),
      ],
      faq: faq('คำถามเรื่อง AI attribution', [
        {
          question: 'Unattributed แปลว่า human หรือไม่?',
          answer: 'ไม่ หมายถึงหลักฐานที่มีอยู่ยังยืนยันไม่ได้ว่าเป็น AI หรือ human',
        },
        {
          question: 'Line coverage คำนวณอย่างไร?',
          answer:
            'นำ line change ของ AI และ human ที่มีหลักฐานหารด้วยยอดดังกล่าวรวมกับ Unattributed จาก canonical totals',
        },
        {
          question: 'AtoAxis เดา AI จากจำนวนบรรทัดได้หรือไม่?',
          answer:
            'ไม่ได้ ต้องมี metadata จาก hook หรือ client ที่รองรับ หากไม่มีหลักฐานจะเป็น Unattributed',
        },
        {
          question: 'ต้องเก็บ prompt เพื่อทำ attribution หรือไม่?',
          answer: 'ไม่ ใช้ label, identifier และ counts โดยไม่เก็บ prompt หรือ response text',
        },
      ]),
    }
  ),

  ...methodology,
};
