---
name: formal-gemini-fallback
description: Exhaustively checks nubcal's Gemini retry/fallback policy (GeminiEstimator.estimate in src/calorie/gemini.ts, fed through parseFallbackModels in src/calorie/models.ts). It runs the real code against every sequence of Gemini outcomes (ok, 503, 429, timeout, 400, bad JSON) for every raw GEMINI_FALLBACK_MODELS value up to 3 entries. Use whenever a change touches src/calorie/gemini.ts, src/calorie/models.ts, or how GEMINI_MODEL / GEMINI_FALLBACK_MODELS are parsed and passed in, or to answer "can one photo burn extra Gemini quota?". Costs no quota and makes no network calls.
---

# formal-gemini-fallback

## What it guards, in plain words

**The promise.** For one photo, nubcal tries the main Gemini model, then each fallback in order:

- After a 503 (overloaded), it retries the same model once, after a 1.5 s pause.
- After a 429 (quota exhausted) or a timeout, it moves straight to the next model and never calls that model again for this photo.
- After any other error, such as a bad request or a malformed answer, it stops at once.
- It returns the first answer that succeeds, labelled with the model that gave it.
- If every model fails, it reports the last error.

**The harm if broken.** The Gemini free quota is shared with the live bot, and the budget is 0 baht. Extra calls per photo eat the quota for every user and keep the user waiting. A wrong model label corrupts the `model` column used to measure accuracy.

## Run it

From the repo root:

```bash
node --import tsx .claude/skills/formal-gemini-fallback/scripts/check-fallback.mjs
```

It takes about 5 s, needs no network, and spends no quota. Exit 0 means every property holds. It uses the repo's own `tsx` and Node 22, so there is nothing to install.

## Method and scope

This is not a hand-written model. For each config, the script builds the estimator the same way `src/config.ts` and `src/index.ts` do: the raw `GEMINI_FALLBACK_MODELS` string goes through the **real** `parseFallbackModels`, then into the **real** `GeminiEstimator`. Only the Gemini client on the instance is replaced with a scripted one. It records the 1500 ms backoff sleep instead of waiting for it. It then walks the full outcome tree depth-first: at each call, each of the 6 outcomes is tried, by replaying the prefix.

**Bounds.** One fixed main model. The raw `GEMINI_FALLBACK_MODELS` value is 0 to 3 names from a pool of 3, with repeats and the main model allowed, plus 4 hand-picked values with spaces and blank entries (`EXTRA_RAW`). That is 44 configs. Outcomes per call: `ok`, `503`, `429`, `timeout`, `400`, `badjson`. Every path in those bounds is checked, 6,234 today. The policy is symmetric in model names, so fixing the main model loses nothing. To raise the bound, run `MAX_FALLBACKS=4 node --import tsx …`, which is slower.

**Assumptions.**

- The SDK raises a 503 or 429 as an error with `.status`, and a timeout as `name: 'TimeoutError'` or `'AbortError'`. That is what `@google/genai` 1.52 does today.
- A successful call returns `.text`.

**Not covered.**

- The real HTTP layer and `AbortSignal.timeout`: the 20 s timeout is simulated by the error, not by waiting.
- Wall-clock latency. The worst case is about (20 s timeout + 1.5 s + 20 s) per model, so with 3 models a photo can take over a minute. That is longer than the 20 s loading animation, and the reply may then fall back to a push message.
- How `src/config.ts` reads `GEMINI_MODEL`: it is required and trimmed, and an empty or whitespace-only value throws. The checker fixes the main model as `m1`.
- Everything after `estimate()` returns: the handler, the DB and the reply. Use the `verify-nubcal` skill for those.

## Properties

Each property names the harm, as a comment in `check-fallback.mjs`.

