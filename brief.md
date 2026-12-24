# nubcal — Brief for Claude Code

LINE chatbot ที่ผู้ใช้ส่งรูปอาหาร แล้วระบบประมาณแคลอรี่ด้วย Vision LLM บันทึกลง Supabase และตอบกลับเป็น Flex Message

ตอนนี้อยู่ **Phase 1**: เจ้าของใช้เองคนเดียว แต่โครงสร้างต้องพร้อม scale (Phase 2) โดยไม่ต้องรื้อ

## Stack

| ส่วน | ใช้ |
| --- | --- |
| Runtime | Node.js ≥ 20, TypeScript (ESM, `module: NodeNext`) |
| Web | Express 4 |
| LINE | `@line/bot-sdk` (`messagingApi`, `webhook` namespaces) |
| Vision LLM | Gemini ผ่าน `@google/genai` (free tier): `gemini-3.5-flash` → สำรอง `gemini-3.8-flash` → `gemini-3.5-flash-lite` |
| DB | Supabase (`@supabase/supabase-js`) ตาราง `meal_logs` |
| Hosting | Vercel Hobby, Express preset, region `sin1`, ต่อ GitHub `jadsadapeet/nubcal` (push `main` = deploy production) · dev: local + Cloudflare Tunnel |

## Commands

```bash
npm install
npm run dev        # tsx watch
npm run typecheck  # tsc --noEmit
npm run build && npm start
vercel logs --environment production --since 15m   # ดู log production
```

Deploy = push ไป `main` (preview = branch อื่น/PR) · แก้ env บน Vercel แล้วต้อง redeploy ค่าใหม่ถึงมีผล

## Structure

```
src/
  index.ts            Express + POST /webhook (ack 200 แล้วประมวลผลใน waitUntil), export default app, listen() เฉพาะตอนรัน local
  config.ts           env vars (required() throws ถ้าขาด)
  line/handler.ts     route event: image / text "สรุปวันนี้" / "ส่งรูป" / postback / follow
  line/messages.ts    Flex Message, Quick Reply, ข้อความตอบกลับ
  calorie/types.ts    CalorieEstimator interface, FoodItem, parseEstimate() validator
  calorie/gemini.ts   GeminiEstimator (prompt + responseSchema + fallback/retry/timeout + thinking level ต่อรุ่น)
  db/meals.ts         saveMeal, adjustMeal, markWrongDish, todaySummary
  image/resize.ts     prepareImage(): EXIF rotate + ย่อด้านยาวสุด 1024px + JPEG q80 (sharp)
  timing.ts           Timing: log เวลาแต่ละขั้นเป็นบรรทัดเดียวต่อรูป
supabase/schema.sql   ตาราง meal_logs + RLS + grant ให้ service_role
vercel.json           regions: sin1
```

## Flow

1. LINE → `POST /webhook` ตรวจ signature (ห้ามใส่ `express.json()` ก่อน route นี้)
2. ตอบ 200 ทันที แล้วส่ง `handleEvent()` ทุก event เข้า `waitUntil()` (ไม่งั้น Vercel หยุด function ก่อนงานเสร็จ)
3. ถ้าเป็นรูป: `showLoadingAnimation` → ดึงรูปจาก `MessagingApiBlobClient.getMessageContent` → `prepareImage()` → `estimator.estimate()` → `parseEstimate()`
   - `image_type` ไม่ใช่ `real_photo` → ตอบ "รองรับเฉพาะรูปถ่ายอาหารจริง…" ไม่บันทึก
   - ไม่ใช่อาหาร → ตอบ NOT_FOOD ไม่บันทึก
   - ปกติ → `saveMeal()` → reply Flex + Quick Reply
   - log ทุกรูป: `estimate via <model>: image_type=… is_food=… items=…` และ `timing total=… download=… resize=… gemini[<model>]=… db=… reply=…`
4. พิมพ์ "ส่งรูป" → Quick Reply `camera` / `cameraRoll`
5. ส่งด้วย reply ก่อนเสมอ ถ้า reply token หมดอายุให้ fallback ไป push (push กินโควตา OA)

## LLM output contract

```json
{ "image_type": "real_photo", "is_food": true, "items": [{ "name_th": "ข้าวมันไก่", "grams": 350, "kcal": 600, "confidence": 0.7 }] }
```

- `image_type`: `real_photo` | `illustration` (การ์ตูน ภาพวาด 3D) | `screenshot_or_stock` (แคปจอ เมนู สต็อก พื้นใส watermark ตัวหนังสือ) — อยู่ลำดับแรกใน `propertyOrdering` ให้โมเดลจำแนกก่อนประมาณ, ไม่ตรวจว่าเป็นรูป AI
- ถ้าไม่ใช่ `real_photo` `parseEstimate()` บังคับ `items = []` เสมอ

- ต้องผ่าน `parseEstimate()` ทุกครั้ง ห้ามเชื่อ JSON จาก LLM ตรง ๆ
- แยก `grams` ไว้ เพื่อให้ Phase 2 lookup kcal จาก Nutrition DB ได้

## Gemini call rules

| ผลลัพธ์ | ทำอะไร |
| --- | --- |
| 503 (overloaded) | retry รุ่นเดิม 1 ครั้งหลัง 1.5s แล้วไปรุ่นถัดไป |
| 429 (quota) | ข้ามไปรุ่นถัดไปทันที ไม่ retry (กิน quota) |
| timeout 20s (`AbortSignal.timeout`) | ข้ามไปรุ่นถัดไปทันที |
| error อื่น | throw → ตอบ FAILED |

