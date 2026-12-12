# nubcal verification map

This directory is the maintained source for verifying what a nubcal user can do in the LINE chat. Read this index before you drive the bot, then use the matching feature file as the recipe.

## Baseline preconditions

- `.env.verify` points at `nubcal-test` (see SKILL.md, One-time setup), a run is launched with `node $V launch` (`V=.claude/skills/verify-nubcal/scripts/nubcal-verify.mjs`), `VERIFY_RUN` is exported, and `node $V doctor` is all `OK`.
- The run user (`Uverify…`) starts with no rows. Check with `node $V db rows`, which prints `[]`.
- Gemini runs from fixtures unless the user has agreed to a live call.
- Never drive the production webhook or an instance this run did not launch.

## Driving conventions

- Every user action is a signed webhook event sent with `node $V send …`. The observable result is the `REPLY` or `PUSH` block it prints.
- Stored state is read back only with `node $V db rows`, never by trusting the reply text alone.
- Treat Thai command strings and postback data as literal. Copy them exactly.
- Run `node $V cleanup` at the end, even after a failure.

## Proof and skip reporting

- For every action, record the event sent (`events.jsonl`), the reply (`line-outbox.jsonl`), and the stored row (`db rows --save <name>`).
- For a feature that changes data, save the rows before and after.
- Say whether Gemini was a fixture or live.
- A live photo of real food can't be produced locally. Report it as unverified locally, or verify it on production through `vercel logs`, after a real user action, with times in UTC+7.

## Feature entry contract

Each feature file starts with an H1 title and a one-paragraph description. It then has exactly four H2s in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with nubcal-verify`, `Gotchas`.

## Features

- [Photo calorie estimate](./photo-estimate.md) covers sending a food photo, non-food and non-photo rejections, and Gemini failure and fallback.
- [Portion correction](./portion-correction.md) covers the smaller-plate and bigger-plate buttons and the owner-only rule.
- [Wrong dish](./wrong-dish.md) covers the `ไม่ใช่เมนูนี้` button, which takes a meal out of the count.
- [Today summary](./today-summary.md) covers `สรุปวันนี้` totals with corrections and wrong dishes.
- [Help and commands](./help-and-commands.md) covers `ส่งรูป`, add friend, and any other text.
