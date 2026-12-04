# nubcal — Brief for Claude Code

LINE chatbot ที่ผู้ใช้ส่งรูปอาหาร แล้วระบบประมาณแคลอรี่ด้วย Vision LLM บันทึกลง Supabase และตอบกลับเป็น Flex Message

ตอนนี้อยู่ **Phase 1**: เจ้าของใช้เองคนเดียว แต่โครงสร้างต้องพร้อม scale (Phase 2) โดยไม่ต้องรื้อ

## Stack

| ส่วน | ใช้ |
| --- | --- |
| Runtime | Node.js ≥ 20, TypeScript (ESM, `module: NodeNext`) |
| Web | Express 4 |
| LINE | `@line/bot-sdk` (`messagingApi`, `webhook` namespaces) |
| Vision LLM | Gemini Flash ผ่าน `@google/genai` (free tier) |
| DB | Supabase (`@supabase/supabase-js`) ตาราง `meal_logs` |
| Hosting | Cloud Run (`--no-cpu-throttling`) หรือ local + Cloudflare Tunnel |

## Commands

```bash
npm install
npm run dev        # tsx watch
npm run typecheck  # tsc --noEmit
npm run build && npm start
```

## Structure

```
src/
  index.ts            Express + POST /webhook (LINE middleware, ack 200 ก่อนแล้วค่อยประมวลผล)
  config.ts           env vars (required() throws ถ้าขาด)
  line/handler.ts     route event: image / text "สรุปวันนี้" / postback / follow
  line/messages.ts    Flex Message, Quick Reply, ข้อความตอบกลับ
  calorie/types.ts    CalorieEstimator interface, FoodItem, parseEstimate() validator
  calorie/gemini.ts   GeminiEstimator (prompt + responseSchema)
  db/meals.ts         saveMeal, adjustMeal, markWrongDish, todaySummary
  image/resize.ts     prepareImage(): EXIF rotate + ย่อด้านยาวสุด 1024px + JPEG q80 (sharp)
supabase/schema.sql   ตาราง meal_logs + RLS
```

## Flow

1. LINE → `POST /webhook` ตรวจ signature (ห้ามใส่ `express.json()` ก่อน route นี้)
2. ตอบ 200 ทันที แล้วเรียก `handleEvent()` แบบ async
3. ถ้าเป็นรูป: `showLoadingAnimation` → ดึงรูปจาก `MessagingApiBlobClient.getMessageContent` → `prepareImage()` → `estimator.estimate()` → `parseEstimate()` → `saveMeal()` → reply Flex + Quick Reply
4. ส่งด้วย reply ก่อนเสมอ ถ้า reply token หมดอายุให้ fallback ไป push (push กินโควตา OA)

## LLM output contract

```json
{ "is_food": true, "items": [{ "name_th": "ข้าวมันไก่", "grams": 350, "kcal": 600, "confidence": 0.7 }] }
```

- ต้องผ่าน `parseEstimate()` ทุกครั้ง ห้ามเชื่อ JSON จาก LLM ตรง ๆ
- แยก `grams` ไว้ เพื่อให้ Phase 2 lookup kcal จาก Nutrition DB ได้

## Data rules

- `estimated_kcal` = ค่าที่ AI ประมาณ **ห้ามเขียนทับ** เพราะใช้วัดความแม่นยำ
- `corrected_kcal` = ค่าที่ผู้ใช้แก้ (Quick Reply ×0.75 / ×1.25), `is_wrong_dish` = ผู้ใช้บอกว่าผิดเมนู
- ทุก query ที่แก้ข้อมูลต้อง filter ด้วย `line_user_id` ด้วย (กันผู้ใช้แก้มื้อของคนอื่น)
- เก็บ `model`, `input_tokens`, `output_tokens` ทุกครั้ง
- "วันนี้" คิดตามเวลา Asia/Bangkok (UTC+7)

## Conventions

- เพิ่ม LLM provider ใหม่ = เขียน class ที่ implement `CalorieEstimator` แล้วสลับใน `index.ts` ห้ามเอา SDK ของ provider ไปเรียกใน handler ตรง ๆ
- ข้อความที่ผู้ใช้เห็นเป็นภาษาไทย, code/comment เป็นภาษาอังกฤษ
- import ภายในใช้นามสกุล `.js` (ข้อบังคับของ NodeNext)
- secrets อยู่ใน `.env` เท่านั้น (ดู `.env.example`) ห้าม commit

## Status

- [x] v0.1: webhook, Gemini estimate, Flex + Quick Reply, Supabase log, สรุปวันนี้
- [x] รัน `npm install && npm run typecheck` กับ SDK จริงครั้งแรก — ผ่าน ไม่มี type error (genai 1.52, line-bot-sdk 10.8, supabase-js 2.119), build + boot + signature check ผ่าน
- [ ] เช็คชื่อรุ่น Gemini Flash ล่าสุดแล้วตั้งค่า `GEMINI_MODEL`
- [ ] ทดสอบจริงผ่าน Cloudflare Tunnel
- [ ] เก็บ ground truth 30–50 ตัวอย่าง (ชั่งอาหารเอง หรือใช้อาหารที่มีฉลาก) เพื่อวัด error

## Known gaps (Phase 2)

- [x] resize รูปก่อนส่ง LLM ด้วย `sharp` แล้ว (`src/image/resize.ts`)
- ยังไม่มี rate limit ต่อ user
- เปลี่ยน ack-first + CPU always-on ไปใช้ queue (Cloud Tasks) แล้วตอบด้วย push
- Nutrition DB แบบ hybrid (INMU มหิดล / USDA FoodData Central)
- ย้าย LLM ไป paid tier (free tier อาจนำข้อมูลไปปรับโมเดล), ย้าย secrets ไป Secret Manager, PDPA consent, LIFF dashboard
- ยังไม่มี test

## Known risks

- การประมาณปริมาณจากรูปเดียวคลาดเคลื่อน ±20–40% เป็นเรื่องปกติ (น้ำมัน น้ำตาล กะทิที่มองไม่เห็น) ต้องมีทางให้ผู้ใช้แก้ค่าเสมอ
- free tier ของ Gemini เปลี่ยน rate limit บ่อย อย่าออกแบบโดยหวังว่าจะฟรีตลอด
