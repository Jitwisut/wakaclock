# ทดสอบโหลด API และคิวรับข้อมูล

ชุดนี้วัดการรับข้อมูลผ่าน HTTP และการบันทึกจาก Kafka ไปยังฐานข้อมูลในเครื่อง
ใช้บัญชีจำลองหนึ่งบัญชีกับ topic ละหนึ่ง partition และ worker หนึ่งตัวต่อ stream
ไม่มีการเรียกโมเดลหรือส่งข้อมูลไปยัง API ของผู้ให้บริการ AI

## เตรียมและรัน

ใช้ macOS หรือ Linux, Python 3.11+, Docker Compose ผ่าน local Unix socket
และ image ที่ระบุใน `docker-compose.kafka-spike.yml` ต้องมีในเครื่องแล้ว
ตรวจว่าพอร์ต loopback 15432, 18123, 19092, 15672 และ 15673 ว่าง
ใช้ checkout ที่เชื่อถือได้และตรวจให้ binary ตรงกับ source ที่ต้องการวัด
หากต้อง build ให้อ่านแนวทางพื้นที่จัดเก็บและ runbook ของ repo ก่อน
รันจากรากโครงการ

```bash
(cd backend/api && cargo build --locked -p wakaclock-server --features kafka \
  --bin wakaclock-server --bin heartbeat-enrichment --bin ai-usage-ingest)
python3 -B -m unittest discover -s deployment/production -p test_load.py
PHASE8_LOAD=1 python3 -B deployment/production/load_test.py
```

สคริปต์สุ่มชื่อ Compose project ขึ้นต้นด้วย phase8- สร้าง volume ใหม่และตรวจพอร์ตก่อนใช้
เริ่ม API และ consumer ใน HOME ชั่วคราว ใช้ข้อมูลรับรองที่สร้างในรอบนั้น
สคริปต์ไม่รับ URL หรือ token จากผู้เรียก คำสั่ง `down -v` จำกัดเฉพาะ project ที่สร้างเอง
หาก process ถูกบังคับหยุด ให้ตรวจชื่อและ label ของทรัพยากรรอบนั้นก่อนล้าง
ห้ามใช้คำสั่งลบครอบคลุม project อื่นหรือหยุด worker ของผู้ใช้
เก็บเฉพาะผลรวม JSON จาก stdout นอก Git

## วิธีอ่านผล

| ขั้น | จำนวนคำขอพร้อมกันสูงสุด | จำนวนคำขอ | สิ่งที่ตรวจ |
|---|---:|---:|---|
| load-1 | 1 | 24 | ค่าพื้นฐาน |
| load-4 | 4 | 48 | โหลดพร้อมกัน |
| load-12 | 12 | 96 | อัตราตอบรับและเวลารอ |
| load-24 | 24 | 144 | การสะสมคิวระหว่างส่งเป็นชุด |
| paused | 8 | 32 | พัก consumer ทั้งสองก่อนส่ง ต้องมี lag เพิ่ม 48 ต่อ stream และ offset ที่ commit ไม่ขยับ |
| resumed | 0 | 0 | คืน consumer แล้วรอคิวหมดโดยไม่มีข้อมูลใหม่ |
| replay | 8 | 32 | ส่งคำขอเดิมจาก paused ทุกช่อง ตรวจยอดหลังประมวลผลซ้ำ |

สลับ heartbeat bulk และ AI usage v2 อย่างละครึ่ง แต่ละคำขอมี 3 เหตุการณ์
แต่ละ heartbeat มีช่วงทดสอบ 1 วินาที ส่วน AI แต่ละชุดมี Codex, Claude Code และ Antigravity อย่างละหนึ่ง
คาดว่าได้ 516 heartbeat และ 516 AI usage ไม่ซ้ำ รวม input และ output 322,500 token
ตรวจ cache แยกตามรหัส ไม่บวก cache ซ้ำเข้าไปในยอด input และ output

