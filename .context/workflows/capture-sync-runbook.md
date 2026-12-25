# Workflow: Capture, Delivery & Sync Status — Build, Rollout, and Error Recovery

**Owner rule recorded 2026-12-09.**  
คู่มือและกฎบังคับสำหรับขั้นตอนการสร้าง ทดสอบ ติดตั้ง รีโหลด service (`wakaclock` CLI, `wakaclock-server`, `next dev`) และวิธีตรวจวินิจฉัย/แก้ไข error บนหน้า **Sync status** ให้กลับมาเป็นแถบเขียว (**All activity synced**) โดยไม่ทำลายข้อมูลและไม่ทำให้ 3 core agents (`codex`, `claude-code`, `antigravity`) เสื่อมถอย

อ่านร่วมกับ:
- [../heartbeat-safety.md](../heartbeat-safety.md) — กฎ protected scope, Approval Gate 5 ข้อ และ Locked baseline แถว 1–7
- [../extensions/ai-hooks-safety.md](../extensions/ai-hooks-safety.md) — สัญญา hook/parser และ non-regression ของทั้ง 3 core agents
- [../storage.md](../storage.md) — กฎการใช้ `CARGO_TARGET_DIR` ร่วมกันและควบคุมขนาด build cache
- [debugging.md](debugging.md) — การดีบัก API server, auth, CORS และ dashboard ทั่วไป

### ตรวจคิวออฟไลน์บน macOS

เครื่องที่เปิดใช้ `local.atoaxis-parity.recovery` เรียก `wakaclock on-demand recover` เมื่อเข้าสู่ระบบและทุก 60 วินาทีขณะตื่น แม้ไม่มีเหตุการณ์ใหม่ รอบที่พลาดช่วงพักเครื่องอาจรวมเป็นรอบเดียว ตรวจด้วย `launchctl print gui/$(id -u)/local.atoaxis-parity.recovery` และดู `runs` กับ `last exit code` หลังจบรอบ

- ตัวตรวจใช้ lock ของ worker เดิม เมื่อ worker ทำงานอยู่จะปล่อยให้ worker จัดการไฟล์และตรวจเฉพาะการส่งด้วย lock ของ delivery ส่วนงานที่ไม่มี worker จะตรวจ spool, inbox, cursor และคิวของบัญชีปัจจุบัน กรณีปิด capture หรือพัก delivery ให้ตรวจสถานะการพักก่อน
- รอบตรวจ 60 วินาทีไม่ใช่กำหนดว่าส่งเสร็จภายในหนึ่งนาที ตรวจ `next_retry_at`, Retry-After และเวลาหมด lease ก่อนวินิจฉัย ห้ามเร่งโดยแก้ฐานข้อมูลหรือรีเซ็ต cursor
- หลัง ACK ระบบเก็บใบตอบรับพร้อมกับนำแถวออกจากคิว และตรวจรหัสกับ revision ผ่าน `/api/v2/me/heartbeats/readback` รอบละไม่เกิน 100 รายการ ผล missing หรือ unavailable ให้รอตรวจอีกครั้ง ผล conflict ต้องตรวจหลักฐาน อย่าส่ง heartbeat ซ้ำเพราะยังไม่พบข้อมูลปลายทาง
- ในหน้า Sync ให้แยกไฟล์ hook ที่รออ่าน เหตุการณ์ที่รอส่งต่อ heartbeat ที่รอส่ง และรหัสที่รอตรวจ รายการเหล่านี้อาจมาจากงานเดียวกัน ห้ามนำมาบวกเป็นจำนวนไฟล์ โหมด offline แสดงข้อมูลล่าสุดที่รายงานได้
- การถอดตัวตรวจใช้ `launchctl bootout gui/$(id -u)/local.atoaxis-parity.recovery` แล้วเก็บ plist ไว้นอก LaunchAgents ก่อนคืน CLI และโปรไฟล์ hook จากสำเนาที่ตรวจแล้ว ห้ามเขียนทับฐานข้อมูลปัจจุบันด้วยสำเนาก่อนทดสอบ

ตัวอย่างติดตั้งครั้งแรกหลังสำรองข้อมูลและติดตั้ง CLI รุ่นที่มีคำสั่งนี้แล้ว ห้ามวางทับ plist ที่ผู้ใช้ตั้งค่าไว้ และอย่าใส่ API key ใน plist

