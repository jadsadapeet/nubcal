// Exhaustive bounded check of GeminiEstimator.estimate (src/calorie/gemini.ts), run on the real code.
// Run from the repo root:  node --import tsx .claude/skills/formal-gemini-fallback/scripts/check-fallback.mjs
//
// For every raw GEMINI_FALLBACK_MODELS value (0..MAX_FALLBACKS names from a 3-name pool, repeats allowed,
// plus hand-picked values with spaces and blanks) it builds the estimator the way src/index.ts does
// (raw env -> parseFallbackModels -> new GeminiEstimator), then for EVERY sequence of per-call Gemini
// outcomes runs the real estimate() against a scripted client (depth-first over the outcome tree,
// replaying prefixes) and checks the properties below on the resulting call trace. No network, no quota:
// the Gemini client is replaced on the instance and the 1500 ms backoff sleep is recorded instead of waited.
import { GeminiEstimator } from '../../../../src/calorie/gemini.ts';
import { parseFallbackModels } from '../../../../src/calorie/models.ts';

const MAX_FALLBACKS = Number(process.env.MAX_FALLBACKS ?? 3);
const POOL = ['m1', 'm2', 'm3'];
const MAIN = 'm1'; // WLOG by symmetry of names

// Outcome of one generateContent call, as the real SDK surfaces it.
const OUTCOMES = {
  ok: () => ({ text: '{"image_type":"real_photo","is_food":true,"items":[]}', usageMetadata: {} }),
  503: () => Object.assign(new Error('overloaded'), { status: 503 }),
  429: () => Object.assign(new Error('quota'), { status: 429 }),
  timeout: () => Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
  400: () => Object.assign(new Error('bad request'), { status: 400 }),
  badjson: () => ({ text: 'not json', usageMetadata: {} }),
};
const KINDS = Object.keys(OUTCOMES);
const NON_RETRYABLE = new Set(['400', 'badjson']);

// Known findings: properties that fail on the current code, reported to the user, not yet fixed.
// A known finding may fail ONLY on configs that repeat a model inside GEMINI_FALLBACK_MODELS; any failure
// on a config without repeats is always unexpected. Remove an entry once fixed.
const KNOWN = new Set((process.env.KNOWN ?? '').split(',').filter(Boolean));

// A config is the raw GEMINI_FALLBACK_MODELS string, exactly as it would sit in .env.
const tokens = (raw) => raw.split(',').map((s) => s.trim()).filter(Boolean);
const hasRepeat = (raw) => {
  const t = tokens(raw);
  return new Set(t).size !== t.length || t.includes(MAIN);
};
// The intended order, written independently of the code: main first, then each distinct fallback once.
const expectedOrder = (raw) => [...new Set([MAIN, ...tokens(raw)])];
const EXTRA_RAW = ['m2, m2', ' m3 ,,m3', 'm1, m1 ,m2', ' m2 , m3 , m2 ,'];

function configs() {
  const out = [];
  const grow = (prefix) => {
    out.push(prefix.join(','));
    if (prefix.length < MAX_FALLBACKS) for (const m of POOL) grow([...prefix, m]);
  };
  grow([]);
  return [...out, ...EXTRA_RAW];
}

const HALT = new Error('verify: call cap reached');
// Exploration budget. The current code needs ~18k paths; a mutant that loops blows past this and fails Bounded.
const MAX_PATHS = Number(process.env.MAX_PATHS ?? 200_000);
const realSetTimeout = globalThis.setTimeout;
const realWarn = console.warn;

