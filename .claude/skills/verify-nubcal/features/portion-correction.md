# Portion correction

The calorie card has three buttons that set the user's value: `ใช่เลย` confirms the AI's estimate as is, and `จานเล็กกว่านี้` and `จานใหญ่กว่านี้` scale the AI's estimate by 0.75 or 1.25 and save the result as the user's correction. The AI's own number is never overwritten. Pressing a button again recomputes from the AI's estimate, so corrections don't compound. Only the meal's owner can correct it.

## Sub-features

- `adjust-smaller` makes `corrected_kcal` equal `round(estimated_kcal × 0.75)`.
- `adjust-bigger` makes `corrected_kcal` equal `round(estimated_kcal × 1.25)`.
- `adjust-confirm` makes `corrected_kcal` equal `estimated_kcal`. A null `corrected_kcal` means the user never answered.
- `adjust-repeat` makes sure a repeat press gives the same value and doesn't compound.
- `adjust-owner-only` leaves another user's meal unchanged.
- `adjust-invalid` silently ignores a factor outside `(0, 3]`.

## How to get to it (user POV)

- Tap `ใช่เลย`, `จานเล็กกว่านี้` or `จานใหญ่กว่านี้` in the footer of a calorie card.

## Driving it with nubcal-verify

Preconditions:

- The run user has a meal. Either run `node $V send image` and take the id from a button's `meal=`, or run `node $V db seed 690` and use the id it prints.

- **Smaller.** Run `node $V send postback "action=adjust&meal=<id>&factor=0.75"`. The reply is `แก้เป็นประมาณ 518 kcal แล้ว`. Then `db rows` shows `estimated_kcal: 690` and `corrected_kcal: 518`.
- **Press again.** Send the same postback. The reply is still `518`, not `389`.
- **Bigger.** Run `node $V send postback "action=adjust&meal=<id>&factor=1.25"`. The reply is `แก้เป็นประมาณ 863 kcal แล้ว`, and `corrected_kcal` is `863`.
- **Confirm.** Run `node $V send postback "action=confirm&meal=<id>"`. The reply is `บันทึกแล้ว มื้อนี้ 690 kcal`, and `corrected_kcal` is `690`.
- **Someone else's meal.** Run `node $V send postback "action=adjust&meal=<id>&factor=0.75" --user Uverifyintruder`. The reply is `ขออภัย วิเคราะห์รูปไม่สำเร็จ ลองส่งใหม่อีกครั้ง`, and `db rows` shows the owner's `corrected_kcal` unchanged.
- **Invalid factor.** Run `node $V send postback "action=adjust&meal=<id>&factor=9" --wait 4000`. It prints `NO REPLY`, and the row is unchanged.

## Gotchas

- The owner-only failure reuses the photo-failure text. Prove it with the unchanged row, not with the text.
- The real buttons only send `0.75` and `1.25`. Other factors can only arrive in crafted postbacks.
