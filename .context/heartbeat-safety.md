# Heartbeat and Time-Counting Safety Context

สถานะ: **protected domain**

เอกสารนี้เป็นกฎบังคับสำหรับ AI/agent ทุกตัวที่ทำงานกับ heartbeat, activity,
duration, timeline, ingest, queue หรือการนับเวลาใน Wakaclock/AtoAxis.

## Non-negotiable rule

ห้ามเปลี่ยน logic การนับเวลา หรือแก้ไฟล์ใน protected scope โดยอาศัยการอนุมานเอง
แม้เป็น bug fix, refactor, formatting, migration, performance change หรือการทำตาม
แผนที่เขียนไว้แล้วก็ตาม ต้องขออนุญาตผู้ใช้ก่อนทุกครั้ง

การอ่านไฟล์, `rg`, ตรวจ diff, รัน test/read-only diagnostics ทำได้โดยไม่ต้องขออนุญาต
แต่การเขียนไฟล์, แก้ test/fixture ที่ครอบคลุม behavior นี้, เปลี่ยน migration,
commit หรือ push ที่เกี่ยวข้องกับงานนี้ ต้องหยุดรอ explicit approval ก่อน.

การอนุมัติให้แก้ไฟล์ **ไม่เท่ากับ** การอนุมัติให้ commit หรือ push.

## Locked time-counting baseline — ห้ามแก้เด็ดขาดโดยไม่ได้รับอนุญาต

สถานะ: **LOCKED by the project owner (2026-10-04); delivery recovery exception approved 2026-10-07; แถว 2 (เวลาจบของเครื่องมือ Codex) approved 2026-12-12**

เจ้าของโปรเจกต์ตรวจแล้วว่าอัลกอริทึมชุดนี้ให้ผลตรงกับ WakaTime จริง (วันที่ 4 ต.ค. 2026
AtoAxis 3h 6m เทียบกับ WakaTime 3h 4m จากการใช้งาน editor ชุดเดียวกัน รวม heartbeat
ที่ค้างในคิวออฟไลน์ 2 วันซึ่งถูกส่งย้อนหลังครบ) และต้องการให้คงไว้ตามนี้

**ห้ามแก้ค่าหรือพฤติกรรมใดๆ ในตารางด้านล่างเด็ดขาด** จนกว่าจะได้รับอนุญาตจากเจ้าของโปรเจกต์
**ทุกครั้ง** การอนุญาตครั้งก่อนไม่ครอบคลุมครั้งถัดไป และกฎนี้ใช้กับทุกกรณีที่ทำให้ค่าหรือ
พฤติกรรมเหล่านี้เปลี่ยน เช่น bug fix, refactor, performance, cleanup, การย้ายโค้ด,
การรวม/แยก constant, การเปลี่ยน default ของ env var, และการแก้ test/fixture ให้ผ่าน
ถ้าพบว่าส่วนใดดูผิด ให้รายงานพร้อมหลักฐานแล้วรอคำตอบ ห้ามแก้เอง

| ขั้น | สิ่งที่ล็อกไว้ (ค่าปัจจุบัน) | ที่อยู่ |
| --- | --- | --- |
| 1. วัดที่ client | กิจกรรมของคนหนึ่งครั้ง lease เวลาได้สูงสุด **15 วินาที** (`ACTIVE_LEASE_SECONDS = 15`) ส่งเป็น `activity_segments`; จังหวะการส่ง heartbeat (~120 วินาที) **ห้าม**ถูกนับเป็นเวลา | `extensions/vscode/src/activity.ts`, `wakaclock-core/src/heartbeat.rs` |
| 2. แปลงเป็นช่วงเวลา | heartbeat รุ่นเก่า/WakaTime import ถูกตัดที่ **120 วินาที** (`MAX_ACTIVITY_GAP_SECONDS`); งาน AI tool ถูกตัดที่ **6 ชั่วโมง** (`MAX_AI_TOOL_DURATION_SECONDS`); เครื่องมือของ Codex จาก transcript จบที่เวลาจบจริงหรือเวลาจบ turn ของมันเอง (`task_complete`/`turn_aborted`) **แล้วแต่อะไรถึงก่อน** ถ้าเริ่มหลัง turn จบนับเป็น 0 และถ้าไม่ทราบเวลาจบ turn ใช้เวลาจบจริง (2026-12-12); heartbeat ไฟล์เดียวกันภายใน **120 วินาที** ถือว่าซ้ำ (`DEDUP_WINDOW_SECONDS`) | `wakaclock-core/src/heartbeat.rs`, `wakaclock-core/src/ai/activity.rs` (`clip_to_turn`), `backend/api/src/services/activity_timeline.rs` |
| 3. ไทม์ไลน์ไม่ซ้อน | `canonicalize`: แต่ละวินาทีมีเจ้าของ**เดียว**; ลำดับ `source_priority` คือ editor (`editor`, `editor_active_v1`) > AI (`ai`, `ai_tool_v1`) > อื่นๆ; เสมอกันตัดสินด้วย heartbeat/segment ID | `activity_timeline.rs` |
| 4. เชื่อมช่วงพัก | `IDLE_TIMEOUT_MINUTES` default **15**: ช่องว่าง ≤ 15 นาทีนับเป็นเวลาทำงาน, เกินไม่นับ; เวลาพักยกให้ช่วง**ก่อนหน้า**; ช่วงท้ายหลังกิจกรรมสุดท้าย**ไม่นับ**; anchor (heartbeat ที่ไม่มี duration) ใช้ต่อ chain ได้ | `bridge_idle_gaps_with_anchors`, `bridge_by_attendance` ใน `activity_timeline.rs`, `config/mod.rs` |
| 5. แยกคนกับ AI | `AGENT_IDLE_TIMEOUT_MINUTES` default = ค่าเดียวกับ `IDLE_TIMEOUT_MINUTES`; ค่า `off` คือรวมทุก source ไว้ timeline เดียว | `config/mod.rs`, `BridgeConfig` |
| 6. ค่าที่แสดงหลัก | `DURATION_PRIMARY_MODE` default **`wakatime_compatible`**; `DURATION_CALCULATION_MODE` default **`legacy`**; `active_v1` / `combined_v2` เป็น canary ที่ต้องเปิดเองเท่านั้น | `config/mod.rs`, `services/duration.rs` |
| 7. คิวออฟไลน์ | error แบบต่อไม่ติด/retry ได้ **ไม่มีเพดานจำนวนครั้งและไม่มีเพดานอายุ** (ห้ามทิ้ง heartbeat); backoff 60s → 120 → 240 → 480 → 960 → 1920 → สูงสุด **3600s**; `Retry-After` สูงสุด 86,400s; dead-letter เฉพาะ error ที่ retry ไม่ได้; ข้อยกเว้นที่อนุมัติ 2026-10-07: recovery probe เฉพาะ network/5xx ที่ทราบเหตุผล หลัง POST จริงสำเร็จ, สูงสุดหนึ่ง probe ต่อ scope ต่อ 60s; เคารพ `Retry-After` และ legacy ที่ไม่ทราบเหตุผลต้องรอ due เดิม | `wakaclock-core/src/queue.rs`, `wakaclock-core/src/api_client.rs` |

เป้าหมายที่ล็อกไว้: ยอดแบบ `wakatime_compatible` ต้องห่างจาก WakaTime **ไม่เกิน 1%**
บนข้อมูลชุดเดียวกัน การเปลี่ยนใดๆ ที่อาจทำให้ยอดนี้ขยับ ถือว่าแตะ baseline นี้

การขออนุญาตต้องใช้ template ใน "Approval gate" ด้านล่าง และต้องเพิ่ม 3 ข้อนี้:

1. ระบุว่าจะเปลี่ยนแถวไหนในตารางนี้ และค่าเดิม → ค่าใหม่
2. ผลต่อยอดเวลาต่อวันที่คาดไว้ (เพิ่ม/ลดกี่ % และในกรณีไหน)
3. หลักฐานเทียบก่อน/หลังบนข้อมูลจริงหรือ fixture ที่ครอบคลุมทุกแถวที่ได้รับผล

ถ้าได้รับอนุญาตให้เปลี่ยน ต้องอัปเดตตารางนี้และวันที่ใน commit เดียวกัน

การอนุมัติ 2026-10-07: ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” สำหรับ durable queue, delivery-only worker, snapshot v2, UI และ canary 7 วันทำงาน โดยรักษาแถว 1–6 และสูตร duration เดิม; ไม่ครอบคลุม commit/push หรือการขยายกฎ capture.

## Approval gate — ต้องถามก่อนแก้

2026-12-26 owner approved offline recovery on codex/consistent-activity-summary
after backup. Scope includes the CLI timer, scoped inbox and queue reconciliation,
read-only ID and revision checks, Capture Health in both Sync layouts, tests
and the runbook. Install the 60-second local recovery LaunchAgent. Test local
server downtime with a separate restart safeguard and isolated three-agent
fixtures. Preserve backoff, account boundaries, time rules and existing history.
No historical replay or synthetic traffic to the real account. The owner
subsequently approved committing and pushing the offline recovery changes
to `codex/consistent-activity-summary` only.

2026-12-26 owner approved five-phase usage resilience work. Scope includes
account-bound queue retries, request model evidence, receipt checks, health
and pre-repair evidence tables, and filling verified null costs on new facts
only. Back up and test local CLI/server with three agents and both Sync UIs.
No heartbeat replay, changes to duration rules or historical recovery.
The owner subsequently approved committing and pushing this work to
`codex/consistent-activity-summary` only.

2026-12-26 owner approved daily official API price sync, dated local history
and ingestion lookup. Keep unresolved changes unpriced. Test, back up and
install the local updater/server, commit and push the task branch only.
No usage replay or changes to tokens, timestamps or counting.

2026-12-26 owner approved standard API estimates for new usage, documented
event-time rates, optional cache retention evidence and replay compatibility,
with tests. Back up and install local CLI/server, reload services and verify
all three agents. No historical rewrites, synthetic billing or push.

2026-12-25 — Owner approved local reporting timezone, today display, evidence-based
language/project labels, dashboard timeline reuse, backed-up Claude boundary
conflict recovery and three-agent live verification on a branch from main.
No counting baseline changes, historical replay, weakened conflict checks or push.
2026-12-26 — Owner also approved evidence-bound historical reviews in the local
broker and handling a reviewed before + abort pair in producer_boundary.rs.
Owner approved all duration categories and largest-remainder display rounding
to the existing daily total in dashboard_analytics.rs. Owner approved a five-row
preview with a show-all toggle in phase-nine-dashboard.tsx and component tests.

2026-12-26 — Owner approved one-time, backed-up local AI usage recovery via
the authenticated API, checking the account, original IDs, acknowledgements
and stored facts. Use the original queued Claude variant only for verified
copies, remove the four unverified Claude IDs locally, retain uncertain Codex
matches for review and send the legacy payload only where its hash matches
the original reservation. Preserve the backup and avoid heartbeat replay.

2026-12-26 owner approval for recovered usage pricing only. After backup,
use private one-off scripts to set estimated_cost_microusd and pricing_version
for this account at documented event-date standard API rates. Require direct
event evidence for any missing ai_model. Leave unverifiable estimates and
existing prices unchanged. Verify each batch and preserve rollback evidence.
No changes to event identity, tokens, time, hooks or delivery.

การอนุมัติ 2026-12-24 (ตรวจความคลาดเคลื่อนและกู้ข้อมูล): ผู้ใช้กำชับไม่ให้แก้สูตรนับเวลา อนุมัติแยก marker Antigravity ที่ workspacePaths ว่างใน native-producer-spool หลังสำรอง ตรวจ hash และบันทึก missing_snapshot เฉพาะคู่ที่พิสูจน์ได้ใน broker_boundary_reviews. อนุมัติแก้ common/activity-producer.py สำเนาปลั๊กอิน เทสต์และ manifest พร้อมติดตั้งเฉพาะสคริปต์นี้เพื่อเก็บ marker ว่างแยกไว้ตรวจ โดยไม่ขวาง file mutation ที่ยืนยันได้. อนุมัติกู้ token ผ่าน API ภายในเครื่องเฉพาะรายการที่พิสูจน์เจ้าของและไม่ซ้ำหลังสำรอง ตรวจ ACK และ ClickHouse ทุกชุด เก็บต้นฉบับและข้อขัดแย้งไว้. อนุมัติเทสต์ UI ของ hourly-rhythm, stat-tiles, work-session-replay, pipeline-health และย้าย declaration CLI กับ handler สมาชิกองค์กรเข้าโมดูลแยก. ไม่เปลี่ยน baseline 1–7 ไม่ backfill เวลา ไม่อนุมัติ commit หรือ push.

การอนุมัติ 2026-12-24 (ตัวอ่านบันทึก Copilot, Cursor, Windsurf — ขั้นที่ 1 ปิดการส่ง): ผู้ใช้ตอบ “อนุมัติ เริ่มแก้”. ขอบเขต: `wakaclock-core/src/ai/{parser,mod,copilot,cursor,vscode_workspace}.rs`, `wakaclock-cli/src/{ai_anchor,main,on_demand}.rs`, เทสต์ และเอกสาร. การแก้: อ่านจุดเวลา (ส่งคำสั่ง, ตอบเสร็จ, อ่านไฟล์) และการแก้ไฟล์จากบันทึกของเครื่องมือ โดยรายการที่ไม่มีเวลาหรือหา path เต็มไม่ได้จะไม่ถูกนับ; worker อ่านบันทึก 3 ตัวนี้ด้วยงบเวลารวม 2 วินาทีต่อรอบ (ไฟล์ใหญ่ไฟล์เดียวอาจเกินได้) โดยไม่ยืดอายุ worker. ยังไม่ส่งเป็นเวลา: `POINT_AGENTS` ว่าง และ `emits_edit_heartbeats` ไม่เปลี่ยน (ส่งเฉพาะ token เหมือนเดิม). Baseline แถว 1–7, hook anchor ของ Claude Code และยอดเวลาไม่เปลี่ยน. การเปิดส่งแต่ละเครื่องมือต้องเทียบกับ session จริงและขออนุมัติใหม่ทีละตัว; ไม่รวม commit, push, ติดตั้ง หรือ backfill.
ต่อมา (2026-12-24): ผู้ใช้สั่ง commit และ push `claude/ai-tools-round-1` แล้วตอบ “อนุมัติ เริ่มแก้” ให้แก้ `wakaclock-core/src/ai/vscdb_kv.rs`: การอ่าน Cursor/Windsurf ครั้งแรกเริ่มจาก 1,500 ข้อความล่าสุดแทนการไล่จากแชตเก่าสุด. ยังปิดการส่ง และ baseline ไม่เปลี่ยน.