/** Runs estimate() once, choosing outcomes from `choices` (extending with 0 past its end). */
async function runOnce(raw, choices) {
  // same wiring as src/config.ts + src/index.ts
  const est = new GeminiEstimator('test-key', MAIN, parseFallbackModels(MAIN, raw));
  // cap from the raw token count (not the parsed list) so a broken parser still shows its extra calls
  const callCap = 2 * (tokens(raw).length + 1) + 1;
  const calls = []; // { model, kind, sleptBefore }
  let pendingSleep = 0;
  est.ai = {
    models: {
      generateContent: async ({ model }) => {
        // the policy allows at most 2 calls per configured model; past that, stop the run instead of exploring forever
        if (calls.length >= callCap) throw HALT;
        const kind = KINDS[choices[calls.length] ?? 0];
        calls.push({ model, kind, sleptBefore: pendingSleep });
        pendingSleep = 0;
        const r = OUTCOMES[kind]();
        if (r instanceof Error) throw r;
        return r;
      },
    },
  };
  globalThis.setTimeout = (fn, ms, ...a) => {
    if (ms === 1500) {
      pendingSleep += ms;
      queueMicrotask(fn);
      return 0;
    }
    return realSetTimeout(fn, ms, ...a);
  };
  console.warn = () => {};
  let returned, thrown;
  try {
    returned = await est.estimate(Buffer.from('img'), 'image/jpeg');
  } catch (err) {
    thrown = err;
  } finally {
    globalThis.setTimeout = realSetTimeout;
    console.warn = realWarn;
  }
  return { calls, returned, thrown, trailingSleep: pendingSleep };
}

/** The promises estimate() makes, checked on one trace. Each returns null or a reason. */
const PROPERTIES = {
  // Harm if broken: one photo can keep calling Gemini (and keep the user waiting) far past any budget.
  Bounded({ thrown, calls }) {
    return thrown === HALT ? `still calling after ${calls.length} calls (cap is 2 per configured model + 1)` : null;
  },
  // Harm if broken: one photo burns extra shared free-tier quota.
  AtMostTwicePerModel({ calls }) {
    const n = {};
    for (const c of calls) if ((n[c.model] = (n[c.model] ?? 0) + 1) > 2) return `${c.model} called ${n[c.model]} times`;
    return null;
  },
  // Harm if broken: calling a model that just said "quota exhausted" or hung wastes quota and time.
  NoCallAfterQuotaOrTimeout({ calls }) {
    const dead = new Set();
    for (const c of calls) {
      if (dead.has(c.model)) return `${c.model} called again after its 429/timeout`;
      if (c.kind === '429' || c.kind === 'timeout') dead.add(c.model);
    }
    return null;
  },
  // Harm if broken: hammering an overloaded model with no pause, or pausing for nothing.
  BackoffOnlyBefore503Retry({ calls, trailingSleep }) {
    if (trailingSleep) return `slept ${trailingSleep} ms with no call after it`;
    for (let i = 0; i < calls.length; i++) {
      const retry = i > 0 && calls[i - 1].kind === '503' && calls[i - 1].model === calls[i].model;
      if (retry && calls[i].sleptBefore !== 1500) return `retry of ${calls[i].model} after 503 without the 1500 ms backoff`;
      if (!retry && calls[i].sleptBefore) return `slept before call ${i} that is not a 503 retry`;
    }
    return null;
  },
  // Harm if broken: a bad request or malformed answer gets retried on every model, burning quota for a doomed photo.
  NonRetryableStopsAtOnce({ calls, thrown }) {
    const i = calls.findIndex((c) => NON_RETRYABLE.has(c.kind));
    if (i === -1) return null;
    if (i !== calls.length - 1) return `call ${i} was ${calls[i].kind} but ${calls.length - 1 - i} more calls followed`;
    if (!thrown) return `${calls[i].kind} did not reach the caller`;
    return null;
  },
  // Harm if broken: a user gets FAILED although a model answered, or the stored `model` names the wrong model.
  FirstSuccessIsReturned({ calls, returned, thrown }) {
    const i = calls.findIndex((c) => c.kind === 'ok');
    if (i === -1) return returned ? 'returned a result with no successful call' : null;
    if (i !== calls.length - 1) return `calls continued after success at call ${i}`;
    if (thrown) return `threw after a successful call: ${thrown.message}`;
    if (returned.model !== calls[i].model) return `returned model ${returned.model}, success came from ${calls[i].model}`;
    return null;
  },
  // Harm if broken: a configured fallback is skipped while the user is still waiting, or tried out of order.
  ConfiguredOrder({ calls, config }) {
    const expected = expectedOrder(config);
    let pos = 0;
    for (let i = 0; i < calls.length; i++) {
      const retry = i > 0 && calls[i - 1].kind === '503' && calls[i - 1].model === calls[i].model && calls[i].sleptBefore;
      if (retry) continue;
      if (calls[i].model !== expected[pos]) return `call ${i} went to ${calls[i].model}, expected ${expected[pos]} (config ${expected.join(',')})`;
      pos++;
    }
    return null;
  },
  // Harm if broken: the user is told it failed before every model was tried, or the log shows a misleading error.
  ExhaustionThrowsLastError({ calls, returned, thrown, config }) {
    if (returned || calls.some((c) => NON_RETRYABLE.has(c.kind))) return null;
    const expected = expectedOrder(config);
    const firstCalls = calls.filter((c, i) => !(i > 0 && calls[i - 1].kind === '503' && calls[i - 1].model === c.model && c.sleptBefore));
    if (firstCalls.length !== expected.length) return `gave up after ${firstCalls.length} of ${expected.length} configured models`;
    const last = calls.at(-1);
    const lastKind = last.kind === 'timeout' ? 'TimeoutError' : String(last.kind);
    const got = thrown?.name === 'TimeoutError' ? 'TimeoutError' : String(thrown?.status);
    if (got !== lastKind) return `threw ${got}, last call was ${lastKind}`;
    return null;
  },
};