```sh
(
  set -eu
  umask 077
  label=local.atoaxis-parity.recovery
  plist="$HOME/Library/LaunchAgents/$label.plist"
  "$HOME/.local/bin/wakaclock" on-demand recover --help >/dev/null
  test ! -e "$plist"
  plutil -create xml1 "$plist"
  plutil -insert Label -string "$label" "$plist"
  plutil -insert ProgramArguments -json '["","on-demand","recover"]' "$plist"
  plutil -replace ProgramArguments.0 -string "$HOME/.local/bin/wakaclock" "$plist"
  plutil -insert StartInterval -integer 60 "$plist"
  plutil -insert RunAtLoad -bool YES "$plist"
  plutil -insert LowPriorityIO -bool YES "$plist"
  plutil -insert ProcessType -string Background "$plist"
  plutil -insert EnvironmentVariables -json '{"PATH":"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"}' "$plist"
  plutil -lint "$plist"
  launchctl bootstrap "gui/$(id -u)" "$plist"
)
```

**โหมด on-demand (2026-12-22):** CLI เก็บและส่งข้อมูลได้โดยไม่ต้องมี LaunchAgents. กิจกรรมแต่ละครั้งเปิด worker ชั่วคราวที่รอ 120 วินาที ทำงาน แล้วปิดตัว (`wakaclock-cli/src/on_demand.rs`).
- `capture status` = `idle` หมายถึงรอบล่าสุดสะอาดและไม่มีคำขอค้าง; `request_overdue: true` หมายถึงมีคำขอค้างเกิน 10 นาที (ค้างจริง); `gap` หมายถึงมี session ที่อยู่นอกช่วง 24 ชั่วโมงและยังไม่เคยถูกอ่าน ให้กู้ด้วย `wakaclock capture run --date YYYY-MM-DD`
- Dashboard แสดง “Up to date as of …” เมื่อ snapshot ล่าสุดสะอาด และ “Collecting recent activity” ช่วง 2–3 นาทีแรกหลังกลับมาทำงาน; ดูโหมดจาก pipeline `version` ที่ลงท้าย `.on-demand`
- ระหว่างใช้งานต่อเนื่อง worker อาจอยู่ได้หลายชั่วโมง. ถ้าไฟล์ CLI เดิมถูกวางทับ มันจะส่งงานต่อให้รุ่นใหม่หลังจบรอบ; ถ้ารุ่นใหม่อยู่คนละ path มันใช้รุ่นเดิมจนว่าง. ยืนยันหลังติดตั้งด้วย `binary_sha256` ใน `~/.wakaclock/capture-state.json` เทียบกับไฟล์ที่ติดตั้ง
- ถ้าติดตั้งบริการไว้ด้วย ทั้งสองโหมดใช้ lock เดียวกัน; ขั้นตอน LaunchAgents ด้านล่างใช้เฉพาะโหมดบริการ

---

## 1. กฎและขั้นตอนการสร้าง ทดสอบ และติดตั้ง (Build & Rollout Rules)

### 1.1 Pre-flight ก่อนลงมือแก้โค้ดหรือแตะ service จริง
1. **ตรวจสอบ Protected Scope:** หากต้องแก้ `wakaclock-core`, `wakaclock-cli`, `extensions/ai-agents/**`, `delivery-health.ts`, `pipeline-health.ts`, หรือติดตั้ง binary/แก้ไข state จริงใน `~/.wakaclock/` ต้องส่งคำขออนุมัติครบ **5 ข้อ** (ไฟล์ที่จะเปลี่ยน, สิ่งที่จะทำ, เหตุผล/ผลลัพธ์, ความเสี่ยง, หลักฐานที่จะเก็บ) และรอคำยืนยันก่อนเสมอ แล้วบันทึกการอนุมัติไว้ใน [../heartbeat-safety.md](../heartbeat-safety.md)
2. **Branch & Worktree:** ใช้ worktree ที่เหมาะสมและแตก task branch จาก `origin/main` **ห้าม commit/push หรือ merge เข้า `main` โดยไม่ได้รับอนุมัติแยกต่างหาก**
3. **Build Storage:** แชร์ `CARGO_TARGET_DIR` เดียวกัน (`<repo>/backend/api/target`) ห้ามสร้าง target dir ใหม่ทุกงาน และวัด `du -sh "$CARGO_TARGET_DIR"` ก่อน/หลัง release build ทุกครั้ง (review threshold: `10 GiB` ต่อ Rust target)