- `ack_per_second` คือจำนวนคำขอที่ผ่านการตรวจ ACK หารด้วยเวลาส่งทั้งขั้น
  ใช้บรรทัด total_requests เมื่อดูผลรวม บรรทัดแยก stream ใช้ช่วงเวลาเดียวกัน
  p95 และ p99 ใช้ nearest rank ตั้งแต่เปิด HTTP connection จนอ่านผลตอบกลับ
  ค่าของกลุ่มตัวอย่างเล็กอาจเท่ากับค่าสูงสุด
- `offsets` แสดง committed offset, high watermark, lag ตามลำดับ
  `sampled_peak_lag` เป็นค่าสูงสุดที่อ่านทันหลังส่งชุดนั้น อาจต่ำกว่าค่าจริงระหว่างส่ง
  `drain_check_seconds` วัดจากคำขอสุดท้ายเสร็จหรือคืน worker จนตรวจพบว่าคิวหมด
  รวมเวลาเรียก rpk และการรอตรวจรอบถัดไป คิวต้องหมดภายในกรอบทดสอบ 180 วินาทีต่อขั้น
- ผลสำเร็จต้องมี HTTP 202 และ ACK ถูกต้องทุกคำขอ, Kafka lag และ DLQ เป็นศูนย์หลังระบาย
  เทียบ ID พร้อมจำนวนครั้งใน heartbeats และ heartbeats_canonical เทียบจุดเริ่มและจบใน
  activity_intervals FINAL เทียบใบรับที่ published ใน PostgreSQL และ ID, agent, model, token
  ทั้งสี่ช่องใน ClickHouse กรณี replay อาจมีข้อความผ่าน Kafka เพิ่มแต่ยอดปลายทางต้องเท่าเดิม
- หากตรวจไม่ผ่าน สคริปต์ออกด้วยรหัสผิดพลาดและหยุดเพิ่มโหลด เก็บผลรวมของขั้นที่ล้มเหลว
  ตรวจการตอบรับและ lag แยกจากข้อผิดพลาดข้อมูล ห้ามใช้ผลทดสอบเป็นเหตุ replay ข้อมูลจริง

## ขอบเขตการตีความ

นี่เป็นการทดสอบส่งข้อมูลสั้น ๆ แบบจำกัดโหลดและรอระบายคิวระหว่างขั้น
เวลาตอบรับ 202 ไม่ได้บอกว่า Dashboard เห็นข้อมูลแล้ว
เปรียบเทียบหลายรอบด้วย build, ทรัพยากร และจำนวน partition เดียวกัน
หาก throughput หยุดเพิ่มหรือ latency สูงขึ้น ให้ตรวจ CPU, I/O, connection pool,
เวลา commit และ lag แยกตาม worker ก่อนปรับระบบ
ต้องวัดโหลดต่อเนื่องแบบหลายบัญชีบน staging ที่ใช้ release build และเกณฑ์ SLO ที่ตกลงแล้ว
ก่อนกำหนดขีดจำกัด production ชุดนี้ไม่วัด RabbitMQ job throughput หรือประสิทธิภาพของตัวจับกิจกรรมบนเครื่องลูกข่าย

## Phase 9 ทดสอบต่อเนื่องหลายบัญชี

รันจากรากโครงการหลัง build ด้วยคำสั่งด้านบน เลือกเวลาที่เครื่องว่างและใช้พอร์ตชุดเดียวกับ Phase 8

```bash
PHASE8_LOAD=1 PHASE9_SUSTAINED=1 python3 -B deployment/production/load_test.py
```

- ใช้ Compose project ชื่อ phase9- ตามด้วย UUID สุ่ม ห้ามรันซ้อนกับการทดสอบอื่นที่ใช้พอร์ตเดียวกัน
  สร้างบัญชีจำลองผ่าน API ใช้ session ที่ได้จากการสมัครและเลือก 4 บัญชีให้แบ่งเป็น 2 บัญชีต่อ partition
  ตาม CRC32 ของ tenant key ที่ librdkafka ใช้โดยปริยาย การสมัครเกิน 5 ครั้งจะเว้นระยะตาม rate limit
  หากสุ่มไม่ครบภายใน 16 ครั้งจะหยุดก่อนวัดผล ตรวจการตั้งค่า partitioner เมื่อเปลี่ยน client
