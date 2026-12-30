# Production runtime: Kafka และ RabbitMQ เปิดตลอด

ไฟล์ในโฟลเดอร์นี้กำหนดให้ production ใช้ Kafka และ RabbitMQ เสมอ โดย **ไม่เปลี่ยนค่า default ในโค้ด**
(`direct` / `sync` / `disabled`) ซึ่ง dev, test และ CI ยังใช้อยู่ ค่าที่ทำให้ broker เปิดตลอดอยู่ใน `.env`
ของ production และทุก deploy อ่านไฟล์เดียวกัน โดยให้ผู้ดูแลอนุมัติการเปลี่ยนโหมดแต่ละครั้ง

| ไฟล์ | หน้าที่ |
| --- | --- |
| `compose.yaml` | API และ Rust worker จาก image เดียว (`backend/api/Dockerfile`, build `--features kafka`) |
| `.env.example` | รายชื่อตัวแปรและค่าโหมด broker ปลายทาง; copy เป็น `.env` (git-ignored) แล้วใส่ค่าจาก secret store |
| `preflight.py` | ตรวจค่าและ Compose โดยปริยาย เปิดบริการเฉพาะเมื่อระบุ `--up` |

## สำรองและกู้คืนก่อน rollout

ดู [คู่มือสำรองและกู้คืน](RECOVERY.md) สำหรับการตรวจชุดสำรอง 8 ส่วน การกู้ลงระบบใหม่
และการซ้อมด้วยข้อมูลจำลองใน Docker ให้เก็บ SHA-256 ของ manifest แยกจากสำเนา
และตรวจสิทธิ์ ข้อมูลที่ถูกลบ ยอด และ offset ก่อนเปิดรับการเขียน

## ทดสอบโหลดก่อน rollout