การอนุมัติ 2026-12-23 (สัญญาณจบ session ของ Claude Code ไม่ใช่กิจกรรม): ผู้ใช้ตอบ “อนุมัติ เริ่มแก้”. ที่มา: การปิดแอป Claude ทำให้ hook `SessionEnd` ยิงพร้อมกันทุก session ที่เปิดอยู่ และ `lifecycle()` ใน `wakaclock-cli/src/producer_handoff.rs` บันทึกเป็น `task_end` ซึ่งกลายเป็น anchor จึงนับช่วงว่างก่อนหน้าเป็นเวลาทำงาน (19 ธ.ค. 03:29–03:42 = 13.5 นาที, 23 ธ.ค. 06:03–06:08 = 5.4 นาที). การแก้: `accept_inner` ตรวจ `session_end` ของ `claude-code` ครบเหมือนเดิมและตอบ `accepted` แต่ไม่ส่งเป็น activity. `session_end` ของ adapter อื่น (Kilo ใช้บอกว่าจบรอบงาน), `session_start`, เครื่องมือ, prompt anchor และ baseline แถว 1–7 ไม่เปลี่ยน. ผลเมื่อคำนวณย้อนหลัง 8–23 ธ.ค.: ลดรวม 44.8 นาทีใน 6 วัน อีก 10 วันแทบไม่เปลี่ยน; ในจำนวนนี้ 6.5 นาทีของ 10 ธ.ค. เป็นงานจริงที่ตอนนั้นยังไม่มี prompt anchor. ไม่แก้ข้อมูลเดิมย้อนหลัง และไม่รวม commit, push หรือติดตั้ง.

การอนุมัติ 2026-12-22 (เก็บและส่งแบบ on-demand แทนบริการเบื้องหลัง): ผู้ใช้ตอบ “อนุญาต เริ่มแก้” ต่อแผน 5 ข้อ. เปลี่ยนเฉพาะ *เวลาที่เริ่ม* capture/delivery: คำสั่งที่บันทึกกิจกรรม (heartbeat, hook, sync) เขียนคำขอที่ `~/.wakaclock/on-demand/<scope>/request` แล้วเปิด worker ชั่วคราวหนึ่งตัวต่อ server+บัญชี (`wakaclock-cli/src/on_demand.rs`) ซึ่งรอ 120 วินาที เรียก `capture_service::run(once)` และ `delivery_service::run(once)` เดิมจนไม่มีงานคืบหน้า แล้วปิดตัว. VS Code เลิก poll CLI ทุก 15 วินาที; status bar, Dashboard และ `team_trust.rs` แยก “ไม่มีงาน” ออกจาก “หยุดทำงาน” แต่ยังแสดง backlog, dead letter และ parser error. **Locked baseline แถว 1–7 ไม่เปลี่ยนทุกค่า** และไม่แก้ `wakaclock-core`, parser, revision, identity หรือ hook scripts. หลักฐาน: transcript จำลองของ Codex และ Claude Code ให้ heartbeat ตรงกับการรัน `--once` แบบบริการ (โค้ดรอบเดียวกับ service loop) ทุก field (ยกเว้น `machine`, `session_id`, `user_id` ที่ผูกกับ local store ใหม่ และ `created_at`), 20 คำสั่งพร้อมกันใช้ worker เดียวและไม่ส่งซ้ำ, worker ถูก kill/ออฟไลน์/lock ไม่ว่างแล้วข้อมูลไม่หาย, สองบัญชีไม่ปนกัน (`tests/offline_lifecycle/on_demand.rs`). ความเสี่ยงที่รับไว้: ยอด AI ช้าประมาณ 2–3 นาที; งานที่ค้างตอนออฟไลน์รอกิจกรรมครั้งถัดไป; ถ้าใช้เครื่องมือที่ไม่มี hook และไม่เปิด VS Code เกิน 24 ชั่วโมง อาจต้องกู้ด้วย `capture run --date` โดยมีคำเตือนพร้อมช่วงเวลา (`gap`). ถ้า hook หยุดทำงานทั้งหมด Dashboard แยกจาก “ไม่มีงาน” ไม่ได้และจะแสดงเวลาล่าสุดที่ครบ. แก้เอกสารเพิ่มจากแผน: `capture-sync-runbook.md` และ `extensions/vscode/README.md`. โหมดบริการยังใช้ได้เพื่อย้อนกลับ; `WAKACLOCK_ON_DEMAND=off` ปิด worker. อนุญาตเฉพาะโค้ด เทสต์ และเอกสาร; ไม่รวม commit, push, ติดตั้ง หรือถอด LaunchAgents และยังไม่ได้ทดสอบ hook สดกับ ClickHouse readback.
ต่อมา (2026-12-22): ผู้ใช้สั่ง commit และ “push ด้วย” → อนุญาตเฉพาะ commit และ push `claude/on-demand-sync`; ไม่รวม PR, merge เข้า main, ติดตั้ง หรือถอด LaunchAgents.
ต่อมา (2026-12-22): ผู้ใช้ตอบ “อนุมัติทั้งหมด” ต่อแผนติดตั้งและทดสอบจริง → อนุญาตให้ข้าม record `call-started` ของ Claude Code ใน `wakaclock-core/src/ai/activity.rs` (เคยหยุดการอ่าน transcript ด้วย `activity_unknown_schema`; ไม่สร้าง marker เพิ่ม และ baseline แถว 1–7 ไม่เปลี่ยน), build จาก `claude/on-demand-install` ซึ่งรวมงานนับเวลาที่ยังไม่ push, ติดตั้ง CLI และส่วนขยาย VS Code, เปิดฐานข้อมูลกับเซิร์ฟเวอร์ตัวเดิม และถอดบริการ capture, delivery, backend. สำรองที่ `~/.atoaxis-parity/before-2026-12-22-on-demand/`. ไม่รวม push, merge หรือแก้ parser ของ Codex.
ต่อมา (2026-12-22): ผู้ใช้ตอบ “อนุมัติ เริ่มแก้” ต่อแผนแก้ตัวอ่านบันทึก AI และติดตั้งใหม่ในเครื่อง → นำการแก้ 2026-12-13 กลับมา: ข้ามเฉพาะ metadata ของ Claude Code ที่ใหญ่เกิน 2 MiB และเป็น JSON ครบที่มี type ในรายการเดิม, ไม่นับ `CollabAgentToolCall` แบบ wait ซ้ำกับ `wait_agent` ที่เปิดอยู่, แยก `activity_revision_conflict` รายไฟล์โดยคง cursor และรายงาน failure (`wakaclock-core/src/ai/activity.rs`, `wakaclock-cli/src/capture_service.rs`); และ `on_demand.rs` ไม่รายงานงานค้างขณะ worker ยังทำงาน ไม่นำกติกา fork แบบ ordinal กลับมา เพราะกติกาปัจจุบันให้จุดเริ่มเดียวกันใน fork จริงทั้ง 6 ไฟล์ และการเปลี่ยน session id จะเสี่ยงข้อมูลซ้ำ baseline แถว 1–7 ไม่เปลี่ยน ยอดอาจขยับจากกิจกรรมหลังจุดที่เคยหยุด ไม่รวม push, PR, merge, replay หรือแก้ข้อมูลเก่า
ต่อมา (2026-12-22): ผู้ใช้ตอบ “อนุมัติ” ต่อคำขอเพิ่มคำเตือนเมื่อ hook ของ Codex ต้องกดเชื่อถือใหม่ → อนุญาตเฉพาะการตรวจแบบอ่านอย่างเดียวและการแสดงผลใน `ai doctor`, `ai status`, `doctor ai` และส่วนขยาย VS Code; ไม่แตะการนับเวลา hook script หรือค่าความเชื่อถือของ Codex และไม่รวม push หรือติดตั้งในเครื่อง
การอนุมัติ 2026-12-23 (อ่านบันทึก AI เป็นหลัก ให้ hook เป็นตัวเสริม): ผู้ใช้ตอบ “อนุมัติ เริ่มแก้” ต่อแผน 6 ข้อ → (1) เทสต์แบบไม่มี hook, (2) สวิตช์ `ai sources disable` ต้องหยุดตัวเก็บเวลาใน `capture_service.rs` ด้วย และเปิดใหม่แล้วไม่ย้อนเก็บช่วงที่ปิด (ช่วงปิดเก็บใน `wakaclock-core/src/ai/state.rs`), (3) ส่วนขยาย VS Code แจ้งเรื่องการอ่านบันทึก, (4) เสนอ hook เป็นตัวเลือกเสริมและไม่รวม Codex ในปุ่มเดียว, (5) หน้า AI Tracking Status แยกบันทึกกับ hook และรู้จักปลั๊กอิน Codex, (6) เริ่ม sync เมื่อหน้าต่าง VS Code ได้ focus ไม่เกินหนึ่งครั้งต่อ 2 นาที. baseline แถว 1–7 ไม่เปลี่ยน; ยอดเปลี่ยนเฉพาะเมื่อผู้ใช้ปิดเครื่องมือเอง หรือเมื่อ focus ทำให้เก็บงานได้ก่อนเกิน 24 ชั่วโมง. ไม่แตะ hook ที่ติดตั้งแล้วหรือ `extensions/ai-agents/`. ผลจริง: ไม่มี hook ก็ได้เวลาและจำนวนบรรทัดของ Codex กับ Claude Code; การแก้ไฟล์ผ่านคำสั่ง shell ไม่มีจำนวนบรรทัด และ Gemini มีเฉพาะรายการแก้ไฟล์. สวิตช์ใช้กับบันทึกเท่านั้น hook ที่ติดตั้งแล้วยังส่งต่อ; token usage หยุดด้วย; ถ้าอ่านสวิตช์ไม่ได้จะไม่อ่านบันทึกและรายงาน `ai_source_settings_unavailable` โดยคง cursor. เทสต์: `tests/offline_lifecycle/log_only.rs`. อนุญาตเฉพาะโค้ด เทสต์ และเอกสาร; ไม่รวม commit, push หรือติดตั้ง
ต่อมา (2026-12-23): ผู้ใช้ตอบ “อนุมัติ เริ่มแก้” ต่อคำขอให้ตัวรับส่งปิดตัวเองเมื่อติดตั้งรุ่นใหม่ → อนุญาตเฉพาะ `wakaclock-cli/src/on_demand.rs` และเทสต์: หลังจบแต่ละรอบ ถ้าไฟล์โปรแกรมที่ worker เริ่มมาถูกแทนที่ ให้คงคำขอไว้ ปล่อย lock แล้วเปิด worker จากไฟล์ใหม่ (ถ้าเปิดไม่ได้ ตัวเดิมทำต่อ). ช่วงรอ 120 วินาที, event, เวลา, interval, คิว และ baseline แถว 1–7 ไม่เปลี่ยน. ไม่ครอบคลุม CLI ที่ส่วนขยายวางไว้คนละโฟลเดอร์ตามรุ่น. หลังเทสต์ ผู้ใช้สั่ง “commit แล้ว push และติดตั้งเลย” → รวม commit, push กิ่ง `claude/log-first-tracking` และติดตั้งในเครื่อง; ไม่รวม PR หรือ merge เข้า main

การอนุมัติ 2026-12-12 (เวลาคำสั่ง Codex ที่ค้างหลังจบ turn — baseline แถว 2): ผู้ใช้ตอบ “อนุมัติแก้โค้ด”. Codex เขียน `item_completed` ตอนโปรเซสตาย เช่น dev server ที่ถูกเปิดทิ้งไว้ จึงถูกนับเป็นงาน AI ได้ถึง 6 ชั่วโมงขณะไม่มีใครทำงาน. `clip_to_turn` ย้ายทั้งเวลาจบและ `occurred_at` มาที่เวลาจบ turn (timestamp ของ heartbeat เป็น anchor จึงต้องย้ายด้วย) และใช้ evidence revision 4 เพื่อให้ replay แก้ค่าเดิมแทนการชน `activity_revision_conflict`. ผลที่วัดด้วย dry-run 8–12 ธ.ค.: เปลี่ยน 13 จาก 21,518 events ที่เหลือเหมือนเดิมทุกค่า; ยอดจำลองจากข้อมูลจริง 9 ธ.ค. และ 11 ธ.ค. ไม่เปลี่ยน, 10 ธ.ค. 617.6 → 602.8 นาที, 12 ธ.ค. (ถึงประมาณ 23:00) 911.3 → 533.1 นาที. ความเสี่ยงที่รับไว้: build/test ที่รันต่อหลังจบ turn ไม่ถูกนับถ้าไม่มีกิจกรรมอื่น. อนุญาตเฉพาะโค้ด เทสต์ และเอกสารนี้; ไม่รวมการติดตั้ง CLI, replay แก้ข้อมูลเดิม, commit/push หรือ merge เข้า main.
ต่อมา (2026-12-12): ผู้ใช้ตอบ “ติดตั้งและแก้ยอด” → ติดตั้ง `2fe80496…` ให้ capture, delivery, `~/.local/bin/wakaclock` และ `cli-path`; replay เฉพาะ transcript ที่ได้รับผลของวันที่ 8–12 ธ.ค. เพิ่มแถวใน inbox 13 แถว เป็นค่าแก้ทั้งหมด และ ClickHouse อ่านกลับได้ครบ 13. ยอดจริง: 10 ธ.ค. 617.6 → 602.8 นาที, 12 ธ.ค. 947.6 (23:34) → 570.2 นาที (23:35), 9 และ 11 ธ.ค. เท่าเดิม. สำรองที่ `~/.atoaxis-parity/before-2026-12-12-turn-end/`. ต่อมาผู้ใช้สั่ง “Commit และ push” → อนุญาตเฉพาะ `claude/codex-turn-end-clip`; ไม่อนุญาต push/merge เข้า main.