- ส่ง 360 คำขอใน 60 วินาทีที่ 6 คำขอต่อวินาทีโดยไม่รอระบายระหว่างชุด ใช้ thread ไม่เกิน 8 ตัว
  สลับ 180 คำขอ heartbeat กับ 180 คำขอ AI usage ชุดละ 3 รายการ
  ใช้ ID ชุดเดียวกันในบัญชีต่างกันเพื่อตรวจการแยกข้อมูล เทียบทุกตารางและใบรับแยกตามบัญชี
  ตรวจ 540 รายการต่อ stream, 135 รายการต่อบัญชีก่อนพัก worker
- พัก worker แล้วส่งเพิ่มอีก 48 ต่อ stream จากนั้นปล่อยและตรวจว่าคิวระบายได้เอง
  ส่งซ้ำทั้ง 48 รหัสต่อ stream โดยใช้บัญชีเดิม หลัง replay ต้องมี 147 รายการต่อ stream ต่อบัญชี
  รวม 588 heartbeat และ 588 usage ตรวจ ID พร้อมช่วงเวลา โมเดล และจำนวน token ทุกช่อง
  ผลรวม input และ output ต้องเป็น 150,528 token และไม่มีข้อความใน DLQ
- ค่าของ offsets เป็นผลรวมหลังตรวจทุก partition แยกกัน
  ค่า sampled_peak_lag วัดเฉพาะช่วงหลังส่งจบ ค่า completed_seconds รวมการตรวจฐานข้อมูล
  postgres_sessions นับ session สะสมของฐานทดสอบทั้งระบบนับตั้งแต่เริ่มบริการ
  เปรียบเทียบ build ก่อนและหลังภายใต้ทรัพยากรเดียวกัน บันทึกเวลาและค่าความผันผวนหลายรอบ
  หลีกเลี่ยงการเทียบกับตัวเลข Phase 8 โดยตรง เพราะจำนวนบัญชี การยืนยันตัวตน และรูปแบบการส่งต่างกัน

Worker ประมวลผลได้ครั้งละไม่เกิน 2 partition ต่อ poll และไม่เกินจำนวน connection ที่กำหนด
หากบัญชีเดียวปรากฏหลาย partition ภายใน poll เดียว จะกลับไปประมวลผลตามลำดับเดิมทั้งชุด
ไม่เพิ่ม partition หรือตั้งค่า broker ให้อัตโนมัติ เมื่อมี partition เดียวยังลดการอ่านฐานข้อมูลซ้ำ
และอ่าน watermark เพื่อวัด lag ครั้งเดียวต่อ partition ในแต่ละ poll แต่จะไม่มีการทำงานขนานข้าม partition
การใช้ connection ซ้ำจำกัดอยู่ในงานเดียวกันของ poll หลังยืนยันการปลด lock แล้ว
ทุกครั้งยังตรวจสถานะบัญชีภายใต้ lock ใหม่ก่อนเขียน การทดสอบนี้วัดถึงขั้นเก็บ fact
และสร้างงานตามสัญญาเดิม ยังต้องวัด worker ประมวลผล session และการอัปเดต Dashboard แยกต่างหาก

## Phase 10 วัดเวลาถึงหน้า Dashboard

ใช้เงื่อนไข Docker และพอร์ตเดียวกับ Phase 9 ห้ามรันซ้อนกัน ติดตั้ง dependency ของ frontend
และ Google Chrome ไว้ก่อน ใช้ binary จาก source ที่กำลังวัด รันจากรากโครงการ