const failures = { clean: new Map(), repeat: new Map() }; // scope -> property -> first counterexample
let paths = 0;
for (const config of configs()) {
  // depth-first over the outcome tree: next choice vector = increment the deepest incrementable choice
  let choices = [];
  for (;;) {
    const trace = await runOnce(config, choices);
    trace.config = config;
    paths++;
    const scope = failures[hasRepeat(config) ? 'repeat' : 'clean'];
    for (const [name, check] of Object.entries(PROPERTIES)) {
      if (scope.has(name)) continue;
      const why = check(trace);
      if (why) scope.set(name, { why, config, calls: trace.calls, returned: trace.returned?.model, thrown: trace.thrown?.message });
    }
    const used = trace.calls.length;
    choices = trace.calls.map((_, d) => choices[d] ?? 0);
    let d = used - 1;
    while (d >= 0 && choices[d] === KINDS.length - 1) d--;
    if (d < 0) break;
    choices = [...choices.slice(0, d), choices[d] + 1];
    if (paths >= MAX_PATHS) break;
  }
  if (paths >= MAX_PATHS) {
    failures.clean.set('Bounded', failures.clean.get('Bounded') ?? { why: `exploration passed ${MAX_PATHS} paths; estimate() makes far more calls than the policy allows`, config, calls: [] });
    break;
  }
}

const tell = (f) =>
  [
    `    config: GEMINI_MODEL=${MAIN} GEMINI_FALLBACK_MODELS="${f.config}"`,
    ...f.calls.map((c, i) => `    ${i + 1}. ${c.sleptBefore ? `wait ${c.sleptBefore} ms, ` : ''}call ${c.model} -> ${c.kind}`),
    `    result: ${f.returned ? `returned estimate from ${f.returned}` : `threw "${f.thrown}"`}`,
    `    broken because: ${f.why}`,
  ].join('\n');

console.log(`checked ${paths} outcome paths over ${configs().length} configs (main + up to ${MAX_FALLBACKS} fallbacks from ${POOL.join(',')}; outcomes ${KINDS.join(',')})`);
let unexpected = 0;
for (const name of Object.keys(PROPERTIES)) {
  const clean = failures.clean.get(name);
  const repeat = failures.repeat.get(name);
  if (clean) {
    unexpected++;
    console.log(`FAIL  ${name}\n${tell(clean)}`);
  } else if (repeat) {
    const known = KNOWN.has(name);
    if (!known) unexpected++;
    console.log(`${known ? 'KNOWN' : 'FAIL '} ${name} (only when GEMINI_FALLBACK_MODELS repeats a model)\n${tell(repeat)}`);
  } else console.log(`PASS  ${name}`);
}
for (const name of KNOWN) {
  if (!failures.clean.has(name) && !failures.repeat.has(name)) console.log(`NOTE  ${name} is listed as known but now passes: remove it from KNOWN`);
}
process.exit(unexpected ? 1 : 0);
