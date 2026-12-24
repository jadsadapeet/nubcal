# nubcal

LINE chatbot ที่รับรูปอาหารแล้วประมาณแคลอรี่ด้วย Vision LLM (Gemini) และบันทึกลง Supabase

<p align="center">
  <img src="docs/flex-card.png" width="320" alt="การ์ดผลแคลน้องแคล: มื้อนี้ประมาณ 580 kcal แยกเป็นข้าวสวย กะเพราไก่ ไข่ดาว พร้อมยอดรวมของวันและปุ่มแก้ค่า 4 ปุ่ม">
  <br>
  <sub>การ์ดผลแคลที่ bot ตอบกลับ (ภาพจำลองจาก Flex Message ในโค้ด ตัวเลขเป็นตัวอย่าง)</sub>
</p>

## Architecture

```mermaid
flowchart TB
    user(["ผู้ใช้ LINE"])
    line["LINE Platform<br/>Messaging API"]
    subgraph vercel["Vercel Function (Express, region sin1)"]
        webhook["POST /webhook<br/>ตรวจ signature แล้วตอบ 200 ทันที"]
        handler["handleEvent<br/>ทำงานต่อใน waitUntil"]
        resize["ย่อรูปด้วย sharp<br/>ไม่เกิน 1024 px"]
        estimator["CalorieEstimator<br/>fallback + ตรวจ JSON"]
    end
    gemini["Gemini API<br/>3 รุ่นสำรองกัน"]
    db[("Supabase<br/>meal_logs")]

    user -->|"รูปอาหาร / ปุ่ม / ข้อความ"| line
    line -->|"webhook"| webhook
    webhook --> handler
    handler -->|"รูป"| resize
    resize --> estimator
    estimator <-->|"รูป / รายการอาหาร"| gemini
    handler <-->|"บันทึก แก้ค่า สรุปวัน"| db
    handler -->|"Flex Message"| line
```

- **ตอบ 200 ก่อน แล้วค่อยประมวลผล:** LINE ไม่ต้องรอ LLM และ `waitUntil()` กันไม่ให้ Vercel หยุด function กลางทาง
- **แยก LLM ไว้หลัง interface:** `CalorieEstimator` ทำให้เปลี่ยน provider ได้โดยไม่แตะ handler
- **ไม่เชื่อ output ของ LLM ตรง ๆ:** ทุกคำตอบผ่าน `parseEstimate()` ก่อนบันทึกหรือส่งให้ผู้ใช้
- **เก็บค่าของ AI แยกจากค่าที่ผู้ใช้แก้:** ใช้เทียบเพื่อวัดความแม่นยำของแต่ละรุ่นได้

## โครงสร้าง

```
src/
  index.ts            Express server + webhook route
  config.ts           อ่าน env
  line/handler.ts     จัดการ event: รูป, ข้อความ, postback (ปุ่มแก้ค่า)
  line/messages.ts    Flex Message + Quick Reply
  calorie/types.ts    interface CalorieEstimator + validate JSON
  calorie/gemini.ts   Gemini adapter (สลับ provider ได้ด้วยการเขียน class ใหม่)
  calorie/models.ts   อ่านรายชื่อรุ่น fallback จาก GEMINI_FALLBACK_MODELS
  image/resize.ts     ย่อรูปด้วย sharp ก่อนส่ง LLM
  db/meals.ts         Supabase: บันทึกมื้อ, แก้ค่า, สรุปรายวัน (เวลาไทย)
  timing.ts           log เวลาของแต่ละขั้นต่อหนึ่ง request
supabase/schema.sql   ตาราง meal_logs
```

## Setup

1. **Supabase**: สร้าง project แล้วรัน `supabase/schema.sql` ใน SQL Editor จากนั้นคัดลอก Project URL และ `service_role` key
2. **Gemini**: สร้าง API key ใน Google AI Studio และตรวจชื่อรุ่น Flash ล่าสุดเพื่อใส่ `GEMINI_MODEL` (ใส่ `GEMINI_FALLBACK_MODELS` เพิ่มได้ ดูหัวข้อ Gemini fallback)
3. **LINE**:
   - สร้าง Messaging API channel ใน LINE Developers Console แล้วคัดลอก Channel secret และออก Channel access token (long-lived)
   - ใน LINE Official Account Manager ให้ปิด Auto-reply และ Greeting message
4. ติดตั้งและรัน:
   ```bash
   cp .env.example .env   # ใส่ค่าทั้งหมด
   npm install
   npm run dev
   ```