```bash
(cd backend/api && cargo build --locked -p wakaclock-server --features kafka \
  --bin wakaclock-server --bin heartbeat-enrichment --bin ai-usage-ingest \
  --bin job-worker --bin ai-session-worker --bin projection-worker)
python3 -B -m unittest discover -s deployment/production -p test_dashboard_latency.py
PHASE10_DASHBOARD=1 python3 -B deployment/production/dashboard_latency.py
```

- เปิด Next ในโฟลเดอร์ชั่วคราวแยก ใช้ session จำลองใน Chrome สองบริบท
  ตรวจธีม Classic และ Cinema ที่หน้าเปิดค้างก่อนส่งข้อมูล ช่วง 30 วัน UTC
- ส่ง 20 คำขอจาก 4 บัญชี ตรวจ 30 heartbeat กับ 30 usage ครบ 3 agent
  ทวนซ้ำด้วย ID เดิม ตรวจใบรับ คิว ช่วงเวลา token และรหัสงานแยกตามบัญชี
- เวลานับจากเริ่มส่งถึง ACK สุดท้าย และถึงรอบแรกที่ตรวจพบแต่ละผล
  การสุ่มตรวจฐาน คิว งาน และ API ทำพร้อมกัน มีเวลารอตรวจและเวลาคำสั่ง Docker รวมอยู่
  ห้ามนำเวลามาบวกกัน Dashboard อ่าน fact ได้โดยไม่ต้องรอ session job เสร็จ
- ค่า visible_ms วัดถึง DOM หลังตรวจยอดเวลา token และ session ใน response พร้อมยอดบนการ์ด
  ไม่มีการ reload ถ้ายังไม่เห็นใน 35 วินาทีจะรายงาน null และไม่ผ่าน
  ค่ามัธยฐานและ p95 ของ API มาจากคำขออ่านซ้ำ 16 ครั้งหลังข้อมูลครบ
  ผลจาก debug และ Next dev ใช้เทียบเฉพาะชุดทดสอบเดียวกัน

หน้าหลักใช้รอบตรวจร่วมทุก 15 วินาทีหลังรอบก่อนจบ เฉพาะ query ที่เปิดใช้งาน
อยู่ของบัญชีปัจจุบัน อ่านพร้อมกันไม่เกิน 2 query ในรอบนี้ ข้ามผลที่เพิ่งอ่าน
หรือเพิ่งผิดพลาดใน 10 วินาทีล่าสุด หยุดเริ่มรอบใหม่เมื่อแท็บถูกซ่อนหรือออฟไลน์
รอบเดิมของการ์ดสถานะยังอยู่ ระยะ 15 วินาทีจึงเป็นรอบตรวจ ไม่ใช่ SLA

ตรวจจำนวน heartbeat และ Reported tokens บน DOM พร้อมตรวจผลตอบกลับของ
ยอดสะสม สรุปรายวัน และโปรเจกต์ก่อนบันทึกเวลาสำเร็จ ใช้ยอดต่างกันในสองบริบท
ทดสอบ หลังส่งซ้ำรอ offset รวมของ heartbeat ที่ 60 และ usage ที่ 30 โดย lag
ของทุก partition ต้องเป็นศูนย์ แล้วจึงตรวจฐานอีกครั้ง หากต้องย้อนการรีเฟรช
ให้ใช้ frontend รุ่นก่อนเปลี่ยนหน้า Overview โดยไม่ต้องแก้ข้อมูลหรือคิว

## Phase 11 เปิด Dashboard พร้อมกันหลายบัญชี

ใช้เงื่อนไข Docker, Google Chrome และ dependency เดียวกับ Phase 10 รวมถึงการเว้นพอร์ต
ทดสอบให้ว่าง ใช้เฉพาะ checkout ที่ตรวจสอบแล้วและ CARGO_TARGET_DIR แบบ absolute ที่เชื่อถือได้
ห้ามรันพร้อม Phase 8–10 สคริปต์อ่าน release binary จาก target เดียวกับคำสั่ง build
สำหรับการจำลองให้ใช้พื้นที่ทดสอบเดียวตลอดรอบ หลีกเลี่ยงการเขียนทับ binary ที่ใช้งานอยู่