| Property | Plain meaning |
| --- | --- |
| `Bounded` | One photo never makes more than 2 calls per configured model. |
| `AtMostTwicePerModel` | No model is called more than twice for one photo. |
| `NoCallAfterQuotaOrTimeout` | A model that returned 429 or timed out is never called again for that photo. |
| `BackoffOnlyBefore503Retry` | A retry after a 503 always waits 1.5 s, and nothing else waits. |
| `NonRetryableStopsAtOnce` | A 400 or malformed answer is the last call, and that error reaches the caller. |
| `FirstSuccessIsReturned` | The first success ends the loop, and the result names the model that answered. |
| `ConfiguredOrder` | Models are tried main first, then fallbacks in `.env` order, with none skipped. |
| `ExhaustionThrowsLastError` | If no model succeeds, all were tried and the last error is the one thrown. |

## Fixed findings

**A model listed twice in `GEMINI_FALLBACK_MODELS`** used to break `AtMostTwicePerModel`, `NoCallAfterQuotaOrTimeout` and `BackoffOnlyBefore503Retry`. It was fixed by de-duplicating in `parseFallbackModels` while the config loads. This was the old counterexample:

```
GEMINI_MODEL=m1  GEMINI_FALLBACK_MODELS="m1,m2,m2"
1. call m1 -> 429
2. call m2 -> 429
3. call m2 -> 400      <- m2 called again right after it said "quota exhausted"
```

The `parser keeps repeats` mutant in `mutants.sh` puts the old behaviour back, and must stay `CAUGHT`.

`KNOWN` in the script is now empty. If a new finding is reported but not fixed, add its name there: it may fail only on configs that repeat a model, and any failure on a config without repeats is always a real `FAIL`.

## When a change touches this code

1. **Does it apply?** Run `git diff <sync commit>..HEAD -- src/calorie/gemini.ts src/calorie/models.ts src/calorie/types.ts src/config.ts src/index.ts`. Any change to the parts listed under Coverage below means: rerun the check, and reread this file against the code.
2. **Run the check.** All `PASS` with exit 0 means the change keeps the promises.
3. **On `FAIL`, decide: real bug, or a modeling error?** Read the printed steps against the code.
   - If the code really does what the steps say and that breaks the plain promise, it's a **bug** in the change. Report it with the steps, and don't weaken the property.
   - If the code changed **on purpose** (for example, 3 attempts on 503 are now intended), first confirm the intent with the user. Then update that property and its row in the Properties table, and rerun `mutants.sh`.
   - If the SDK's error shape changed (a status is no longer on `.status`), the outcomes in `OUTCOMES` are the modeling error. Fix them to match the SDK.
4. **Prove the check can still fail** after you edit it: `bash .claude/skills/formal-gemini-fallback/scripts/mutants.sh`. It applies 9 deliberate breaks to the real `gemini.ts` and `models.ts`, one at a time, and expects each one `CAUGHT`. It backs up both files first and restores them from that copy after each mutant, so it is safe on uncommitted code. A `BROKEN MUTANT` line means the code moved and that mutant's `sed` pattern needs updating.
5. **Move the sync commit** below forward, only after you have confirmed the check and this file describe the code at the new commit.

## Coverage record

- **Sync commit:** `cedcf02`. The verification was last confirmed to describe the code here: the check passes and all 9 mutants are caught.
- `src/calorie/gemini.ts`:
  - `GeminiEstimator` constructor (the `this.models` list)
  - `estimate()`, all of it
  - `isOverloaded`, `isQuotaExceeded`, `isTimeout`, `status`, `sleep`
  - the `model` field returned by `estimateWith()`
- `src/calorie/models.ts`: `parseFallbackModels()`, all of it.
- `src/config.ts` and `src/index.ts`: only the wiring `GEMINI_FALLBACK_MODELS` → `parseFallbackModels(GEMINI_MODEL, …)` → `new GeminiEstimator(…, model, fallbackModels)`. The checker repeats this wiring; it does not import those files, because they need secrets.
- `src/calorie/types.ts`: `parseEstimate()`, but only that it throws on non-JSON, which is the `badjson` outcome.
- Not covered in these files: `PROMPT`, `responseSchema`, `thinkingLevelFor`, and the request body built by `estimateWith()`.