การอนุมัติ 2026-12-10 (จำกัดขนาดข้อมูลบนเครื่อง — `broker.db` 5.4 GB, tool-boundary evidence 2.5 GB, ไบนารีสำรอง ~4.5 GB): ผู้ใช้ตอบ “อนุมัติ ก + ข”. ข้อเท็จจริงที่วัดได้: `freelist_count` = 0 (VACUUM อย่างเดียวคืนพื้นที่ไม่ได้); 4.96 GB อยู่ใน `broker_tool_boundaries.observation_json` (snapshot ทั้ง workspace ~250 KB ต่อแถว ไม่มี retention); `.before.json` ไม่เคยถูกลบ; `capture install` สะสม `services/<sha>` ไม่ลบของเก่า. (ก) ล้างครั้งเดียวบนเครื่อง owner: bootout `capture`/`delivery`, `.backup` ไว้ที่ `~/.wakaclock/broker.db.backup-2026-12-10-before-retention`, แทน `observation_json` ด้วย `{"payload_pruned":1,"observed_at":...}` เฉพาะคู่ `materialized`/`aborted` ที่ `observed_at` เก่ากว่า 7 วันและไม่มี replay ref ที่ยังไม่หมดอายุ (14,521 แถว; ไม่ลบแถว — id/hash คงอยู่ให้ re-send เป็น `Duplicate`), `auto_vacuum=INCREMENTAL` + `VACUUM` (5.4 GB → 1.56 GB, `quick_check` ok), ลบ `.before.json` เก่ากว่า 7 วัน 7,788 ไฟล์, ลบ `services/<sha>` 12 ชุดที่ไม่ใช่ LaunchAgent/active/previous/hook `cli_path`, ลบไบนารีสำรองใน `~/.wakaclock/bin` (เก็บ `wakaclock-antigravity-usage-c0729257` ที่ VS Code `wakaclock.cliPath` ใช้ และ `wakaclock-backup-2026-12-09-antigravity-stop-4338e8f3dbe0`) และ `~/.local/bin/wakaclock.bak-*` 3 ไฟล์; bootstrap คืนแล้ว `capture` `fresh`, delivery pending 0, dead_letter 0, ตัวนับ `tool_boundaries` เท่าเดิม. ไม่แตะคู่ `pending` 2,508 คู่ (830 MB, รอ owner ตัดสินแยก). (ข) แก้โค้ดบน `claude/bounded-local-storage`: `wakaclock-core/src/broker/producer_boundary.rs` เพิ่มคอลัมน์ `received_at`/`payload_pruned` (backfill stub เดิม), ตาราง `broker_retention_runs`, `prune_settled_tool_boundary_payloads` (7 วัน, batch 500, รอบเสร็จแล้วรอ 6 ชม., ข้ามคู่ pending และแถวที่ replay ref ยังไม่หมดอายุ, `incremental_vacuum` เมื่อเป็น INCREMENTAL) และ `replay_boundary_observation` ไม่คืนแถวที่ถูกล้าง; `broker.rs` ตั้ง `auto_vacuum = INCREMENTAL` ให้ฐานใหม่; `wakaclock-cli/src/{producer_tool_boundary,capture_service}.rs` เรียก prune สูงสุด 4 batch ต่อ tick (ล้มเหลวไม่กระทบสถานะ capture); `runtime_service.rs` หลัง install ลบ `services/<sha>` ที่ไม่ใช่ active/previous ของทั้งสอง service, ไม่ถูกอ้างใน manifest/hook (`native-activity-hooks/*.json`, opencode plugin, copilot hook), ไม่ใช่ตัวที่รันอยู่ และเก่ากว่า 14 วัน; `extensions/ai-agents/common/tool-boundary-producer.py` (+ สำเนา plugin + `bundle-manifest.json` + test) ลบ `.before.json` หลังเขียน after/abort ลง spool สำเร็จ และกวาด `.before.json` เก่ากว่า 7 วันตอน before. ไม่เปลี่ยน Locked baseline แถว 1–7, wire format, คิว, timeline หรือการ materialize; คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%. ยังไม่ครอบคลุมการติดตั้งไบนารีใหม่, commit, push, PR หรือ merge main.
ต่อมา (2026-12-10): ผู้ใช้ตอบ “ติดตั้งและ commit/push” → commit `a886c2ad` และ push `claude/bounded-local-storage` แล้ว แต่การติดตั้งพักไว้ตามคำขอของ Codex ที่กำลังทดสอบ capture/delivery บนเครื่อง; ผู้ใช้สั่ง “ลบไฟล์สำรอง broker.db ได้เลย” → ลบ `broker.db.backup-2026-12-10-before-retention` แล้ว; ผู้ใช้สั่ง “เปลี่ยนคู่ pending ที่เก่ากว่า 7 วันเป็น aborted” (ข้อ ค) → ใน `~/.wakaclock/broker.db` เปลี่ยน `broker_tool_pairs.status` เป็น `aborted` พร้อม `last_error_code='owner_aborted_stale_pending'` เฉพาะคู่ที่มี boundary แถวเดียว, `batch_json IS NULL` และ `observed_at` เก่ากว่า 7 วัน: 1,056 คู่ที่มีแค่ before และ 992 คู่ที่มีแค่ after (คู่ครึ่งเดียว materialize ไม่ได้อยู่แล้ว จึงคาดยอดเวลาเปลี่ยน 0%); รายชื่อเก็บไว้ที่ `~/.wakaclock/incident-backups/tool-pairs-pending-{,after-only-}to-aborted-2026-12-10.json` เพื่อย้อนกลับได้; ไม่แตะ boundary rows หรือ 2 คู่ที่มี batch ค้าง.
ติดตั้งแล้ว (2026-12-10/11): ผู้ใช้ตอบ “Codex ทดสอบเสร็จแล้ว ติดตั้งได้เลย” → ติดตั้ง `a886c2ad` (services `a31164…`) แล้วพบว่า prune รอบแรก stub ได้ 16,569 แถว แต่ไฟล์ไม่เล็กลง (`freelist_count` 171,410) เพราะ `execute_batch("PRAGMA incremental_vacuum")` หยุดหลัง step แรก → แก้เป็น step จนจบ + test `pruning_returns_every_freed_page_to_the_filesystem` (commit `867c80bb`) ติดตั้งเป็น services `bc3295…` (previous `a31164…`), สั่ง `incremental_vacuum` บนฐานจริงครั้งเดียว: `broker.db` 1.65 GB → 0.95 GB, `quick_check` ok, `~/.wakaclock` 4.0 → 3.6 GB; capture `fresh` (เหลือ parser codex `capture_failure` เดิมจากสาเหตุที่วินิจฉัยไว้ ไม่เกี่ยวกับงานนี้). แทนที่ `tool-boundary-producer.py` ที่ hook ใช้จริง: Claude plugin `1.0.5`, Codex plugin `0.2.1` (bundle `~/.wakaclock/agent-plugins/0.2.1` ถูก setup re-stage กลับเป็นฉบับเดิมเวลา 23:48:51 และคงไว้เพราะ manifest checksum ผูกไว้; `cli-0.2.0` คืนเป็นของเดิม); ของเดิมสำรองที่ `~/.wakaclock/plugin-backups-2026-12-10-bounded-storage/`; ยืนยันว่า before→after ไม่ทิ้ง `.before.json` ใหม่.
การอนุมัติ 2026-12-11 (Codex parser แดง): ผู้ใช้ตอบ “อนุมัติแก้ parser”. แก้ `wakaclock-core/src/ai/jsonl.rs` (`LineRead.head` = 256 ไบต์แรกของบรรทัดที่เกินเพดาน) และ `ai/activity.rs`: (1) บรรทัดเกิน 4 MiB ที่ outer `type` เป็น `compacted` (สรุปบริบท ไม่มีเวลา tool/turn) ให้ขยับ cursor ข้ามไป ชนิดอื่นยัง `transcript_record_too_large` ตามเดิม; (2) `function_call_output`/`custom_tool_call_output` ที่มี `id` แต่ไม่มี `call_id` (Codex ฉีดบริบท in-app browser) ไม่ปิด call ใดและไม่ error, ถ้าไม่มีทั้งคู่ยัง `activity_operation_id_missing`. ทดสอบกับ transcript จริงสองไฟล์ที่ค้าง อ่านถึงท้ายไฟล์ได้ (4,699 และ 897 events). ไม่เปลี่ยน Locked baseline แถว 1–7, wire, คิว, timeline; ช่วงที่เคยค้างจะได้ activity ที่หายไปกลับมาตามจริง. ยังไม่ได้ทำการแยกสถานะเหลือง/แดง.
การอนุมัติ 2026-12-11 (คู่ pending ค้างถาวร + hook/bundle): ผู้ใช้ตอบ “ทำข้อ 2 กับ 3 เลย และอนุมัติข้อ 1”. (1) `wakaclock-core/src/broker/producer_boundary.rs` `prune_settled_tool_boundary_payloads` เปลี่ยนคู่ `pending` ที่ `batch_json IS NULL`, มี boundary แถวเดียว และแถวนั้นเก่ากว่า 7 วัน เป็น `aborted` (`last_error_code='stale_pending_aborted'`) ก่อน prune — กฎเดียวกับที่ owner สั่งทำมือ 2026-12-10; คู่ที่มีครบสองฝั่งหรือมี batch ค้างไม่แตะ; ตอนอนุมัติมี 522 คู่ที่เข้าข่ายเมื่ออายุครบ (เก่าสุด 2026-12-03); คาดยอดเวลาเปลี่ยน 0% เพราะคู่ครึ่งเดียว materialize ไม่ได้. (2) ชี้ `~/.wakaclock/cli-path` และ Antigravity hook (`wakaclock ai activity-setup --adapter antigravity --yes`) ไปที่ `services/5ea921…`. (3) bundle `0.2.1` ทั้งใน VS Code extension `atoaxis.atoaxis-vscode-0.2.1/resources/ai-agents` (ต้นทางที่ re-stage) และ `~/.wakaclock/agent-plugins/0.2.1` แทนเฉพาะ `tool-boundary-producer.py` สองสำเนาด้วยฉบับมีการลบ `.before.json` แล้วคำนวณ manifest/`active-bundle.json` ใหม่ — ไม่ได้ใช้ bundle เต็มของ main เพราะจะติดตั้ง anchor hooks ของ PR #159 ที่ owner ยังพักไว้; ของเดิมสำรองที่ `~/.wakaclock/plugin-backups-2026-12-10-bounded-storage/`.

การอนุมัติ 2026-12-09 (Antigravity `Stop` retry ค้างใน Producer Spool): ผู้ใช้ตอบ “แก้ไขเลย” หลังได้รับขอบเขต 5 ข้อ ให้แก้ `backend/api/crates/wakaclock-cli/src/{capture_service,main,native_spool}.rs` และ regression test ใน `backend/api/crates/wakaclock-cli/tests/editor_handoff.rs`. ขอบเขตคือ Antigravity native `Stop` ที่ส่งซ้ำด้วยบัญชี/session/ID/revision/workspace/contract เดิม และต่างเพียงสถานะว่างกับ `failed` หลังใช้เวลาที่รับไว้ครั้งแรกตามกติกา hook เดิม. ยืนยันเป็น duplicate โดยเก็บแถวเดิมและไม่สร้าง revision/heartbeat เพิ่ม. สำรองรายการค้างและไบนารีเดิม ติดตั้ง CLI/capture/delivery/hook แล้วให้ spool ลองส่งตามปกติ. ตรวจ hook และ spool ทั้งกรณีนี้และข้อมูลขัดกันจริง พร้อม unit/conformance/clippy, live smoke, transcript sync และ ClickHouse ของทั้ง 3 core agents. ใช้ Locked baseline แถว 1–7 เดิม. ผู้ใช้สั่ง “commit แล้ว push ให้หน่อย” อนุญาต commit/push เฉพาะ task branch `codex/fix-antigravity-stop-spool`. การ merge เข้า main และ backfill อยู่นอกขอบเขต.

