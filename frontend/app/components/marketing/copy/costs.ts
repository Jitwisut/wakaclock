import { SITE_NAME } from '@/lib/seo/site';

import { bullets, code, faq, local, p, related, section, sub } from './model';

const analyticsPath = '/developer-analytics';
const analyticsTitle = 'Developer analytics';

export const costs = {
  '/ai-cost-tracking': local(
    {
      metadataTitle: 'AI Coding Cost and Token Usage Tracking',
      description:
        'Track token usage and estimated AI cost per project for Claude Code, Codex CLI and other agents. Unknown prices stay unknown instead of zero.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'AI cost tracking', path: '/ai-cost-tracking' },
      ],
      title: 'AI coding cost and token tracking',
      lead: `${SITE_NAME} records how many tokens your coding agents consume and what that usage is estimated to cost, broken down by project and by day. Input, output and cache tokens are kept apart, prices are versioned and effective-dated, and any figure that cannot be derived from reported usage and a known price is returned as unknown rather than as zero.`,
      sections: [
        section('What AI cost tracking measures', 'what-is', [
          p(
            'A coding agent bills on tokens, not on the time you spent watching it work. Duration answers “how long was this session”; token usage answers “what did this session consume”. Both are recorded here, on the same timeline, so a project can be read as time spent and as spend incurred.'
          ),
          sub('The four token classes'),
          bullets([
            'Input tokens: what was sent to the model',
            'Output tokens: what the model generated',
            'Cache read tokens: prompt content served from cache, billed at a lower rate',
            'Cache write tokens: content written into the cache, billed at a higher rate',
          ]),
          p(
            'They are stored separately because they are priced separately. Collapsing them into one number makes a cache-heavy session look identical to one that re-sent its whole context, and those two sessions do not cost the same.'
          ),
        ]),
        section('How usage reaches your account', 'how', [
          p(
            'Usage events arrive on a dedicated endpoint that carries identifiers and counts only. There is no prompt, response, patch, file path or source-code field in the payload.'
          ),
          code(
            '[\n  {\n    "usage_event_id": "msg_01ExampleProviderMessageId",\n    "ai_session_id": "your-session-id",\n    "occurred_at": "2026-08-23T04:15:00Z",\n    "agent": "claude-code",\n    "provider": "anthropic",\n    "model": "your-model-name",\n    "prompt_count": 1,\n    "input_tokens": 18450,\n    "output_tokens": 1220,\n    "cache_read_tokens": 96300,\n    "cache_write_tokens": 4100,\n    "token_source": "reported"\n  }\n]',
            'POST /api/v1/ai/usage'
          ),
          p(
            'Events are keyed by the provider’s own message id, so replaying a transcript cannot double-count a session. Bundled hooks read this from each agent’s local transcript; you can also post it from your own wrapper.'
          ),
        ]),
        section('Track Claude Code token usage and other agents', 'agents', [
          bullets([
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI have bundled hooks that read their local transcripts',
            'Any other tool can post to the same endpoint directly',
            'Cursor and Copilot need a provider-specific adapter before their usage can be attributed',
          ]),
          p(
            'A tool with no hook and no adapter is not reported as zero usage. It is simply absent, and the coverage figures show how much of the period that absence accounts for.'
          ),
        ]),
        section('How estimated cost is calculated', 'pricing', [
          p(
            'Cost is derived, never guessed. Each provider and model pair has price rows with an effective window, so an event is priced with the rate that was actually in force when it happened rather than with today’s rate.'
          ),
          sub('The rules that keep the number honest'),
          bullets([
            'Pricing is selected by provider and model together, never by model name alone — two providers can publish the same model label at different rates',
            'Each price row carries an effective-from date and a version, so a repricing does not silently rewrite last month',
            'Amounts are held in micro-USD to avoid rounding drift across millions of events',
            'An unknown provider or model produces an unknown cost, not a cost of zero',
          ]),
          p(
            'The shipped catalogue covers Anthropic list prices. Usage from a provider with no price row still reports its tokens — you keep the consumption figure and lose only the money figure.'
          ),
        ]),
        section('Claude Code cost per project, alongside every agent', 'per-project', [
          p(
            'Usage events carry the agent’s workspace context, reduced to a project name before it leaves your machine, so spend can be grouped the same way coding time is.'
          ),
          sub('When an event has no explicit project'),
          bullets([
            'If every other event in that session belongs to one project, the event inherits it',
            'If the session touched more than one project, the event stays unattributed rather than being copied into all of them',
          ]),
          p(
            'The second rule is why a project total can be lower than the account total. Splitting an ambiguous session across projects would make every project look more expensive than it was, and there would be no way to tell which part was invented.'
          ),
        ]),
        section('Coverage instead of false precision', 'coverage', [
          p(
            'Attribution, tokens and estimated spend each carry their own coverage percentage, and a value that cannot be derived is returned as null with that coverage attached.'
          ),
          code(
            '{\n  "tokens":          { "total": 1204300, "coverage_percent": 92.4 },\n  "estimated_spend": { "amount_microusd": 3184500, "coverage_percent": 74.1, "currency": "USD" },\n  "coverage":        { "attribution_percent": 88.0, "token_percent": 92.4, "cost_percent": 74.1 }\n}',
            'GET /api/v1/dashboard/analytics'
          ),
          p(
            'A dashboard that renders an unknown as 0 is telling you something it does not know. Reading “74% priced” tells you how far to trust the total, and a subscription plan that never exposes per-call pricing is visibly out of scope rather than quietly counted as free.'
          ),
        ]),
        section('What is never collected', 'privacy', [
          bullets([
            'Prompts, model responses and conversation transcripts',
            'Source file contents and patches',
            'Absolute paths — only the final directory name is used as the project label',
          ]),
          p(
            'The usage stream is numeric and identifier-only by design. Prompt length is counted locally and only the character count is sent; the prompt text itself is discarded on your machine.'
          ),
        ]),
        section('Limits worth knowing', 'limits', [
          bullets([
            'Estimated cost is a list-price estimate, not an invoice, and will not match a bill that includes negotiated or subscription terms',
            'A subscription plan with no per-call pricing produces tokens without a cost figure',
            'Usage arrives only from agents with a hook or an adapter',
            'Historical events keep the price that was effective when they happened; changing the catalogue does not restate them',
          ]),
        ]),
      ],
      related: [
        related([
          {
            href: '/ai-coding-tracker',
            label: 'AI coding activity tracking',
            description: 'How AI, human and unattributed line counts are decided',
          },
          {
            href: analyticsPath,
            label: analyticsTitle,
            description: 'The metrics produced and how each is derived',
          },
          {
            href: '/privacy',
            label: 'Privacy and data collection',
            description: 'Every field stored, and everything that is never sent',
          },
        ]),
      ],
      faq: faq('AI cost and token FAQ', [
        {
          question: 'How do I track Claude Code token usage?',
          answer:
            'Turn on the bundled Claude Code hook, for example with AtoAxis: Set Up AI Tracking in VS Code. It reads Claude Code’s local transcript and posts input, output, cache read and cache write tokens per event, grouped by session, project and day.',
        },
        {
          question: 'How is the estimated cost of an AI coding session calculated?',
          answer:
            'Reported tokens are multiplied by the price that was in effect for that provider and model when the event happened. Prices are versioned and effective-dated, and an unknown provider or model yields an unknown cost rather than zero.',
        },
        {
          question: 'Can I see Claude Code cost per project?',
          answer:
            'Yes. Each project in the dashboard shows reported tokens and estimated spend summed across Claude Code and every other agent that reports usage, each with its coverage. The shipped catalogue has Anthropic list prices, so tokens from a provider without a price row show no cost rather than zero. A session spanning several projects stays unattributed instead of being copied into each.',
        },
        {
          question: 'Which coding agents report token usage?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code and Kimi Code CLI have bundled hooks. Any other tool can post to the same endpoint. Cursor and Copilot need a provider-specific adapter first.',
        },
        {
          question: 'Will the estimate match my provider invoice?',
          answer:
            'No. It is a list-price estimate from reported usage. Negotiated rates, subscription bundles and provider-side adjustments are not visible to it, which is why coverage is reported alongside every total.',
        },
        {
          question: 'Are prompts or responses stored to calculate cost?',
          answer:
            'No. The usage stream carries identifiers and numeric counts only. Prompt length is counted on your machine and the text is discarded.',
        },
      ]),
    },
    {
      metadataTitle: 'ติดตาม Token และค่าใช้จ่าย AI Coding',
      description:
        'ติดตาม token และค่าใช้จ่าย AI โดยประมาณแยกตามโปรเจกต์ สำหรับ Claude Code, Codex CLI และ agent อื่น ราคาที่ไม่รู้จะแสดงเป็น unknown ไม่ใช่ศูนย์',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'ติดตามค่าใช้จ่าย AI', path: '/ai-cost-tracking' },
      ],
      title: 'ติดตาม token และค่าใช้จ่าย AI coding',
      lead: `${SITE_NAME} บันทึกว่า coding agent ของคุณใช้ token ไปเท่าไร และประมาณค่าใช้จ่ายเท่าไร แยกตามโปรเจกต์และรายวัน โดยแยก input, output และ cache token ออกจากกัน ราคามีเวอร์ชันและช่วงเวลาที่มีผลกำกับ ส่วนตัวเลขที่คำนวณจาก usage และราคาที่รู้ไม่ได้ จะรายงานว่าไม่ทราบ ไม่ใช่ศูนย์`,
      sections: [
        section('วัดอะไรบ้าง', 'what-is', [
          p(
            'coding agent คิดเงินตาม token ไม่ใช่ตามเวลาที่คุณนั่งดูมันทำงาน เวลาตอบคำถามว่า session นี้นานแค่ไหน ส่วน token ตอบว่า session นี้ใช้ทรัพยากรไปเท่าไร ทั้งสองอยู่บน timeline เดียวกัน'
          ),
          sub('token สี่ประเภท'),
          bullets([
            'Input token: สิ่งที่ส่งเข้า model',
            'Output token: สิ่งที่ model สร้างออกมา',
            'Cache read token: เนื้อหา prompt ที่อ่านจาก cache คิดราคาถูกกว่า',
            'Cache write token: เนื้อหาที่เขียนลง cache คิดราคาแพงกว่า',
          ]),
          p(
            'ที่แยกเก็บเพราะคิดราคาต่างกัน ถ้ายุบเป็นตัวเลขเดียว session ที่ใช้ cache หนักจะดูเหมือน session ที่ส่ง context ใหม่ทั้งก้อน ซึ่งราคาไม่เท่ากัน'
          ),
        ]),
        section('usage เข้ามาอย่างไร', 'how', [
          p(
            'usage event ส่งเข้า endpoint เฉพาะที่มีเฉพาะ identifier และตัวเลข ไม่มีฟิลด์สำหรับ prompt, response, patch, file path หรือ source code'
          ),
          code(
            '[\n  {\n    "usage_event_id": "msg_01ExampleProviderMessageId",\n    "ai_session_id": "your-session-id",\n    "occurred_at": "2026-08-23T04:15:00Z",\n    "agent": "claude-code",\n    "provider": "anthropic",\n    "model": "your-model-name",\n    "prompt_count": 1,\n    "input_tokens": 18450,\n    "output_tokens": 1220,\n    "cache_read_tokens": 96300,\n    "cache_write_tokens": 4100,\n    "token_source": "reported"\n  }\n]',
            'POST /api/v1/ai/usage'
          ),
          p(
            'event ใช้ message id ของ provider เป็นคีย์ ส่งซ้ำจึงนับซ้ำไม่ได้ bundled hook อ่านจาก transcript ในเครื่องคุณเอง หรือจะเขียน wrapper ส่งเองก็ได้'
          ),
        ]),
        section('ติดตาม token usage ของ Claude Code และ agent อื่น', 'agents', [
          bullets([
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI มี bundled hook อ่าน transcript ในเครื่อง',
            'เครื่องมืออื่นส่งเข้า endpoint เดียวกันได้โดยตรง',
            'Cursor และ Copilot ต้องมี adapter เฉพาะของ provider ก่อน',
          ]),
          p(
            'เครื่องมือที่ยังไม่มี hook จะไม่ถูกรายงานเป็นศูนย์ แต่จะไม่มีข้อมูล และตัวเลข coverage จะบอกว่าช่วงนั้นขาดไปเท่าไร'
          ),
        ]),
        section('คำนวณค่าใช้จ่ายอย่างไร', 'pricing', [
          p(
            'ค่าใช้จ่ายมาจากการคำนวณ ไม่ใช่การเดา แต่ละคู่ provider กับ model มีแถวราคาพร้อมช่วงเวลาที่มีผล event จึงคิดด้วยราคา ณ เวลานั้น ไม่ใช่ราคาวันนี้'
          ),
          sub('กฎที่ทำให้ตัวเลขน่าเชื่อถือ'),
          bullets([
            'เลือกราคาจาก provider คู่กับ model เสมอ ไม่เคยใช้ชื่อ model อย่างเดียว เพราะสอง provider อาจตั้งชื่อซ้ำกันแต่คิดราคาต่างกัน',
            'แต่ละแถวราคามีวันเริ่มมีผลและเวอร์ชัน การปรับราคาจึงไม่ไปเขียนทับเดือนที่แล้ว',
            'เก็บมูลค่าเป็น micro-USD เพื่อไม่ให้เกิด rounding drift เมื่อมี event หลายล้านรายการ',
            'provider หรือ model ที่ไม่รู้จัก จะได้ต้นทุนว่า “ไม่ทราบ” ไม่ใช่ ศูนย์',
          ]),
          p(
            'ชุดราคาที่ให้มาครอบราคา list price ของ Anthropic การใช้งานจาก provider ที่ยังไม่มีแถวราคายังรายงาน token ตามปกติ ขาดไปเฉพาะตัวเลขค่าใช้จ่าย'
          ),
        ]),
        section('ค่าใช้จ่าย Claude Code แยกตามโปรเจกต์ รวมกับทุก agent', 'per-project', [
          p(
            'usage event นำ workspace context ของ agent มาด้วย โดยย่อเหลือเพียงชื่อโปรเจกต์ก่อนออกจากเครื่อง จึงจัดกลุ่มค่าใช้จ่ายได้แบบเดียวกับ coding time'
          ),
          sub('เมื่อ event ไม่ระบุโปรเจกต์'),
          bullets([
            'ถ้าทุก event ใน session นั้นอยู่โปรเจกต์เดียว event นั้นจะสืบโปรเจกต์นั้น',
            'ถ้า session แตะหลายโปรเจกต์ event จะคงเป็น unattributed แทนที่จะคัดลอกไปทุกโปรเจกต์',
          ]),
          p(
            'กฎข้อสองคือเหตุผลที่ยอดรวมรายโปรเจกต์อาจน้อยกว่ายอดรวมของบัญชี การกระจาย session ที่คลุมเครือไปทุกโปรเจกต์จะทำให้ทุกโปรเจกต์ดูแพงเกินจริง และแยกไม่ออกว่าส่วนไหนถูกเดาขึ้นมา'
          ),
        ]),
        section('coverage แทนความแม่นยำเทียม', 'coverage', [
          p(
            'attribution, token และค่าใช้จ่ายมี coverage ของตัวเอง ส่วนค่าที่คำนวณไม่ได้จะเป็น null พร้อม coverage กำกับ'
          ),
          code(
            '{\n  "tokens":          { "total": 1204300, "coverage_percent": 92.4 },\n  "estimated_spend": { "amount_microusd": 3184500, "coverage_percent": 74.1, "currency": "USD" },\n  "coverage":        { "attribution_percent": 88.0, "token_percent": 92.4, "cost_percent": 74.1 }\n}',
            'GET /api/v1/dashboard/analytics'
          ),
          p(
            'dashboard ที่แสดงค่าที่ไม่รู้เป็น 0 คือการบอกสิ่งที่มันไม่รู้ การเห็นว่า “คิดราคาได้ 74%” บอกได้ว่าควรเชื่อตัวเลขรวมแค่ไหน และแพ็กเกจ subscription ที่ไม่เปิดราคาต่อครั้งจะอยู่นอกขอบเขตอย่างชัดเจน ไม่ถูกนับเงียบ ๆ ว่าฟรี'
          ),
        ]),
        section('สิ่งที่ไม่เก็บ', 'privacy', [
          bullets([
            'prompt, คำตอบของ model และ transcript ของบทสนทนา',
            'เนื้อหาไฟล์ source และ patch',
            'absolute path — ใช้เฉพาะชื่อโฟลเดอร์สุดท้ายเป็นชื่อโปรเจกต์',
          ]),
          p(
            'usage stream ออกแบบมาให้มีเฉพาะตัวเลขและ identifier ความยาว prompt ถูกนับในเครื่องคุณและส่งมาเฉพาะตัวเลข ส่วนตัวข้อความถูกทิ้งไป'
          ),
        ]),
        section('ข้อจำกัดที่ควรรู้', 'limits', [
          bullets([
            'ค่าใช้จ่ายเป็นการประมาณจาก list price ไม่ใช่ใบแจ้งหนี้ จึงไม่ตรงกับราคาที่ต่อรองไว้หรือแพ็กเกจ subscription',
            'แพ็กเกจ subscription ที่ไม่เปิดราคาต่อครั้งจะได้ token แต่ไม่ได้ค่าใช้จ่าย',
            'usage มาจาก agent ที่มี hook หรือ adapter เท่านั้น',
            'event เก่าเก็บราคา ณ เวลาที่เกิด การแก้ชุดราคาไม่ย้อนกลับไปแก้ของเดิม',
          ]),
        ]),
      ],
      related: [
        related([
          {
            href: '/ai-coding-tracker',
            label: 'ติดตาม AI coding activity',
            description: 'วิธีแยก AI, human และ unattributed',
          },
          {
            href: analyticsPath,
            label: analyticsTitle,
            description: 'metrics ที่มีและวิธีคำนวณ',
          },
          {
            href: '/privacy',
            label: 'Privacy และการเก็บข้อมูล',
            description: 'ทุก field ที่เก็บ และสิ่งที่ไม่เคยส่ง',
          },
        ]),
      ],
      faq: faq('คำถามที่พบบ่อยเรื่อง token และค่าใช้จ่าย AI', [
        {
          question: 'ติดตาม token usage ของ Claude Code อย่างไร?',
          answer:
            'เปิด bundled hook ของ Claude Code เช่นผ่านคำสั่ง AtoAxis: Set Up AI Tracking ใน VS Code แล้ว hook จะอ่าน transcript ของ Claude Code ในเครื่องและส่ง input, output, cache read และ cache write token แยกตาม session โปรเจกต์และวัน',
        },
        {
          question: 'คำนวณค่าใช้จ่ายของ AI coding session อย่างไร?',
          answer:
            'นำ token ที่ provider รายงานมาคูณกับราคาที่มีผล ณ เวลาที่ event เกิด ราคามีเวอร์ชันและช่วงเวลา หากไม่รู้จัก provider หรือ model จะตอบว่าไม่ทราบ ไม่ใช่ 0',
        },
        {
          question: 'ดูค่าใช้จ่าย Claude Code แยกตามโปรเจกต์ได้หรือไม่?',
          answer:
            'ได้ แต่ละโปรเจกต์ใน dashboard แสดง token ที่รายงานและค่าใช้จ่ายโดยประมาณ รวมจาก Claude Code และ agent อื่นที่รายงาน usage พร้อม coverage ราคาที่มีมาให้ครอบคลุม list price ของ Anthropic ดังนั้น token จาก provider ที่ไม่มีราคาจะไม่แสดงค่าใช้จ่าย แทนที่จะเป็นศูนย์ ส่วน session ที่แตะหลายโปรเจกต์จะคงเป็น unattributed แทนการคัดลอกไปทุกโปรเจกต์',
        },
        {
          question: 'agent ใดบ้างที่รายงาน token ได้?',
          answer:
            'Claude Code, Codex CLI, Gemini CLI, Kilo Code และ Kimi Code CLI มี bundled hook เครื่องมืออื่นส่งเข้า endpoint เดียวกันได้ ส่วน Cursor และ Copilot ต้องมี adapter ก่อน',
        },
        {
          question: 'ตัวเลขจะตรงกับบิลจาก provider หรือไม่?',
          answer:
            'ไม่ตรง เป็นการประมาณจาก list price และ usage ที่รายงานมา ราคาที่ต่อรองไว้ แพ็กเกจ และการปรับฝั่ง provider มองไม่เห็น จึงต้องดู coverage ควบคู่เสมอ',
        },
        {
          question: 'ต้องเก็บ prompt หรือ response เพื่อคำนวณค่าใช้จ่ายหรือไม่?',
          answer:
            'ไม่ต้อง usage stream มีเฉพาะ identifier และตัวเลข ความยาว prompt นับในเครื่องแล้วทิ้งข้อความ',
        },
      ]),
    }
  ),

  '/docs/how-coding-time-is-calculated': local(
    {
      metadataTitle: 'How AtoAxis calculates coding time',
      description:
        'Learn how AtoAxis turns editor heartbeats into duration blocks, bridges short idle gaps and leaves long or trailing gaps uncounted.',
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'Docs', path: '/docs' },
        { name: 'How coding time is calculated', path: '/docs/how-coding-time-is-calculated' },
      ],
      title: 'How AtoAxis calculates coding time',
      lead: 'AtoAxis derives coding time from editor heartbeats. Nearby evidence becomes a duration block; a long or trailing gap stays outside the total.',
      howTo: {
        name: 'Calculate coding time from editor heartbeats',
        description: 'Follow the data path from a heartbeat to a duration total.',
      },
      sections: [
        section('What a heartbeat proves', 'inputs', [
          p(
            'A heartbeat is an event from a connected editor. It can include a timestamp, file and project metadata, branch, language, editor and activity counts. It describes observed editor activity; it does not prove that every minute spent planning, reading or talking produced coding time.'
          ),
          bullets([
            'The timestamp places the event on the account timeline.',
            'Metadata lets the same interval be filtered by project, language, branch or editor.',
            'Counts and attribution fields remain separate from the duration calculation.',
          ]),
        ]),
        section('From events to duration blocks', 'blocks', [
          p(
            'AtoAxis canonicalises overlapping evidence first, then orders the remaining intervals. The duration of a block is the union of its intervals, so two sources cannot count the same seconds twice. A single isolated event proves an instant but does not invent a long session after it.'
          ),
          code(
            '09:00 interval ───── 09:05 interval ───── 09:10 interval\n          one continuous duration block',
            'Illustrative timeline'
          ),
        ]),
        section('How idle gaps are handled', 'idle', [
          p(
            'The default human idle timeout is 15 minutes. When two proven intervals are separated by a positive gap no longer than that timeout, the gap is bridged to the earlier interval, matching the WakaTime-compatible session model. A gap longer than the configured timeout closes the block. The timeout is configurable per deployment, so the deployed setting is the source of truth.'
          ),
          bullets([
            'A short gap between two real events can be included in the earlier block.',
            'A gap longer than the timeout starts a new block instead of padding the old one.',
            'Time after the final event is never added just because the session was once active.',
            'Agent activity can use its own timeout when that deployment enables the split timeline.',
          ]),
        ]),
        section('Worked example', 'example', [
          p(
            'Illustrative example, not customer data: suppose an interval ends at 09:00 and the next begins at 09:10. With the default 15-minute timeout, that 10-minute gap is bridged. If the next interval begins at 09:30, the 20-minute gap is too long, so the first block ends and a second block begins. Time after the final interval remains uncounted.'
          ),
          code(
            '09:00 ──(10 min gap)── 09:10    bridged\n09:10 ──(20 min gap)── 09:30    new block',
            'Worked example'
          ),
          p(
            'The arithmetic explains the rule, not a promise about a particular dashboard total. Check the timeline and its interval evidence when a total looks surprising.'
          ),
        ]),
        section('How to read the result', 'interpretation', [
          bullets([
            'Coding time is observed editor activity, not all time spent on a task.',
            'A duration total does not measure code quality, value, focus or productivity.',
            'Use project, language, branch and editor filters to find which evidence produced a total.',
            'Compare the duration with the activity timeline and coverage fields before drawing a conclusion.',
          ]),
        ]),
        section('Verify your first total', 'verify', [
          p(
            'Connect one editor, run wakaclock-cli status, make a small change and wait for the first heartbeat. The dashboard timeline should show the event and the Overview page should use the same duration model. If it does not, check the API key, server URL and local queue before adding another client.'
          ),
          p('Review owner: AtoAxis product team. Last reviewed: 20 September 2026.'),
        ]),
      ],
      related: [
        related([
          {
            href: '/docs/getting-started',
            label: 'Getting started',
            description: 'Connect an editor and verify a first heartbeat',
          },
          {
            href: analyticsPath,
            label: analyticsTitle,
            description: 'See the metrics and filters built on this timeline',
          },
          {
            href: '/privacy',
            label: 'Privacy and data collection',
            description: 'Review the fields a heartbeat can carry',
          },
        ]),
      ],
      faq: faq('Coding time FAQ', [
        {
          question: 'Does AtoAxis count time after my last heartbeat?',
          answer:
            'No. A trailing gap after the final observed event is not added to the duration total.',
        },
        {
          question: 'What is the default idle timeout?',
          answer:
            'The default human timeout is 15 minutes. A deployment can configure it, so check the deployed setting when comparing totals.',
        },
        {
          question: 'Does a heartbeat include my source code?',
          answer:
            'No. Heartbeats carry activity metadata and counts; source code, prompts and responses are outside the payload.',
        },
        {
          question: 'Is coding time a productivity score?',
          answer:
            'No. It is a record of observed editor activity and should be read with its limits and coverage.',
        },
      ]),
    },
    {
      metadataTitle: 'AtoAxis คำนวณเวลาการเขียนโค้ดอย่างไร',
      description:
        'ดูวิธีที่ AtoAxis เปลี่ยน editor heartbeat เป็นช่วงเวลา เชื่อมช่วงว่างสั้น และไม่นับช่วงว่างยาวหรือเวลาหลัง heartbeat สุดท้าย',
      breadcrumbs: [
        { name: 'หน้าหลัก', path: '/' },
        { name: 'เอกสาร', path: '/docs' },
        { name: 'วิธีคำนวณเวลาการเขียนโค้ด', path: '/docs/how-coding-time-is-calculated' },
      ],
      title: 'AtoAxis คำนวณเวลาการเขียนโค้ดอย่างไร',
      lead: 'AtoAxis คำนวณเวลาจาก editor heartbeat หลักฐานที่อยู่ใกล้กันจะรวมเป็นช่วงเวลา ส่วนช่วงว่างยาวหรือหลังเหตุการณ์สุดท้ายจะไม่ถูกเติมเข้าไป',
      howTo: {
        name: 'คำนวณเวลาจาก editor heartbeat',
        description: 'ตามเส้นทางข้อมูลตั้งแต่ heartbeat ไปจนถึงยอดเวลาที่แสดง',
      },
      sections: [
        section('Heartbeat ยืนยันอะไร', 'inputs', [
          p(
            'Heartbeat คือ event จาก editor ที่เชื่อมต่ออยู่ อาจมีเวลา file และ project metadata, branch, language, editor และ activity counts ข้อมูลนี้ยืนยันกิจกรรมที่ editor สังเกตได้ ไม่ได้หมายความว่าเวลาวางแผน อ่าน หรือประชุมทุกนาทีจะกลายเป็น coding time'
          ),
          bullets([
            'เวลาใน event วางกิจกรรมบน timeline ของบัญชี',
            'Metadata ทำให้กรองตาม project, language, branch หรือ editor ได้',
            'Counts และ attribution แยกจากการคำนวณ duration',
          ]),
        ]),
        section('จาก event เป็น duration block', 'blocks', [
          p(
            'AtoAxis รวมหลักฐานที่ทับซ้อนกันก่อน แล้วเรียง interval ที่เหลือ ระยะเวลาของ block คือ union ของ interval จึงไม่นับวินาทีซ้ำจากหลายแหล่ง event เดี่ยวพิสูจน์เพียงจุดเวลา ไม่ได้สร้าง session ยาวต่อท้ายเอง'
          ),
          code(
            '09:00 interval ───── 09:05 interval ───── 09:10 interval\n          เป็น duration block เดียวกัน',
            'Timeline ตัวอย่าง'
          ),
        ]),
        section('จัดการ idle gap อย่างไร', 'idle', [
          p(
            'ค่าเริ่มต้นของ idle timeout สำหรับกิจกรรมจากคนคือ 15 นาที หาก interval ที่พิสูจน์ได้สองช่วงมี gap ไม่เกินค่านี้ ระบบจะเชื่อม gap ให้กับ interval ก่อนหน้า ตาม session model ที่เข้ากันได้กับ WakaTime หาก gap ยาวกว่านั้น block เดิมจะจบและเริ่ม block ใหม่ ค่า timeout ปรับได้ตาม deployment จึงควรยึดค่าของระบบที่ใช้งานจริง'
          ),
          bullets([
            'gap สั้นระหว่าง event จริงอาจถูกรวมใน block ก่อนหน้า',
            'gap ยาวกว่าค่าที่ตั้งจะปิด block เดิม ไม่เติมเวลาให้',
            'หลัง event สุดท้ายจะไม่เติมเวลาเพียงเพราะ session เคย active',
            'กิจกรรมจาก agent อาจใช้ timeout แยก หาก deployment เปิด timeline แบบแยก',
          ]),
        ]),
        section('ตัวอย่างการคำนวณ', 'example', [
          p(
            'ตัวอย่างสมมติ ไม่ใช่ข้อมูลลูกค้า: interval หนึ่งจบเวลา 09:00 และช่วงถัดไปเริ่ม 09:10 เมื่อ timeout เริ่มต้นคือ 15 นาที gap 10 นาทีจึงเชื่อมกัน หากช่วงถัดไปเริ่ม 09:30 gap 20 นาทีจะยาวเกินไป block แรกจึงจบและเริ่ม block ที่สอง เวลาหลัง interval สุดท้ายไม่ถูกนับ'
          ),
          code(
            '09:00 ──(gap 10 นาที)── 09:10    เชื่อมกัน\n09:10 ──(gap 20 นาที)── 09:30    block ใหม่',
            'ตัวอย่าง'
          ),
          p(
            'ตัวเลขนี้อธิบายกติกา ไม่ใช่การรับประกันยอด dashboard ใด ๆ ให้ดู timeline และหลักฐานของ interval เมื่อยอดไม่ตรงกับความคาดหมาย'
          ),
        ]),
        section('อ่านผลลัพธ์อย่างไร', 'interpretation', [
          bullets([
            'Coding time คือกิจกรรมจาก editor ที่สังเกตได้ ไม่ใช่เวลาทั้งหมดของงาน',
            'ยอด duration ไม่ใช่คะแนนคุณภาพ คุณค่า สมาธิ หรือ productivity',
            'ใช้ filter ตาม project, language, branch และ editor เพื่อหา evidence ของยอดนั้น',
            'อ่าน timeline คู่กับ coverage ก่อนสรุปผล',
          ]),
        ]),
        section('ตรวจสอบยอดแรก', 'verify', [
          p(
            'เชื่อม editor หนึ่งตัว รัน wakaclock-cli status แก้ไฟล์เล็กน้อย และรอ heartbeat แรก หน้า timeline ควรเห็น event และหน้า Overview ควรใช้ duration model เดียวกัน หากไม่เห็น ให้ตรวจ API key, server URL และ local queue ก่อนเพิ่ม client ตัวอื่น'
          ),
          p('ผู้ทบทวน: ทีมผลิตภัณฑ์ AtoAxis อัปเดตล่าสุด: 20 กันยายน 2026'),
        ]),
      ],
      related: [
        related([
          {
            href: '/docs/getting-started',
            label: 'เริ่มต้นใช้งาน',
            description: 'เชื่อม editor และยืนยัน heartbeat แรก',
          },
          {
            href: analyticsPath,
            label: analyticsTitle,
            description: 'metric และ filter ที่สร้างจาก timeline นี้',
          },
          {
            href: '/privacy',
            label: 'Privacy และข้อมูลที่เก็บ',
            description: 'field ที่ heartbeat อาจส่ง',
          },
        ]),
      ],
      faq: faq('คำถามเรื่องการคำนวณ coding time', [
        {
          question: 'หลัง heartbeat สุดท้ายระบบนับเวลาต่อหรือไม่?',
          answer: 'ไม่ เวลาหลัง event ที่สังเกตได้สุดท้ายจะไม่ถูกเติมในยอด duration',
        },
        {
          question: 'ค่า idle timeout เริ่มต้นเท่าไร?',
          answer:
            'ค่าเริ่มต้นของกิจกรรมจากคนคือ 15 นาที แต่ deployment ปรับได้ ให้ตรวจค่าของระบบจริง',
        },
        {
          question: 'Heartbeat ส่ง source code หรือไม่?',
          answer:
            'ไม่ ส่ง metadata และ counts ของกิจกรรม ส่วน source code, prompt และ response ไม่อยู่ใน payload',
        },
        {
          question: 'Coding time เป็น productivity score หรือไม่?',
          answer:
            'ไม่ เป็นบันทึกกิจกรรมจาก editor ที่สังเกตได้และต้องอ่านคู่กับข้อจำกัดและ coverage',
        },
      ]),
    }
  ),
};
