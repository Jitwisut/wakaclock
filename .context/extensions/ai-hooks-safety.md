# AI Agent Hook Safety and Verification Rules (ChatGPT/Codex, Claude Code, Antigravity)

**Owner rule recorded 2026-12-08.**  
Applies to every change touching **ChatGPT/Codex (`codex`)**, **Claude Code (`claude-code`)**, **Antigravity (`antigravity`)**, or any shared AI-agent tracking hook / transcript sync path (`native_hooks.rs`, `native_activity.rs`, `native_spool.rs`, `activity-producer.py`, `context-producer.py`, `tool-boundary-producer.py`, `codex.rs`, `claude.rs`, `antigravity.rs`, `parser_registry.rs`, `capture_service.rs`, `extensions/ai-agents/**`, and AI sync / heartbeat builders in `wakaclock-cli`).

> [!IMPORTANT]
> **กฎหลักห้ามเสื่อมถอย (3 Core Agents Non-Regression):** Hook และระบบตรวจจับของทั้ง 3 ตัวหลัก ได้แก่ **ChatGPT/Codex (`codex`)**, **Claude Code (`claude-code`)** และ **Antigravity (`antigravity`)** **ต้องสามารถตรวจจับได้เหมือนเดิมเสมอ** การแก้หรือปรับปรุงตัวใดตัวหนึ่งต้องไม่ทำให้ตัวอื่นใน 3 ตัวนี้ตรวจจับหลุด หาย หรือนับซ้ำ

กฎนี้ทำงาน**ร่วมกับ** [.context/heartbeat-safety.md](../heartbeat-safety.md) — ก่อนแก้โค้ดใน protected scope หรือเปลี่ยนการตั้งค่า hook/CLI จริงบนเครื่อง ยังต้องส่งคำขออนุมัติครบ 5 ข้อ (+ 3 ข้อ Locked baseline) และรอคำยืนยันก่อนทุกครั้ง ห้ามละเมิด Locked baseline แถว 1–7 และห้ามส่ง prompt, โค้ด, diff หรือ OAuth token ออกนอกเครื่อง

---

## 1. แก้อย่างไรให้ Hook และ Tracking ของทั้ง 3 ตัวทำงานติดจริง

### 1.0 สัญญาร่วมของทั้ง 3 ตัวหลัก (`codex`, `claude-code`, `antigravity`)
- ทั้ง 3 ตัวต้องยังคงอยู่ใน `AUTO_SYNC_COUNTED` (`wakaclock-cli/src/main.rs`) และ `emits_edit_heartbeats(id) == true` (`wakaclock-core/src/ai/parser_registry.rs` + `tests/attribution_conformance.rs`)
- **ChatGPT / Codex (`codex`):** รักษาการอ่าน transcript (`~/.codex/sessions/...` ทั้ง CLI และ Desktop), git-sweep / tool-boundary hooks (`extensions/ai-agents/codex/`), การจับคู่ alias hook↔transcript ด้วย ID เท่านั้น และ `capture_service.rs` scan/handoff
- **Claude Code (`claude-code`):** รักษา plugin/native hooks (`extensions/ai-agents/plugins/atoaxis-heartbeat/`, `.claude/settings.json`), การตัดซ้ำ hook↔transcript ด้วย `tool_use_id` (ห้ามใช้ fallback ตามเวลา), `ClaudeCodeParser`, และ `capture_service.rs` scan/handoff
- **Antigravity (`antigravity`):** รักษาทั้ง native hook (`~/.gemini/config/hooks.json`) และ transcript parser (`AntigravityParser`) + bounded live sync ใน `capture_service.rs` ตามรายละเอียดข้อ 1.1–1.2 ด้านล่าง

### 1.1 Antigravity Native Hook (`~/.gemini/config/hooks.json`)
- **ตำแหน่งและกลุ่ม:** เขียนเฉพาะ top-level group ชื่อ `"atoaxis-native-activity"` ใน `~/.gemini/config/hooks.json` (หรือ `.agents/hooks.json` ระดับ workspace) โดยรักษา hook อื่นของผู้ใช้ทั้งหมดและห้ามเขียนทับ/ตาม symlink
- **โครงสร้าง event ที่ Antigravity 2.x ยอมรับ:**
  - `PostToolUse` ต้องเป็นรูปแบบ **grouped** มี `matcher` และ `hooks`:
    ```json
    [{"matcher": "", "hooks": [{"type": "command", "command": "...", "timeout": 10}]}]
    ```
  - `PostInvocation` และ `Stop` เป็น **flat list** ของ handler objects โดยตรง (`[{"type": "command", "command": "...", "timeout": 10}]`)
  - **ห้ามติดตั้ง `PreToolUse`** สำหรับการเก็บสถิติ เพราะ `PreToolUse` บังคับคืน `decision` ซึ่งจะไปแทรก permission flow ของผู้ใช้