- thinking ตั้งต่ำสุดต่อรุ่น (`thinkingLevel`, ปิดสนิทไม่ได้): `MINIMAL` เป็น default, `gemini-3.8-flash` รองรับต่ำสุดแค่ `LOW` (ส่ง MINIMAL จะได้ 400) — เพิ่มรุ่นที่ไม่รองรับ MINIMAL ใน `LOWEST_THINKING_LEVEL`
- **ห้ามยิง Gemini เพื่อทดสอบ** ใช้ quota เดียวกับ bot ให้ทดสอบด้วยการส่งรูปผ่าน LINE แล้วดู log
- **ห้ามผูก billing กับ Google Cloud project ของ Gemini (`gen-lang-client-0781967871`) งบ 0 บาท** ใช้ free tier เท่านั้น แก้ปัญหา 429 ด้วย fallback/การจัดลำดับรุ่น ไม่ใช่ด้วยการจ่ายเงิน

## Data rules

- `estimated_kcal` = ค่าที่ AI ประมาณ **ห้ามเขียนทับ** เพราะใช้วัดความแม่นยำ
- `corrected_kcal` = ค่าที่ผู้ใช้แก้ (ปุ่มในการ์ด: ×0.75 / ×1.25 / "ใช่เลย" = เท่าค่า AI) ถ้าเป็น null คือผู้ใช้ยังไม่ตอบ, `is_wrong_dish` = ผู้ใช้บอกว่าผิดเมนู กดปุ่มอื่นทีหลังจะล้างค่านี้
- ทุก query ที่แก้ข้อมูลต้อง filter ด้วย `line_user_id` ด้วย (กันผู้ใช้แก้มื้อของคนอื่น)
- เก็บ `model`, `input_tokens`, `output_tokens` ทุกครั้ง
- "วันนี้" คิดตามเวลา Asia/Bangkok (UTC+7)

## Conventions

- เพิ่ม LLM provider ใหม่ = เขียน class ที่ implement `CalorieEstimator` แล้วสลับใน `index.ts` ห้ามเอา SDK ของ provider ไปเรียกใน handler ตรง ๆ
- ข้อความที่ผู้ใช้เห็นเป็นภาษาไทย, code/comment เป็นภาษาอังกฤษ
- import ภายในใช้นามสกุล `.js` (ข้อบังคับของ NodeNext)
- secrets อยู่ใน `.env` (local) และ Vercel env (production) เท่านั้น (ดู `.env.example`) ห้าม commit

## Status

- [x] v0.1: webhook, Gemini estimate, Flex + Quick Reply, Supabase log, สรุปวันนี้
- [x] รัน `npm install && npm run typecheck` กับ SDK จริงครั้งแรก — ผ่าน ไม่มี type error (genai 1.52, line-bot-sdk 10.8, supabase-js 2.119), build + boot + signature check ผ่าน
- [x] ตั้ง `GEMINI_MODEL` + `GEMINI_FALLBACK_MODELS`, retry/fallback/timeout, thinking ต่ำสุด
- [x] ทดสอบจริงผ่าน Cloudflare Tunnel และบน Vercel: รูป, image_type, ปุ่มแก้ค่า, สรุปวันนี้, ส่งรูป
- [x] Deploy Vercel (sin1) + ต่อ GitHub auto-deploy — webhook `https://nubcal-iota.vercel.app/webhook`
- [ ] เช็คว่า Gemini แยก item ละเอียดเกินไปไหม (เคยได้ 8 items จากรูปเดียว ยังไม่ยืนยันว่าถูกหรือผิด)
- [ ] เก็บ ground truth 30–50 ตัวอย่าง (ชั่งอาหารเอง หรือใช้อาหารที่มีฉลาก) เพื่อวัด error

## Known gaps (Phase 2)

- [x] resize รูปก่อนส่ง LLM ด้วย `sharp` แล้ว (`src/image/resize.ts`)
- ยังไม่มี rate limit ต่อ user
- งานหลังตอบ 200 ยังอยู่ใน `waitUntil` ของ request เดียว (Hobby จำกัด 300s) ถ้า scale ควรย้ายไป queue (เช่น Vercel Queues/Workflow) แล้วตอบด้วย push
- Nutrition DB แบบ hybrid (INMU มหิดล / USDA FoodData Central)
- PDPA consent, LIFF dashboard
- ยังไม่มี test

## Known risks

- การประมาณปริมาณจากรูปเดียวคลาดเคลื่อน ±20–40% เป็นเรื่องปกติ (น้ำมัน น้ำตาล กะทิที่มองไม่เห็น) ต้องมีทางให้ผู้ใช้แก้ค่าเสมอ
- free tier ของ Gemini อาจนำข้อมูล (รูปอาหารของผู้ใช้) ไปปรับโมเดล ต้องแจ้งผู้ใช้ก่อนเปิดให้คนอื่นใช้
- free tier ของ Gemini เปลี่ยน rate limit บ่อย อย่าออกแบบโดยหวังว่าจะฟรีตลอด — ตอนนี้ส่งรูปติดกันมักโดน 429 ทั้ง 2 รุ่นหลัก แล้วไปจบที่ Flash Lite ซึ่งอาจแม่นยำน้อยกว่า
- Gemini ช้าไม่สม่ำเสมอ (Flash Lite 1.3–6.6s, 3.8-flash ถึง 10.7s, บางครั้ง timeout) ส่วนอื่นรวม ~1.3s
