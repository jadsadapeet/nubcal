---
name: verify-nubcal
description: Drive the nubcal LINE calorie bot locally the way LINE does (signed webhook events in, captured replies out) and prove behavior with real rows in the separate nubcal-test Supabase project (refuses to run against production). Use to repro a bot bug, prove a change to src/ works (photo estimate, portion buttons, wrong-dish, สรุปวันนี้, help), or check the Gemini fallback path, without spending LINE quota or Gemini quota.
---

# verify-nubcal

nubcal has one surface: `POST /webhook`, called by LINE. This skill runs the real Express app from `src/index.ts` on a free local port. It sends correctly signed LINE webhook events and reads back what the bot would have sent to the user and what it stored in Supabase.

A preload module, `scripts/capture.mjs`, sits at the network boundary, and `src/` is not modified:

- **LINE API** (`api.line.me`, `api-data.line.me`) is never reached. Each reply, push, or loading call is recorded in `line-outbox.jsonl`. Image downloads are served from the image staged by `send image`.
- **Gemini** answers from a fixture by default, so a run uses **no quota**. The quota is shared with the live bot and the budget is 0 baht, so use `--gemini live` only when the user has explicitly agreed to spend a call. Never loop it.
- **Supabase is real but separate:** the `nubcal-test` project, set by `VERIFY_SUPABASE_URL` and `VERIFY_SUPABASE_SERVICE_ROLE_KEY`. **Verify never uses the production database.** There are three guards:
  - The script refuses to run when those variables are missing, or when they match the production `SUPABASE_URL` or key in `.env`. A service-role JWT whose project ref belongs to production is also refused.
  - The server is started with `SUPABASE_URL` pointed at `nubcal-test`.
  - `capture.mjs` refuses to start if `SUPABASE_URL` is production, and blocks any request to the production host, logging it to `blocked.jsonl`.
- Rows a run writes belong to a fake user whose ID starts `Uverify…`. Cleanup deletes every `Uverify%` row in `nubcal-test`.

Every command runs from the repo root:

```bash
V=.claude/skills/verify-nubcal/scripts/nubcal-verify.mjs
```

## One-time setup: the verify database

1. Create a free Supabase project named `nubcal-test`.
2. In its SQL Editor, run `supabase/schema.sql`, then `.claude/skills/verify-nubcal/verify-db.sql`. The second file grants `delete` so cleanup can work. It is for `nubcal-test` only: production has no `delete` grant, and must keep it that way.
3. Put the project's URL and `service_role` key in `.env.verify` at the repo root. The file is gitignored. You can export the same variables in the shell instead.

```
VERIFY_SUPABASE_URL=https://<nubcal-test ref>.supabase.co
VERIFY_SUPABASE_SERVICE_ROLE_KEY=<nubcal-test service_role key>
```

## Launch

```bash
node $V launch                 # Gemini from fixtures (default)
node $V launch --gemini live   # real Gemini calls. Only with the user's OK
export VERIFY_RUN=<id from the READY line>
```

Launch starts `node --import tsx --import capture.mjs src/index.ts` with `.env`, except that `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` point at `nubcal-test`. It runs on a free port and waits until `GET /` answers `nubcal ok`. Ready looks like this:

```
READY run=20261212-135443-49df port=58852 pid=2660 user=Uverify2026121213544349df gemini=fixture rev=b4e5589 db=<nubcal-test ref>.supabase.co
```

If the server dies during startup, launch prints `server.log`. Usually a `.env` value is missing: `config.ts` throws `Missing environment variable: …`. Prerequisite: `npm install` has run. No build step is needed.

Each run gets its own port, user ID, and evidence directory, so runs can sit side by side.

## Doctor

```bash
node $V doctor
```

Doctor is read-only. Run it first, and again whenever something looks off. Every line must say `OK`. It checks that:

- the process is alive and `GET /` answers `nubcal ok`
- the capture preload is active
- this run owns the port
- a bad signature gets `401`, proving the LINE middleware is in front
- the server's Supabase is the verify host, with production blocked
- Supabase is reachable, and how many `Uverify%` rows exist
- cleanup has the `delete` grant. It deletes the nil-uuid row, which never exists.
- which git revision is running (`+dirty` means `src/` has uncommitted changes)

