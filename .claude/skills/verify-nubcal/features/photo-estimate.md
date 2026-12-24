# Photo calorie estimate

A user sends a food photo. The bot replies with a Flex card listing each dish, its grams and kcal, the meal total and today's total, plus footer buttons to confirm or correct it. It stores the AI's estimate as a meal. Non-food photos and illustrations or screenshots get a polite rejection and nothing is stored. When Gemini is overloaded or out of quota, the bot falls back through the configured models. When every model fails, the user gets a failure message.

## Sub-features

- `photo-ok` shows a food photo as a Flex card and saves a `meal_logs` row.
- `photo-resize` makes sure a large photo reaches Gemini at no more than 1024 px on its longest side, as a JPEG.
- `photo-not-food` handles a real photo of something other than food: it rejects the photo and saves no row.
- `photo-not-real` handles an illustration, a screenshot, or a stock image: it rejects the image and saves no row.
- `photo-fallback` retries a model once after a 503, skips a model after a 429, and sends the failure text when every model fails.

## How to get to it (user POV)

- Send a photo in the chat, from the camera or the album.
- Tap the `ถ่ายรูป` or `เลือกจากอัลบั้ม` quick reply after typing `ส่งรูป`.

## Driving it with nubcal-verify

Preconditions:

- Doctor is all `OK`, and the run user has no rows.

- **Send a food photo.** Run `node $V send image`. The `REPLY` is a `flex` message with `altText` `ประมาณ 690 kcal`, rows `ข้าวกะเพราหมูสับ 350 g 580` and `ไข่ดาว 50 g 110`, a `วันนี้ 1 มื้อ` strip, 4 footer buttons that all carry `meal=<id>`, and a `สรุปวันนี้` quick reply. The mascot image is missing locally because it needs `VERCEL_PROJECT_PRODUCTION_URL`.
- **Confirm it was stored.** Run `node $V db rows --save photo-ok`. There is one row with `estimated_kcal: 690`, `corrected_kcal: null`, `is_wrong_dish: false`, and `model` set to the first configured model. Its `id` equals the `meal=` in the buttons.
- **Confirm the resize.** Read the last line of `gemini-calls.jsonl`. It shows `"width":1024,"height":768` for the 1600×1200 fixture.
- **Not food.** Run `node $V send image --gemini not-food`. The reply is the text `รูปนี้ดูไม่เหมือนอาหาร ลองถ่ายใหม่ให้เห็นจานชัด ๆ นะ`, and `db rows` shows no new row.
- **Not a real photo.** Run `node $V send image --gemini illustration`. The reply is the text `รองรับเฉพาะรูปถ่ายอาหารจริงที่คุณกำลังจะกิน ลองถ่ายใหม่ได้เลย`, and no new row is stored.
- **Overloaded, then recovered.** Run `node $V send image --gemini 503,food`. The reply is the Flex card. `gemini-calls.jsonl` shows 2 calls to the same model, about 1.5 s apart.
- **All models out of quota.** Run `node $V send image --gemini 429,429,429`. The reply is the text `ขออภัย วิเคราะห์รูปไม่สำเร็จ ลองส่งใหม่อีกครั้ง`. `gemini-calls.jsonl` shows exactly one call per configured model, in `.env` order. `server.log` has a `quota exceeded (429), skipping` line for each.
- **Live photo, only with the user's OK.** Relaunch with `--gemini live`, then run `node $V send image <real food photo.jpg>`. This costs one call from the shared free quota.

## Gotchas

- The number of models comes from `GEMINI_MODEL` plus `GEMINI_FALLBACK_MODELS` in `.env`, which is 3 today. Size the `429` queue to match.
- The fixture `meal.jpg` is a flat colour, so a live Gemini call on it correctly answers "not food". Use a real food photo for live runs.
- The loading animation call (`/v2/bot/chat/loading/start`) is in the outbox, but it is not the reply. `send` prints only replies and pushes.