### 1.2 Test & Lint Gates บังคับก่อน Build จริง
รันทุกเกตที่เกี่ยวข้องกับส่วนที่แก้ไขให้ผ่านครบก่อนติดตั้งลงเครื่องเสมอ:

```bash
export CARGO_TARGET_DIR="<repo>/backend/api/target"
WT="<path-to-worktree>"

# 1. Rust formatting (ตรวจเฉพาะไฟล์ที่แก้ ไม่ reformat บรรทัดที่ไม่เกี่ยวข้องในไฟล์เดิม)
rustfmt --edition 2021 --check "$WT/backend/api/crates/wakaclock-core/src/ai/activity.rs"

# 2. Rust unit, conformance & integration tests
cargo test --manifest-path "$WT/backend/api/Cargo.toml" -p wakaclock-core --lib --tests
cargo test --manifest-path "$WT/backend/api/Cargo.toml" -p wakaclock-cli --bin wakaclock
cargo test --manifest-path "$WT/backend/api/Cargo.toml" -p wakaclock-cli --test editor_handoff

# 3. Clippy (zero warnings)
cargo clippy --manifest-path "$WT/backend/api/Cargo.toml" -p wakaclock-core -p wakaclock-cli --all-targets -- -D warnings
```

- **Frontend tests (ต้องรันจาก `frontend/app/` เสมอ):**
  - หากอยู่ใน linked worktree ที่ไม่มี `node_modules` ห้ามใช้ `NODE_PATH` (ESM ไม่รองรับ) ให้สร้าง symlink ชั่วคราวจาก primary checkout พร้อม `trap` ลบออก และลบ `test-results/` หลังจบทุกครั้ง:
    ```bash
    ./node_modules/.bin/vitest run test/wakaclock-delivery-health.test.ts
    ./node_modules/.bin/eslint lib/wakaclock/delivery-health.ts test/wakaclock-delivery-health.test.ts
    rm -rf test-results
    ```
- **AI Hook scripts (เมื่อแก้ `extensions/ai-agents/**`):**
  - ตรวจ Python 3.9 compatibility บน macOS: `/usr/bin/python3 -m py_compile ...`
  - รัน `heartbeat.test.sh` และอัปเดต `extensions/ai-agents/bundle-manifest.json`
  - อัปเดต installed plugin cache (`~/.claude/plugins/cache/...` และ `~/.wakaclock/agent-plugins/...`) พร้อมสำรองของเดิม

### 1.3 ขั้นตอน Build และติดตั้งลงเครื่อง (macOS Services)

#### A. CLI (`wakaclock`) + `capture` & `delivery` LaunchAgents
1. วัดขนาด `du -sh "$CARGO_TARGET_DIR"` ก่อนและหลัง build
2. Build release:
   ```bash
   cargo build --release --manifest-path "$WT/backend/api/Cargo.toml" -p wakaclock-cli --bin wakaclock
   ```
3. **สำรองไบนารีเดิมก่อนทับเสมอ:**
   ```bash
   mkdir -p "$HOME/.wakaclock/bin"
   cp -p "$HOME/.local/bin/wakaclock" "$HOME/.wakaclock/bin/wakaclock-backup-$(date +%F)-<label>"
   ```
4. ติดตั้งและรีโหลด service (เพื่อให้ staged binary ของ LaunchAgents ตรง SHA เดียวกัน):
   ```bash
   install -m 755 "$CARGO_TARGET_DIR/release/wakaclock" "$HOME/.local/bin/wakaclock"
   "$HOME/.local/bin/wakaclock" capture install
   "$HOME/.local/bin/wakaclock" delivery install
   # รันเพิ่มเมื่อแก้ Antigravity hook:
   "$HOME/.local/bin/wakaclock" ai activity-setup --adapter antigravity --yes
   ```

