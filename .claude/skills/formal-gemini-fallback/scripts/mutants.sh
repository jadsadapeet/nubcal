#!/usr/bin/env bash
# Proves check-fallback.mjs can fail: applies one deliberate break at a time to the real
# src/calorie/gemini.ts or src/calorie/models.ts, runs the check, expects exit 1 with the named
# property FAILing, and restores both files from a backup copy after each mutant (and on exit, even if
# interrupted). Works on uncommitted code: it restores exactly what was on disk, never from git.
# Run from the repo root:  bash .claude/skills/formal-gemini-fallback/scripts/mutants.sh
set -u
G=src/calorie/gemini.ts
M=src/calorie/models.ts
CHECK=".claude/skills/formal-gemini-fallback/scripts/check-fallback.mjs"
BACKUP=$(mktemp -d)
cp "$G" "$BACKUP/gemini.ts" && cp "$M" "$BACKUP/models.ts" || { echo "backup failed"; exit 2; }
restore() { cp "$BACKUP/gemini.ts" "$G"; cp "$BACKUP/models.ts" "$M"; }
trap 'restore; rm -rf "$BACKUP"' EXIT

missed=0
mutant() {
  local F="$1" name="$2" expect="$3" expr="$4"
  restore
  sed -i "$expr" "$F"
  if cmp -s "$F" "$BACKUP/$(basename "$F")"; then echo "BROKEN MUTANT  $name: sed matched nothing, update the pattern"; missed=1; return; fi
  local out code
  out=$(node --import tsx "$CHECK" 2>&1); code=$?
  local failed
  failed=$(echo "$out" | grep -E '^FAIL' | sed -E 's/^FAIL +//; s/ \(only.*//' | tr '\n' ' ')
  if [ "$code" = 1 ] && echo " $failed" | grep -q " $expect "; then
    echo "CAUGHT  $name -> $failed"
  else
    echo "MISSED  $name (exit $code, failed: ${failed:-none}; expected $expect)"; missed=1
  fi
}

mutant "$G" "429 treated as retryable"      NoCallAfterQuotaOrTimeout 's/status(err) === 503;/status(err) === 503 || status(err) === 429;/; s/if (isQuotaExceeded(err)) {/if (false) {/'
mutant "$G" "three attempts per model"      AtMostTwicePerModel       's/attempt < 2; attempt++/attempt < 3; attempt++/'
mutant "$G" "no backoff before retry"       BackoffOnlyBefore503Retry 's/if (attempt === 0) await sleep(1500);//'
mutant "$G" "non-retryable errors retried"  NonRetryableStopsAtOnce   's/if (!isOverloaded(err)) throw err;//'
mutant "$G" "fallbacks tried before main"   ConfiguredOrder           's/this.models = \[model, ...fallbackModels.filter((m) => m !== model)\];/this.models = [...fallbackModels.filter((m) => m !== model), model];/'
mutant "$G" "timeout retried on same model" NoCallAfterQuotaOrTimeout '0,/^            break;$/s//            continue;/'
mutant "$G" "wrong model name returned"     FirstSuccessIsReturned    '/estimate: parseEstimate(raw),/{n;s/model,/model: this.models[0],/}'
mutant "$G" "gives up after first model"    ExhaustionThrowsLastError 's/for (const model of this.models) {/for (const model of this.models.slice(0, 1)) {/'

mutant "$M" "parser keeps repeats"          AtMostTwicePerModel       's/if (!m || seen.has(m)) continue;/if (!m || m === mainModel) continue;/'

restore
exit $missed
