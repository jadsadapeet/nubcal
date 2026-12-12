// Preloaded into the nubcal server by `nubcal-verify.mjs launch` (node --import).
// Sits at the network boundary only: src/ is unchanged.
//   - LINE Messaging API (api.line.me, api-data.line.me): never reached. Every call is
//     recorded to <run>/line-outbox.jsonl and answered locally. Image downloads are served
//     from <run>/images/<messageId> (written by `send image`).
//   - Gemini (generativelanguage.googleapis.com): answered from <run>/gemini-queue.json
//     (default: fixtures/gemini-food.json) unless VERIFY_GEMINI=live. Calls are recorded to
//     <run>/gemini-calls.jsonl.
//   - Everything else (Supabase) passes through untouched.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runDir = process.env.VERIFY_RUN_DIR;
if (!runDir) throw new Error('capture.mjs needs VERIFY_RUN_DIR');
const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const geminiMode = process.env.VERIFY_GEMINI === 'live' ? 'live' : 'fixture';
const realFetch = globalThis.fetch;

// Second guard after nubcal-verify.mjs: this server must never reach the production Supabase project.
const prodSupabaseHost = process.env.VERIFY_PROD_SUPABASE_HOST;
if (!prodSupabaseHost) throw new Error('capture.mjs needs VERIFY_PROD_SUPABASE_HOST (start the server with nubcal-verify.mjs launch)');
const supabaseHost = new URL(process.env.SUPABASE_URL ?? 'http://invalid').hostname.toLowerCase();
if (supabaseHost === prodSupabaseHost) throw new Error(`refusing to start: SUPABASE_URL is the production project (${prodSupabaseHost})`);

const log = (file, entry) => appendFileSync(join(runDir, file), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function bodyOf(init) {
  if (!init?.body) return undefined;
  const text = typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function line(url, init) {
  const body = await bodyOf(init);
  log('line-outbox.jsonl', { method: init?.method ?? 'GET', path: url.pathname, body });
  const content = url.pathname.match(/^\/v2\/bot\/message\/([^/]+)\/content$/);
  if (content) {
    const file = join(runDir, 'images', content[1]);
    if (!existsSync(file)) return json(404, { message: 'verify: no image staged for this message id' });
    return new Response(readFileSync(file), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  }
  if (url.pathname === '/v2/bot/message/reply' || url.pathname === '/v2/bot/message/push') {
    return json(200, { sentMessages: (body?.messages ?? []).map((_, i) => ({ id: `verify-${Date.now()}-${i}` })) });
  }
  return json(200, {});
}

function nextGeminiFixture() {
  const queueFile = join(runDir, 'gemini-queue.json');
  let name = 'food';
  if (existsSync(queueFile)) {
    const queue = JSON.parse(readFileSync(queueFile, 'utf8'));
    if (queue.length > 0) name = queue.shift();
    writeFileSync(queueFile, JSON.stringify(queue));
  }
  return { name, fixture: JSON.parse(readFileSync(join(fixturesDir, `gemini-${name}.json`), 'utf8')) };
}

async function gemini(url, init) {
  const model = url.pathname.match(/models\/([^:]+):/)?.[1];
  const body = await bodyOf(init);
  const image = body?.contents?.[0]?.parts?.find((p) => p.inlineData)?.inlineData;
  let imageInfo;
  if (image) {
    const bytes = Buffer.from(image.data, 'base64');
    try {
      const { default: sharp } = await import('sharp');
      const meta = await sharp(bytes).metadata();
      imageInfo = { mimeType: image.mimeType, bytes: bytes.length, width: meta.width, height: meta.height };
    } catch {
      imageInfo = { mimeType: image.mimeType, bytes: bytes.length };
    }
  }
  if (geminiMode === 'live') {
    log('gemini-calls.jsonl', { model, mode: 'live', image: imageInfo });
    return realFetch(url, init);
  }
  const { name, fixture } = nextGeminiFixture();
  log('gemini-calls.jsonl', { model, mode: 'fixture', fixture: name, image: imageInfo });
  if (fixture.httpStatus) {
    return json(fixture.httpStatus, { error: { code: fixture.httpStatus, message: `verify fixture ${name}`, status: 'UNAVAILABLE' } });
  }
  return json(200, {
    candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(fixture) }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
    modelVersion: model,
  });
}

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'api.line.me' || url.hostname === 'api-data.line.me') return line(url, init);
  if (url.hostname === 'generativelanguage.googleapis.com') return gemini(url, init);
  if (url.hostname.toLowerCase() === prodSupabaseHost) {
    log('blocked.jsonl', { method: init?.method ?? 'GET', url: url.href });
    throw new Error(`verify: blocked request to production Supabase ${prodSupabaseHost}`);
  }
  return realFetch(input, init);
};

console.log(`[verify] capture active: LINE stubbed, gemini=${geminiMode}, run=${runDir}`);
console.log(`[verify] supabase=${supabaseHost} (production ${prodSupabaseHost} blocked)`);