#### B. Backend Server (`wakaclock-server` / `local.atoaxis-parity.server`)
1. Build release `wakaclock-server` แล้วติดตั้งเป็นไฟล์ระบุ SHA ใหม่ที่ `~/.atoaxis-parity/bin/wakaclock-server-main-<sha>` (เก็บ binary รุ่นเก่าไว้สำหรับ rollback)
2. อัปเดต `~/Library/LaunchAgents/local.atoaxis-parity.server.plist` ด้วย `-json`:
   ```bash
   plutil -replace ProgramArguments -json "[\"$NEW_BIN\"]" "$HOME/Library/LaunchAgents/local.atoaxis-parity.server.plist"
   ```
   > **ข้อควรระวัง:** ห้ามใช้ `plutil -replace ProgramArguments.0` เพราะจะแทรก element ซ้อนแทนการแทนที่
3. รีโหลด LaunchAgent อย่างปลอดภัย (**ต้องรอ `bootout` ให้หลุดสนิทก่อน `bootstrap`** เพื่อกัน `5: Input/output error`):
   ```bash
   UID_NUM="$(id -u)"
   launchctl bootout "gui/${UID_NUM}/local.atoaxis-parity.server" 2>/dev/null || true
   while launchctl print "gui/${UID_NUM}/local.atoaxis-parity.server" >/dev/null 2>&1; do :; done
   launchctl bootstrap "gui/${UID_NUM}" "$HOME/Library/LaunchAgents/local.atoaxis-parity.server.plist"
   curl -fsS http://127.0.0.1:8080/health
   ```

#### C. Frontend (`localhost:3000`)
- `next dev --turbopack` รันจาก primary checkout (`<repo>/frontend/app`) บน `main`
- การแก้ไฟล์ frontend ใน worktree/branch จะยังไม่แสดงบน `localhost:3000` จนกว่า PR จะถูก merge เข้า `main` และรัน `git -C "<repo>" pull --ff-only origin main` (ห้ามเขียนทับหรือลบไฟล์ dirty เดิมใน primary checkout)

### 1.4 เกณฑ์ตรวจรับงานก่อนปิดทุกครั้ง (End-to-End Green Verification)
ก่อนรายงานผลปิดงาน ต้องตรวจจริงและรายงานตัวเลขจริงครบทุกข้อ:
1. `wakaclock capture status`: `status: "fresh"`, `incomplete: false`, `parser_errors: 0`, `pending: 0`, `unread_sources: 0`, ทุก stage ใน `pipeline` เป็น `observed` และอายุ `< 300s`
2. `~/.wakaclock/capture.db`: `activity_source_health` ไม่มี `capture_failure`, `activity_inbox_v2` ไม่มี `handed_off = 0` ค้างถาวร
3. `~/.wakaclock/queue.db`: `heartbeat_queue == 0`, `heartbeat_dead_letter == 0`, `server_handoff_receipts` เพิ่มขึ้นตามจริง
4. `GET http://127.0.0.1:8080/api/v2/me/delivery-status` (อ่าน `api_key` จาก `~/.wakaclock/config.toml` โดยห้ามพิมพ์ key ออกจอ): `device.status == "fresh"`, `capture.status == "fresh"`, `editor_journal` เป็น `ready` หรือ `{status: "stopped", pending: 0, dead_letter: 0}`, `producer_spool.status == "observed"`, ทุก stage ใน `pipeline` เป็น `observed` และอายุ `< 300s`
5. **3 Core Agents Non-Regression (`codex`, `claude-code`, `antigravity`):**
   - Antigravity: ตรวจ contract ใน `~/.gemini/config/hooks.json` (`atoaxis-native-activity`: grouped `PostToolUse`, flat `PostInvocation`/`Stop`, ไม่มี `PreToolUse`) + รัน smoke test ด้วย `/usr/bin/python3` บน temp `HOME` ได้ `rc=0`, stdout `{}`
   - Claude Code: plugin scripts ใน `~/.claude/plugins/cache/atoaxis-plugins/atoaxis-heartbeat/` ครบถ้วน
   - ClickHouse readback: query `wakaclock.heartbeats` ยืนยันมีข้อมูลทั้ง `codex`/`codex-desktop`, `claude-code`, และ `antigravity-ide`/`antigravity-desktop`
