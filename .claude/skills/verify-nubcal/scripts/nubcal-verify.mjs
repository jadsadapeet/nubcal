#!/usr/bin/env node
// Drives a local nubcal server the way LINE does: signed webhook POSTs in, captured LINE API calls out.
// Run from the repo root:  node .claude/skills/verify-nubcal/scripts/nubcal-verify.mjs <command> ...
// See ../SKILL.md for the full recipe.
import { spawn, execSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(skillDir, '..', '..', '..');
process.chdir(repo);
const { config: loadEnv, parse: parseEnv } = await import('dotenv');
loadEnv({ path: join(repo, '.env'), quiet: true });
// VERIFY_SUPABASE_* may live in the shell or in .env.verify (gitignored); .env.verify never overrides the shell
if (existsSync(join(repo, '.env.verify'))) loadEnv({ path: join(repo, '.env.verify'), quiet: true });

const RUNS = join(repo, '.verify-runs');
const TEST_USER_PREFIX = 'Uverify';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function die(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function flag(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
}

function runState(args) {
  const id = flag(args, '--run') ?? process.env.VERIFY_RUN;
  if (!id) die('pass --run <id> (printed by launch) or set VERIFY_RUN');
  const dir = join(RUNS, id);
  if (!existsSync(join(dir, 'state.json'))) die(`no run ${id} under ${RUNS}`);
  return { id, dir, ...JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) };
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

// Legacy service_role keys are JWTs carrying the project ref; sb_secret_ keys are opaque (undefined).
function jwtRef(key) {
  try {
    return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).ref;
  } catch {
    return undefined;
  }
}

/**
 * The verify database: VERIFY_SUPABASE_URL / VERIFY_SUPABASE_SERVICE_ROLE_KEY, never the production one.
 * Production is SUPABASE_URL as written in .env (read from the file, so a shell override can't hide it).
 * Refuses unless both are set, the host differs from production, the key differs from production's key,
 * and (when the key is a JWT) the key belongs to the verify project, not production.
 */
function verifyDb() {
  const url = process.env.VERIFY_SUPABASE_URL;
  const key = process.env.VERIFY_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) die('set VERIFY_SUPABASE_URL and VERIFY_SUPABASE_SERVICE_ROLE_KEY (shell or .env.verify) for the nubcal-test project. Verify never uses the production database.');
  const envFile = join(repo, '.env');
  const prod = existsSync(envFile) ? parseEnv(readFileSync(envFile)) : {};
  const prodHost = hostOf(prod.SUPABASE_URL);
  const host = hostOf(url);
  if (!prodHost) die('cannot tell which Supabase project is production: SUPABASE_URL is missing from .env. Refusing to run.');
  if (!host) die(`VERIFY_SUPABASE_URL is not a URL: ${url}`);
  if (host === prodHost) die(`VERIFY_SUPABASE_URL points at the production project (${prodHost}). Refusing to run.`);
  if (key === prod.SUPABASE_SERVICE_ROLE_KEY) die('VERIFY_SUPABASE_SERVICE_ROLE_KEY is the production key. Refusing to run.');
  const ref = jwtRef(key);
  if (ref && prodHost.startsWith(`${ref}.`)) die(`VERIFY_SUPABASE_SERVICE_ROLE_KEY belongs to the production project (${ref}). Refusing to run.`);
  if (ref && !host.startsWith(`${ref}.`)) die(`VERIFY_SUPABASE_SERVICE_ROLE_KEY belongs to project ${ref}, not ${host}. Refusing to run.`);
  return { url, key, host, prodHost };
}

async function supabase() {
  const { url, key } = verifyDb();
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false } });
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function getRoot(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    return { status: r.status, text: await r.text() };
  } catch (err) {
    return { status: 0, text: String(err.cause?.code ?? err) };
  }
}