การอนุมัติ 2026-12-09 (Antigravity `PostToolUse` hook ส่ง `file_mutation` แบบ real-time + กันซ้ำด้วย ID ใน `broker.rs`): ผู้ใช้เลือก “อนุญาตทั้งหมดตาม 5 ข้อ + ติดตั้งใช้งานจริง + commit และ push ขึ้น task branch ใหม่” ครอบคลุม: (1) `extensions/ai-agents/common/activity-producer.py` (และสำเนาใน `plugins/atoaxis-heartbeat/common/activity-producer.py` + `bundle-manifest.json` + `tests/test_activity_producer.py`) เพิ่มการดึง metadata-only `file_mutation` (`entity`, `project_root`, `change_kind`, `lines_added`/`lines_deleted`, `event_id = "antigravity-hook-v1:<uuid5>"`, `tool_event_id = "{conversationId}:{stepIdx}"`) เฉพาะ `antigravity` `PostToolUse` ของเครื่องมือแก้/สร้างไฟล์ (`edit_file`, `write_file`, `write_to_file`, `replace_file_content`, `multi_replace_file_content`) ที่ไม่ error, กรอง `.gemini/antigravity*` และ `/tmp/*` นอก git ออก, re-anchor `project_root` ให้ครอบ `entity`, เขียน schema v2 ลง `native-producer-spool/<scope>/` และส่งเข้า `wakaclock ai producer-batch --json` ทันที โดยคง activity marker เดิม, Python 3.9, และ stdout `{}` (ไม่ส่ง `entity` ของ `read_file`); (2) `backend/api/crates/wakaclock-cli/src/broker.rs` ขยาย `counterpart_evidence` ให้ alias กันซ้ำ `antigravity-hook-v1:` ↔ `antigravity-v1:` ด้วย `tool_event_id` + `entity` ทั้ง 2 ทิศทาง พร้อม unit tests; (3) build `--release`, สำรองและติดตั้ง `~/.local/bin/wakaclock`, รัน `wakaclock ai activity-setup --adapter antigravity --yes` + `capture install` + `delivery install`, ตรวจผลสดครบ 3 core agents, และ commit/push ลง `fix/antigravity-hook-file-mutation` เท่านั้น (ไม่ push/merge `main`, ไม่เปลี่ยน Locked baseline แถว 1–7, คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%).

การอนุมัติ 2026-12-09 (แก้ `stale > 300s` ใน `ActivityStore::pipeline_health` + drain backlog 13 ไฟล์ + เปิด/merge PR `fix/activity-parser-schemas` และ `git pull` `main`): ผู้ใช้เลือก “อนุญาตครบทั้ง 3 ข้อ” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `backend/api/crates/wakaclock-core/src/ai/activity.rs` ใน `ActivityStore::pipeline_health()` ใช้ `Some(Utc::now())` สำหรับ per-adapter `parser` stage เมื่อ `errors == 0` (ทุก source ของ adapter เป็น `observed`, เหมือน `inbox`/`cli_handoff`) และคง `min(last_observed_at) FILTER(WHERE status='capture_failure')` เมื่อ `errors > 0` พร้อม unit test; (2) build + install `~/.local/bin/wakaclock` (`--release`, สำรองตัวเดิม), เร่ง drain backlog 13 ไฟล์ด้วย `wakaclock capture run --once` จน `unread_sources == 0` และ `pending == 0` แล้ว reload `capture` + `delivery`; (3) commit + push ขึ้น `fix/activity-parser-schemas`, เปิดและ merge PR เข้า `main` และ `git pull --ff-only origin main` ที่ `/Users/jitwisutthobut/Desktop/wakaclock` (ไม่แตะไฟล์ dirty เดิมในโฟลเดอร์หลัก, ไม่เปลี่ยน Locked baseline แถว 1–7, คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%).

การอนุมัติ 2026-12-09 (ทาง A — เพิ่ม `api-request-route` และข้าม Claude Code session-metadata envelope ที่ไม่ใช่ activity แบบเดียวกับ Codex): ผู้ใช้เลือก “อนุญาตทาง A” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `backend/api/crates/wakaclock-core/src/ai/activity.rs` เพิ่ม `"api-request-route"` ใน allowlist ของ Claude Code และเพิ่มตัวกรอง `is_claude_non_activity_metadata` ให้ข้าม session-metadata envelope ที่มี `sessionId` ไม่ว่าง, ไม่มีคีย์ `message`/`tool_use`/`tool_result`/`toolUseResult`/`content`, และชื่อ `type` ไม่เกี่ยวกับ `tool`/`message`/`assistant`/`user`/`turn`/`call`/`exec`/`activity`/`prompt` โดยคง fail-loud (`activity_unknown_schema`) สำหรับ record ที่ไม่มี `sessionId` หรือมีโครงสร้าง/ชื่อเกี่ยวกับ activity/tool พร้อม regression tests; (2) build + install `~/.local/bin/wakaclock` (`--release`, สำรองตัวเดิม), reload `capture` + `delivery`, ตรวจ live drain และ non-regression 3 core agents; (3) commit และ push เพิ่มลง branch `fix/activity-parser-schemas` (ไม่ push/merge `main`, ไม่เปลี่ยน Locked baseline แถว 1–7, คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%).

การอนุมัติ 2026-12-12 (เวลาวันนี้ต่างจาก WakaTime + ข้อมูลเข้าช้า): ผู้ใช้ตรวจแผนละเอียด 3 ขั้นแล้วเลือก “แก้ ทดสอบ ติดตั้งบน Mac” และหัวเลข Overview แบบ WakaTime ผ่านกล่องคำถามและการอนุมัติแผน ครอบคลุม: (1) `backend/api/crates/wakaclock-cli/src/capture_service.rs` + `wakaclock-core/src/ai/activity.rs` (`ActivityCursor::has_unread_complete_line`, `ActivityStore::source_failed`) ให้ capture ข้ามไฟล์ที่ cursor อ่านถึงท้ายไฟล์เดิมแล้ว (หรือเหลือแค่บรรทัดที่ยังเขียนไม่จบ) โดยไม่ใช้ parser slot, และนับไฟล์ที่ค้างนานเกิน 60 วินาทีเป็น `unread_sources` โดยไม่นับไฟล์ที่ล้มเหลวอยู่แล้ว; ไม่เปลี่ยน 100 บรรทัดต่อครั้ง, จำนวน slot, งบ 10 วินาที, parser, event ID, cursor, `--from-start` พร้อม test `busy_transcript_is_not_starved_by_quiet_ones` ที่ fail บนโค้ดเดิม; (2) `backend/api/src/handlers/v1/status_bar.rs` ใช้ `Timeline::build_clipped(..., start, end)` และตัดช่วงนอกวันออกจาก `raw_seconds`/covered intervals ให้เหมือน `/durations`; (3) `extensions/ai-agents/plugins/atoaxis-heartbeat/scripts/{git-sweep-before,git-sweep-after,tool-abort}.sh` สร้าง tool event ID จาก agent + session + call ID เมื่อมี call ID (ไม่รวม cwd เพราะ Bash ที่ `cd` ทำให้คู่ก่อน/หลังจับกันไม่ติด) พร้อม `bundle-manifest.json` และ test; ไม่แก้ `tool-event-id.sh`, Codex/Cursor/Gemini; (4) ติดตั้งบน Mac: build `--release` ของ CLI (สำรองตัวเดิม `~/.wakaclock/bin/wakaclock-backup-2026-12-12-before-capture-lag`), `capture install` + `delivery install`, ชี้ `~/.wakaclock/cli-path`, สลับไบนารี server ของ LaunchAgent parity หลังเทียบ API, และวางสคริปต์ hook ใน plugin cache. ไม่แตะแถว 1–7 ของ locked baseline (ACTIVE_LEASE 15 วินาที, MAX_ACTIVITY_GAP 120 วินาที, idle bridge 15 นาที ฯลฯ); คาดยอดเวลา `wakatime_compatible` ของ `/durations` เปลี่ยน 0% และของ `status_bar` ลดเฉพาะวันที่ทำงานคร่อมเที่ยงคืนไม่เกิน 15 นาที. ไม่ครอบคลุม commit, push, PR, merge `main`, backfill หรือการลบไฟล์.

การอนุมัติ 2026-12-09 (กัน `MessageComplete` ซ้ำจาก `message.id`/`item.id` เดิมใน `activity.rs` เพื่อแก้ `activity_revision_conflict`): ผู้ใช้ตอบ “งั้นแก้ไขเลย” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) เพิ่ม `#[serde(default)] seen_messages: Vec<String>` (FIFO cap 512) ใน `ActivityContext` (`backend/api/crates/wakaclock-core/src/ai/activity.rs`) และข้ามการสร้าง marker `MessageComplete` ซ้ำสำหรับ `message.id`/`item.id` เดิมใน Claude (`end_turn`) และ Codex (`AgentMessage` / assistant `message`) ทั้งใน batch เดียวกันและข้ามรอยต่อ batch พร้อม unit tests โดยไม่ลดความเข้มงวดของ `ActivityStore::commit_for_adapter`; (2) build + install `~/.local/bin/wakaclock`, reload `capture` + `delivery` + Antigravity hook, ตรวจผลสดจน `capture` กลับมา `fresh` และส่งแถวค้างใน `capture.db` ออกครบ; (3) commit และ push งานทั้งหมดลง branch `fix/activity-parser-schemas` (ไม่รวม push/merge `main`, ไม่เปลี่ยน Locked baseline แถว 1–7, คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%).

การอนุมัติ 2026-12-08 (แก้แถบสีส้ม `Editor journal status is stale` เมื่อปิด VS Code สะอาด + commit/push `fix/activity-parser-schemas`): ผู้ใช้ตอบ “ลงมือทำเลย” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `backend/api/crates/wakaclock-core/src/editor_health.rs` คืน `{status:"stopped", pending:Some(0), dead_letter:0, last_observed_at:now}` เมื่อทุก collector ใน scope ปิดสะอาด (`stopped && pending == 0 && dead_letter == 0`, โดยคง `unavailable, pending:None` เมื่อไม่มีโฟลเดอร์หรือมีไฟล์เสีย และไม่ข้ามไฟล์ที่มี `dead_letter > 0`); (2) `frontend/app/lib/wakaclock/delivery-health.ts` และ `test/wakaclock-delivery-health.test.ts` ถือว่า editor ที่ `{status:'stopped', pending:0, dead_letter:0}` ปิดสะอาดไม่ติดส้มแม้เปิด background collector โดยคงทุกเงื่อนไขเตือนเดิมครบ; (3) สำรอง 32 ไฟล์เก่าใน `~/.wakaclock/editor-journal-health/afb3b8ba.../` ไปที่ `~/.wakaclock/editor-journal-health-backup-2026-12-08/` แล้วเขียนสถานะปิดสะอาดของ collector ล่าสุดหลังตรวจยืนยันว่า journal จริงบนดิสก์ `pending: 0`; (4) build + install `~/.local/bin/wakaclock` (`--release`, สำรองตัวเดิม) + รัน `wakaclock delivery install`, `wakaclock capture install` และ sync Antigravity hook; (5) commit และ push งานทั้งหมด (ชั้นที่ 2 `activity.rs` + ชั้นที่ 3 `capture_service.rs` + ชั้นที่ 4 `editor_health.rs`/`delivery-health.ts`) ลง branch `fix/activity-parser-schemas` เท่านั้น (ไม่รวม push/merge `main`, ไม่เปลี่ยน Locked baseline แถว 1–7, คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%).

การอนุมัติ 2026-12-08 (แก้ชั้นที่ 3 ของ Sync status — Team Context ที่ไม่ได้ตั้งค่า, `tool_boundaries` stage และ 3 แถว `dead_letter` เก่าใน `broker.db`): ผู้ใช้ตอบ “ลงมือทำเลย” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `backend/api/crates/wakaclock-cli/src/capture_service.rs` ไม่ส่ง `context`/`context_delivery`/per-adapter `context` stages เข้า `pipeline` และไม่นับเป็น `incomplete` เมื่อ `context["error_code"] == "context_configuration_missing"` (ไม่ได้ตั้งค่า `ATOAXIS_TEAM_CONTEXT_CONFIG`, โดยคงฟิลด์ top-level `context` ไว้เหมือนเดิม และคงทุก check เดิมเมื่อเปิดใช้ Team Context), และให้ stage `tool_boundaries` ส่ง `last_observed_at: now` และสถานะ `observed` เมื่อ `unavailable == 0 && clock_unconfirmed == 0 && ready == 0 && retry_pending == 0` พร้อม unit tests; (2) build และติดตั้ง `~/.local/bin/wakaclock` (`--release`, สำรองตัวเดิมก่อนทับ) + sync Antigravity hook + reload `com.atoaxis.wakaclock.capture`; (3) export 3 แถว `dead_letter` (`scope_id IS NULL`) เก่าตั้งแต่ ต.ค. 2026 ใน `~/.wakaclock/broker.db` (`broker_events`) เก็บไว้ที่ `~/.wakaclock/broker-legacy-dead-letter-backup-2026-12-08.json` แล้วลบออกจาก `broker_events` เพื่อให้ `owner_unconfirmed == 0`. ไม่แตะ `queue.rs`, `native_spool.rs`, `activity_timeline.rs`, server, frontend, `broker_context_observations`, wire format หรือ Locked baseline แถว 1–7; คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%. ไม่ครอบคลุม commit/push, PR หรือ merge `main`.

การอนุมัติ 2026-12-08 (แก้ `parser_failure` ใน `activity.rs` สำหรับ metadata record รุ่นใหม่ของ Codex และ Claude Code): ผู้ใช้ตอบ “แก้ไขทั้งหมดเลยได้ไหม” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `backend/api/crates/wakaclock-core/src/ai/activity.rs` เพิ่ม `"additional_tools"` ใน `response_item` และ `"SubAgentActivity"` ใน `item_completed` ของ Codex และเพิ่ม 22 non-activity metadata `type` ที่ยืนยันแล้วของ Claude Code 2.1.x ลงใน allowlist แบบข้าม (`Ok(vec![])`) โดยยังคง fail-loud สำหรับชนิดที่ไม่รู้จักจริง ๆ พร้อม unit tests; (2) build และติดตั้ง `~/.local/bin/wakaclock` (`--release`, สำรองตัวเดิมก่อนทับ) และ restart `com.atoaxis.wakaclock.capture`. ไม่แตะ server, `queue.rs`, `native_spool.rs`, wire format, timeline หรือ Locked baseline แถว 1–7; คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0%. ไม่ครอบคลุม commit/push, PR, merge `main` หรือการแก้ชั้นที่ 3 (`context: unresolved`).