5. เปิด tunnel ให้ LINE เรียกเข้ามาได้:
   ```bash
   cloudflared tunnel --url http://localhost:8080
   ```
   นำ URL ที่ได้ไปตั้งเป็น Webhook URL `https://<tunnel>/webhook` ใน LINE Console เปิด **Use webhook** แล้วกด **Verify**
6. Add bot เป็นเพื่อน แล้วลองส่งรูปอาหาร

## Deploy ไป Vercel

Express app ใน `src/index.ts` ถูก deploy เป็น Vercel Function เดียว region `sin1` (ตั้งใน `vercel.json`) ให้ใกล้ Supabase

```bash
vercel link
vercel env add LINE_CHANNEL_SECRET production   # ทำซ้ำให้ครบทุกตัวใน .env.example ยกเว้น PORT
vercel deploy --prod
```

ตั้ง Webhook URL ใน LINE Console เป็น `https://<project>.vercel.app/webhook`

> webhook ตอบ 200 ให้ LINE ก่อนแล้วค่อยประมวลผลรูปใน `waitUntil()` (จาก `@vercel/functions`) เพื่อให้ function ไม่ถูกหยุดก่อนงานเสร็จ
>
> แก้ env แล้วต้อง `vercel deploy --prod` ใหม่ ค่าใหม่ถึงจะมีผล ดู log ได้ด้วย `vercel logs --environment production`

## การใช้งาน

| ผู้ใช้ทำ | Bot ตอบ |
| --- | --- |
| ส่งรูปอาหาร | Flex Message แสดงรายการอาหาร กรัม และ kcal พร้อมปุ่มแก้ค่า |
| กด "จานเล็กกว่านี้" / "จานใหญ่กว่านี้" | ปรับ kcal ×0.75 / ×1.25 แล้วเก็บไว้ใน `corrected_kcal` |
| กด "ใช่เลย" | ยืนยันค่าของ AI (`corrected_kcal = estimated_kcal`) |
| กด "ไม่ใช่เมนูนี้" | ไม่นับมื้อนั้น (`is_wrong_dish = true`) ถ้ากดปุ่มอื่นในการ์ดทีหลัง จะกลับมานับใหม่ |
| พิมพ์ "สรุปวันนี้" | ยอดรวมของวันนี้ตามเวลาไทย |

ค่าที่ AI ประมาณ (`estimated_kcal`) จะไม่ถูกเขียนทับ ค่าที่ผู้ใช้แก้จะเก็บแยกไว้ ใช้คู่กันเป็น dataset วัดความแม่นยำ

ก่อนส่งรูปให้ Gemini ระบบจะย่อรูปด้วย `sharp` (`src/image/resize.ts`): หมุนตาม EXIF, ย่อให้ด้านยาวสุดไม่เกิน 1024 px (ไม่ขยายรูปเล็ก) และแปลงเป็น JPEG quality 80 เพื่อลด token และขนาด upload ถ้า `sharp` อ่านรูปไม่ได้จะส่งรูปต้นฉบับแทน

## Gemini fallback

ตั้ง `GEMINI_FALLBACK_MODELS` เป็นรายชื่อรุ่นคั่นด้วย comma (เช่น `gemini-3.8-flash,gemini-3.5-flash-lite`) ระบบจะลองรุ่นใน `GEMINI_MODEL` ก่อน แล้วไล่ไปตามลำดับในรายการนี้ (ชื่อว่าง ชื่อซ้ำ และชื่อที่ซ้ำกับรุ่นหลักจะถูกตัดออก) ไม่ตั้งก็ได้ ถ้าไม่ตั้งจะใช้รุ่นหลักรุ่นเดียว

| Gemini ตอบกลับ | ระบบทำ |
| --- | --- |
| 503 (model overloaded) | รอ 1.5 วินาทีแล้วลองรุ่นเดิมอีกครั้ง ถ้ายังไม่ได้ค่อยไปรุ่นถัดไป |
| 429 (โควตาหมด) | ข้ามไปรุ่นถัดไปทันที ไม่ retry เพราะจะเปลืองโควตา |
| timeout เกิน 20 วินาที | ข้ามไปรุ่นถัดไปทันที |
| error อื่น | หยุดเลย ไม่ลองรุ่นอื่น |

ถ้าทุกรุ่นใช้ไม่ได้ bot จะตอบผู้ใช้ว่าวิเคราะห์รูปไม่สำเร็จ รุ่นที่ตอบได้จริงจะถูกบันทึกไว้ในคอลัมน์ `model` ของมื้อนั้น

## ข้อจำกัดที่รู้อยู่แล้ว

- ยังไม่มี rate limit ต่อ user
- ถ้า reply token หมดอายุจะ fallback ไปใช้ Push Message ซึ่งกินโควตาของ OA