```bash
(cd backend/api && CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
  cargo build --release --locked -p wakaclock-server --features kafka \
  --bin wakaclock-server --bin heartbeat-enrichment --bin ai-usage-ingest \
  --bin job-worker --bin ai-session-worker --bin projection-worker)
(cd deployment/production && python3 -B -m unittest test_load test_dashboard_latency test_dashboard_load)
PHASE11_LOAD=1 python3 -B deployment/production/dashboard_load.py
```

ใช้ next build --webpack และ next start บน loopback ในสำเนาชั่วคราวที่ไม่รวมไฟล์ .env
ตั้งค่า API สำหรับ validation โดยเฉพาะ เปิดหน้าแรกพร้อมกันใน Chrome 4 บริบท บัญชีละหนึ่งบริบท
Classic และ Cinema อย่างละสองบัญชี แต่ละบัญชีมีข้อมูลของ Codex, Claude Code และ Antigravity
ใช้ข้อมูลจำลองทั้งหมดและคง rate limit ของ API ไว้ ระหว่างสร้างบัญชีอาจรอกระจาย partition
ให้สมดุล เริ่มจับเวลาเมื่อทั้งสี่หน้าแสดงสถานะว่างแล้ว

1. ส่ง 20 คำขอต่อรอบจาก 8 thread รวม 6 รอบ รอให้ทุกบัญชีแสดงผลครบก่อนเริ่มรอบถัดไป
   ในแต่ละรอบตรวจเวลาและ token แยกตามบัญชี ยอดรายวัน สะสม และโปรเจกต์ต้องตรงกัน
   จำนวน heartbeat กับ Reported tokens บน DOM ต้องตรงกับข้อมูลที่ส่ง โดยไม่ reload
2. เมื่อเห็นยอดครบแล้วส่งคำขอ Analytics พร้อมกัน 4 บัญชีด้วย barrier เทียบยอดทุกบัญชี
   เก็บ HTTP status และจำนวน 429 แยกจากการโหลดใน browser
3. ตรวจ 180 heartbeat และ 180 usage รวมทุกบัญชี แล้วส่งซ้ำทั้งชุดด้วย ID เดิม
   รอให้ Kafka offset รวมถึง 360 สำหรับ heartbeat และ 180 สำหรับ usage ตรวจทุก partition
   ต้องไม่มี lag หรือ DLQ เทียบ ID ช่วงเวลา token ใบรับ รหัสงานและ outbox ก่อนหลัง
   ต้องไม่มีงานค้างและไม่มีการนับซ้ำ
4. ผลสำเร็จลงท้ายด้วย verified=true และ exit code 0 เท่านั้น หากทดสอบล้มเหลว
   ตรวจ stage ล่าสุดก่อนเริ่มใหม่ สคริปต์ปิด process และถอน volume ของชุดที่สร้างเมื่อออกตามปกติ

ค่า visible วัดจากเริ่มส่งถึงตรวจพบยอดบนหน้าจอครบ 24 ตัวอย่าง
browser_get นับเวลาตั้งแต่ Chrome เริ่ม GET ไปยัง API จนรับ response ครบ รวมการเปิดหน้าครั้งแรก
simultaneous_analytics วัดคำขอพร้อมกัน 24 ตัวอย่าง แยกจากการตรวจหลัง replay
ใช้ nearest rank ดังนั้น p99 ของ 24 ตัวอย่างเท่ากับค่าสูงสุด
โหลดนี้ขึ้นกับเวลาตอบสนองของผู้ใช้จำลอง ใช้ประเมินความถูกต้องและความเร็วในขอบเขตที่วัด
ยังไม่ครอบคลุม WAN, TLS, ข้อมูลสะสมระยะยาว หรือจำนวนผู้ใช้สูงสุดของ production

