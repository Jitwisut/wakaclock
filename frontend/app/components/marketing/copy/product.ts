import { SIGNUP_PATH, SITE_NAME } from '@/lib/seo/site';

import { bullets, faq, local, p, related, section, sub } from './model';

const analyticsPath = '/developer-analytics';

export const teams = local(
  {
    metadataTitle: 'Coding Presence for Remote Teams — Early Access',
    description:
      'Explore AtoAxis coding presence for remote teams: opt-in prototype rooms and co-working sessions. Organisation seats and billing are still in development.',
    breadcrumbs: [
      { name: 'Home', path: '/' },
      { name: 'Teams', path: '/teams' },
    ],
    title: 'Coding presence for remote teams',
    badge: 'Prototype: live rooms work, team and org seats do not',
    lead: 'A live room that shows teammates who are actually coding, with avatars you can drag together to start a recorded co-working session. The room, invite links and sessions work today as a prototype wherever the server enables it. What is missing is the layer above them: organisations, assigned team seats and billing.',
    sections: [
      section('The problem', 'problem', [
        p(
          'Remote teams lose the ambient awareness an office gives you. Chat presence only says an app is open; it does not say whether someone is in flow or whether this is a good time to interrupt.'
        ),
      ]),
      section('Presence you cannot fake', 'how', [
        p(
          `${SITE_NAME} already receives editor heartbeats while you work. That same signal can answer whether someone is writing code without anyone setting a manual status.`
        ),
        p('A chat status reflects an open window. This reflects work.'),
      ]),
      section('How presence works', 'design', [
        sub('Rooms and invites, today'),
        p(
          'You create a room, share an invite link, and everyone who joins appears as an avatar with a working, idle or offline state derived from their own editor heartbeats.'
        ),
        sub('Dragging avatars together, today'),
        p(
          'Dragging two avatars together starts a recorded co-working session; its duration and participants land in both histories.'
        ),
        sub('Sub-teams, later'),
        p(
          'An organisation will divide assigned seats into smaller working groups, each with its own standing room. That layer is not built yet.'
        ),
      ]),
      section('What this will not be', 'principles', [
        p('Presence and surveillance are separated by design:'),
        bullets([
          'Everyone who can see the room appears in it, including owners and admins',
          'Only working, idle or offline is shown, never file paths, projects or branches',
          'Presence is opt-in and leaving a room does not leave the organisation',
          'Presence changes nothing about heartbeat storage',
        ]),
        p(
          'A room where everyone is equally visible feels like working together; an observer view is monitoring software.'
        ),
      ]),
      section('What you can use today', 'today', [
        p(
          'Individual tracking works today: coding time by project, language, branch and editor, keystroke and character counts, and complete history. The presence prototype above is also usable now wherever the server enables it, for ad-hoc rooms and invite links rather than standing team seats.'
        ),
      ]),
    ],
    related: [
      related([
        {
          href: analyticsPath,
          label: 'What is available today',
          description: 'Current metrics and how they are calculated',
        },
        {
          href: SIGNUP_PATH,
          label: `Join ${SITE_NAME} Teams early access`,
          description: 'Register interest while the prototype is developed',
        },
        {
          href: '/privacy',
          label: 'What data is collected',
          description: 'Every heartbeat field and what is never recorded',
        },
      ]),
    ],
    faq: faq('Team presence FAQ', [
      {
        question: `Can I use team features in ${SITE_NAME} today?`,
        answer: `Partly. A presence prototype with live rooms, invite links and recorded co-working sessions is usable now wherever the server enables it. Assigned team seats, sub-teams and organisation billing are still in development.`,
      },
      {
        question: 'What is coding presence?',
        answer:
          'A live avatar view derived from editor heartbeats rather than a manually selected status.',
      },
      {
        question: 'Will managers watch developers?',
        answer:
          'No. Presence is mutual and shows activity state only, never file paths, projects or branches.',
      },
      {
        question: 'How does it differ from chat tools?',
        answer:
          'It is derived from editor activity and is intended as an ambient team signal, not a chat product.',
      },
      {
        question: 'What does dragging avatars do?',
        answer: 'It records a co-working session with its duration and participants.',
      },
      {
        question: 'When is the full team version available?',
        answer:
          'There is no committed date. The presence prototype is usable now wherever it is enabled; organisation and assigned-seat support must land before it is a team product.',
      },
    ]),
  },
  {
    metadataTitle: 'Coding Presence สำหรับทีมในช่วง Early Access',
    description:
      'presence ของ AtoAxis เป็น prototype ช่วง Early Access: ห้องสดและ co-working session จาก activity ใน editor ส่วน team และ organisation seat ยังอยู่ระหว่างพัฒนา',
    breadcrumbs: [
      { name: 'หน้าหลัก', path: '/' },
      { name: 'Teams', path: '/teams' },
    ],
    title: 'Coding presence สำหรับทีม remote',
    badge: 'Prototype: ห้องสดใช้ได้ แต่ team และ org seat ยังไม่มี',
    lead: 'ห้องสดที่แสดงว่าเพื่อนร่วมทีมกำลังเขียนโค้ดจริงผ่าน avatar และลาก avatar มารวมกันเพื่อเริ่ม co-working session ที่บันทึกไว้ได้ ตัวห้อง ลิงก์เชิญ และ session ใช้งานได้แล้ววันนี้ในรูปแบบ prototype บน server ที่เปิดใช้ ส่วนที่ยังขาดคือชั้นบนของมัน คือ organisation, team seat ที่กำหนดให้ และระบบเรียกเก็บเงิน',
    sections: [
      section('ปัญหาที่ต้องการแก้', 'problem', [
        p(
          'ทีม remote ขาดการรับรู้แบบเดียวกับออฟฟิศ เช่น ใครกำลังโฟกัสอยู่หรือควรเข้าไปถามได้ไหม Chat presence บอกเพียงว่าเปิดแอป ไม่ได้บอกว่ากำลังทำงานจริง'
        ),
      ]),
      section('Presence ที่เสแสร้งไม่ได้', 'how', [
        p(
          `${SITE_NAME} รับ editor heartbeat ขณะทำงานอยู่แล้ว สัญญาณนี้ตอบได้ว่าคนกำลังเขียนโค้ดโดยไม่ต้องตั้งสถานะเอง`
        ),
        p('สถานะใน chat สะท้อนหน้าต่างที่เปิดอยู่ แต่ presence นี้สะท้อนงานจริง'),
      ]),
      section('Presence ทำงานอย่างไร', 'design', [
        sub('ห้องและลิงก์เชิญ ใช้ได้แล้ววันนี้'),
        p(
          'คุณสร้างห้อง แชร์ลิงก์เชิญ และทุกคนที่เข้าร่วมจะปรากฏเป็น avatar พร้อมสถานะ working, idle หรือ offline จาก editor heartbeat ของตัวเอง'
        ),
        sub('ลาก avatar มารวมกัน ใช้ได้แล้ววันนี้'),
        p(
          'ลาก avatar สองคนเข้าหากันเพื่อเริ่ม co-working session ที่บันทึกไว้ ระยะเวลาและสมาชิกจะเข้าไปอยู่ใน history ของทั้งสองฝ่าย'
        ),
        sub('Sub-teams ทีหลัง'),
        p(
          'องค์กรจะแบ่ง seat ที่กำหนดให้เป็นกลุ่มย่อย แต่ละกลุ่มมีห้องประจำของตัวเอง ชั้นนี้ยังไม่ได้สร้าง'
        ),
      ]),
      section('สิ่งที่ฟีเจอร์นี้จะไม่เป็น', 'principles', [
        p('เราแยก presence จาก surveillance ด้วย design ที่ชัดเจน:'),
        bullets([
          'ทุกคนที่เห็นห้องจะปรากฏตัวด้วย รวม owner และ admin',
          'แสดงเฉพาะ working, idle หรือ offline ไม่แสดง file path, project หรือ branch',
          'เป็น opt-in และออกจากห้องได้โดยไม่ออกจากองค์กร',
          'ไม่เปลี่ยนข้อมูลที่เก็บใน heartbeat',
        ]),
        p(
          'ห้องที่มองเห็นกันเท่าเทียมคือการทำงานร่วมกัน ส่วน observer view คือ monitoring software'
        ),
      ]),
      section('สิ่งที่ใช้ได้ในวันนี้', 'today', [
        p(
          'ตอนนี้ใช้ individual tracking ได้: เวลาตาม project, language, branch และ editor รวมถึง keystroke, character count และ history ครบถ้วน และ presence prototype ด้านบนก็ใช้ได้แล้วบน server ที่เปิดใช้ สำหรับห้องแบบเฉพาะกิจและลิงก์เชิญ ยังไม่ใช่ team seat ประจำ'
        ),
      ]),
    ],
    related: [
      related([
        {
          href: analyticsPath,
          label: 'สิ่งที่ใช้งานได้วันนี้',
          description: 'ดู metrics และวิธีคำนวณ',
        },
        {
          href: SIGNUP_PATH,
          label: `เข้าร่วม ${SITE_NAME} Teams early access`,
          description: 'ลงทะเบียนความสนใจระหว่างพัฒนา prototype',
        },
        {
          href: '/privacy',
          label: 'ข้อมูลที่ระบบเก็บ',
          description: 'ดู heartbeat fields และสิ่งที่ไม่ถูกบันทึก',
        },
      ]),
    ],
    faq: faq('คำถามที่พบบ่อยเรื่อง team presence', [
      {
        question: `วันนี้ใช้ฟีเจอร์ทีมของ ${SITE_NAME} ได้หรือยัง?`,
        answer: `ได้บางส่วน presence prototype ที่มีห้องสด ลิงก์เชิญ และ co-working session ที่บันทึกไว้ ใช้งานได้แล้วบน server ที่เปิดใช้ ส่วน team seat ที่กำหนดให้ sub-teams และการเรียกเก็บเงินระดับองค์กรยังอยู่ระหว่างพัฒนา`,
      },
      {
        question: 'coding presence คืออะไร?',
        answer: 'มุมมอง avatar สดที่อ้างอิง editor heartbeat ไม่ใช่สถานะที่ตั้งเอง',
      },
      {
        question: 'ผู้จัดการจะดู developer ได้หรือไม่?',
        answer:
          'ไม่ได้ แสดงเพียง working, idle หรือ offline และไม่แสดง file path, project หรือ branch',
      },
      {
        question: 'ต่างจาก chat tool อย่างไร?',
        answer: 'อ้างอิง activity ใน editor และเป็นสัญญาณสำหรับทีม ไม่ใช่ chat product',
      },
      {
        question: 'ลาก avatar จะเกิดอะไรขึ้น?',
        answer: 'เริ่ม co-working session และบันทึกระยะเวลาและสมาชิก',
      },
      {
        question: 'เวอร์ชันทีมเต็มรูปแบบเปิดใช้เมื่อไร?',
        answer:
          'ยังไม่มีวันที่ยืนยัน presence prototype ใช้ได้แล้วบน server ที่เปิดใช้ แต่ต้องมี organisation และ assigned seat ก่อนจึงจะเป็นผลิตภัณฑ์สำหรับทีม',
      },
    ]),
  }
);