6. ระบุคำสั่ง **Rollback** ของ binary ที่ติดตั้งทุกครั้ง

---

## 2. คู่มือตรวจวินิจฉัยและวิธีแก้ไขเมื่อเกิด Error

### 2.1 ชุดคำสั่งตรวจอาการเบื้องต้น (Read-only Triage)
เมื่อหน้า **Sync status** ขึ้นแถบแดงหรือสีส้ม ให้ตรวจตามลำดับนี้ก่อนเสมอ (ห้ามเดาหรือลบฐานข้อมูล):

```bash
# 1. ดูสถานะ capture และ pipeline ที่ไม่เป็น observed หรืออายุเกิน 300s
"$HOME/.local/bin/wakaclock" capture status | python3 -c '
import json, sys, datetime
d = json.load(sys.stdin)
now = datetime.datetime.now(datetime.timezone.utc)
print("status:", d["status"], "incomplete:", d["incomplete"], "parser_errors:", d["parser_errors"], "pending:", d["pending"], "unread_sources:", d["unread_sources"])
for s in d.get("pipeline", []):
    obs = s.get("last_observed_at")
    age = (now - datetime.datetime.fromisoformat(obs.replace("Z", "+00:00"))).total_seconds() if obs else 999999.0
    if s["status"] != "observed" or (s.get("pending") or 0) > 0 or age > 300:
        print("  NON-GREEN:", s["adapter_id"], s["execution_surface"], s["stage"], "status=", s["status"], "pending=", s.get("pending"), "fail=", s.get("failure_count"), "age_s=", round(age, 1))
'

# 2. ตรวจ LaunchAgent state ของ capture และ delivery
launchctl print "gui/$(id -u)/com.atoaxis.wakaclock.capture" | grep -E "state =|pid =|last exit code =" || true
launchctl print "gui/$(id -u)/com.atoaxis.wakaclock.delivery" | grep -E "state =|pid =|last exit code =" || true

# 3. ตรวจ SQLite (capture.db และ queue.db)
python3 - <<'PY'
import sqlite3, pathlib
c1 = sqlite3.connect(str(pathlib.Path.home() / ".wakaclock/capture.db"))
print("source_health:", c1.execute("SELECT adapter, status, count(*) FROM activity_source_health GROUP BY 1, 2 ORDER BY 1, 2").fetchall())
print("inbox_v2:", c1.execute("SELECT handed_off, count(*) FROM activity_inbox_v2 GROUP BY 1").fetchall())
c2 = sqlite3.connect(str(pathlib.Path.home() / ".wakaclock/queue.db"))
print("queue:", c2.execute("SELECT count(*) FROM heartbeat_queue").fetchone()[0], "dead_letter:", c2.execute("SELECT count(*) FROM heartbeat_dead_letter").fetchone()[0])
PY
```

### 2.2 ตารางอาการ Error, สาเหตุ และวิธีแก้ไขที่ถูกต้อง