การอนุมัติ 2026-12-08 (แก้ปัญหา Producer spool needs attention — Claude Code hook & spool quarantine): ผู้ใช้ตอบ “ทำเลย” ต่อคำขอ 5 ข้อ ครอบคลุม: (1) `extensions/ai-agents/plugins/atoaxis-heartbeat/scripts/{session-start.sh,session-end.sh}` ส่ง `ATOAXIS_CLIENT_ID=claude-code` เพื่อหยุดสร้าง `adapter_id="unknown-agent"` (ตรงกับ fix ใน `623770d7`); (2) `extensions/ai-agents/plugins/atoaxis-heartbeat/scripts/heartbeat.sh` ข้ามไฟล์ระบบภายใน `~/.claude/*` และไฟล์ชั่วคราว `/tmp/*` `/private/tmp/*` นอกโปรเจกต์ และ re-anchor `PROJECT_ROOT` ไปที่ workspace ของ `FILE_PATH` เมื่อแก้ไฟล์ข้าม repo เพื่อให้ `entity` อยู่ภายใน `project_root` เสมอ (หยุดสร้าง `producer_file_validation`); (3) เพิ่ม regression tests ใน `heartbeat.test.sh` และสร้าง `extensions/ai-agents/bundle-manifest.json` ใหม่; (4) อัปเดตสคริปต์ใน plugin ที่ติดตั้งจริง (`~/.claude/plugins/cache/atoaxis-plugins/atoaxis-heartbeat/1.0.5/scripts/` และ `~/.wakaclock/agent-plugins/cli-0.2.0/plugins/atoaxis-heartbeat/scripts/`) พร้อมสำรองไฟล์เดิม; (5) ย้าย (quarantine ไม่ลบ) เฉพาะไฟล์เก่าที่ fail ถาวร (`unknown-agent` และ `claude-code` `file_mutation` ที่มี sidecar `producer_file_validation`) ออกจาก `~/.wakaclock/native-producer-spool/` ไปที่ `~/.wakaclock/native-producer-spool-quarantine-2026-12-08/` พร้อม `manifest.json`. ไม่แตะ `native_spool.rs`, `producer_handoff.rs`, `queue.rs`, server, wire format, timeline หรือ Locked baseline แถว 1–7; คาดยอดเวลา `wakatime_compatible` เปลี่ยน 0% บนงานโปรเจกต์ปกติ. ไม่ครอบคลุม PR, push/merge `main` หรือการแก้ `parser_failure`. ผู้ใช้ตอบ “commit แล้ว push ให้หน่อย” (2026-12-08) อนุญาต commit และ push งานนี้ลง branch `fix/claude-spool-validation` เท่านั้น (ไม่รวม credential, backup หรือไฟล์ส่วนตัว และไม่รวม push/merge `main`).

การอนุมัติ 2026-12-08 (tool-boundary-producer เร็วขึ้น): ผู้ใช้ตอบ “อนุญาตทั้งสองส่วน” (ส่วนที่ 1 = anchor ข้างล่าง, ส่วนที่ 2 = ข้อนี้). ที่มา: hook PreToolUse/PostToolUse `Bash|mcp__.*` ของ Claude plugin มี timeout 10 วินาที แต่ `capture()` ใน `extensions/ai-agents/common/tool-boundary-producer.py` เรียก `git hash-object` หนึ่ง process ต่อไฟล์ untracked/dirty และอ่านแต่ละไฟล์ 3 รอบ; repo ที่มีไฟล์ untracked มาก (วัดจริง 2,659 ไฟล์ / 1.08 GB ใช้ ~22 วินาที) ถูก kill จึงไม่มี boundary เลย ซึ่งเกิดได้ในเครื่องของผู้ใช้ทุกคน. ครอบคลุม: `extensions/ai-agents/common/tool-boundary-producer.py` และ test ของมันเท่านั้น — (1) hash ด้วย `git hash-object --stdin-paths` ครั้งเดียวต่อ snapshot; (2) cache ต่อ workspace ใต้ `~/.wakaclock/tool-boundary-evidence/<scope>/` ที่ key ด้วย size/mtime_ns/ctime_ns/ino/mode และ hash ซ้ำเสมอถ้าไฟล์ถูกแก้ภายใน 2 วินาที (racy mtime); (3) deadline ก่อน timeout ของ hook ที่บันทึก `measurement_error` ชัดเจนแทนการถูก kill เงียบ. รูปแบบและค่าของ snapshot (`size`, `modified_ns`, `content_hash` = git blob id, `line_count`, `tracked`, `dirty_before`) ต้องเหมือนเดิมทุกไบต์ เพราะ `tool_snapshot.rs`/`producer_tool_boundary.rs` ใช้ diff. ไม่แตะ CLI, broker, server, คิว, migration; ไม่เปลี่ยนแถวใดใน locked baseline; เวลา measured ต่อ pair ไม่เปลี่ยน แต่ repo ที่เคย timeout จะเริ่มมี boundary (จึงมีเวลา Bash/MCP ที่แก้ไฟล์เพิ่มขึ้นตามจริง). ทำบน `claude/claude-prompt-anchors` เท่านั้น; ไม่ครอบคลุมการติดตั้งใช้จริง, commit, push, PR หรือ merge main. ผลจริงบน branch: snapshot ใหม่ตรงกับอัลกอริทึมเดิมทุกไบต์ทั้ง cold/warm/มี deadline บน main checkout (5,560 ไฟล์), worktree, presentforyou และโฟลเดอร์ non-git; hook `git-sweep-before.sh` จริงบน main checkout 22.9 วินาที → 3.5 วินาทีครั้งแรก / 0.22 วินาทีเมื่อมี cache; deadline 7 วินาทีบันทึก `tool_boundary_budget_exceeded` และใช้เฉพาะ agent ที่ host kill hook ที่ 10 วินาที (`claude-code`, `gemini-cli`); Codex (60), Kimi (30), Cursor วัดแบบเดิมไม่มี deadline; คู่ before/after บน main checkout ได้ snapshot + numstat ครบ (after 0.3 วินาที) ทั้ง Python 3.12 และ `/usr/bin/python3` 3.9; cache ไม่ครอบคลุม `.gitattributes` ย่อยหรือ config filter ระดับ global. ผู้ใช้ตอบ “commit แล้ว rebase” (2026-12-08) ให้ commit ลง `claude/claude-prompt-anchors` และ rebase บน `origin/main` เท่านั้น; ไม่ครอบคลุม push, PR, merge main หรือการติดตั้ง.

การอนุมัติ 2026-12-08 (Claude Code prompt/Read anchors): ผู้ใช้ตอบ “อนุญาต” ต่อแผน anchor แล้วตอบ “อนุญาตชุดใหม่” ต่อคำขอ 5 ส่วนที่เปลี่ยนชุดไฟล์ (ทางเดิมผ่าน broker ถูกตัดเพราะ `BrokerEventV1` เป็น `deny_unknown_fields` + enum ปิด: ชนิด event ใหม่ที่ค้างบนดิสก์ทำให้ CLI รุ่นเก่าอ่านคิวไม่ได้ตอน rollback). ที่มา: WakaTime (`wakatime-cli` `pkg/ai/claude.go`) ส่ง heartbeat ทุก user prompt และทุก tool result ที่มี `filePath` แล้วต่อช่องว่าง ≤ 15 นาที ส่วน Claude plugin ของ AtoAxis ส่งเฉพาะ Write/Edit และช่วง Bash/MCP ที่แก้ไฟล์ ทำให้ chain ขาด. ครอบคลุม: (1) `backend/api/crates/wakaclock-cli/src/ai_anchor.rs` (ใหม่) + คำสั่ง `wakaclock ai anchor` ใน `main.rs`: รับ JSON metadata-only (agent, session, project root, เวลา, ชนิด `prompt`/`file_read`, tool call id) สร้าง heartbeat AI ด้วยตัวสร้างเดิม `is_write=false`, ไม่มี segment, ไม่มีบรรทัด, entity = git root ของโปรเจกต์ (ไม่ใช่ไฟล์ที่อ่าน เพื่อไม่ชน dedup 120 วินาทีกับ heartbeat ของ editor และไม่เข้า matched authorship) แล้วใส่คิวถาวรเดิม; ไม่ส่งข้อความ prompt หรือเนื้อหาไฟล์; (2) `extensions/ai-agents/plugins/atoaxis-heartbeat/hooks/hooks.json` เพิ่ม `UserPromptSubmit` และ PostToolUse `Read`, สคริปต์ใหม่ `scripts/anchor.sh` (fail-open), `plugin.json` 1.0.5 → 1.0.6, `extensions/ai-agents/bundle-manifest.json`; (3) test ของทุกจุด. ไม่แตะ broker, `emit-event.sh`, `metadata-producer.py`, คิว, server, migration. ไม่เปลี่ยนแถวใดใน locked baseline (แถว 4: anchor ใช้ต่อ chain ได้ — เพิ่มจำนวน anchor เท่านั้น); เวลา measured ไม่เปลี่ยน; ยอด `wakatime_compatible` ของ Claude คาดเพิ่ม 43–68% ต่อวัน (ประมาณจาก transcript 27 พ.ย.–7 ธ.ค., `output/capture-enable-2026-12-08/anchor_effect.py`) และอาจเกิน WakaTime ได้ถึง ~20%; มีผลเฉพาะวันถัดไป. ความเสี่ยงที่แจ้งแล้ว: anchor หายถ้า CLI ไม่ทำงาน (ไม่มี spool), anchor บน root เดียวกันห่าง < 120 วินาทีถูก dedup, heartbeat count เพิ่ม, latency ของ hook. ทำบน `claude/claude-prompt-anchors` เท่านั้น ทดสอบด้วย HOME ชั่วคราวที่ server ติดต่อไม่ได้; ไม่ครอบคลุมการติดตั้งใช้จริง, commit, push, PR หรือ merge main. ผลจริงบน branch: heartbeat เป็น `actor_type=ai_verified`, `is_write=false`, `active_seconds=0`, ไม่มี segment/บรรทัด/ภาษา, entity = git root, user_agent `wakaclock-cli/ai-anchor`; hook ไม่พิมพ์ stdout และ exit 0 เสมอ (รวมตอน capture pause) ใช้ ~0.05 วินาที/ครั้ง; ข้อความ prompt, path และเนื้อหาไฟล์ไม่เข้าคิว. แก้ความเสี่ยงที่แจ้งไว้: ทางคิว (`queue_heartbeats`) ไม่บันทึก cache dedup 120 วินาที จึงไม่มีการ dedup — prompt/Read แต่ละครั้งเป็น 1 แถว (retry ของ call เดิมยังเป็น id เดิม); จุดที่เพิ่มในช่วงที่ต่อกันอยู่แล้วไม่เพิ่มยอดรวม แต่ช่วงที่ต่อระหว่าง heartbeat ของ editor กับจุด AI จะถูกแบ่งที่ anchor ทำให้เวลาบางส่วนย้ายจาก editor ไป Claude ในวันเดียวกัน. ผู้ใช้ตอบ “commit แล้ว rebase” (2026-12-08) ให้ commit ลง `claude/claude-prompt-anchors` และ rebase บน `origin/main` เท่านั้น; ไม่ครอบคลุม push, PR, merge main หรือการติดตั้ง.

การอนุมัติ 2026-12-08 (Antigravity live detection — ชุด A + ชุด B): ผู้ใช้ตอบ “อนุมัติ ชุด A + ชุด B ครบ” ต่อคำขออนุมัติ 5 ข้อ (+ 3 ข้อ Locked baseline) ผ่านกล่องคำถาม. ครอบคลุม: (1) `backend/api/crates/wakaclock-core/src/ai/antigravity.rs` กรอง artifact writes ใน `.gemini/{antigravity,antigravity-ide,antigravity-cli,antigravity-acp}` ทุก surface และถอดรหัส JSON-encoded string ของ `tool_calls[].args` (`Path`/`Target`/`Replacement`/`Content`/`Overwrite`) ของ Antigravity 2.38 รวมถึงคง edit ที่ถูก truncate ด้วย line count = `None` พร้อม regression tests; (2) `backend/api/crates/wakaclock-core/src/ai/parser_registry.rs`, `tests/attribution_conformance.rs`, `CAPABILITIES.md` เปิด `emits_edit_heartbeats("antigravity") == true` (ไม่แตะ adapter อื่น); (3) `backend/api/crates/wakaclock-cli/src/main.rs` เพิ่ม `"antigravity"` ใน `AUTO_SYNC_COUNTED`, เพิ่ม `run_bounded_agent_sync` และจัดชื่อ `heartbeat.editor` ให้ prefix ชื่อ agent เมื่อ `producer_surface` เป็นชื่อ surface เปล่า; (4) `backend/api/crates/wakaclock-cli/src/capture_service.rs` เรียก `run_bounded_agent_sync(..., "antigravity", ...)` ในรอบ live capture (ไม่อ่านย้อนหลัง `--from-start`); (5) build และติดตั้ง `wakaclock` CLI ลงเครื่อง, ติดตั้ง native hook (`wakaclock ai activity-setup --adapter antigravity --yes` → `~/.gemini/config/hooks.json`), restart `com.atoaxis.wakaclock.capture` และทดสอบสด. ไม่เปลี่ยนแถวใดใน locked baseline (แถว 1–7 คงเดิม); วันที่ใช้ Antigravity ยอดเวลา AI จะเพิ่มตามการใช้งานจริง, วันที่ไม่ได้ใช้เปลี่ยน 0%; ไม่มี migration, ไม่แตะ server/wire/queue. ไม่ครอบคลุม commit/push `main` หรือ backfill ย้อนหลัง (`--from-start`). ผู้ใช้ตอบ “commit แล้ว push ให้หน่อย” (2026-12-08) ให้ commit/push ลง branch `antigravity/live-detection` เท่านั้น.