- **Input / Output Contract:**
  - Antigravity ส่งคีย์แบบ **camelCase** (`conversationId`, `workspacePaths`, `stepIdx`, `invocationNum`, `executionNum`, `fullyIdle`, `error`, `hookEventName`, `cwd`) และ **ไม่ส่ง `timestamp`** → `native_activity.rs` ต้อง fallback ไปใช้ `hook_observed` และ `activity-producer.py` ต้องรับ `--event` เพื่อระบุชื่อ event ให้ชัดเจน
  - `stdout` ของสคริปต์ hook ต้องเป็น JSON ว่าง `{}` เท่านั้น ห้ามพิมพ์ log หรือข้อความเตือนลง `stdout` (ส่ง warning ไป `stderr` เท่านั้น)
  - `workspacePaths` ปัจจุบัน resolve ได้เมื่อเปิด 1 workspace (`len == 1`) หากเปิดหลาย workspace จะถูกจัดเป็น `activity_project_context_unresolved`
- **Python Runtime ใน GUI App (macOS):**
  - `activity-producer.py` และ `context-producer.py` ต้องทำงานได้บน `/usr/bin/python3` (**Python 3.9+**) ห้ามใช้ syntax เฉพาะ Python 3.10+ (เช่น `match/case` หรือ `str | None`) เพราะ GUI app อาจไม่เห็น Homebrew/Framework Python ใน `PATH`
- **Synchronizing Binary & Service:**
  - หลัง build CLI ใหม่ ต้องรัน `wakaclock ai activity-setup --adapter antigravity --yes` และ `wakaclock capture install` เพื่อให้ `antigravity-producer.json` และ `com.atoaxis.wakaclock.capture` ชี้ไปยังไบนารี staged รุ่นเดียวกัน

### 1.2 Antigravity Transcript Parser (`antigravity.rs` + `capture_service.rs`)
- **Double-encoded `tool_calls[].args` (Antigravity 2.38+):**
  - ค่าแต่ละฟิลด์ใน `tool_calls[].args` ถูกเก็บเป็น JSON-encoded string ซ้อนอีกชั้น (เช่น `"Path": "\"/abs/path\""`, `"Overwrite": "true"`, `"Target": "\"a\\nb\""`)
  - ต้อง unwrap ด้วย `decode_arg_string` / `decode_arg_bool` ก่อนตรวจ `is_internal_store`, ก่อนส่งเข้า `BrokerEventV1::normalize()` (ไม่อย่างนั้นจะโดนปฏิเสธด้วย `entity must be an absolute path`) และก่อนนับบรรทัด (`count_content_lines`)
- **Truncated Arguments (`<truncated N bytes>`):**
  - หาก `Path` ยังครบและผล `GENERIC` เป็น `DONE` แต่ `Edits` / `Target` / `Replacement` / `Content` ถูก Antigravity ตัดทอน **ห้ามทิ้งทั้ง edit** ให้ส่ง event ด้วย `lines_added: None, lines_deleted: None` (ไม่เดาหรือแต่งตัวเลขบรรทัด)
- **Internal Artifact Filter (ทุก surface):**
  - ต้องข้ามการเขียนไฟล์ใต้ `.gemini/{antigravity,antigravity-ide,antigravity-cli,antigravity-acp}` ข้ามทุก surface เพื่อไม่ให้ไฟล์ artifact (เช่น `walkthrough.md`) หลุดไปเป็นโค้ดโปรเจกต์
- **Editor Naming & Live Sync:**
  - `build_ai_heartbeat` ต้อง prefix ชื่อ agent เมื่อ `producer_surface` เป็นชื่อ surface เปล่า (เช่น `desktop` → `antigravity-desktop`) ห้ามส่ง `editor = "desktop"`
  - `capture_service.rs` ต้องคงรอบ `run_bounded_agent_sync(..., "antigravity", ...)` ใน live tick เพื่อให้อ่าน transcript ได้อัตโนมัติแม้ไม่ได้เปิด VS Code และไม่ใช้ `--from-start` เพื่อไม่ backfill วันเก่า

---

## 2. แนวทางเมื่อวิธีเดิมติดข้อจำกัด (Keep It Working Rule)

หากสเปกของ Antigravity หรือ AI host เปลี่ยนแปลงจนแนวทางในข้อ 1 ใช้ไม่ได้ตรงๆ (เช่น เปลี่ยน path `hooks.json`, เปลี่ยนชื่อ event/field, เปลี่ยนรูปแบบ JSON ใน `transcript.jsonl`, หรือ hook ไม่ยิงในบางโหมด) **ห้ามปล่อยค้างหรือปิดงานในสภาพที่ตรวจจับไม่ได้**:

1. **ตรวจสเปกจริงจากเครื่องก่อนเสมอ:** อ่านเอกสาร hook รุ่นปัจจุบันในเครื่อง (เช่น `~/.gemini/antigravity/builtin/skills/agy-customizations/docs/hooks.md`) และตรวจโครงสร้างจริงของ `transcript.jsonl` (อ่านเฉพาะ key/type/schema ห้ามเก็บหรือส่งเนื้อหา prompt/โค้ด)
2. **หาทางออกที่ทำให้ตรวจจับใช้งานได้จริง:** ปรับ schema/field mapping, เพิ่ม fallback parser, หรือใช้ทั้งช่องทาง native hook และ transcript parser ทำงานคู่กันให้ได้ผลจริง
3. **ยึดกรอบความปลอดภัยเดิม:** เสนอคำขออนุมัติ 5+3 ข้อตาม [.context/heartbeat-safety.md](../heartbeat-safety.md) ก่อนแก้ protected code และรักษา privacy (metadata/counts only) + idempotent event IDs + Locked baseline แถว 1–7 ไว้ครบ

---

## 3. เกณฑ์บังคับ: ต้องทดสอบว่าทั้ง 3 ตัว (`codex`, `claude-code`, `antigravity`) ยังทำงานได้จริงก่อนปิดงานทุกครั้ง

**ห้ามปิดงาน**ที่แก้ไขหรือเกี่ยวข้องกับ AI hooks หรือ transcript tracking จนกว่าจะผ่านและรายงานผลจริงครบทั้ง 4 ขั้น โดยยืนยันว่าทั้ง **ChatGPT/Codex**, **Claude Code** และ **Antigravity** ยังตรวจจับได้เหมือนเดิม:

1. **Unit, Conformance & Lint Gates (ครอบคลุมทั้ง 3 ตัว):**
   - `cargo test -p wakaclock-core` (ยืนยันผ่านทั้ง `codex`, `claude`, `antigravity`, `parser_registry`, `attribution_conformance` และ `emits_edit_heartbeats` = `true` ครบทั้ง 3 ตัว)
   - `cargo test -p wakaclock-cli --bin wakaclock` (รวม `native_hooks`, `capture_service`, `broker`, `producer_tool_boundary`)
   - `cargo clippy -p wakaclock-core -p wakaclock-cli --all-targets -- -D warnings`
   - `rustfmt --edition 2021 --check` บนไฟล์ Rust ที่แก้ไข
   - `/usr/bin/python3 -m py_compile` บน `activity-producer.py` และ `context-producer.py` (ตรวจความเข้ากันได้กับ Python 3.9 ของ macOS) + รัน hook/producer tests ใน `extensions/ai-agents/` เมื่อแก้สคริปต์ hook
2. **Live Hook Smoke Verification (ตรวจไม่ให้ hook ของทั้ง 3 ตัวพัง):**
   - ทดสอบ pipe payload ตามสเปกของตัวที่แก้ (เช่น `PostToolUse` camelCase เข้าคำสั่งจริงใน `~/.gemini/config/hooks.json` ด้วย `/usr/bin/python3` สำหรับ Antigravity, หรือ hook ของ `claude-code` / `codex` เมื่อแก้ส่วนร่วม)
   - ยืนยันว่า exit code = `0`, `stdout` ตรง contract (`{}` สำหรับ Antigravity), และเข้า `capture.db` (`activity_inbox_v2`) / ถูก handoff (`handed_off = 1`) จริง
3. **Live Transcript Sync Verification:**
   - ทดสอบ `wakaclock ai sync --agent <agent>` (หรือ `--dry-run` สำหรับตัวที่ไม่ได้แก้เพื่อเช็ก regression) บน session ปัจจุบันหรือ fixture จริง — ห้าม backfill วันเก่าโดยไม่รับอนุญาต
   - ยืนยันว่า `broker accepted > 0`, ไม่มี `Validation error` ข้าม event, แยก line count หลายบรรทัดได้ถูกต้อง และไม่มีไฟล์ใต้ `.gemini/` หลุดเข้ามา
4. **End-to-End Server / ClickHouse Readback:**
   - Query ยืนยันแถวใหม่ใน `wakaclock.heartbeats` (ตรวจ `project`, `editor`, `entity`, `actor_type = 'ai_verified'`, `ai_agent`, `ai_model`, `ai_lines_added`, `ai_lines_deleted`) และ `wakaclock.ai_usage_events` พร้อมยืนยันว่าทั้ง `codex`, `claude-code` และ `antigravity` ยังคงส่งและอ่านกลับได้ปกติ
   - เปรียบเทียบยอดเวลาก่อน/หลังเพื่อให้แน่ใจว่าวันเก่าไม่ได้ถูก backfill และข้อมูลใหม่เข้าครบตามที่คาด พร้อมระบุ rollback command ในรายงานปิดงาน