| อาการ / ข้อความบน Sync status | สาเหตุที่แท้จริง | วิธีตรวจยืนยัน | วิธีแก้ไขที่ถูกต้อง (และข้อห้าม) |
| --- | --- | --- | --- |
| 🔴 **Producer spool needs attention** | ไฟล์ใน `~/.wakaclock/native-producer-spool/` fail ถาวร เช่น Claude hook ไม่ส่ง `ATOAXIS_CLIENT_ID=claude-code` (`unknown-agent`) หรือ `heartbeat.sh` ส่งไฟล์ใน `~/.claude/*` / `/tmp/*` / ข้าม repo โดยไม่ re-anchor `PROJECT_ROOT` (`producer_file_validation`) | ดู `producer_spool` ใน `capture status` และอ่าน sidecar error JSON ใน `~/.wakaclock/native-producer-spool/` | 1) แก้ต้นเหตุที่ `extensions/ai-agents/plugins/atoaxis-heartbeat/scripts/` + อัปเดต installed plugin cache (สำรองก่อน)<br>2) ย้ายเฉพาะไฟล์ที่ fail ถาวรไป **quarantine** (`~/.wakaclock/native-producer-spool-quarantine-<date>/` พร้อม `manifest.json`) — **ห้ามลบข้อมูลทิ้งโดยไม่สำรอง และห้ามปิด validation ใน `native_spool.rs`** |
| 🔴 **Capture failed to parse activity** / `<adapter> parser: capture_failure` | AI agent ออก non-activity metadata record ชนิดใหม่ (เช่น Claude Code 2.1.x `api-request-route`, `atis-latch`, หรือ Codex `additional_tools`, `SubAgentActivity`) ทำให้โดน `activity_unknown_schema` | Query `activity_source_health WHERE status != 'observed'` + `activity_cursor` หา `file_identity` (inode) และ `offset` แล้วดูเฉพาะ key/schema ของบรรทัดนั้น (ห้ามพิมพ์ prompt/เนื้อหา) | เพิ่มใน `is_claude_non_activity_metadata` หรือ Codex allowlist ใน `wakaclock-core/src/ai/activity.rs` + unit test — **ห้ามปิด fail-loud สำหรับ record ที่ไม่มี `sessionId` หรือมีโครงสร้าง/ชื่อเกี่ยวกับ activity/tool (`message`/`tool_use`/`tool_result`/`content`)** |
| 🔴 **capture daemon crash วนลูป** (`capture_storage_or_handoff_failed`, `activity_revision_conflict`) | Transcript เขียน marker `MessageComplete` ซ้ำด้วย `message.id`/`item.id` เดิมแต่ต่าง timestamp (เช่น Claude `end_turn` ห่างกัน 50ms หรือ Codex `AgentMessage` ซ้ำ) ชน uniqueness check ใน `ActivityStore::commit_for_adapter` | ตรวจ `launchctl print .../capture`, ตรวจ `activity_inbox_v2` ที่มี `handed_off = 0` ค้าง, และตรวจ duplicate `id` รอบ `cursor.offset` ของไฟล์ที่ค้าง | Dedup ที่ฝั่ง parser ด้วย `ActivityContext::remember_message` (`seen_messages` FIFO cap 512) ใน `activity.rs` — **ห้ามลดความเข้มงวดของ conflict check ใน `ActivityStore::commit_for_adapter`** |
| 🔴 **all/unknown context: unresolved** หรือ `broker_handoff.owner_unconfirmed > 0` | 1) ไม่ได้ตั้งค่า Team Context (`error_code == "context_configuration_missing"`) แต่ถูกนับเข้า `pipeline`/`incomplete`<br>2) มีแถว legacy `dead_letter` (`scope_id IS NULL`) ค้างใน `~/.wakaclock/broker.db` | ตรวจ `context.error_code` และ `broker_handoff` ใน `capture status` + query `broker_events` ใน `~/.wakaclock/broker.db` | 1) คงกฎใน `capture_service.rs`: ละเว้น context stages เฉพาะเมื่อ `context_configuration_missing` (คง top-level `context` JSON และคงทุก check เมื่อตั้งค่า Team Context)<br>2) Export แถว legacy `dead_letter` สำรองเป็น JSON ก่อนลบเฉพาะแถวที่ยืนยันแล้ว |
| 🟠 **Editor journal status is stale** / **Editor capture is paused or unavailable** (ทั้งที่ปิด VS Code เรียบร้อย) | 1) `editor_health.rs` หรือ `delivery-health.ts` ยังเป็นรุ่นเก่าที่ไม่รองรับ collector ที่ปิดสะอาด (`stopped && pending == 0 && dead_letter == 0`)<br>2) มีไฟล์ health snapshot เก่าค้างใน `~/.wakaclock/editor-journal-health/<scope>/`<br>3) `next dev` (`localhost:3000`) ยังอยู่บน `main` เก่าที่ยังไม่ได้ pull | 1) ตรวจไฟล์ journal จริงบนดิสก์ทุกไฟล์ว่า `pending == 0 && dead_letter == 0`<br>2) ตรวจ `editor_journal` ใน `GET /api/v2/me/delivery-status`<br>3) ตรวจ `git -C "<repo>" log -1` | คงพฤติกรรม `{status: "stopped", pending: 0, dead_letter: 0}` ใน `editor_health.rs` และ `isCleanlyStoppedEditor` ใน `delivery-health.ts` (ห้ามกลบกรณี `pending > 0`, `dead_letter > 0`, `stale`, หรือ `undefined`); สำรอง snapshot เก่าก่อนล้าง และ `git pull --ff-only origin main` ที่ primary checkout |
| 🟠 **`<adapter> parser: observed` ติด `stale` (`age > 300s`)** ทั้งที่ `failure_count == 0` | `ActivityStore::pipeline_health()` ใช้ `min(last_observed_at)` จากทุกไฟล์สะสมใน `activity_source_health` ซึ่งเกิน 300 วิทันทีเมื่อรอบ round-robin (>30 ไฟล์) หรือไฟล์เก่าเกิน 5 นาที | คำนวณ `now - last_observed_at` ของทุก stage ใน `GET /api/v2/me/delivery-status` | คง logic ใน `ActivityStore::pipeline_health()` (`activity.rs`) ให้ใช้ `Some(Utc::now())` เมื่อ `errors == 0` (เหมือน `inbox`/`cli_handoff`) และคง `min(last_observed_at) FILTER(WHERE status='capture_failure')` เมื่อ `errors > 0` |
| 🟠 **Capture is unavailable or events await processing** (`pending > 0`, `unread_sources > 0`) | ไฟล์ transcript ใหญ่หลายไฟล์เพิ่งถูกปลดล็อกและมี backlog หลายหมื่นบรรทัด ซึ่ง daemon อ่านรอบละ `100` บรรทัดทุก `15` วิ (อาจใช้เวลา > 1 ชม.) | ตรวจ `unread_sources` ใน `capture status` และนับไฟล์ที่ `st_size > cursor.offset` ใน `capture.db` | หยุด `com.atoaxis.wakaclock.capture` ชั่วคราวด้วย `launchctl bootout` (**ตั้ง `trap` รัน `wakaclock capture install` กลับเสมอ**) แล้ววนรัน `wakaclock capture run --once` จน `unread_files == 0 && pending == 0` (ใช้กฎ live capture เดิมทุกข้อ ห้ามใช้ `--from-start`) แล้ว `capture install` + `delivery install` |
| ⚠️ **macOS / Worktree Tooling Error** | 1) `plutil -replace ProgramArguments.0` แทรก arg ซ้อน<br>2) `launchctl bootstrap` ได้ `5: Input/output error`<br>3) Vitest ใน linked worktree หา `@vitejs/plugin-react` ไม่เจอ<br>4) `/usr/bin/python3` (3.9) error | ดู error output ของคำสั่ง | 1) ใช้ `plutil -replace ProgramArguments -json "[...]"`<br>2) Poll `launchctl print` จน unload สนิทก่อน `bootstrap`<br>3) Symlink `node_modules` จาก primary checkout พร้อม `trap` ลบออก<br>4) หลีกเลี่ยง syntax Python 3.10+ และ backslash ใน f-string และทดสอบด้วย `/usr/bin/python3` เสมอ |

