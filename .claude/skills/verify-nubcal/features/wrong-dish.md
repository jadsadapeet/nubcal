# Wrong dish

The `ไม่ใช่เมนูนี้` button marks a meal as misidentified. The row is kept for the accuracy dataset, but the meal no longer counts toward today's summary. The card's buttons stay on screen and the last press wins: confirming or resizing the meal afterwards counts it again. Only the owner can mark it.

## Sub-features

- `wrong-mark` sets `is_wrong_dish: true` and replies with a confirmation.
- `wrong-undo` clears `is_wrong_dish` when the user then presses `ใช่เลย` or a size button.
- `wrong-owner-only` leaves another user's meal unchanged and replies with the failure text.

## How to get to it (user POV)

- Tap `ไม่ใช่เมนูนี้` in the footer of a calorie card.

## Driving it with nubcal-verify

Preconditions:

- The run user has a meal, created with `node $V db seed 400`, which prints `<id>`.

- **Mark it.** Run `node $V send postback "action=wrong&meal=<id>"`. The reply is `ไม่นับมื้อนี้แล้ว ลองถ่ายใหม่ให้เห็นอาหารชัดขึ้นได้นะ`, and `db rows` shows `is_wrong_dish: true` with `estimated_kcal` untouched.
- **Change your mind.** Run `node $V send postback "action=confirm&meal=<id>"`. The reply is `บันทึกแล้ว มื้อนี้ 400 kcal`, `db rows` shows `is_wrong_dish: false` and `corrected_kcal: 400`, and `สรุปวันนี้` counts the meal.
- **Someone else's meal.** Seed a second meal, then send `node $V send postback "action=wrong&meal=<id2>" --user Uverifyintruder`. The reply is the failure text, and the row stays `is_wrong_dish: false`.

## Gotchas

- There is no separate undo button. Undo is `ใช่เลย`, `จานเล็กกว่านี้` or `จานใหญ่กว่านี้` on the same card.