## Drive

```bash
node $V send text "สรุปวันนี้"                              # text message
node $V send postback "action=adjust&meal=<id>&factor=0.75"  # quick-reply button
node $V send follow                                          # add friend
node $V send image [path.jpg] [--gemini 503,food]            # photo; default fixtures/meal.jpg, 1600x1200
node $V db seed 400                                          # insert a meal for the run user, prints its id
node $V db rows [--save name]                                # the run user's meal_logs rows
```

- `send` signs the body with `LINE_CHANNEL_SECRET` and posts it. It then waits up to 30 s (`--wait ms`) for the reply or push and prints the exact `messages` array LINE would have received.
- `--user <id>` sends as another user. Use it for ownership checks, and keep the ID starting `Uverify`.
- `--gemini` queues fixture answers for that image, one per Gemini call, in order. The names are the files `fixtures/gemini-<name>.json`: `food`, `not-food`, `illustration`, `503`, `429`. Once the queue is empty the answer is `food`. Each image send starts a fresh queue.
- The command and postback strings are the user's handles. `สรุปวันนี้` and `ส่งรูป` are in `src/line/messages.ts`. The postback data format is `action=adjust&meal=<id>&factor=<f>` and `action=wrong&meal=<id>`.

The feature recipes are in [features/README.md](features/README.md).

## Evidence

Everything goes in `.verify-runs/<run>/`. It is gitignored and survives cleanup.

| File | Proves |
| --- | --- |
| `events.jsonl` | the exact signed events sent, and the HTTP status of each |
| `line-outbox.jsonl` | every LINE API call the bot made (reply, push, loading, content download), with the full body |
| `gemini-calls.jsonl` | each Gemini call: model, fixture or live, and the image actually sent (mime type, bytes, width × height after resize) |
| `server.log` | the app's own logs, including the `estimate via …` and `timing total=…` lines |
| `db-<name>.json` | rows saved with `db rows --save <name>` |

Proof standards:

- Drive through `/webhook` only. Never call `src/` functions directly.
- Pair each action with its result: the reply the bot sent, **and** the stored row, read back with `db rows`.
- Some features change stored values, such as corrections and wrong-dish. For these, show the row before and after.
- A fixture Gemini answer proves the bot's handling of that answer. It does not prove what Gemini would say about a real photo. Say which mode was used.
- Production checks are separate. Read `vercel logs --environment production` with timestamps converted to Thai time (UTC+7), and never send test traffic to the production webhook.

## Cleanup

```bash
node $V cleanup
```

Cleanup stops only the server this run started. It kills the pid only if the run's port still answers `nubcal ok`, because Windows reuses pids. It confirms the port is free, then deletes every `meal_logs` row in **nubcal-test** whose `line_user_id` matches `Uverify%`, including rows left by earlier runs. It never deletes `.verify-runs/`. Run it after every attempt, including failed ones.

If the delete fails with `permission denied`, `verify-db.sql` has not been run in `nubcal-test` yet. Never run it in production.

## Gotchas

- The webhook answers `200` before any work happens (`waitUntil`), so a `200` proves nothing. The proof is the reply in the outbox.
- Ignored events send no reply at all, for example a postback with factor outside `(0, 3]` or a missing `meal`. `send` prints `NO REPLY` after `--wait`, so pass `--wait 4000` to keep those checks quick.
- A postback on someone else's meal replies with the generic failure text `ขออภัย วิเคราะห์รูปไม่สำเร็จ…`, the same text as a failed photo. Assert on the row staying unchanged, not just on the text.
- Each Gemini 503 costs a real 1.5 s sleep in `src/calorie/gemini.ts`, and a live timeout takes 20 s per model.
- The app reads `.env` for LINE and Gemini. Supabase comes from `.env.verify` or the shell. `.env.local` holds only `VERCEL_OIDC_TOKEN`.
- Runs made before 2026-12-12 14:00 UTC+7 wrote 6 `Uverify…` rows into **production**, which has no `delete` grant. They are being kept for now, so filter `line_user_id not like 'Uverify%'` in any production analysis.
