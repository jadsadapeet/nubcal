# Wrong dish

The `ไม่ใช่เมนูนี้` button marks a meal as misidentified. The row is kept for the accuracy dataset, but the meal no longer counts toward today's summary. Only the owner can mark it.

## Sub-features

- `wrong-mark` sets `is_wrong_dish: true` and replies with a confirmation.
- `wrong-owner-only` leaves another user's meal unchanged and replies with the failure text.

## How to get to it (user POV)

- Tap `ไม่ใช่เมนูนี้` in the quick reply under a calorie card.

## Driving it with nubcal-verify

Preconditions:

- The run user has a meal, created with `node $V db seed 400`, which prints `<id>`.

- **Mark it.** Run `node $V send postback "action=wrong&meal=<id>"`. The reply is `ไม่นับมื้อนี้แล้ว ลองถ่ายใหม่ให้เห็นอาหารชัดขึ้นได้นะ`, and `db rows` shows `is_wrong_dish: true` with `estimated_kcal` untouched.
- **Someone else's meal.** Seed a second meal, then send `node $V send postback "action=wrong&meal=<id2>" --user Uverifyintruder`. The reply is the failure text, and the row stays `is_wrong_dish: false`.

## Gotchas

- There is no undo button. Once marked, a meal stays out of the count.