สำหรับ Phase 11 ค่า drain_check_seconds ในบรรทัด concurrent รวมเวลารอหน้าจอและการอ่าน
Analytics เพราะตรวจ offset หลังจบรอบ ให้ใช้ค่านี้ระบุเวลาที่ตรวจพบว่าคิวว่างเท่านั้น
การวัดเวลาระบายคิวโดยตรงให้ใช้ Phase 9 และการแยกเวลาแต่ละขั้นให้ใช้ Phase 10

## Phase 12 ทดสอบความจุ Dashboard ผ่าน HTTP

ใช้ release binary พร้อม Kafka ทั้งหกตัวและพอร์ตของ Phase 11 ใช้ Python 3.11+
พร้อม aiohttp 3.x สำหรับชุดทดสอบนี้เท่านั้น ตรวจ file descriptor limit ให้รองรับ
อย่างน้อย 2,100 socket และตรวจพื้นที่ Docker ก่อนเริ่ม รันทีละชุดในเครื่องที่แยกจากงานจริง
กำหนด CARGO_TARGET_DIR ให้ตรงกับที่ build แบบ absolute หากไม่ได้ใช้ backend/api/target

```bash
(cd deployment/production && python3 -B -m unittest test_load test_dashboard_latency test_dashboard_load test_dashboard_capacity)
PHASE12_CAPACITY=1 python3 -B deployment/production/dashboard_capacity.py
```

- สร้าง PostgreSQL และ ClickHouse ว่างใน Compose project สุ่มตาม Phase 9 ใช้เฉพาะ loopback
  สร้าง 1,000 บัญชีจำลอง สถานะ trial 14 วัน และ hash ของ API key ชั่วคราวก่อนวัด
  ยืนยันตัวตนด้วย API key แยกต่อบัญชี ไม่วัดการสมัครสมาชิกและไม่เปลี่ยน rate limit
- ลงข้อมูลผ่าน API บัญชีละ 3 heartbeat ต่อเนื่องและ 3 usage จาก agent คนละตัว
  กำหนดยอด token ไม่ซ้ำต่อบัญชี ตรวจใบรับและรอ Kafka กับ session jobs จบก่อนเริ่มอ่าน
- เพิ่ม 100, 250 และ 500 ผู้ใช้เสมือนตามลำดับ แต่ละระดับวัดสองรูปแบบ
  spread กระจายจุดเริ่มใน 15 วินาที อ่าน Analytics, Status Bar, Summaries, All Time
  และ Projects แบบครั้งละไม่เกินสองคำขอต่อบัญชี ใช้ช่วง 30 วัน UTC ในหน้าที่เลือกช่วงได้
  burst เริ่ม Analytics พร้อมกันคนละหนึ่งคำขอ ใช้ connection pool ร่วมภายในแต่ละระดับ
  จับเวลาถึงอ่านและตรวจ JSON รวมเวลารอ connection ใช้ timeout 15 วินาทีต่อคำขอ
  ไม่มีการ retry ที่ระดับตัวทดสอบ ตรวจ readiness และยอด Analytics ระหว่างชุด
- complete นับบัญชีที่อ่านครบและถูกต้อง within_period ต้องครบใน 15 วินาทีหลังเริ่มของบัญชีนั้น
  goodput คือจำนวนคำขอสำเร็จต่อเวลารอบจริงรวมเวลารอกระจายผู้ใช้
  p50/p95/p99 คิดจากคำขอหรือบัญชีที่สำเร็จเท่านั้น ดู status, errors และ throttled ควบคู่
  peak_inflight นับคำขอที่ได้สิทธิ์เริ่ม HTTP แล้วและยังไม่เสร็จ