---

## 3. ข้อห้ามเด็ดขาด (Never Do)

- **ห้าม** ลบ `queue.db`, `capture.db`, `broker.db` หรือไฟล์ใน `native-producer-spool` ทิ้งโดยไม่สำรองและไม่แก้ต้นเหตุ
- **ห้าม** ลดความเข้มงวดของ conflict check (`ActivityStore::commit_for_adapter`), `native_spool.rs` validation, หรือ `delivery-health.ts` เพื่อ "บังคับให้แถบเขียว" โดยซ่อน error จริง (`pending > 0`, `dead_letter > 0`, `capture_failure`, `stale` ของ daemon ที่หยุดทำงานจริง)
- **ห้าม** รัน backfill ย้อนหลัง (`--from-start` หรือ replay ไฟล์ quarantine ข้าม repo) โดยไม่ได้รับอนุมัติแยกต่างหาก
- **ห้าม** พิมพ์ API key, OAuth token, ClickHouse/Postgres password, หรือเนื้อหา prompt/โค้ดจาก transcript ลง stdout/log/commit
- **ห้าม** ใช้ shell `sleep` ยาว ๆ หรือสร้าง `CARGO_TARGET_DIR` ใหม่ซ้ำซ้อนโดยไม่จำเป็น
- **ห้าม** push หรือ merge เข้า `main` โดยไม่ได้รับการอนุมัติจากเจ้าของโปรเจกต์อย่างชัดเจนสำหรับครั้งนั้น
