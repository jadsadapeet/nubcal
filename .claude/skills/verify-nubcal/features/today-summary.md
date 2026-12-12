# Today summary

Typing `สรุปวันนี้`, or tapping it in the quick reply, returns how many meals the user logged today in Thai time and their total kcal. A user's correction replaces the AI's estimate, and wrong-dish meals are left out.

## Sub-features

- `summary-empty` replies `วันนี้ยังไม่มีบันทึก ส่งรูปอาหารมาได้เลย` when there are no meals today.
- `summary-total` counts meals and sums `corrected_kcal ?? estimated_kcal`, skipping wrong dishes.

## How to get to it (user POV)

- Type `สรุปวันนี้`.
- Tap `สรุปวันนี้` in the quick reply under a calorie card.

## Driving it with nubcal-verify

Preconditions:

- The run user starts with no rows.

- **Empty.** Run `node $V send text "สรุปวันนี้"`. The reply is `วันนี้ยังไม่มีบันทึก ส่งรูปอาหารมาได้เลย`.
- **Mixed day.** Run `node $V db seed 690` to get `<a>`, then `node $V send postback "action=adjust&meal=<a>&factor=0.75"`. Then run `node $V db seed 400` to get `<b>`, then `node $V send postback "action=wrong&meal=<b>"`.
- **Summary.** Run `node $V send text "สรุปวันนี้"`. The reply is `สรุปวันนี้: 1 มื้อ รวมประมาณ 518 kcal`. That is the 518 correction only, with the wrong dish excluded. Save `db rows --save summary` alongside it.

## Gotchas

- The day starts at 00:00 Bangkok time, which is 17:00 UTC the day before. `db seed` rows are stamped `now()`, so a run that crosses Bangkok midnight splits across two days.
- Only the run user's rows count. Rows from `--user` sends don't appear in the run user's summary.
