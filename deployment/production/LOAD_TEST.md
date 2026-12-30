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