- ส่งซ้ำทุก ID ก่อนเริ่มโหลดอ่าน ตรวจซ้ำเมื่อโหลดอ่านเสร็จ ตรวจข้อมูลดิบ ช่วงเวลา token โมเดล ใบรับ งานและ outbox
  เทียบ Kafka offset ทุก partition ต้องไม่มี lag และ DLQ คำว่า verified=true ยืนยัน
  ความถูกต้องของข้อมูลที่ตรวจ ไม่ได้หมายความว่าทุกระดับโหลดผ่านเกณฑ์ความเร็ว
- หากยอดผิดหรือระบบไม่ฟื้น การทดสอบจะหยุดและถอนชุดจำลองเมื่อออกตามปกติ
  ระดับสูงสุดที่ผู้ใช้ครบภายในรอบเป็นเพียงขอบเขตที่สังเกตจากชุดนี้
  ไม่รวม frontend, WAN, TLS, ประวัติระยะยาว หรือการเขียนต่อเนื่องขณะอ่าน

รันเฉพาะตรวจความถูกต้องได้ด้วย PHASE12_AUDIT_ONLY=1 ร่วมกับ PHASE12_CAPACITY=1
โหมดปกติหยุดที่ 500 เนื่องจากในชุดจำลองที่ Docker มีหน่วยความจำ 7.75 GiB
ClickHouse ถูกปิดด้วย OOM ที่ระดับ 750 แบบกระจาย ก่อนเพิ่มระดับต้องแยกสภาพแวดล้อม
และตรวจเพดานหน่วยความจำ ห้ามตีความว่า 500 เป็นค่ารับประกันของ production

### ทดสอบ 750 และ 1,000 บัญชีด้วยเพดาน 64 HTTP

```bash
PHASE12_CAPACITY=1 PHASE12_LIMIT64=1 python3 -B deployment/production/dashboard_capacity.py
```

โหมดนี้ใช้เฉพาะสองระดับสูงสุดบนฐานใหม่ ตรวจยอดก่อนส่งซ้ำ หลังส่งซ้ำ และหลังจบแต่ละระดับ
ใช้ semaphore ร่วมของตัวจำลองและ connection pool ขนาด 64 ต่อรอบ ทั้งแบบ spread และ burst
จำนวนบัญชีคือจำนวนผู้ใช้เสมือนที่เรียกงาน จำนวน HTTP ที่กำลังทำงานให้ดู peak_inflight
เพดานนี้มีผลเฉพาะตัวทดสอบ ไม่เปลี่ยนการตั้งค่าของ server หรือ browser ที่ใช้งานจริง

- queue_ms วัดตั้งแต่เริ่มคำขอถึงได้สิทธิ์ส่ง รวมเวลาที่รอจนหมดกำหนดสำหรับคำขอที่ไม่ได้ส่ง
- successful_ms และ page_ms รวมเวลารอคิวไว้แล้ว ห้ามบวก queue_ms ซ้ำ
- queue_timeout หมายถึงหมดเวลาก่อนส่ง ส่วน timeout หมายถึงได้สิทธิ์ส่งแล้วแต่ไม่เสร็จทัน
  ใช้งบ 15 วินาทีร่วมกันต่อคำขอ รวมทั้งคิวและเวลารับข้อมูล
- หนึ่งหน้ามีหลายชุดคำขอ จึงอาจอ่านครบทุกส่วนแต่เกิน 15 วินาที ให้เทียบ within_period
  กับ complete และ users ทุกครั้ง ค่า p95 ของหน้าที่สำเร็จไม่รวมผู้ใช้ที่อ่านไม่ครบ

## Phase 13 ทดสอบเพดานฝั่ง Backend

เตรียม release binary และระบบแยกตาม Phase 11–12 ใช้ source เดียวกันสำหรับ API และ worker
ต้องมี RAM และพื้นที่ว่างพอสำหรับ 1,000 บัญชี ใช้เฉพาะ Docker ชุดจำลองบน loopback
ห้ามใช้ PHASE12_LIMIT64 หรือ PHASE12_AUDIT_ONLY ร่วมด้วย