ดู [การทดสอบโหลด API และคิว](LOAD_TEST.md) เพื่อวัดเวลาตอบรับ แยกเวลาระบายคิว
และตรวจข้อมูลซ้ำหรือขาดหลังพัก worker และส่ง ID เดิมซ้ำด้วยบัญชีจำลอง
สำหรับโหลดต่อเนื่องหลายบัญชีใช้โหมด Phase 9 ในคู่มือเดียวกัน ตรวจการกระจาย partition,
จำนวน connection และ lag ทั้งสอง stream ก่อนตัดสินใจเปลี่ยนขนาดระบบ
สำหรับ Phase 10 ให้ใช้ [การทดสอบ Dashboard](LOAD_TEST.md#phase-10-วัดเวลาถึงหน้า-dashboard)
เพื่อตรวจยอดใน Chrome ทั้งสองธีมหลังรับข้อมูลและตรวจผลหลังส่งซ้ำในระบบแยก

## ตรวจความพร้อมก่อน deploy ทุกครั้ง

รันจาก `deployment/production` ด้วย Python 3 และ Docker Compose บนเครื่อง deploy
ใช้บัญชีเจ้าของไฟล์และ shell เดียวกันตลอดขั้นตอน

1. ให้ระบบจัดเก็บความลับสร้างไฟล์ `.env` แบบปกติที่มีสิทธิ์ `0600` หรือ `0400`
   เก็บค่าเป็น `NAME=value` หนึ่งบรรทัดต่อชื่อ ตัวตรวจรับค่าตรงตัวที่ไม่มีช่องว่าง
   เครื่องหมายคำพูด `$` `#` แบ็กสแลช หรือวงเล็บมุม ถ้าค่าเดิมมีอักขระเหล่านี้ ให้หยุดตรวจรูปแบบก่อน
   ห้ามตัดอักขระหรือเปลี่ยนคีย์เดิมเพื่อให้ผ่าน
2. ใส่ `ATOAXIS_WORKER_JWT_SECRET` แยกจาก `JWT_SECRET` ของ API ใช้ค่าสุ่มอิสระอย่างน้อย
   32 ไบต์ต่อคีย์ เช่น สุ่ม 32 ไบต์แล้วเก็บเป็น hex ตัวตรวจยืนยันได้เฉพาะรูปแบบและการใช้ค่าซ้ำ
   `ATOAXIS_KMS_KEY_ID` ต้องเป็นคีย์ 32 ไบต์ในรูป Base64 มาตรฐานพร้อม padding
   เก็บคีย์เดิมของระบบที่มีข้อมูลอยู่แล้วเพื่อให้เปิดข้อมูลที่เข้ารหัสไว้ได้
3. ตรวจว่า HTTPS origins ใน `CORS_ORIGINS` เป็นโดเมนที่ควบคุมจริงและมี `ATOAXIS_APP_URL` อยู่ด้วย
   ตัวเลือกเพิ่มเติมที่รองรับคือ `ATOAXIS_IMAGE`, `ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN`,
   `INTERNAL_API_SECRET` และ `TRUSTED_PROXY_IPS` ให้ระบุเฉพาะ IP ของ proxy ที่ยืนยันแล้วและล้าง
   forwarding headers จากภายนอก เว้นตัวแปรสิทธิ์ภายในออกเมื่อไม่ใช้
   กรณีต้องใช้ตัวแปรเพิ่มเติมให้ตรวจสิทธิ์และ dependency ก่อนขยายรายการที่อนุญาต
4. อย่า export ค่าชื่อเดียวกันทับไฟล์ใน shell และอย่าพิมพ์ผล `docker compose config` ลง log
   เพราะมีค่าลับที่แทนค่าแล้ว รันคำสั่งต่อไปนี้ก่อนใช้คำสั่ง deploy ตามขั้น rollout ที่อนุมัติ

```bash
python3 -B -m unittest test_preflight
python3 -B preflight.py
```

หากไม่ผ่านให้หยุด ห้ามกำหนด `PREFLIGHT_*` เองหรือใช้ `docker compose up` โดยตรง
ล้างตัวแปร `COMPOSE_*` ใน shell ก่อนตรวจ ตัวตรวจจะอ่านผล Compose ซ้ำผ่าน stdin
และเทียบทั้งชุดก่อนใช้ ห้ามบันทึกผลที่มี secret ลง log
การตรวจนี้ไม่เชื่อมต่อฐานข้อมูลและไม่ยืนยัน TLS, ACL หรือสถานะคิวที่ปลายทาง

สร้าง image จากราก repository ด้วย Docker BuildKit เพื่อให้ได้ JSON ประกอบ API ครบ 3 ไฟล์
และใช้รายการไฟล์ที่อนุญาตใน `backend/api/Dockerfile.dockerignore`

```bash
docker build -f backend/api/Dockerfile -t atoaxis-backend:local .
docker build -f deployment/production/monitor.Dockerfile -t atoaxis-monitor:local .
docker build -f deployment/production/pricing.Dockerfile -t atoaxis-pricing:local .
```

สำหรับการใช้งานจริงให้ระบุ `ATOAXIS_IMAGE` เป็นรุ่นที่ทดสอบบน staging แล้ว
เตรียม image ไว้ในเครื่องและเก็บรุ่นก่อนพร้อม digest สำหรับย้อนกลับ
Dockerfile จำกัด Cargo ทีละงาน แบ่ง codegen เป็น 16 ส่วน และปิด LTO เฉพาะขั้น build image
เนื่องจาก full LTO ใช้หน่วยความจำเกินขนาด builder 8 GiB
ยังใช้ release และ lockfile เดิม ให้เทียบ latency และ throughput บน staging ก่อน rollout

ทุก container ใน Compose ใช้ UID/GID 65532 โดยตัด capabilities และห้ามเพิ่มสิทธิ์
ก่อน rollout ตรวจว่า UID นี้อ่านไฟล์ที่จำเป็นได้ และ API เข้าถึงได้ผ่าน proxy เท่านั้น
ตัว API รับค่าในไฟล์ ส่วน worker รับเฉพาะรายการที่ระบุใน `x-worker-env` และพอร์ตตรวจสถานะ
worker ไม่รับคีย์ลงนามของ API คีย์เปิดข้อมูล หรือสิทธิ์เรียก API ภายใน
บริการ Rust ใช้ `create_app_state` จึงยังต้องใช้ค่าฐานข้อมูล broker และ S3 ร่วมกันเมื่อเปิด job modes
การแยกสิทธิ์บัญชีของแต่ละบริการต้องตรวจที่ผู้ให้บริการด้วย

หากมีปัญหาให้หยุด rollout แล้วคืน Compose และ image รุ่นก่อนพร้อมค่าจาก secret store ชุดเดิม
เก็บข้อมูลในฐานและคิวไว้ทั้งหมด การย้อน Compose จะคืนรูปแบบสิทธิ์และการส่งค่าลับเดิมด้วย

API ปฏิเสธการ boot เมื่อโหมด broker ขาด dependency (`backend/api/src/config/brokers.rs`) เช่น
`kafka` ที่ไม่มี `ATOAXIS_EVENT_BUS_URL`, cohort หรือ PostgreSQL และ `job` ที่ไม่มี `ATOAXIS_JOB_QUEUE_URL`
deploy ที่ตั้งค่าไม่ครบจึงล้มทันที ไม่ถอยกลับไป path ตรงแบบเงียบ ๆ

## Process ที่รันตลอดบน server ของเรา

| Service | Binary | หน้าที่ | Health (`/live`, `/ready`) |
| --- | --- | --- | --- |
| `api` | `wakaclock-server` | HTTP API ส่ง heartbeat/AI usage เข้า Kafka และสร้าง job ผ่าน outbox | `:8080/ready` |
| `heartbeat-enrichment` | `heartbeat-enrichment` | โหมด kafka สำหรับ heartbeat | `:8082` (`KAFKA_CONSUMER_HEALTH_PORT`) |
| `ai-usage-ingest` | `ai-usage-ingest` | โหมด kafka สำหรับ AI usage | `:8084` (`AI_USAGE_CONSUMER_HEALTH_PORT`) |
| `job-worker` | `job-worker` | outbox relay และ reprocess jobs บน RabbitMQ | `:8081` (`ATOAXIS_JOB_WORKER_HEALTH_PORT`) |
| `ai-session-worker` | `ai-session-worker` | `ai.session.reconcile` jobs | `:8085` (`AI_SESSION_WORKER_HEALTH_PORT`) |
| `projection-worker` | `projection-worker` | projection rebuild jobs | `:8086` (`PROJECTION_WORKER_HEALTH_PORT`) |
| `export-worker` | `export-worker` | `export.generate` → S3 | `:8082` (`EXPORT_WORKER_HEALTH_PORT`) |
| `account-deletion` | `account-deletion` | ลบบัญชีผ่าน job + S3 proof | `:8087` (`ACCOUNT_DELETION_WORKER_HEALTH_PORT`) |
| `heartbeat-enrichment` | `heartbeat-verifier` | โหมด verify สำหรับ heartbeat | `:8082` |
| `ai-usage-ingest` | `ai-usage-verifier` | โหมด verify สำหรับ AI usage | `:8086` |
| `monitor` | `monitor.py` | ตรวจสถานะและส่ง JSON ผ่าน HTTPS | `--health` ภายใน container |
| `pricing-sync` | `ai_pricing_sync.py --daily` | อัปเดตตารางราคา API มาตรฐาน | `--health` ภายใน container |

สอง stream เลือกโหมดแยกกันได้ แต่ละ stream ใช้ชื่อ service เดิมและเลือกเพียงหนึ่ง binary
รวมทั้งหมด 10 services พอร์ตที่ซ้ำกันอยู่คนละ container เปิดให้ host เฉพาะ API ที่ 127.0.0.1

## การตรวจสถานะและการแจ้งเตือน

ก่อนใช้ `preflight.py --up` ให้จัดเตรียมไฟล์ปกติ `/etc/atoaxis/monitor-webhook` จากระบบจัดการความลับ
ใส่ URL แบบ HTTPS หนึ่งบรรทัด ไม่มี userinfo หรือ fragment กำหนด owner 65532 โหมด 0400/0600
หรือ root กลุ่ม 65532 โหมด 0440 บนเครื่อง Docker แบบ local ตรวจว่า mount อ่านได้จาก UID 65532
ตัว preflight ตรวจสิทธิ์ไฟล์ตอนเริ่มระบบ ส่วน monitor ตรวจรูปแบบ URL และตรวจ TLS เมื่อส่ง
จำกัด egress ไปยังผู้รับที่กำหนด เก็บ URL ออกจาก .env, shell history และ log
หากเปลี่ยนไฟล์แบบ atomic ให้สร้าง container ของ monitor ใหม่และใช้ volume เดิม

- ใช้ `/live` ตรวจ HTTP process, `/ready` ควบคุม traffic และคง `/health` สำหรับ client เดิม
  API เก็บผลทุก 15 วินาที ตอบ 503 จนมีผลครั้งแรกหรือเมื่อผลเก่า 45 วินาที
  ตรวจ PostgreSQL, Redis เมื่อเปิด presence, ClickHouse ตามโหมดรับข้อมูล และ Kafka ในโหมด kafka
  Kafka ในโหมด verify, RabbitMQ และ S3 แสดงปัญหาแยกโดยไม่ปิด API
  ตรวจกับ broker และฐานข้อมูลในเวลาจำกัด การอ่าน metadata และ S3 HeadBucket ไม่ยืนยันสิทธิ์เขียน
- จำกัด `api:9090/metrics` และพอร์ต worker ให้อยู่ในเครือข่าย Compose ห้าม proxy ออกสาธารณะ
  ตรวจ Kafka จาก high watermark ลบ committed offset ของกลุ่มที่เลือก รวมทุก partition
  ตรวจสิทธิ์อ่าน topic และ group เมื่อ lag ไม่ทราบค่า ห้ามปรับ offset เพื่อปิดการเตือน
  ตรวจ RabbitMQ ด้วย passive declare เฉพาะจำนวน ready รวมคิว retry แยก DLQ และไม่รวม unacked
- monitor ตรวจ API, worker ทั้ง 7 และข้อมูลราคาทั้ง 3 ค่ายทุกประมาณ 30 วินาที
  แจ้งเมื่อผิดปกติ 3 รอบติดกัน รวมถึง lag ตั้งแต่ 1,000, backlog ตั้งแต่ 100, DLQ มากกว่า 0,
  ราคาเกิน 48 ชั่วโมง แหล่งราคาขัดข้องหรือมีรุ่นรอตรวจ ตรวจ SHA ของประวัติราคาด้วย
  ตัวนับความผิดพลาดที่เพิ่มขึ้นแจ้งทันทีหลังมีค่าฐาน แจ้งฟื้นเมื่อดี 2 รอบติดกัน
  ข้อมูลที่ขาดไม่ถือว่าฟื้น ตรวจ worker readiness และ log ก่อนจัดการคิว ห้าม replay จากการเตือนอย่างเดียว
- log เป็น JSON และส่ง POST แบบ application/json มี `system`, `signal`, `status` (firing/resolved),
  `observed_at` (Unix seconds), `incident_id` และ `event_id` ผู้รับต้อง deduplicate ด้วย
  `Idempotency-Key` ที่ตรงกับ event_id แล้วตอบ 2xx ไม่มีการตาม redirect ส่งตามลำดับสูงสุด 4 รายการต่อรอบ
  เมื่อส่งไม่สำเร็จจะเก็บคิวและรออย่างน้อย 30 วินาที รองรับ Retry-After แบบวินาที
  กรณีผู้รับบันทึกแล้วแต่การตอบกลับขาดหาย อาจได้รับรหัสเดิมอีกครั้ง
- ใช้ monitor หนึ่งตัวต่อ volume `monitor-state` ซึ่งเก็บสถานะแจ้งเตือนและคิวส่งข้าม restart
  ให้ระบบภายนอกเฝ้า container และพื้นที่ดิสก์ด้วย ตัวตรวจจะ unhealthy หากส่งล้มเหลวหรือรอบตรวจเก่าเกิน 120 วินาที
  เมื่อย้อนรุ่นให้คืน Compose และ image ที่ตรงกัน เก็บ volume ทั้งคู่ไว้ ห้ามใช้ down -v กับ production

ทดสอบ HTTPS เฉพาะ loopback ด้วย `PHASE6_HTTPS_TEST=1 python3 -B -m unittest discover -s deployment/production -p test_monitor.py`
ชุด `test_health.py` ต้องใช้ project ชั่วคราวชื่อ phase6- ตามด้วยตัวอักษรเล็กหรือตัวเลขเท่านั้น
ตั้ง `PHASE6_TEST_PROJECT` ให้ตรงกับ kafka-spike stack ที่มี topic ทั้งสองและ DLQ พร้อม binary แบบ kafka,
job-worker และ image redis:7-alpine การทดสอบจะกำหนด offset ของกลุ่มทดสอบ เพิ่มข้อความจำลอง
พักฐานข้อมูลและหยุด broker ชั่วคราว จึงต้องใช้ stack เปล่าแยกจากงานอื่น

## ราคา AI ใน production

`pricing-sync` เป็น Python container แยก ไม่มีไฟล์ .env หรือคีย์บริการ
เปิด HTTPS ขาออกไปยัง developers.openai.com, platform.claude.com และ aistudio.google.com
สำหรับราคาและประกาศจากผู้ให้บริการ ตัวอัปเดตทำงานทันทีเมื่อเริ่มและทุก 24 ชั่วโมง
หากแหล่งข้อมูลขัดข้องจะลองอีกครั้งใน 1 ชั่วโมง ไม่มีการส่ง transcript หรือเรียกโมเดล

Volume `atoaxis-production_ai-pricing` เก็บ `/catalog/data/history.json`, `status.json`,
หลักฐานเอกสารตาม SHA-256 ใน `evidence/` และประวัติรุ่นก่อนใน `snapshots/`
สำรองทั้ง volume ก่อนเปลี่ยนรุ่นและเก็บ digest ของ image ทั้งสอง ห้ามใช้ `down -v` กับ production
มีเพียงตัวอัปเดตที่เขียนได้ API และ `ai-usage-ingest` อ่านโฟลเดอร์แบบ read-only
ผ่าน `ATOAXIS_AI_PRICING_HISTORY=/catalog/data/history.json` โดยอ่านใหม่ต่อ batch
การเปลี่ยน role เป็น verifier ยังคงสิทธิ์อ่านเท่าเดิม

ราคาเป็นยอดประมาณการ USD เทียบเท่า API มาตรฐานตามวันที่ UTC ของเหตุการณ์
หากหลักฐานราคาไม่พอ รุ่นยัง pending หรือเหตุการณ์เกิดหลังตรวจราคาครั้งล่าสุดเกิน 48 ชั่วโมง
ระบบจะเก็บ usage โดยไม่มีราคา กรณีไฟล์เสียหรือยังไม่พร้อมจะไม่ถอยไปใช้ราคาใน binary
ตัวอัปเดตไม่แก้แถวเก่า การตรวจรับที่มีอยู่เดิมยังตรวจสิทธิ์และ hash ก่อนเติมช่องว่างที่เข้าเกณฑ์

ตรวจ `status.json` และ log ของ `pricing-sync` สำหรับ errors, pending และ checked_at แยกค่าย
health จะไม่ผ่านเมื่อแหล่งใดผิดพลาด ข้อมูลขาดหรือเก่าเกิน 48 ชั่วโมง หรือ SHA ของไฟล์ไม่ตรง
รุ่น pending รายตัวไม่ทำให้ทั้งระบบหยุด การรับ usage ไม่รอเว็บราคา แต่ `--wait` อาจรายงานว่า
rollout ไม่สำเร็จ ตรวจบริการที่กำลังทำงานก่อนสั่งใหม่ หากต้องย้อนรุ่นให้หยุดตัวอัปเดตก่อน
เก็บสำเนาปัจจุบัน แล้วคืนทั้ง volume จากสำเนาที่ตรวจแล้วร่วมกับ image รุ่นที่เข้ากันได้

ทดสอบตัวอ่านและการตั้งค่าจากราก repo ด้วย `python3 -B -m unittest discover -s scripts -p test_ai_pricing_sync.py`
และ `python3 -B -m unittest discover -s deployment/production -p test_preflight.py`
ชุด `test_pricing.py` ใช้เฉพาะ project จำลองชื่อ `phase5-` ตามด้วยอักษรเล็กหรือตัวเลข
กำหนด `PHASE5_TEST_PROJECT` และ `PHASE5_TEST_HISTORY` เป็นชื่อ project และไฟล์ประวัติทดสอบ
ที่ยืนยันอัตราตัวอย่างวันที่ 20 ธ.ค. 2026 พร้อม binary `ai-usage-ingest` ที่ build ด้วย feature kafka
ต้องมี PostgreSQL, ClickHouse, RabbitMQ และ Redpanda จาก docker-compose.kafka-spike.yml
พร้อม topic wakaclock.ai-usage.v1 และ wakaclock.ingest.dlq.v1 อย่างละหนึ่ง partition
ใช้ `python3 -B -m unittest discover -s deployment/production -p test_pricing.py -v`
เฉพาะในระบบแยก ชุดนี้สร้างผู้ใช้และ token จำลองและส่งแต่ละรหัสซ้ำเพื่อตรวจยอด

## สิ่งที่ต้องมีก่อน deploy

- Managed PostgreSQL, ClickHouse (สร้าง database `wakaclock` ไว้ก่อน), Redis, Kafka (SASL + TLS),
  RabbitMQ (`amqps`) และ S3 bucket
- DNS `api.atoaxis.com` → reverse proxy/load balancer ที่ terminate TLS แล้วส่งต่อไป `api:8080`
- `.env` ครบตาม `.env.example` จาก secret store

## ลำดับเปิดใช้ (ครั้งแรก)

การสลับ transport ของ heartbeat อยู่ใน protected scope ของ `.context/heartbeat-safety.md` ทุกขั้นที่เปลี่ยนโหมด
ingest ต้องได้รับอนุมัติจากเจ้าของก่อน และต้องเทียบผลรวมเวลา/จำนวน heartbeat ก่อนไปขั้นถัดไป

0. สำรองข้อมูลและตรวจการกู้คืน ตรวจ access และ project rules ใน PostgreSQL เทียบกับ ClickHouse
   ใน image มี `ingest-state-backfill` แล้ว แม้รันโดยไม่มี `--apply` ก็เรียก migration บน PostgreSQL
   จึงต้องขออนุมัติแยกก่อนใช้กับฐานจริง ตัวตรวจไม่สั่ง backfill
1. ตรวจ container ใน project `atoaxis-production` และระบบอื่นที่ใช้ broker เดียวกัน
   หากมี service จาก profile เดิม เช่น `heartbeat-verifier` หรือ `ai-usage-verifier`
   ให้ตรวจงานค้างและขออนุมัติก่อนหยุดและนำเฉพาะ container เก่าออก ตัวตรวจจะบล็อก
   เมื่อพบ service นอกชุดใน project นี้ รวมถึง container ที่หยุดแล้ว
2. เริ่มด้วย `ATOAXIS_INGEST_MODE=verify` และ `ATOAXIS_AI_USAGE_INGEST_MODE=verify`
   ตรวจผลเส้นทางเดิมเทียบกับ Kafka ค่า `kafka` และ `all` ในตัวอย่างเป็นเป้าหมายปลายทาง
3. เมื่อผ่านจึงเปลี่ยนทีละ stream เป็น `kafka` และใช้ cohort เช่น `percent:10`
   ผ่าน `ATOAXIS_INGEST_KAFKA_COHORT` หรือ `ATOAXIS_AI_USAGE_KAFKA_COHORT`
   ตรวจ ID ที่หายหรือซ้ำ ยอดเวลา token และ consumer lag ก่อนขยายถึง `all`
4. ทุกขั้นต้องมีช่วงเปลี่ยนระบบที่ควบคุมได้ หยุดรับงานใหม่ชั่วคราวโดยรักษาคิวต้นทาง
   รอให้ consumer เดิมส่งงานครบและบันทึก offset ก่อนเปลี่ยนบทบาท
   เมื่อได้รับอนุมัติเปิดระบบแล้วเท่านั้น ใช้ `python3 -B preflight.py --up` จากโฟลเดอร์นี้
   คำสั่งตรวจซ้ำและใช้ Compose ชุดที่ผ่านตรวจพร้อม `--wait --no-build`
   ตรวจ readiness และการรับส่งจริงก่อนเปิด traffic

## การเริ่มและหยุด worker

API และ worker ที่เตรียมตาราง ClickHouse ใช้ PostgreSQL advisory lock
`731092026` ร่วมกันจนจบ migration ก่อนเริ่มรับงาน ต้องใช้ PostgreSQL ฐานเดียวกัน
และการเชื่อมต่อที่รักษา session เดิมตลอดเวลา ห้ามใช้ transaction pooling กับ lock นี้
ตัวรัน migration ของ PostgreSQL ยังใช้ lock ภายใน `731092027` ตามเดิม
หากรอเกิน statement timeout (ค่าเริ่มต้น 30 วินาที) process จะออกโดยไม่เริ่มรับงาน
ตรวจผู้ถือ lock และสถานะ migration ก่อนขยาย rollout ห้ามข้าม lock หรือเลื่อน offset เอง

Compose ส่ง SIGTERM และให้เวลา 60 วินาทีทุก service เพื่อให้ worker ที่ใช้
RabbitMQ รอจบงานได้ตามเวลาภายใน 30 วินาที และให้ Kafka consumer จบ batch ที่รับมา
ก่อนหยุด หากถูกบังคับหยุด ข้อความที่ยังไม่ยืนยันอาจกลับมาได้
ให้เทียบ ID กับผลปลายทางและ lag หลังเริ่มใหม่ก่อนเปิด traffic

## ทดสอบวงจรการทำงานในระบบแยก

ใช้ Docker ในเครื่องและ project ใหม่ที่ไม่เคยใช้เท่านั้น ตรวจว่าพอร์ตทดสอบว่าง
รันจากราก repository โดยใช้ Cargo target ปกติใน `backend/api/target`
ชุดนี้สร้างผู้ใช้และ heartbeat จำลองในฐานทดสอบ หยุดเฉพาะ process ที่สร้างเอง
และใช้ค่า S3 จำลองเพื่อตรวจ startup เท่านั้น

```bash
set -eu
export PHASE4_TEST_PROJECT="phase4-$(python3 -c 'import secrets; print(secrets.token_hex(6))')"
phase4_compose() {
  docker compose --env-file /dev/null -p "$PHASE4_TEST_PROJECT" -f docker-compose.kafka-spike.yml "$@"
}
(cd backend/api && cargo build --locked -p wakaclock-server --features kafka --bins)
phase4_compose up -d --wait
phase4_compose exec -T redpanda rpk topic create wakaclock.heartbeat.v1 wakaclock.ai-usage.v1 -p 1 -r 1
python3 -B -m unittest discover -s deployment/production -p 'test_*.py' -v
phase4_compose down -v
```

หากทดสอบไม่ผ่าน ให้เก็บผลและตรวจชื่อ project ก่อนล้างเฉพาะชุดจำลองด้วย
`phase4_compose down -v` ห้ามใช้กับ project ที่มีข้อมูลจริง

## Rollback

ถ้าตรวจไม่ผ่านหรือเริ่มได้บางส่วน ให้หยุด rollout ตรวจสถานะจริงของทุก service
และเก็บ offset กับงานค้าง คืน image และค่าจาก secret store ชุดก่อนที่ผ่านการตรวจ
ประเมินข้อมูลที่รับไประหว่างเปลี่ยนรุ่นก่อนเปิด traffic ห้าม reset offset ล้างคิว
ลบ volume หรือ replay เอง การย้อน image ไม่ย้อนข้อมูลในฐาน
โหมด `direct`, `sync` และ `disabled` อยู่นอกขอบเขตของตัวตรวจ production นี้

## Dev และ test ในเครื่อง

```bash
make infra-up          # PostgreSQL, ClickHouse, Redis, RabbitMQ
make infra-kafka-up    # Redpanda (Kafka-compatible)
make dev-job-worker
make dev-heartbeat-enrichment
make dev-ai-usage-ingest
```

ตั้ง `ATOAXIS_EVENT_BUS_URL=localhost:9092`, `ATOAXIS_JOB_QUEUE_URL=amqp://wakaclock:wakaclock-dev-password@127.0.0.1:5672/%2f`
และโหมดที่ต้องการใน `backend/api/.env` ส่วน adapter tests ของ RabbitMQ:

```bash
cd backend/api && RABBITMQ_TEST_URL='amqp://wakaclock:wakaclock-dev-password@127.0.0.1:5672/%2f' \
  cargo test -p wakaclock-server infrastructure::rabbitmq -- --ignored --test-threads=1 \
  --skip survive_a_broker_restart
```

## ยังไม่รวมในไฟล์นี้

- Guard แบบ `ATOAXIS_REQUIRE_BROKERS=true` ที่ทำให้ API ไม่ boot ถ้ามีคน deploy เป็น `direct` โดยไม่ตั้งใจ ต้องแก้
  config ฝั่ง ingest และต้องได้รับอนุมัติก่อน
- Commits บน `features/kafka-rabbitmq-production-readiness` (R5 acceptance, provider contracts, CI readiness gates)
  ยังไม่ได้ merge เข้า main

การทดสอบ [Phase 11 บน release build](LOAD_TEST.md#phase-11-เปิด-dashboard-พร้อมกันหลายบัญชี)
เปิด Dashboard พร้อมกันสี่บัญชีในระบบแยก ตรวจผลการรีเฟรชและการส่งข้อมูลซ้ำ
โดยไม่ต้องใช้บัญชีหรือปลายทาง production

สำหรับการวัดโหลด HTTP 100–1,000 บัญชี ให้ใช้ [Phase 12](LOAD_TEST.md#phase-12-ทดสอบความจุ-dashboard-ผ่าน-http)
ในระบบแยก ตรวจจำนวนผู้ใช้ที่ได้ยอดครบภายในรอบพร้อมอัตราผิดพลาดและผลหลังส่งซ้ำ

### การจำกัดโหลด Dashboard

Analytics, Status Bar วันนี้, Summaries, All Time และรายการ Projects Analytics
รวมถึง URL ที่ใช้ handler เดียวกัน แชร์เพดาน 24 งานอ่านต่อ API process
หลังตรวจสิทธิ์ บัญชีละไม่เกิน 2 งานอ่านพร้อมกัน รับคำขอรวมที่รอและทำงานไม่เกิน
2,048 ต่อ process และ 8 ต่อบัญชี คิวใช้ FIFO ภายในบัญชี แล้ว FIFO ระหว่างงานที่พร้อม
อ่านได้ เมื่อเต็มหรือรอสิทธิ์เกิน 12 วินาทีจะตอบ HTTP 503 ให้ลองใหม่โดยหน่วงเวลา
และกระจายจังหวะ คำขอ Analytics ที่ตรงกันทั้งบัญชี วันที่ และเขตเวลารวมกันได้ระหว่าง
ประมวลผล ไม่มีการเก็บผลข้ามรอบ ยังคงตรวจสิทธิ์และ rate limit แยกทุกคำขอ

เพดานนับงานอ่านระดับ handler หนึ่งงานอาจส่งหลาย SQL และแต่ละ replica มีเพดานของตนเอง
การรับข้อมูลและ worker ไม่ใช้คิวนี้ ก่อนเพิ่ม replica ให้ทดสอบภาระรวมของ ClickHouse
ด้วย [Phase 13](LOAD_TEST.md#phase-13-ทดสอบเพดานฝั่ง-backend) ในระบบแยก
ย้อนด้วย API binary รุ่นเดิมโดยไม่ต้องแก้ schema หรือส่งข้อมูลใหม่

### Dashboard Analytics และความสดของข้อมูล

ช่วงปัจจุบันและช่วงเปรียบเทียบใช้ผลอ่าน heartbeat ชุดเดียวในคำขอเดียวกัน
แยกตรวจขอบเขตเวลาและรายการซ้ำของแต่ละช่วงก่อนคำนวณเวลา
ข้อมูลรายวันและยอดบรรทัดแยกตามโมเดลมาจากคำสั่งอ่านเดียวกัน
ไม่มี TTL หรือแคชข้ามรอบ การอ่านคนละคำสั่งอาจเห็นข้อมูลต่างเวลากันระหว่างมีงานเขียน
ดู [ชุดทดสอบ Phase 14](LOAD_TEST.md#phase-14-ตรวจการอ่านซ้ำและความสดของ-dashboard)