// ---------- launch ----------
async function launch(args) {
  const gemini = flag(args, '--gemini') ?? 'fixture';
  if (!['fixture', 'live'].includes(gemini)) die('--gemini must be fixture or live');
  const db = verifyDb(); // refuses before anything starts if the verify DB is missing or is production
  const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-') + '-' + randomBytes(2).toString('hex');
  const dir = join(RUNS, id);
  mkdirSync(join(dir, 'images'), { recursive: true });
  const port = Number(flag(args, '--port') ?? (await freePort()));
  const userId = `${TEST_USER_PREFIX}${id.replace(/-/g, '')}`;

  const out = openSync(join(dir, 'server.log'), 'a');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', pathToFileURL(join(skillDir, 'scripts', 'capture.mjs')).href, 'src/index.ts'],
    {
      cwd: repo,
      // explicit SUPABASE_* win over .env (dotenv never overrides), so the app talks only to the verify DB;
      // capture.mjs also blocks any request to the production host
      env: {
        ...process.env,
        SUPABASE_URL: db.url,
        SUPABASE_SERVICE_ROLE_KEY: db.key,
        VERIFY_PROD_SUPABASE_HOST: db.prodHost,
        PORT: String(port),
        VERIFY_RUN_DIR: dir,
        VERIFY_GEMINI: gemini,
        VERCEL: '',
      },
      stdio: ['ignore', out, out],
      detached: true,
      windowsHide: true,
    },
  );
  child.unref();
  closeSync(out);

  let rev = 'unknown';
  try {
    rev = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() + (execSync('git status --porcelain src', { encoding: 'utf8' }).trim() ? '+dirty' : '');
  } catch {}
  const state = { pid: child.pid, port, userId, gemini, rev, db: db.host, startedAt: new Date().toISOString() };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state, null, 2));

  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if (!alive(child.pid)) {
      console.error(readFileSync(join(dir, 'server.log'), 'utf8'));
      die(`server exited during startup; log above (${join(dir, 'server.log')})`);
    }
    const root = await getRoot(port);
    if (root.status === 200 && root.text === 'nubcal ok') {
      console.log(`READY run=${id} port=${port} pid=${child.pid} user=${userId} gemini=${gemini} rev=${rev} db=${db.host}`);
      console.log(`evidence: ${dir}`);
      console.log(`next: export VERIFY_RUN=${id}`);
      return;
    }
  }
  die(`server not ready after 30s; see ${join(dir, 'server.log')}`);
}

// ---------- doctor ----------
async function doctor(args) {
  const s = runState(args);
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  check('process', alive(s.pid), `pid ${s.pid}`);
  const root = await getRoot(s.port);
  check('http', root.status === 200 && root.text === 'nubcal ok', `GET / -> ${root.status} ${root.text}`);
  const log = existsSync(join(s.dir, 'server.log')) ? readFileSync(join(s.dir, 'server.log'), 'utf8') : '';
  check('capture preload', log.includes('[verify] capture active'), `gemini=${s.gemini}`);
  check('owns port', log.includes(`nubcal listening on :${s.port}`), `port ${s.port}`);
  const bad = await fetch(`http://127.0.0.1:${s.port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-line-signature': 'bad' },
    body: '{"events":[]}',
  }).then((r) => r.status, () => 0);
  check('signature check', bad === 401, `bad signature -> ${bad}`);
  const { host, prodHost } = verifyDb();
  check('verify db', log.includes('[verify] supabase=') && log.includes(`supabase=${host}`), `${host} (production ${prodHost} is blocked)`);
  const db = await supabase();
  const { count, error } = await db.from('meal_logs').select('id', { count: 'exact', head: true }).like('line_user_id', `${TEST_USER_PREFIX}%`);
  check('supabase', !error, error ? error.message : `${count} test rows (Uverify*) in meal_logs`);
  // deletes nothing (no row has the nil uuid) but proves cleanup has the delete grant on the verify DB
  const { error: delError } = await db.from('meal_logs').delete().eq('id', '00000000-0000-0000-0000-000000000000');
  check('cleanup grant', !delError, delError ? `${delError.message}: run .claude/skills/verify-nubcal/verify-db.sql in nubcal-test` : 'delete allowed');
  check('build', true, `rev ${s.rev}`);

  for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name.padEnd(16)} ${c.detail}`);
  if (checks.some((c) => !c.ok)) process.exit(1);
}

// ---------- send ----------
function event(s, kind, args, seq) {
  const base = {
    mode: 'active',
    timestamp: Date.now(),
    source: { type: 'user', userId: flag(args, '--user') ?? s.userId },
    webhookEventId: `verify${seq}`,
    deliveryContext: { isRedelivery: false },
    replyToken: `verify-reply-${seq}`,
  };
  switch (kind) {
    case 'text':
      if (!args.length) die('send text <message>');
      return { ...base, type: 'message', message: { id: `vm${seq}`, type: 'text', text: args.join(' '), quoteToken: 'q' } };
    case 'postback':
      if (!args[0]) die('send postback "<data>"');
      return { ...base, type: 'postback', postback: { data: args[0] } };
    case 'follow':
      return { ...base, type: 'follow', follow: { isUnblocked: false } };
    case 'image': {
      const messageId = `vimg${seq}`;
      copyFileSync(args[0] ?? join(skillDir, 'fixtures', 'meal.jpg'), join(s.dir, 'images', messageId));
      return { ...base, type: 'message', message: { id: messageId, type: 'image', contentProvider: { type: 'line' }, quoteToken: 'q' } };
    }
    default:
      die(`unknown event kind ${kind}; use text | postback | follow | image`);
  }
}