```bash
(cd deployment/production && python3 -B -m unittest test_load test_dashboard_latency test_dashboard_load test_dashboard_capacity)
PHASE12_CAPACITY=1 PHASE13_BACKEND=1 python3 -B deployment/production/dashboard_capacity.py
```

โหมดนี้ใช้ aiohttp TCPConnector(limit=0) และไม่มี semaphore ที่ client ในรอบอ่าน
ยังจำลองลำดับโหลดทีละสองส่วนต่อบัญชีตามหน้า Dashboard และกำหนด timeout 15 วินาทีต่อ HTTP
ตรวจใบรับและ ID ทั้งก่อนและหลังส่งซ้ำก่อนเริ่มทดสอบหนัก ตรวจว่ามี log dashboard_admission
จาก Backend และทดสอบ Analytics พร้อมกัน 100 บัญชีก่อน หากไม่มีหลักฐานจะไม่เพิ่มโหลด
จากนั้นทดสอบ 1,000 บัญชีแบบกระจาย 5 ส่วนใน 15 วินาที และ Analytics เริ่มพร้อมกัน
คนละหนึ่งคำขอ ตรวจฐาน คิว งาน และ DLQ หลังจบทั้งสองรูปแบบ

- http_limit=0 หมายถึงไม่มีเพดานรวมที่ตัวจำลอง peak_inflight คือจำนวน HTTP ฝั่งผู้ส่ง
- backend_peak คือจำนวนงานอ่านที่ครองสิทธิ์พร้อมกันสูงสุดจากตัวอย่างเมื่อเข้าใช้งาน
  backend_wait_ms คือเวลารอสิทธิ์ของงานที่ได้เข้าทำงาน ไม่รวม auth และเวลาทำ query
  เปิด log เฉพาะชุดทดสอบ ไม่มี token หรือรหัสบัญชีในข้อมูลวัดคิว
- ตรวจ status, errors, complete และ within_period พร้อมกันเสมอ
  HTTP 503 อาจเกิดเมื่อคิวเต็มหรือรอเกินกำหนด ตรวจ readiness ก่อนสรุปสาเหตุ
  verified=true แสดงผลตรวจความถูกต้อง ไม่ได้ยืนยันว่าไม่มี HTTP ล้มเหลว
- ข้อมูลจริงอาจมีช่วงเวลายาวและจำนวนรายการมากกว่าชุดจำลอง
  เวลาที่รายงานเป็นการอ่าน API บนเครื่องเดียว ไม่รวม TLS, WAN หรือการ render

## Phase 14 ตรวจการอ่านซ้ำและความสดของ Dashboard

ใช้ release และ Docker แยกตาม Phase 13 รวมทั้งตรวจว่าไม่มีตัวแปรจำกัด HTTP ของ Phase 12

```bash
PHASE12_CAPACITY=1 PHASE13_BACKEND=1 PHASE14_COMPARE=1 python3 -B deployment/production/dashboard_capacity.py
```

อ่านบัญชีว่างก่อนส่ง จากนั้นตรวจยอดใหม่หลังรับและส่งซ้ำด้วยรหัสเดิม
ทดสอบ 1,000 บัญชีแบบกระจาย 5 ส่วนและแบบ Analytics พร้อมกันตาม Phase 13
แต่ละบัญชีมีผลรวม token ต่างกันเพื่อตรวจการส่งผลผิดบัญชี
ต่อด้วย overlap สองรอบ รอบละ 100 บัญชี บัญชีละ 2 คำขอ Analytics พร้อมกัน
เทียบ admitted กับจำนวน HTTP 200 เมื่อไม่มีข้อผิดพลาดเพื่อดูจำนวนงานอ่านที่รวมกันได้
คำขอที่มาหลังงานแรกเสร็จต้องอ่านใหม่ แต่ละรอบจึงต้องมี admitted อย่างน้อย 100
ตรวจ ID ช่วงเวลา token งาน offset และ DLQ อีกครั้งเมื่อจบ