การอนุมัติ 2026-12-08 (Antigravity usage parser): ผู้ใช้ตอบ “อนุญาต แก้ได้” ต่อคำขอ 5 ข้อ ให้แก้ `backend/api/crates/wakaclock-core/src/ai/antigravity.rs` ให้อ่านรูปแบบ transcript จริงของ Antigravity 2.38 (`tool_calls[{name,args}]` ตามด้วยผล `GENERIC` ทีละรายการ) และเพิ่ม `parse_usage` (token/โมเดลต่อ `PLANNER_RESPONSE`, id = session + `step_index`, อ่านจาก cursor เป็นต้นไป), และเพิ่ม `.gemini/antigravity-acp/brain` ใน `adapter.rs`. การแก้ไฟล์ยังเป็น dry-run (`AdapterRuntime::None`, `emits_edit_heartbeats` = false) ไม่ส่ง heartbeat; คาดยอดเวลาเปลี่ยน 0%, ไม่เปลี่ยน baseline แถวใด, ไม่มี migration, ไม่แตะ server/wire/timeline. ไม่อ่านไฟล์ OAuth token ใน `antigravity-acp`. ผู้ใช้ตอบ “Commit และ push” ให้ commit/push ลง `claude/antigravity-usage` เท่านั้น. ไม่ครอบคลุม: PR, push/merge `main`, ติดตั้ง CLI, การเปิด auto sync หรือ hook ของ Antigravity, การอ่านย้อนหลัง (`--from-start`) และการนับเวลา AI ของ Antigravity.

การอนุมัติ 2026-12-07 (Observer id conflict ไม่เป็น dead letter, ส่วนที่ 1): ผู้ใช้ตอบ “อนุญาตส่วนที่ 1” ต่อแผนที่มีคำขอ 5 ส่วนครบ และตอบ “commit เลย” (2026-12-08) ให้ commit พร้อมบันทึกนี้. ที่มา: VS Code สองหน้าต่างที่เปิดโฟลเดอร์ซ้อนกันเห็นการแก้ไฟล์จากภายนอกครั้งเดียวกัน ได้ `observer:` id เดียวกัน (id คำนวณจาก entity, change kind, fingerprint, mtime และวินาที ไม่รวม workspace) แต่ชื่อ project/`alternate_project` ต่างกัน ตัวแรกถูกรับ ตัวที่สองถูกตอบ `heartbeat_id_conflict` → `permanent_rejection` แล้วค้างเป็น dead letter ถาวร ทำให้การ์ด Sync status แดง ทั้งที่ event ทั้ง 32 รายการบนเครื่องผู้ใช้มีใน server ครบ. ครอบคลุม: `backend/api/crates/wakaclock-cli/src/main.rs` คำสั่ง `HeartbeatBatch` แปลง `AppError::Validation("heartbeat_id_conflict")` ของ id ที่ขึ้นต้นด้วย `observer:` เป็น `duplicate` + `observer_id_already_accepted` (ไม่ enqueue เพิ่ม และ receipt ของตัวแรกคงเดิม); id ชนิดอื่นยังเป็น `permanent_rejection` + `invalid_metadata_or_id_conflict`; regression test ใน `backend/api/crates/wakaclock-cli/tests/editor_handoff.rs`. ไม่แตะ `queue.rs`, wire format, extension หรือ server; ตัวอ่านผลของ extension (repo และ 0.2.1 ที่ติดตั้ง) รับ error_code `[a-z0-9_]` ได้ทุกสถานะอยู่แล้ว. ไม่เปลี่ยนแถวใดใน locked baseline; คาดยอดเวลาเปลี่ยน 0% (ตัวที่ชนะอยู่ใน server เหมือนเดิม ตัวที่แพ้ไม่เคยถูกนับ). commit ลง `claude/observer-id-conflict` เท่านั้น; ไม่ครอบคลุม push, PR, merge main, การติดตั้ง CLI ลงเครื่อง, การ retry 32 รายการที่ค้าง และส่วนที่ 2 (รวม dead letter ซ้ำข้าม collector ใน `wakaclock-core/src/editor_health.rs`). ห้ามแก้ด้วยการใส่ workspace ลงใน observer id เพราะการแก้ไฟล์ครั้งเดียวจะถูกนับซ้ำ.

การอนุมัติ 2026-12-07 (Agent Session Replay รอบ 2 + Trust Center pagination): ผู้ใช้ตอบ “อนุมัติตามนี้” ผ่านกล่องคำถาม ให้เปิด Replay จาก Time Machine และ Agent Universe: (1) `backend/api/src/repository/work_session_ids.rs` (ใหม่ ย้าย `ID_SQL` จาก `handlers/v2/work_sessions.rs` โดยไม่เปลี่ยนสูตร และ query หา receipt id ต่อคู่ agent + `ai_session_id` จาก `ai_usage_events`), `services/work_session_links.rs` (ใหม่ ให้ลิงก์เฉพาะเมื่อมี receipt ตรงกันพอดีหนึ่งรายการ); (2) `model/agent_universe.rs`, `services/agent_universe.rs`, `handlers/v2/agent_universe.rs` เพิ่มตาราง `sessions[]` ที่อ้างด้วยเลข session เดิม; (3) `model/replay.rs`, `repository/ai_usage.rs` (`session_windows` เลือก `ai_session_id` เพิ่ม), `handlers/v1/replay.rs` ใส่ `receipt_id` ให้แถบ AI session; (4) frontend: ตัวกรอง Work Sessions อยู่ใน URL, ชื่อ AI ที่ playhead ของ Time Machine และแผง Details ของ Agent Universe (ทั้งสองธีม) เป็นลิงก์. ส่ง receipt id เฉพาะเมื่อ `ATOAXIS_WORK_SESSIONS_ENABLED` เปิด; ไม่ส่ง `ai_session_id` ดิบ; เซสชันที่จับคู่ไม่ได้พอดีเปิดรายการที่กรองด้วย agent และวัน. กดย้อนกลับคืนช่วงเวลาและตัวกรอง (ไม่จำ playhead). คาดยอดเวลาเปลี่ยน 0%, ไม่เปลี่ยน baseline แถวใด, ไม่มี migration. Trust Center (`handlers/v2.rs` `operation_evidence`): เพิ่ม page key ที่รวมชนิดตัวระบุ (event/change/heartbeat) สำหรับเรียงและ cursor โดย **คง `row_key`/`repair_reference` เดิม** เพราะ measurement repair ใช้ค่านี้หา heartbeat. ไม่รวมการจัด format ที่ค้างใน `work_sessions.rs` (ผู้ใช้ไม่เลือก). ที่เพิ่มระหว่างทำในขอบเขตเดิม: การหา receipt ล้มเหลวได้โดยหน้าไม่ล้ม (ไม่มีลิงก์ + log) และ query ทีละ 1,000 id ให้อยู่ใต้ `max_query_size`; ลิงก์พก timezone ของหน้าที่กดมา และแผง Work Sessions อ่าน `?timezone=`; ตัวเลือก `local_lab.py api --overview-links` กับ `e2e/work-session-drilldown-live.spec.ts` + `playwright.drilldown.config.ts` สำหรับทดสอบใน lab (ไม่อยู่ใน release browser checks). ครอบคลุม commit ลง `claude/replay-drilldown`; ไม่ครอบคลุม push, PR หรือ merge main.

การอนุมัติ 2026-11-29 (Extension delivery ชุด 2: 2A/2B/2C ส่วนพัฒนา): ผู้ใช้อนุมัติแผน (plan mode) ที่มีคำขอ 5 ส่วนครบ และตอบคำถามประกอบว่า ขอบเขต 2A + 2B + 2C ส่วนพัฒนา, ส่งชื่อ host จริง, JetBrains เก็บลงไฟล์แล้ว retry, commit + push branch งานทุกขั้นที่ test ผ่าน. ครอบคลุม: (1) VS Code ส่ง `WAKACLOCK_EDITOR` ตาม host (`extensions/vscode/src/{hostIdentity.ts,extension.ts,cli.ts,events.ts}`) โดย editor observation คง `"vscode"` และ `--plugin` คงเดิม; (2) `cli/src/main.rs` `editor_surface_from_env` รู้จักชื่อตระกูล VS Code/JetBrains และ `heartbeat --json` รายงาน `rejected`/`dead_lettered`; `core/src/{api_client.rs,error.rs}` เพิ่มตัวบอกว่าย้ายไป dead-letter แล้วโดยไม่เปลี่ยน retry/คิว; (3) `backend/api/src/services/matched_authorship.rs` รับ editor ตระกูล VS Code และ `handlers/v1/catalog.rs` เพิ่มชื่อแสดงผล; `frontend/app/lib/wakaclock/heartbeat-stats.ts` ชื่อแสดง; (4) `extensions/jetbrains/**` ขยาย product code, spool ถาวรใน `PathManager.getSystemPath()/atoaxis/spool-v1/` retry ไม่จำกัดครั้ง/อายุ backoff 60s → 3600s ด้วย `heartbeatId` เดิม, Plugin Verifier config และ CI job; (5) Codex hook↔transcript alias ด้วย ID เท่านั้น (`cli/src/broker.rs`, `core/src/ai/revision.rs`) ห้ามจับคู่ด้วยเวลา และ conformance test (`core/tests/attribution_conformance.rs`, test ใน `core/src/ai/antigravity.rs`). ไม่เปลี่ยนแถวใดใน locked baseline; คาดยอดเวลารวมเปลี่ยน 0% (timeline ไม่ดูชื่อ editor) — ถ้า fixture ของ Codex แสดงเวลา AI ต่างเกิน 1% ต้องหยุดถาม. ไม่ครอบคลุม: `AdapterRuntime::emits_edit_heartbeats`, wire format, migration, push/merge `main`, PR, release/store และการทดสอบรวม (ขั้น T). commit/push ได้เฉพาะ `claude/extension-batch2`. คำตอบเพิ่มเติม 2026-11-29: ใช้งาน JetBrains 0.4.0 ที่ Codex ทำค้างไว้ (ยังไม่ commit) ใน `.worktrees/jetbrains-tracking-pilot` เป็นฐานของ 2B เฉพาะไฟล์ใน `extensions/jetbrains/**` **ไม่รวม** `backend/api/crates/wakaclock-core/src/heartbeat.rs` (การแก้ dedup ของ Android build/debug แตะแถว 2 ของ baseline และไม่มีบันทึกอนุมัติ) และไม่แก้ worktree ของ Codex; อนุญาตดาวน์โหลด JDK 21 (Homebrew), Gradle และ SDK ของ IDE ที่ใช้ build ลง cache ใน scratchpad.

การอนุมัติ 2026-11-20 (Extension delivery ชุด 1A/1B): ผู้ใช้ตอบ “อนุญาตทั้ง 3 กลุ่ม” ผ่านกล่องคำถาม ให้รับงานที่ทำค้างไว้ใน main checkout เข้า `claude/extension-delivery` โดยไม่แก้เนื้อหาเพิ่ม: (1) Figma `extensions/figma/src/code.ts`, `src/queue.ts`, `test/queue.test.ts` เปลี่ยน activity ล่าสุดในหน่วยความจำเป็นคิวถาวรใน `figma.clientStorage` แยกตาม `queueScope` ของบัญชีที่ login, `heartbeat_id` คงที่ตอน replay, retry ไม่จำกัดครั้ง/อายุ, backoff 60s → 3600s, `Retry-After` สูงสุด 86,400s, dead-letter เฉพาะ error ที่ retry ไม่ได้ (ตรงกับแถว 7 ไม่เปลี่ยนแถวใด); (2) Blender `extensions/blender/atoaxis/tracker.py` อ่าน `bpy.data.filepath` ผ่าน `getattr` กัน crash ตอน register และ `tests/host_smoke.py`; (3) Browser `extensions/browser/scripts/smoke.mjs` ช่อง Brave. ความเสี่ยงที่แจ้งแล้ว: คิว Figma ไม่มีเพดานอาจชนขีดจำกัด clientStorage เมื่อ offline นาน และอาจส่งซ้ำถ้า server ไม่ dedup ด้วย `heartbeat_id`. หลักฐาน: Figma 11 test + typecheck + build, Browser 47 test, Blender 6 test ผ่าน; ยังไม่ทดสอบกับ server จริง. ผู้ใช้ตอบ “Commit และ push” ให้ commit/push branch นี้; ไม่ครอบคลุม push/merge main, PR หรือการเผยแพร่ store.