async function send(args) {
  const s = runState(args);
  const kind = args.shift();
  const geminiQueue = flag(args, '--gemini');
  const waitMs = Number(flag(args, '--wait') ?? 30000);
  const seq = readJsonl(join(s.dir, 'events.jsonl')).length + 1;
  // every image send starts a fresh queue so leftovers from an earlier send never leak in
  if (kind === 'image') writeFileSync(join(s.dir, 'gemini-queue.json'), JSON.stringify(geminiQueue ? geminiQueue.split(',') : []));
  const ev = event(s, kind, args, seq);
  const raw = JSON.stringify({ destination: 'Uverifybot', events: [ev] });
  const signature = createHmac('sha256', process.env.LINE_CHANNEL_SECRET).update(raw).digest('base64');

  const before = readJsonl(join(s.dir, 'line-outbox.jsonl')).length;
  const status = await fetch(`http://127.0.0.1:${s.port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-line-signature': signature },
    body: raw,
  }).then((r) => r.status);
  writeFileSync(join(s.dir, 'events.jsonl'), JSON.stringify({ seq, status, event: ev }) + '\n', { flag: 'a' });
  console.log(`webhook ${kind} seq=${seq} -> HTTP ${status}`);
  if (status !== 200) process.exit(1);

  // The webhook acks before handling; the result is the reply (or push) LINE would have received.
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const sent = readJsonl(join(s.dir, 'line-outbox.jsonl'))
      .slice(before)
      .filter((c) => c.path === '/v2/bot/message/reply' || c.path === '/v2/bot/message/push');
    if (sent.length) {
      for (const c of sent) console.log(`${c.path.endsWith('reply') ? 'REPLY' : 'PUSH'} ${JSON.stringify(c.body.messages, null, 2)}`);
      return;
    }
    await sleep(250);
  }
  console.log(`NO REPLY within ${waitMs}ms (expected for ignored events such as an invalid postback)`);
}

// ---------- db ----------
async function db(args) {
  const s = runState(args);
  const sub = args.shift();
  const client = await supabase();
  const user = flag(args, '--user') ?? s.userId;
  if (sub === 'seed') {
    const kcal = Number(args[0] ?? 500);
    const { data, error } = await client
      .from('meal_logs')
      .insert({ line_user_id: user, items: [{ name_th: 'verify seed', grams: 300, kcal, confidence: 0.9 }], estimated_kcal: kcal, model: 'verify-seed' })
      .select('id')
      .single();
    if (error) die(error.message);
    console.log(data.id);
  } else if (sub === 'rows') {
    const { data, error } = await client
      .from('meal_logs')
      .select('id, created_at, estimated_kcal, corrected_kcal, is_wrong_dish, model, items')
      .eq('line_user_id', user)
      .order('created_at');
    if (error) die(error.message);
    const out = JSON.stringify(data, null, 2);
    const save = flag(args, '--save');
    if (save) writeFileSync(join(s.dir, `db-${save}.json`), out);
    console.log(out);
  } else {
    die('db seed [kcal] | db rows [--save name] [--user id]');
  }
}

// ---------- cleanup ----------
async function cleanup(args) {
  const s = runState(args);
  // pids get reused: only kill when our port still answers as nubcal, i.e. the process is the one launch started
  const ours = (await getRoot(s.port)).text === 'nubcal ok';
  if (alive(s.pid) && !ours) console.log(`SKIP pid ${s.pid} is alive but port ${s.port} is not nubcal; not killing a process we did not start`);
  if (alive(s.pid) && ours) {
    process.kill(s.pid);
    for (let i = 0; i < 20 && alive(s.pid); i++) await sleep(250);
  }
  const stopped = !alive(s.pid) || !ours;
  const root = await getRoot(s.port);
  console.log(`${stopped ? 'OK  ' : 'FAIL'} server pid ${s.pid} stopped; port ${s.port} ${root.status === 0 ? 'free' : 'STILL ANSWERING'}`);

  const client = await supabase();
  const { data, error } = await client.from('meal_logs').delete().like('line_user_id', `${TEST_USER_PREFIX}%`).select('id');
  if (error) {
    console.log(`FAIL delete test rows: ${error.message}`);
    console.log('     run .claude/skills/verify-nubcal/verify-db.sql once in the nubcal-test SQL Editor (never production)');
  } else {
    console.log(`OK   deleted ${data.length} test rows (line_user_id like '${TEST_USER_PREFIX}%')`);
  }
  console.log(`evidence kept: ${s.dir}`);
  if (!stopped || root.status !== 0 || error) process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { launch, doctor, send, db, cleanup };
if (!commands[command]) die('usage: nubcal-verify.mjs launch|doctor|send|db|cleanup ... (see SKILL.md)');
await commands[command](rest);