export const developerAnalytics = local(
  {
    metadataTitle: 'Developer Analytics and Coding Metrics',
    description:
      'Explore AtoAxis coding analytics for time, projects, languages, branches, keystrokes and AI-attributed versus human activity.',
    breadcrumbs: [
      { name: 'Home', path: '/' },
      { name: 'Developer analytics', path: analyticsPath },
    ],
    title: 'Developer analytics and coding metrics',
    lead: `${SITE_NAME} turns editor heartbeats into total time, daily averages and breakdowns by project, language, editor, operating system and branch. Every view can be filtered and drilled into, and it also reports keystrokes, characters and AI-attributed lines.`,
    sections: [
      section('Metrics available', 'metrics', [
        sub('Time'),
        bullets([
          'Total time for today, 7 days, 30 days or a custom range',
          'Daily average, active days and best day',
          'Today’s running total and duration blocks',
        ]),
        sub('Breakdowns'),
        bullets([
          'Project, programming language, editor, operating system and branch',
          'Each item also shows how many distinct days you touched it, not just its total',
        ]),
        sub('Activity volume'),
        bullets(['Keystrokes, characters added/deleted, active days and raw heartbeat counts']),
        sub('AI attribution'),
        bullets(['AI lines by agent, AI heartbeat share and daily AI versus human series']),
      ]),
      section('What you can do with it', 'use-cases', [
        bullets([
          'See coding hours today, this week or across a custom range',
          'Break time down by project, language, editor and branch',
          'Filter to one project or language and drill a timeline, heatmap and file list from a link',
          'Compare AI-attributed lines with human keystrokes and characters',
          'Set a daily or weekly coding-time goal and track it against the same timeline',
          'Group several checkouts with project rules and merges',
          'Import a WakaTime export into the same dashboard',
        ]),
      ]),
      section('Ranges and what counts as a day', 'ranges', [
        p(
          'Every metric is asked for over a range. Four named ranges exist alongside an explicit start and end date, and a day is a calendar day in the timezone the client sends, falling back to UTC when it sends none, so a session that runs past midnight lands where you expect it.'
        ),
        bullets([
          'today, last_7_days, last_30_days and all_time',
          'An explicit start and end date for anything else',
          'All time is bounded by your first recorded heartbeat, not by a retention window',
          'Ranges apply to breakdowns and daily series alike, so totals and charts always agree',
        ]),
      ]),
      section('Explore and drill in', 'explore', [
        p(
          'The numbers above are not a fixed report. One filter bar drives every view: narrow to a project, a language, a branch or an editor and the timeline, the breakdowns and the AI-versus-human split all recompute against the same range. The filter state lives in the URL, so a particular slice is a link you can bookmark or send.'
        ),
        bullets([
          'Activity timeline: when the work happened across the range, as blocks rather than one daily bar',
          'Human vs AI: the daily split between AI-attributed and hand-typed work, under any filter',
          'Projects: every project ranked for the current filter, each expandable to its files',
          'Activity heatmap: the day-of-week and hour-of-day pattern behind "when do I actually code"',
          'One duration model behind all four, so switching view never changes the total',
        ]),
      ]),
      section('How the numbers are produced', 'how', [
        p(
          'Heartbeats are rolled into daily aggregates in ClickHouse. Consecutive heartbeats form duration blocks; a long gap ends one and idle gaps are excluded.'
        ),
        sub('Why the total is lower than wall-clock time'),
        p(
          'A heartbeat is produced by an edit, a save or a file switch. Time spent reading, in a meeting or away from the keyboard produces none, so the gap closes the current block instead of extending it. The number is time spent changing code, which is the only quantity the editor can observe honestly.'
        ),
      ]),
      section('Per-project analytics', 'per-project', [
        p(
          'Every metric above also exists scoped to a single project, which is where most questions actually get answered: not how long you coded, but how long that project took.'
        ),
        bullets([
          'A daily time series for one project across the selected range',
          'The files touched inside the project, with their own totals',
          'The AI versus human split for that project alone',
          'Regex project rules and manual merges, so two checkouts of one repository stop counting as two projects',
        ]),
      ]),
      section('Attribution and coverage', 'attribution', [
        p(
          'Line changes resolve to one of three classes, and coverage is reported as a percentage rather than being hidden. A metric that cannot be established is null with the reason attached; it is never rendered as a confident zero.'
        ),
        bullets([
          'AI: lines a hook or client explicitly attributed to a named agent',
          'Human: keystrokes and characters the editor observed you type',
          'Unattributed: changes that arrived without proof of either, kept separate rather than guessed',
        ]),
      ]),
      section('Numbers you can re-derive', 'trust', [
        p(
          'Aggregates are a projection of the raw heartbeats, not the record itself, so they can be rebuilt. A rebuilt projection is published only once it reconciles, and each response carries the version it was built from.'
        ),
        bullets([
          'A day can be reprocessed from raw history without deleting anything',
          'A reconciliation that fails leaves the previous version readable instead of publishing a broken one',
          'Responses report the data version they were produced from, so a stale read is detectable',
          'The raw heartbeat stream is browsable directly, so any figure can be traced back to the events under it',
        ]),
      ]),
      section('Goals and leaderboards', 'goals', [
        p(
          'Two optional layers sit on top of the analytics, and both need the server to run PostgreSQL. Neither changes how coding time is measured.'
        ),
        bullets([
          'Goals: a daily, weekly or monthly target for coding time, optionally scoped to one project or language, tracked against the same canonical timeline. A goal can be an upper bound as easily as a lower one.',
          'Leaderboards: opt-in boards for coding time, hand-typed time, AI-attributed time or estimated AI spend, weekly or monthly. A board ranks only the people who joined it; nothing is compared automatically.',
        ]),
      ]),
      section('What is not measured', 'not-measured', [
        p(
          'The analytics here produce no productivity score and no quality estimate, and nothing in them ranks you automatically. Two opt-in extras sit alongside: leaderboards, which compare only the people who joined the same board, and a streak-and-level display on the overview. Work outside a connected editor or the AI transcript agent is not inferred.'
        ),
        bullets([
          'No single analytics number is presented as a verdict on a day',
          'No automatic comparison between accounts; leaderboards rank only opted-in members and require PostgreSQL on the server',
          'The streak, level and quest widgets on the overview are cosmetic and feed back into no metric',
          'No judgement of the code itself: lines changed is a volume, not a quality signal',
          'Nothing is inferred from typing speed or code shape to fill a gap in attribution',
        ]),
      ]),
    ],
    related: [
      related([
        {
          href: '/ai-coding-tracker',
          label: 'AI coding activity tracking',
          description: 'How AI attribution reaches these metrics',
        },
        {
          href: '/ai-cost-tracking',
          label: 'AI cost and token tracking',
          description: 'Token classes, estimated cost and per-project totals',
        },
        {
          href: '/integrations/vscode',
          label: 'VS Code time tracking',
          description: 'The editor client that produces the data',
        },
        {
          href: '/privacy',
          label: 'Heartbeat data',
          description: 'The exact fields behind each metric',
        },
      ]),
    ],
    faq: faq('Developer analytics FAQ', [
      {
        question: 'How is coding activity measured?',
        answer:
          'Editor activity is recorded and grouped into sessions instead of inferred from commits.',
      },
      {
        question: 'How is coding time calculated?',
        answer: 'Close heartbeats form a duration block and idle gaps are excluded.',
      },
      {
        question: 'What ranges are available?',
        answer: 'Today, 7 days, 30 days, all time and explicit start/end dates.',
      },
      {
        question: 'Can I see language usage?',
        answer: 'Yes. Each heartbeat carries a detected language and aggregate totals.',
      },
      {
        question: 'Are keystrokes counted?',
        answer: 'Yes. Keystrokes and characters are aggregated by project and day.',
      },
    ]),
  },
  {
    metadataTitle: 'AtoAxis Developer analytics และ coding metrics',
    description:
      'ดูเวลาเขียนโค้ดแยกตามโปรเจกต์ ภาษา editor และ branch พร้อม AI attribution และ coverage เรียนรู้วิธีคำนวณจาก heartbeat และข้อจำกัดของข้อมูลก่อนเปรียบเทียบผลงาน',
    breadcrumbs: [
      { name: 'หน้าหลัก', path: '/' },
      { name: 'Developer analytics', path: analyticsPath },
    ],
    title: 'AtoAxis Developer analytics',
    lead: `${SITE_NAME} เปลี่ยน editor heartbeat เป็นเวลารวม ค่าเฉลี่ยต่อวัน และ breakdown ตาม project, language, editor, operating system และ branch ทุกมุมมองกรองและ drill down ต่อได้ พร้อม keystrokes, characters และ AI-attributed lines`,
    sections: [
      section('Metrics ที่มีให้ดู', 'metrics', [
        sub('เวลา'),
        bullets([
          'วันนี้ 7 วัน 30 วัน หรือช่วงวันที่กำหนดเอง',
          'ค่าเฉลี่ยต่อวัน active days และวันที่สูงสุด',
          'เวลาปัจจุบันและ duration blocks',
        ]),
        sub('Breakdown'),
        bullets([
          'Project, programming language, editor, operating system และ branch',
          'แต่ละรายการบอกด้วยว่าคุณแตะมันกี่วันไม่ซ้ำกัน ไม่ใช่แค่ยอดรวม',
        ]),
        sub('ปริมาณ activity'),
        bullets(['Keystrokes, characters เพิ่ม/ลบ, active days และ heartbeat count']),
        sub('AI attribution'),
        bullets(['AI lines ต่อ agent, สัดส่วน AI heartbeat และ daily AI เทียบ human']),
      ]),
      section('ใช้ทำอะไรได้บ้าง', 'use-cases', [
        bullets([
          'ดูเวลาการเขียนโค้ดวันนี้ สัปดาห์นี้ หรือช่วงวันที่กำหนดเอง เพื่อรู้ว่าเวลาของคุณหมดไปกับอะไร',
          'แยกเวลาตามโปรเจกต์ ภาษา editor และ branch เมื่อคุณต้องสรุปงานหรือประเมินเวลาให้ลูกค้า',
          'กรองเฉพาะโปรเจกต์หรือภาษาเดียว แล้ว drill timeline, heatmap และรายชื่อไฟล์จากลิงก์เดียว',
          'เปรียบเทียบ AI-attributed lines กับ human keystrokes และ characters เพื่อดูว่า AI ช่วยงานคุณมากแค่ไหน',
          'ตั้งเป้าเวลาเขียนโค้ดรายวันหรือรายสัปดาห์ แล้ววัดเทียบกับ timeline เดียวกัน',
          'รวมหลาย checkout เป็นโปรเจกต์เดียวด้วย project rules และ merge เมื่อคุณ clone repo เดียวกันไว้หลายที่ ยอดเวลาจึงไม่กระจายหลายโปรเจกต์',
          'นำเข้า WakaTime export เพื่อดู history เดิมใน dashboard เดียวกัน',
        ]),
      ]),
      section('ช่วงเวลาและนิยามของ "หนึ่งวัน"', 'ranges', [
        p(
          'ทุก metric ต้องระบุช่วงเวลาเสมอ มีช่วงสำเร็จรูปสี่แบบและกำหนดวันเริ่ม-สิ้นสุดเองได้ และ "หนึ่งวัน" คือวันตามปฏิทินใน timezone ที่ client ส่งมา ถ้าไม่ส่งจะใช้ UTC งานที่ทำข้ามเที่ยงคืนจึงไปอยู่ในวันที่คุณคาดหวัง'
        ),
        bullets([
          'today, last_7_days, last_30_days และ all_time',
          'กำหนดวันเริ่มและวันสิ้นสุดเองสำหรับกรณีอื่น',
          'all_time นับจาก heartbeat แรกของคุณ ไม่ได้ถูกตัดด้วย retention window',
          'ช่วงเวลาเดียวกันใช้กับทั้ง breakdown และ daily series ยอดรวมกับกราฟจึงตรงกันเสมอ',
        ]),
      ]),
      section('สำรวจและ drill down', 'explore', [
        p(
          'ตัวเลขข้างบนไม่ใช่รายงานตายตัว filter bar ชุดเดียวขับทุกมุมมอง เลือกเจาะเฉพาะโปรเจกต์ ภาษา branch หรือ editor แล้ว timeline, breakdown และสัดส่วน AI เทียบ human จะคำนวณใหม่บนช่วงเดียวกัน สถานะ filter อยู่ใน URL การเจาะแบบหนึ่ง ๆ จึงเป็นลิงก์ที่ bookmark หรือส่งต่อได้'
        ),
        bullets([
          'Activity timeline: งานเกิดขึ้นตอนไหนตลอดช่วง แสดงเป็น block ไม่ใช่แท่งรายวันแท่งเดียว',
          'Human vs AI: สัดส่วนรายวันระหว่างงานที่ AI ทำกับที่พิมพ์เอง ภายใต้ filter ใดก็ได้',
          'Projects: ทุกโปรเจกต์เรียงตาม filter ปัจจุบัน กดขยายดูไฟล์ในแต่ละโปรเจกต์ได้',
          'Activity heatmap: รูปแบบตามวันในสัปดาห์และชั่วโมงในวัน เบื้องหลังคำถาม "จริง ๆ แล้วเขียนโค้ดตอนไหน"',
          'ทั้งสี่มุมมองใช้ duration model เดียวกัน สลับมุมมองแล้วยอดรวมไม่เปลี่ยน',
        ]),
      ]),
      section('ตัวเลขถูกสร้างขึ้นอย่างไร', 'how', [
        p(
          'Heartbeat ถูกรวมเป็น daily aggregate ใน ClickHouse heartbeat ที่เกิดใกล้กันเป็น duration block ช่วงว่างที่นานพอจะปิด block และไม่นับ idle gap'
        ),
        sub('ทำไมยอดรวมจึงน้อยกว่าเวลาที่นั่งอยู่จริง'),
        p(
          'heartbeat เกิดจากการแก้ไข การ save และการสลับไฟล์ เวลาที่ใช้อ่านโค้ด ประชุม หรือลุกออกจากโต๊ะจะไม่สร้าง heartbeat ช่วงว่างนั้นจึงปิด block แทนที่จะต่อเวลาให้ ตัวเลขที่ได้คือเวลาที่ลงมือเปลี่ยนโค้ดจริง ซึ่งเป็นสิ่งเดียวที่ editor สังเกตได้อย่างซื่อตรง'
        ),
      ]),
      section('Analytics ระดับโปรเจกต์', 'per-project', [
        p(
          'ทุก metric ข้างต้นดูแยกรายโปรเจกต์ได้ด้วย ซึ่งมักเป็นคำถามที่ต้องการคำตอบจริง ๆ ไม่ใช่ว่าเขียนโค้ดไปกี่ชั่วโมง แต่โปรเจกต์นั้นใช้เวลาไปเท่าไร'
        ),
        bullets([
          'กราฟรายวันของโปรเจกต์เดียวตลอดช่วงที่เลือก',
          'ไฟล์ที่แตะในโปรเจกต์นั้นพร้อมยอดของแต่ละไฟล์',
          'สัดส่วน AI เทียบ human เฉพาะโปรเจกต์นั้น',
          'project rule แบบ regex และการ merge เอง เพื่อไม่ให้ checkout สองที่ของ repository เดียวถูกนับเป็นสองโปรเจกต์',
        ]),
      ]),
      section('Attribution และความครอบคลุมของข้อมูล', 'attribution', [
        p(
          'การเปลี่ยนแปลงบรรทัดถูกจัดเป็นสามกลุ่ม และรายงาน coverage เป็นเปอร์เซ็นต์แทนที่จะซ่อนไว้ metric ที่ยืนยันไม่ได้จะเป็น null พร้อมเหตุผล ไม่ถูกแสดงเป็นเลขศูนย์ที่ดูเหมือนมั่นใจ'
        ),
        bullets([
          'AI: บรรทัดที่ hook หรือ client ระบุชัดว่ามาจาก agent ชื่อใด',
          'Human: keystroke และ character ที่ editor เห็นว่าคุณพิมพ์เอง',
          'Unattributed: การเปลี่ยนแปลงที่ไม่มีหลักฐานทั้งสองฝั่ง เก็บแยกไว้แทนที่จะเดา',
        ]),
      ]),
      section('ตัวเลขที่คำนวณย้อนกลับได้', 'trust', [
        p(
          'ค่า aggregate เป็นเพียง projection ของ heartbeat ดิบ ไม่ใช่ตัวบันทึกหลัก จึงสร้างใหม่ได้ และ projection ที่สร้างใหม่จะถูกเผยแพร่ก็ต่อเมื่อกระทบยอดตรงแล้ว โดยทุก response แนบเวอร์ชันของข้อมูลที่ใช้สร้างมาด้วย'
        ),
        bullets([
          'ประมวลผลข้อมูลของวันหนึ่งใหม่จาก history ดิบได้โดยไม่ต้องลบอะไร',
          'ถ้ากระทบยอดไม่ผ่าน ระบบจะคงเวอร์ชันเดิมที่อ่านได้ไว้ แทนที่จะเผยแพร่ตัวที่ผิด',
          'response บอก data version ที่ใช้สร้าง ทำให้รู้ได้ว่ากำลังอ่านข้อมูลเก่าอยู่หรือไม่',
          'เปิดดู stream ของ heartbeat ดิบได้โดยตรง ทุกตัวเลขจึงย้อนกลับไปหาเหตุการณ์ที่อยู่เบื้องหลังได้',
        ]),
      ]),
      section('Goals และ leaderboards', 'goals', [
        p(
          'มีสองชั้นเสริมแบบเลือกใช้อยู่บน analytics ทั้งคู่ต้องให้ server รัน PostgreSQL และไม่มีชั้นไหนเปลี่ยนวิธีวัด coding time'
        ),
        bullets([
          'Goals: ตั้งเป้าเวลาเขียนโค้ดรายวัน รายสัปดาห์ หรือรายเดือน จะเจาะเฉพาะโปรเจกต์หรือภาษาเดียวก็ได้ วัดเทียบกับ canonical timeline ชุดเดียวกัน และเป้าจะเป็นขอบบน (ไม่เกิน) ก็ได้เหมือนขอบล่าง',
          'Leaderboards: บอร์ดแบบ opt-in สำหรับเวลาเขียนโค้ดรวม เวลาที่พิมพ์เอง เวลาที่ AI ทำ หรือค่าใช้จ่าย AI โดยประมาณ รายสัปดาห์หรือรายเดือน บอร์ดจัดอันดับเฉพาะคนที่เข้าร่วม ไม่มีการเทียบอัตโนมัติ',
        ]),
      ]),
      section('สิ่งที่ระบบไม่ได้วัด', 'not-measured', [
        p(
          'หน้า analytics ไม่สร้าง productivity score และไม่ประเมินคุณภาพ และไม่มีอะไรในนั้นจัดอันดับคุณโดยอัตโนมัติ มีส่วนเสริมแบบ opt-in สองอย่างอยู่ข้าง ๆ คือ leaderboard ที่เทียบเฉพาะคนที่เข้าร่วมบอร์ดเดียวกัน และการแสดง streak กับ level บนหน้า overview ส่วนงานที่อยู่นอก editor ที่เชื่อมต่อหรือนอก AI transcript agent จะไม่ถูกอนุมาน'
        ),
        bullets([
          'ไม่มีตัวเลข analytics ตัวเดียวที่ถูกนำเสนอเป็นคำตัดสินของทั้งวัน',
          'ไม่มีการเปรียบเทียบระหว่างบัญชีโดยอัตโนมัติ leaderboard จัดอันดับเฉพาะสมาชิกที่ opt-in และต้องมี PostgreSQL บน server',
          'widget streak, level และ quest บนหน้า overview เป็นของประดับ ไม่ป้อนกลับไปที่ metric ใด',
          'ไม่ตัดสินคุณภาพของโค้ด จำนวนบรรทัดคือปริมาณ ไม่ใช่สัญญาณคุณภาพ',
          'ไม่เดาจากความเร็วการพิมพ์หรือรูปแบบโค้ดเพื่อเติมช่องว่างของ attribution',
        ]),
      ]),
    ],
    related: [
      related([
        {
          href: '/ai-coding-tracker',
          label: 'ติดตาม AI coding activity',
          description: 'วิธีเติม AI attribution เข้า metrics',
        },
        {
          href: '/ai-cost-tracking',
          label: 'ติดตาม token และค่าใช้จ่าย AI',
          description: 'ประเภท token ค่าใช้จ่ายโดยประมาณ และยอดรายโปรเจกต์',
        },
        {
          href: '/integrations/vscode',
          label: 'ติดตามเวลาบน VS Code',
          description: 'client ที่สร้างข้อมูล',
        },
        {
          href: '/privacy',
          label: 'ข้อมูลใน heartbeat',
          description: 'fields ที่อยู่เบื้องหลัง metrics',
        },
      ]),
    ],
    faq: faq('คำถามที่พบบ่อยเรื่อง Developer analytics', [
      {
        question: 'วัด coding activity อย่างไร?',
        answer: 'บันทึก activity จาก editor แล้วรวมเป็น session แทนการเดาจากจำนวน commit',
      },
      {
        question: 'คำนวณ coding time อย่างไร?',
        answer: 'heartbeat ใกล้กันเป็น duration block และไม่นับ idle gap',
      },
      {
        question: 'เลือกช่วงเวลาอะไรได้บ้าง?',
        answer: 'Today, 7 วัน, 30 วัน, all time หรือกำหนด start/end',
      },
      {
        question: 'ดูภาษาได้หรือไม่?',
        answer: 'ได้ heartbeat มี detected language และ aggregate totals',
      },
      {
        question: 'นับ keystrokes หรือไม่?',
        answer: 'นับ keystrokes และ characters แยกตาม project และวัน',
      },
    ]),
  }
);