การอนุมัติ 2026-11-11 (Cursor test harness, PR #126): ผู้ใช้ตอบ “อนุญาต” ผ่านกล่องคำถามให้แก้เฉพาะ `scripts/ai-attribution-integration.py` ให้ตรงกับ flow แบบ durable/on-demand sync ปัจจุบัน: scenario Cursor afterFileEdit เรียก `wakaclock sync` ก่อนอ่าน heartbeat และเลือกแถวตาม entity; scenario Cursor shell สร้าง producer binding ของ cursor ก่อน แล้วเรียก `capture run --once` ตามด้วย `sync`. ห้ามแตะ `extensions/ai-agents/**`, `emit-event.sh`, CLI crates หรือ producer/counting code; ต้องยืนยันกับ CLI ที่ build จาก HEAD. ไม่เปลี่ยน baseline แถวใด. ครอบคลุม commit ลง `claude/wizardly-cray-74aac3`; ไม่ครอบคลุม push หรือ merge main.

การอนุมัติ 2026-11-11 (ปฏิทินหน้า Heartbeats, PR #126): ผู้ใช้ตอบ “อนุญาต” ผ่านกล่องคำถามให้เพิ่มเฉพาะ prop `defaultMonth={parseISO(date)}` ให้ `<Calendar>` ใน `app/dashboard/(auth)/wakaclock/heartbeats/components/pulse-monitor.classic.tsx` และ `pulse-monitor.native.tsx` เพื่อให้ popover เปิดที่เดือนของวันที่กำลังดู — ไม่แตะ query, การนับเวลา, label, ข้อความ หรือค่าวันที่ที่ส่งออก (`yyyy-MM-dd`); test `heartbeat-pulse-monitor` ต้องผ่านโดยไม่แก้ test. ครอบคลุม commit ลง `claude/wizardly-cray-74aac3`; ไม่ครอบคลุม push หรือ merge main. ไม่เปลี่ยน baseline แถวใด.

การอนุมัติ 2026-11-08 (CI repair, PR #126): ผู้ใช้ตอบ “อนุญาต” ทั้งสามข้อผ่านกล่องคำถาม (ส่งต่อโดย session ประสานงาน): (1) แก้เฉพาะตัวพิมพ์ของ hex literal เป็นตัวใหญ่ใน `components/wakaclock/analytics/city/city-scene.ts` และ `lib/wakaclock/project-city.ts` ตามกฎ `unicorn/number-literal-case` — ค่าเท่าเดิมทุกตัว ไม่เปลี่ยน behavior; (2) แก้เฉพาะ test module ของ `crates/wakaclock-cli/src/opencode_plugin.rs` ให้ล็อกและคืนค่า `XDG_CONFIG_HOME` เอง และเพิ่ม test ว่า guard ยังปฏิเสธ custom root — guard และ production code ไม่เปลี่ยน; (3) commit และ push ลง `claude/wizardly-cray-74aac3` แล้วเปิด PR. ไม่เปลี่ยน baseline แถวใด. ไม่ครอบคลุม push หรือ merge main.

การอนุมัติ 2026-11-07 (Cinema — Time Core): ผู้ใช้ตอบ “Approve” ต่อ Time Core บน Overview: อ่าน `GET /durations` แบบอ่านอย่างเดียว (query key เดียวกับแผง Sessions) ตัวเลขใหญ่ “activity with timeout” ใช้ `wakatime_compatible_seconds` → `total_seconds` → ผลรวม `duration_seconds` ตามลำดับ, “Measured active” = `active_seconds` แสดงแยกไม่บวกรวม, แท่ง human/both/AI แสดงเฉพาะ `active_coverage === 'measured'`. ไม่อ่าน heartbeat ดิบ, ไม่แตะ backend/ingest/migration, ไม่เปลี่ยน baseline แถวใด.

การอนุมัติ 2026-11-07 (Cinema — layout ของหน้าที่แสดงเวลา): ผู้ใช้ตอบ “อนุญาตทั้งหมด” ให้แก้เฉพาะไฟล์ `.native` (ฝั่ง Cinema) และ CSS ใน `app/dashboard/(auth)/wakaclock/analytics/**`, `components/wakaclock/analytics/**`, `heartbeats/**` และแผง Sessions บน Overview เพื่อจัด layout/ตัวอักษร/ระยะ/สี เท่านั้น — ห้ามแตะ query, การคำนวณ, label, หน่วย, การปัดเศษ, ขอบช่วงเวลา และข้อความ empty state; `.classic` ไม่เปลี่ยน. test เดิมต้องผ่านโดยไม่แก้ข้อความที่ assert. ครอบคลุม commit ลง `claude/cinema-dashboard` (รวมการเปลี่ยนตัวเลขใหญ่ของ Time Core); ไม่ครอบคลุม push หรือ merge main.

การอนุมัติ 2026-11-02 (Agent Universe Phase 2, ทาง A): ผู้ใช้ตอบ “อนุญาต” ต่อแผนโหมด Live: `GET /api/v2/me/agents/live` อ่าน heartbeat ที่มี `ai_agent` ใน 15 นาทีล่าสุดแบบอ่านอย่างเดียวผ่าน `canonical_winner_relation` แสดงชื่อ Agent เฉพาะแถวที่ effective actor เป็น `ai_verified` และหน้าเว็บ poll ทุก 20 วินาที ไม่คำนวณ duration ไม่เปลี่ยน baseline แถวใด, ไม่มี migration และไม่แตะ ingest/queue/client. ไม่อ้างความเร็วการส่งข้อมูล เพราะ `created_at` มาจาก client. ไม่ครอบคลุม commit/push, merge main หรือทาง B (สัญญาณในหน่วยความจำตอนรับ heartbeat + SSE).

การอนุมัติ 2026-11-02 (Agent Universe ขั้น 1): ผู้ใช้ตอบ “อนุญาต” ต่อแผน `GET /api/v2/me/agents/universe` อ่านเฉพาะ `ai_usage_events` และ `project_identities` เป็นข้อมูลรายชั่วโมง ไม่อ่าน heartbeat ไม่คำนวณ duration และไม่ใช้ช่วง session เป็นเวลา ไม่เปลี่ยน baseline แถวใด, ไม่มี migration และไม่แตะ ingest/client. ไม่ครอบคลุม commit/push, merge main, เรียลไทม์ หรือเวลาต่อ Agent.

การอนุมัติ 2026-11-01 (Time Machine City): ผู้ใช้ตอบ “อนุญาต” ต่อแผนเมืองโค้ด: `GET /api/v1/dashboard/city` อ่าน path, `lines`, language และ `dependencies` รายไฟล์รายวันจาก `heartbeats_canonical` ไม่อ่านและไม่คำนวณเวลา ส่งเฉพาะ path แบบ relative. หน้า City ใช้ three.js ที่มีอยู่แล้ว. ไม่เปลี่ยน baseline แถวใด, ไม่มี migration และไม่แตะ ingest/client. ไม่ครอบคลุม commit/push, merge main หรือการคำนวณ complexity ฝั่ง client.

การอนุมัติ 2026-11-01 (Time Machine Phase 2): ผู้ใช้ตอบ “อนุญาต” ต่อแผนซ้อน PR/CI ของตัวเองบน Replay: `GET /api/v2/organizations/:id/me/github/replay-events` อ่านเฉพาะ Postgres, แสดงเฉพาะ PR ที่ผู้ใช้เป็นคนเปิดเองผ่าน GitHub identity ที่ยืนยันแล้ว และ repo ที่ผู้ใช้ bind ไว้. ไม่มีมุมมองทั้งทีม, ไม่เปลี่ยน baseline แถวใด, ไม่มี migration และไม่อ่าน ClickHouse. ไม่ครอบคลุม commit/push, merge main หรือการเก็บ Git commit เพิ่ม.

การอนุมัติ 2026-11-01 (Time Machine Phase 1): ผู้ใช้ตอบ “อนุญาต” ต่อแผน Replay ส่วนตัวแบบอ่านอย่างเดียว: `GET /api/v1/dashboard/replay` อ่าน `build_timeline(...).bridged` และ filter ชุดเดียวกับ explorer, หน้า `/dashboard/wakaclock/time-machine`, query อ่าน `ai_sessions` และ flag `ATOAXIS_TIME_MACHINE_ENABLED` (ปิดเป็นค่าเริ่มต้น). ไม่เปลี่ยน baseline แถวใด, ไม่มี migration และไม่แตะ ingest/client; ยอด replay ต้องเท่ากับ `summary.total_seconds` ของ explorer. ไม่ครอบคลุม commit/push, merge main หรือการเก็บ Git/CI เพิ่ม.

การอนุมัติ 2026-10-27 (AI transcript coverage, กลุ่ม A1/B/C): ผู้ใช้อนุมัติคำขอ 5 ส่วนรวม 3 กลุ่ม — A1: Cursor/Windsurf อ่าน usage ซ้ำโดยตัด fingerprint ออก (`core/src/ai/cursor.rs`, แบบเดียวกับ OpenCode); B: ตัวนับ 24 ชม. `budget_hit`/`source_busy`/`sync_lock_skip`/`parser_panic`/`schema_unknown` ในตาราง `ai_sync_events` (`core/src/ai/state.rs`, `core/src/ai/sqlite_source.rs`, `cli/src/main.rs`) แสดงเฉพาะ `ai status`/`ai sources list` ไม่ใส่ใน diagnostics ที่ upload; C: คำสั่ง `wakaclock.manageAiSources` ใน VS Code extension (`extensions/vscode/src/aiSources.ts`, `cli.ts` เพิ่ม 2 method, `commands.ts`, `package.json`) ไม่แตะ heartbeat/scheduler/queue; ไม่แตะ server/wire/timeline/locked baseline; ค่า `explicit` ใน `capture_service.rs` **ไม่รวม** (รอผล query Phase 00 0.7); ไม่รวม commit/push

การอนุมัติ 2026-10-26 (AI transcript coverage, auto sync ทุกเครื่องมือ): ผู้ใช้อนุมัติคำขอ 5 ส่วนให้แก้ `run_bounded_ai_sync` (`cli/src/main.rs`) ให้อ่านทุก parser ที่เปิดอยู่: Codex/Claude Code/Gemini CLI ลำดับและงบ 2 วินาทีเดิม, ตัวอื่นงบรวม ≤ 2 วินาทีต่อ heartbeat เรียงตามตัวที่ไม่ได้อ่านนานสุด ข้ามตัวที่อ่านภายใน 60 วินาทีและตัวที่ปิด, ส่งงบเวลาที่เหลือเข้า parser (`ParseContext.time_budget`, `parse_usage_within` ใน `core/src/ai/parser.rs`, `cursor.rs`, `sqlite_apps.rs`), ตาราง `auto_sync_schedule` ใน `core/src/ai/state.rs`, เช็ก lock ครั้งเดียว; consent แบบ A (คงเงื่อนไขเดิม); ไม่แตะ server/wire/timeline/locked baseline/extension; ไม่รวม commit/push

การอนุมัติ 2026-10-26 (AI transcript coverage, agent ID): ผู้ใช้อนุมัติแยกให้เพิ่ม `qwen-code`, `pi`, `kiro`, `factory-droid`, `ibm-bob`, `qoder` ใน `KNOWN_AGENT_IDS` (`core/src/ai/event.rs`, server-first) และ commit/push ขึ้น `claude/ai-transcript-coverage`; ไม่แตะ `main`, ไม่เพิ่ม alias

การอนุมัติ 2026-10-26 (AI transcript coverage ขั้น 7–9): ผู้ใช้อนุมัติแบบรวมตาม
`plans/ai-transcript-coverage/` (ขั้น 7 Gemini CLI + Antigravity, ขั้น 8 Tier 2 + cursor-agent, ขั้น 9 doctor/consent/
dashboard) บน `claude/ai-transcript-coverage`: parser ใหม่ส่งได้แค่ usage และเก็บ edit เป็น dry-run
(`AdapterRuntime::emits_edit_heartbeats`); ห้ามแตะ locked baseline, heartbeat wire format, server, timeline หรือ `main`;
commit/push ขึ้น branch นี้ได้หลังแต่ละขั้นผ่าน test; ต้องหยุดถามเมื่อต้องแตะไฟล์หรือพฤติกรรมนอกเงื่อนไข.
คำตอบประกอบ: Q4 Antigravity อ่านแค่ JSONL, Q5 tool ที่มีแค่ token แสดงในหน้า usage/cost, Q6 อ่าน log อัตโนมัติ
และปิดรายเครื่องมือได้. ไม่ครอบคลุมขั้น 10–11 (ทดสอบรวม, เปิดส่ง edit) และไม่ใช่การรับรอง release.

การอนุมัติ 2026-10-10 (Heartbeat → Capture AI → Client Release): ผู้ใช้สั่ง
“PLEASE IMPLEMENT THIS PLAN” ให้ทำ H1–H5, C1–C4 และ R1–R3 บน
`codex/heartbeat-capture-release` จาก `90774c9`: editor metadata journal,
durable stdin ACK, persistent runtime controls, additive activity contract,
adapter capabilities และ internal packaging. รักษา baseline ทุกแถวและ ID/revision
เดิม; live certification, native OS tests และ canary เป็นหลักฐานแยก ไม่ใช่ผล
จำลอง. ไม่อนุญาต push/merge main หรือ publish stable/Marketplace.

การอนุมัติ 2026-10-10 (GitHub closure): ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” ให้ปิด session-context adapters/durable verification, paginated sessions, atomic revisioned links, relationship history, merged-PR cost ถึงเวลา merge, privacy/retention/restore และ certification tests บน staging แยก ต่อจาก 579967b. รักษา canonical heartbeat/usage, duration/timeout และ baseline ทุกแถว; GitHub จริง/Windows/บัญชีที่สองยัง pending เมื่อหลักฐานไม่พร้อม. ไม่ครอบคลุม push/merge main หรืออ้าง production readiness.

การอนุมัติเผยแพร่ 2026-10-09 (GitHub integration): ผู้ใช้สั่ง “commit แล้ว push ให้หน่อย” อนุญาต commit/push source, additive migration, tests, staging scripts และเอกสารของงานนี้ไปยัง `codex/atoaxis-team` ไม่รวม credential, รายงานส่วนตัว, backup, runtime/build artifacts หรือการแก้จากงานอื่น; ไม่อนุญาต push/merge เข้า main และไม่ใช่การรับรอง integration หรือ production release.

การอนุมัติ 2026-10-08 (GitHub integration): ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” สำหรับ GitHub App/OAuth, durable webhook/sync, verified repository mapping รายสมาชิก, session-context stream แยกจาก heartbeat/usage, UI/privacy/retention และ staging แยกผ่าน tunnel พร้อม client certification macOS/Windows. อนุญาตเปลี่ยน client metadata/queue/tests ที่จำเป็นในขอบเขตนี้ รักษา heartbeat IDs, timestamp และ baseline ทุกแถว; ไม่อนุญาต commit/push ของงานใหม่หรือ push/merge main และห้ามอ้าง certification ก่อนมีผลจริง.

การอนุมัติ 2026-10-08 (Team Phase 2): ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” สำหรับ closed-week privacy registry, consent/read concurrency, Team-only retention/restore guard, measurement health/Trust UI และ canary day-scoped revisions พร้อม isolated fixtures. ไม่เปลี่ยน heartbeat/capture/duration baseline และไม่อนุญาต push/merge เข้า main.

การอนุมัติเผยแพร่ 2026-10-08 (Team Phase 2): ผู้ใช้สั่ง “commit แล้ว push ให้หน่อย” หลังการส่งมอบ Phase 2 อนุญาต commit/push source, migration, tests และเอกสารของงานนี้ไปยัง `codex/atoaxis-team` รวม lifecycle/recovery และ canary ที่อยู่ในแผนที่อนุมัติไว้ ไม่รวม credential, incident output, backup หรือ runtime/build artifacts; ไม่อนุญาต push/merge เข้า main และไม่ใช่การอนุมัติ production release.


การอนุมัติ 2026-10-08 (Team): ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” สำหรับ AtoAxis Team: metadata-only, consent มีเวอร์ชัน/เวลาเริ่มแชร์, tenant/team/repository scope, suppression ขั้นต่ำ 5 ผู้ร่วมข้อมูลจริง, GitHub durable inbox, confirmed work links, provider certification และ billing ที่ปิดจนมี configuration/evidence. รักษา heartbeat ID/timestamp และ baseline ทุกแถว; ทำบน branch `codex/...` เท่านั้น. ไม่อนุญาต push/merge เข้า main และไม่ถือว่า external release gates ผ่านโดยไม่มีผลทดสอบจริง.

การอนุมัติเผยแพร่ 2026-10-08 (Team): ผู้ใช้สั่ง “commit แล้ว push ให้หน่อย” อนุญาต commit/push งาน Team foundation ที่ทำเสร็จไปยัง `codex/atoaxis-team` พร้อมบันทึกกฎห้าม push เข้า main. ไม่รวม credential, ข้อมูล incident ส่วนตัว, backup หรือ runtime/build artifacts; ไม่อนุญาต push/merge เข้า main และไม่ใช่การอนุมัติ production release.

การอนุมัติเพิ่มเติม 2026-10-07: ผู้ใช้สั่ง “PLEASE IMPLEMENT THIS PLAN” สำหรับ capture กิจกรรม Codex จาก task/tool/message metadata, collector 15s พร้อม durable cursor/inbox, replay event จริง, capture health และ supervision ของบริการเดิมเมื่อ login. เพิ่มข้อมูลนำเข้าโดยรักษาค่าทุกแถวของ baseline และสูตรเดิม; ไม่ครอบคลุม commit/push หรือสร้างฐานข้อมูลใหม่แทน volume เดิม.

การอนุมัติ 2026-10-08: ผู้ใช้สั่ง “แก้ code ส่วนไหนไปบ้าง commit แล้ว push ให้หน่อย” อนุญาต commit/push งาน delivery, capture และ service recovery ตามสองแผนข้างต้น โดยไม่รวม credential, backup ฐานข้อมูล, runtime binary และหลักฐาน incident ส่วนตัว.

ก่อนแก้ protected scope ให้ส่งคำขอที่ระบุครบทุกข้อ:

1. **ไฟล์ที่จะเปลี่ยน** — ใช้ absolute/repository path และระบุว่าไฟล์ใดเป็น source of truth
2. **สิ่งที่จะทำ** — อธิบาย logic หรือ contract ที่จะเปลี่ยนแบบสั้นและเฉพาะเจาะจง
3. **เหตุผลและผลลัพธ์ที่คาดหวัง** — behavior ก่อน/หลัง และผลต่อผู้ใช้หรือข้อมูล
4. **ความเสี่ยง** — โดยเฉพาะ accepted event loss, duplicate, idle over-count,
   under-count, ordering, retry, timezone และ backward compatibility
5. **หลักฐานที่จะเก็บ** — tests, fixtures, replay, metrics, migration check และ rollback plan

จากนั้นถามตรง ๆ ว่าอนุญาตให้แก้ scope นี้หรือไม่ และต้องรอคำตอบยืนยันก่อนลงมือ
คำว่า “ช่วยดู”, “ทำต่อ”, “แก้ให้หน่อย” หรือมีแผนอยู่แล้ว ไม่ถือเป็น approval สำหรับ
protected change หากยังไม่ได้บอก scope และผลลัพธ์ตามรายการข้างต้น.

## หลังได้รับอนุญาต

- เปลี่ยนให้น้อยที่สุดและห้ามแก้ไฟล์นอก scope โดยไม่แจ้งใหม่
- ห้ามทำ formatting/bulk rewrite ปนกับ logic change
- รักษา wire format, idempotency, deduplication, retry และ rollback contract เดิม
  เว้นแต่ผู้ใช้อนุมัติให้เปลี่ยนอย่างชัดเจน
- เพิ่มหรือปรับ regression test ของ invariant ที่ได้รับผลกระทบ
- หลังทำเสร็จต้องรายงาน **actual result** เทียบกับ expected result, รายชื่อไฟล์ที่แก้,
  test/evidence ที่ผ่านหรือไม่ผ่าน, ความเสี่ยงที่เหลือ และผลต่อ production

## สิ่งที่ถือว่าเป็น time-counting logic

ถือว่าอยู่ใน protected scope ทันทีถ้าเกี่ยวข้องกับอย่างใดอย่างหนึ่งต่อไปนี้:

- `Heartbeat`, heartbeat wire format, `active_seconds`, timestamp, revision หรือ dedup
- `ActivitySegment`, `activity_intervals`, canonical timeline หรือ interval union
- idle timeout, gap/bridge, overlap, session/block boundary หรือ timezone clipping
- การเลือก accepted/rejected heartbeat, ordering, replay, retry, offline queue หรือ bulk ingest
- การคำนวณ duration, summary, stats, project analytics หรือ readback ที่ derived จาก heartbeat
- การเปลี่ยน event cadence, payload, source/actor attribution ที่ทำให้เวลา/กิจกรรมเปลี่ยน
- การเปลี่ยน ClickHouse schema/DDL, migration หรือ consumer/transport ที่อาจทำให้ event หาย/ซ้ำ

กฎจากเนื้อหานี้มีผลเหนือ file map ด้านล่าง: หากไฟล์ใหม่มี dependency หรือทำงานแบบใด
ข้างต้น ให้ถือว่า protected และถามก่อน แม้ชื่อไฟล์จะไม่มีคำว่า heartbeat ก็ตาม.

## Protected file map

ให้โหลดเฉพาะกลุ่มที่ตรงกับงาน ไม่ต้องอ่าน repository ทั้งหมด.

### 1. Server ingest, canonical timeline และ duration

| Path | หน้าที่ |
| --- | --- |
| `backend/api/src/handlers/v1/heartbeats.rs` | HTTP heartbeat/bulk ingress |
| `backend/api/src/handlers/v1/durations.rs` | duration/readback API |
| `backend/api/src/handlers/v1/wakatime_import.rs` | raw heartbeat import endpoint |
| `backend/api/src/services/heartbeat.rs` | heartbeat business flow |
| `backend/api/src/services/heartbeat_ingest.rs` | validation, ingest state และ transport path |
| `backend/api/src/services/activity_timeline.rs` | canonical, overlap-free activity intervals |
| `backend/api/src/services/duration.rs` | WakaTime-compatible duration calculation |
| `backend/api/src/services/kafka_heartbeat.rs` | Kafka heartbeat ingest/verification path |
| `backend/api/src/services/wakatime_import.rs` | imports raw heartbeat history into the canonical store |
| `backend/api/src/repository/heartbeat.rs` | ClickHouse heartbeat/activity persistence and DDL |
| `backend/api/src/model/heartbeat.rs` | server heartbeat wire/model contract |
| `backend/api/src/model/wakatime_import.rs` | imported heartbeat payload contract |
| `backend/api/src/model/duration.rs` | duration response contract |
| `backend/api/src/bin/heartbeat-*.rs` | enrichment/verifier processing |

Also protected: any live `backend/api/src/handlers/`, `services/`, `repository/`,
`model/` or `infrastructure/` file that reads/writes `wakaclock.heartbeats`,
`activity_intervals`, `active_seconds`, `IDLE_TIMEOUT_MINUTES`, `ActivitySegment`,
or calls the heartbeat/timeline/duration services.

Derived consumers such as `backend/api/src/services/{all_time.rs,stats.rs,insights.rs,
dashboard_analytics.rs,project_analytics.rs}` are protected whenever they build or
present values from `ActivityTimelineService` or heartbeat rows. Do not change one
derived surface's calculation independently from the canonical timeline.

### 2. Client wire format, transport and offline delivery

| Path | หน้าที่ |
| --- | --- |
| `backend/api/crates/wakaclock-core/src/heartbeat.rs` | canonical client heartbeat type and interval helpers |
| `backend/api/crates/wakaclock-core/src/api_client.rs` | API delivery, filtering and retry classification |
| `backend/api/crates/wakaclock-core/src/queue.rs` | durable offline heartbeat queue |
| `backend/api/crates/wakaclock-core/src/broker.rs` | client broker/transport boundary |
| `backend/api/crates/wakaclock-cli/src/**` | CLI heartbeat producer and queue flush |
| `frontend/app/lib/wakaclock/endpoints.ts` | dashboard heartbeat/duration read and send endpoints |
| `extensions/vscode/src/**` | editor events, buffering, CLI delivery and external-file events |
| `extensions/browser/shared/**` | browser activity producer |
| `extensions/desktop-tracker/src/**` | desktop activity producer/privacy boundary |
| `extensions/ai-agents/**` | AI-agent heartbeat/event hooks |

การเปลี่ยน `wakaclock-core::heartbeat` ต้องเปลี่ยน server model และ ClickHouse DDL
พร้อมกันตาม [backend/crates.md](backend/crates.md); ห้ามแก้เพียงฝั่งเดียว.

### 3. Schema, audit และ data contracts

| Path | หน้าที่ |
| --- | --- |
| `backend/api/migrations/**` ที่แตะ heartbeat/activity/duration | schema หรือ audit ที่กระทบ ingest/readback |
| `migrations/**` ที่แตะ heartbeat/activity/duration | legacy/local schema contract |
| `backend/api/crates/wakaclock-core/src/ai/**` เมื่อ event ถูกแปลงเป็น activity/heartbeat | AI attribution ที่เปลี่ยน activity evidence |

ห้าม destructive migration ใน scope นี้โดยไม่มี approval แยกต่างหากและแผน rollback.

### 4. Dashboard/readback ที่ตีความเวลา

| Path | หน้าที่ |
| --- | --- |
| `frontend/app/app/dashboard/(auth)/wakaclock/heartbeats/**` | heartbeat inspection/send UI |
| `frontend/app/app/dashboard/(auth)/wakaclock/analytics/**` | timeline/analytics readback |
| `frontend/app/components/wakaclock/analytics/**` | duration/timeline presenters |
| `frontend/app/components/wakaclock/duration-timeline.tsx` | duration interval display |
| `frontend/app/components/wakaclock/range-picker.tsx` | range/timezone input boundary |
| `frontend/app/lib/wakaclock/{analytics.ts,dashboard-analytics-presenters.ts,format.ts}` | readback/formatting semantics |

Pure visual changesยังต้องถามก่อนถ้าแตะ label, unit, rounding, interval boundary,
empty state หรือข้อความที่อาจทำให้ผู้ใช้เข้าใจจำนวนเวลาเปลี่ยนไป.

## Safe investigation and token-efficient routing

เมื่อ task กล่าวถึง heartbeat/time/activity ให้ทำตามลำดับนี้:

1. อ่านเอกสารนี้ก่อน
2. อ่านเฉพาะไฟล์หลักในกลุ่มที่เกี่ยวข้อง ไม่โหลด `.context/` ทั้งหมด
3. ใช้ `rg` หา symbol/field ที่เกี่ยวข้องก่อนเปิดไฟล์ใหญ่:

```bash
rg -n "Heartbeat|ActivitySegment|active_seconds|activity_intervals|IDLE_TIMEOUT|union_activity_seconds|/heartbeats" \
  backend/api extensions frontend/app
```

4. ถ้าต้องแก้ protected scope ให้หยุดและขอ approval ตาม template ด้านบน
5. หลัง approval ค่อยเปิดไฟล์เต็ม, แก้ minimal diff และรัน test เฉพาะชั้นที่ได้รับผล

Reference หลักสำหรับ semantics คือ [docs/current-system-context.md](../docs/current-system-context.md),
[architecture.md](architecture.md), [backend/crates.md](backend/crates.md) และ
[extensions/overview.md](extensions/overview.md). เอกสารเหล่านี้อธิบาย behavior ปัจจุบัน;
แผนงานหรือ issue ไม่ใช่หลักฐานว่า logic ใดเปิดใช้แล้ว.

## Minimum evidence after an approved change

ต้องเลือก evidence ตาม scope แต่โดยทั่วไปประกอบด้วย:

- unit/regression tests ของ timeline, idle gap, overlap, dedup และ retry ที่ได้รับผล
- wire/serialization compatibility test ถ้าเปลี่ยน model หรือ client
- queue/offline/replay test ถ้าแตะ transport
- integration/readback test ยืนยัน accepted event ไม่หายและไม่นับซ้ำ
- `cargo fmt`, `cargo check`, targeted `cargo test` ใน `backend/api`
- test/lint/typecheck ของ client ที่แก้ และ evidence ของ migration ถ้ามี
- รายงานว่า default production mode และ rollback behavior ยังเหมือนเดิม

ห้ามสรุปว่า time-counting ถูกต้องจาก compile ผ่านอย่างเดียว.

Phase 2 lifecycle continuation: ตรวจพบ LaunchAgent เดิมทั้งสามมี persisted disabled override; แก้ explicit installer ให้ enable ก่อน bootstrap และเพิ่ม fixture จำลอง disabled state ภายในขอบเขต lifecycle/recovery ที่ผู้ใช้อนุมัติ ไม่เปลี่ยน producer/capture/duration/timeout หรือส่ง event สังเคราะห์เข้า account จริง.
