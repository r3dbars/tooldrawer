// Audit traffic: realistic synthetic sessions, every one marked audit with one QA run id, under a
// polite fixed budget. The field side of the loop gets cohort data without waiting for real use.
//
//   npm run loop:audit-traffic      USAGE below lists the options and their defaults
//
// The default target is a local Worker this command starts itself (scripts/loop/audit-worker.js)
// with a loopback telemetry sink, so every event the collector accepts is written to
// dist/audit-traffic/<qa_run>/events.jsonl instead of PostHog. Production is refused unless the
// target is exactly https://tooldrawer.app and --i-have-owner-ok is given (owner packet in
// docs/agent-loop.md, "Audit traffic"). Every request carries the audit mark and the run id;
// send() refuses anything without them. Inputs are synthetic: fictional names, example domains.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { newQaRun, validQaRun } from "../../src/telemetry/qa-run.js";
import { isMain, guardArgs, refuse } from "../args.mjs";
import { qaRunHeaders, qaRunUrl } from "./qa-run.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { MAX_DIRECT_LIST_TOOLS } from "../../src/edition.js";
import { loopHome } from "./history.mjs";
import { acquireSlot, waitingFor } from "./slots.mjs";

export const PRODUCTION = "https://tooldrawer.app";
// Hard caps. A request above one is refused, never clamped, so a typo cannot multiply load.
export const HARD = Object.freeze({ sessions: 40, rps: 2, mb: 50, minutes: 20 });
export const DEFAULTS = Object.freeze({ sessions: 40, rps: 2, mb: 25, minutes: 10, seed: 1 });
export const KINDS = ["mcp", "site", "browser"];
export const DEFAULT_MIX = Object.freeze({ mcp: 34, site: 4, browser: 2 });
export const PORTS = Object.freeze({ worker: 9183, sink: 9173 });
export const OUT_ROOT = "dist/audit-traffic";
export const UA = "tooldrawer-audit-traffic/1";

// A session calls find_tool, then every live tool once. A file tool with no arguments opens an empty panel.
const TOOL_CALLS = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.mcpToolName);
const CALLS = ["find_tool", ...TOOL_CALLS];
const ARGS = { read_aloud: { text: "Welcome to the Example Bakery newsletter. Fresh rye bread is back on Friday." } };
const QUERIES = ["read this paragraph aloud", "turn a voice memo into text", "clean up a noisy recording", "remove the background from a product photo",
  "make a small photo bigger", "cut the filler words out of a video", "put captions on a short clip", "crop a wide video to vertical"];
// Client names a host sends in initialize. Fixed labels the Worker maps to families.
const CLIENTS = ["claude-ai", "claude-code", "openai-mcp", "codex-mcp-client", "vscode"];
const SITE_EXTRA = ["/", "/tools", "/privacy"];
const DEVICES = Object.freeze({
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" },
});

export class Refused extends Error {}
export class BudgetExceeded extends Error {
  constructor(cap) { super("budget exceeded: " + cap); this.cap = cap; }
}

// ---- Arguments and budget ----

export function parseMix(text, sessions) {
  const mix = {};
  for (const part of String(text).split(",")) {
    const [k, v] = part.split("=");
    if (!KINDS.includes(k) || !/^\d+$/.test(v ?? "")) throw new Refused("--mix takes kind=count for " + KINDS.join(", "));
    mix[k] = Number(v);
  }
  const total = Object.values(mix).reduce((a, b) => a + b, 0);
  if (sessions != null && total !== sessions) throw new Refused(`--mix adds up to ${total}, not --sessions ${sessions}`);
  return mix;
}

// Scale the default mix to a session count, keeping at least one MCP session.
export function defaultMix(sessions) {
  if (sessions === DEFAULTS.sessions) return { ...DEFAULT_MIX };
  const browser = Math.min(DEFAULT_MIX.browser, Math.floor(sessions / 10));
  const site = Math.min(DEFAULT_MIX.site, Math.floor(sessions / 8));
  return { mcp: sessions - browser - site, site, browser };
}

export function resolveTarget(target, { ownerOk = false } = {}) {
  if (!target || target === "local") return { kind: "local", managed: true };
  let url;
  try { url = new URL(target); } catch { throw new Refused("--target must be local or a base URL"); }
  const base = url.origin;
  if (/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(base) && url.pathname === "/") return { kind: "local", managed: false, base };
  if (base === PRODUCTION && url.pathname === "/") {
    if (!ownerOk) throw new Refused("Refusing production traffic without --i-have-owner-ok (see the owner packet in docs/agent-loop.md).");
    return { kind: "production", managed: false, base };
  }
  throw new Refused("--target must be local, a loopback base URL, or " + PRODUCTION + " with --i-have-owner-ok");
}

export function parseArgs(argv, env = process.env) {
  const o = { sessions: DEFAULTS.sessions, rps: DEFAULTS.rps, mb: DEFAULTS.mb, minutes: DEFAULTS.minutes, seed: DEFAULTS.seed,
    target: "local", ownerOk: false, dryRun: false, slotHeld: false, json: false, fault: null, mix: null, qaRun: null, browser: true };
  const num = (name, v) => {
    if (!/^\d+(?:\.\d+)?$/.test(v ?? "")) throw new Refused(name + " needs a number");
    return Number(v);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sessions") o.sessions = num(a, argv[++i]);
    else if (a === "--rps") o.rps = num(a, argv[++i]);
    else if (a === "--max-mb") o.mb = num(a, argv[++i]);
    else if (a === "--max-minutes") o.minutes = num(a, argv[++i]);
    else if (a === "--seed") o.seed = num(a, argv[++i]);
    else if (a === "--mix") o.mix = argv[++i];
    else if (a === "--target") o.target = argv[++i];
    else if (a === "--fault") o.fault = argv[++i];
    else if (a === "--qa-run") o.qaRun = argv[++i];
    else if (a === "--i-have-owner-ok") o.ownerOk = true;
    else if (a === "--dry-run") o.dryRun = true;
    // Only when the caller already holds a heavy-job slot for this run (for example two runs back to back).
    else if (a === "--slot-held") o.slotHeld = true;
    else if (a === "--json") o.json = true;
    else throw new Refused("Unknown argument " + a);
  }
  if (!Number.isInteger(o.sessions) || o.sessions < 1 || o.sessions > HARD.sessions) throw new Refused(`--sessions must be 1-${HARD.sessions}`);
  if (!(o.rps > 0 && o.rps <= HARD.rps)) throw new Refused(`--rps must be above 0 and at most ${HARD.rps}`);
  if (!(o.mb > 0 && o.mb <= HARD.mb)) throw new Refused(`--max-mb must be above 0 and at most ${HARD.mb}`);
  if (!(o.minutes > 0 && o.minutes <= HARD.minutes)) throw new Refused(`--max-minutes must be above 0 and at most ${HARD.minutes}`);
  if (!Number.isInteger(o.seed)) throw new Refused("--seed must be an integer");
  o.mix = o.mix ? parseMix(o.mix, o.sessions) : defaultMix(o.sessions);
  o.qaRun ??= env.QA_RUN || null;
  if (o.qaRun != null && !validQaRun(o.qaRun)) throw new Refused("Invalid QA run id");
  o.targetInfo = resolveTarget(o.target, { ownerOk: o.ownerOk });
  if (o.fault && !o.targetInfo.managed) throw new Refused("--fault plants a fault in the local audit build only (--target local)");
  if (o.fault && !CALLS.includes(/^mcp-error:([a-z0-9_]+)(?::(?:0(?:\.\d+)?|1(?:\.0+)?))?$/.exec(o.fault)?.[1]))
    throw new Refused("--fault must be mcp-error:<mcp tool>[:share]. The tools a session calls: " + CALLS.join(", "));
  return o;
}

// Spends the budget: sessions, requests per second (as a minimum gap and a per-minute cap),
// bytes up and down, and wall time. take() waits for the rate; it throws BudgetExceeded once a
// cap is spent, and the run stops there with what it already sent.
export class Budget {
  constructor({ sessions, rps, mb, minutes }, { now = () => Date.now(), sleep = ms => delay(ms) } = {}) {
    this.caps = { sessions, rps, bytes: Math.round(mb * 1024 * 1024), ms: Math.round(minutes * 60000), perMinute: Math.floor(rps * 60) };
    this.now = now; this.sleep = sleep;
    this.start = now(); this.last = -Infinity; this.recent = [];
    this.used = { sessions: 0, requests: 0, bytes_up: 0, bytes_down: 0, subrequests: 0 };
  }
  get bytes() { return this.used.bytes_up + this.used.bytes_down; }
  check() {
    if (this.now() - this.start > this.caps.ms) throw new BudgetExceeded("wall_time");
    if (this.bytes > this.caps.bytes) throw new BudgetExceeded("bytes");
  }
  session() {
    this.check();
    if (this.used.sessions >= this.caps.sessions) throw new BudgetExceeded("sessions");
    this.used.sessions++;
  }
  async take() {
    this.check();
    const gap = 1000 / this.caps.rps;
    let wait = this.last + gap - this.now();
    if (wait > 0) await this.sleep(wait);
    const t = this.now();
    this.recent = this.recent.filter(x => t - x < 60000);
    if (this.recent.length >= this.caps.perMinute) {
      await this.sleep(60000 - (t - this.recent[0]));
      this.recent.shift();
    }
    this.check();
    this.last = this.now();
    this.recent.push(this.last);
    this.used.requests++;
  }
  spend(up, down) { this.used.bytes_up += up; this.used.bytes_down += down; }
}

// ---- The audit mark ----

// Every request must carry both audit headers with one valid run id, and a page URL must also
// carry ?td_probe=audit&td_qa_run=<id> so the page marks its own reports from the first one.
export function assertAudited(url, headers, run) {
  if (!validQaRun(run)) throw new Refused("Refused: no valid QA run id");
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (h["x-tooldrawer-probe"] !== "audit" || h["x-tooldrawer-qa-run"] !== run)
    throw new Refused("Refused: request without the audit mark and QA run id");
  const u = new URL(url);
  if (u.searchParams.get("td_probe") !== "audit" || u.searchParams.get("td_qa_run") !== run)
    throw new Refused("Refused: URL without ?td_probe=audit&td_qa_run=<id>");
  return true;
}

// One request under the budget. `fetchImpl` is injectable for tests.
export async function send(ctx, method, path, { body, headers = {} } = {}) {
  if (!validQaRun(ctx.run)) throw new Refused("Refused: no valid QA run id");
  const url = qaRunUrl(new URL(path, ctx.base).toString(), ctx.run);
  const all = { "User-Agent": UA, ...headers, ...qaRunHeaders(ctx.run) };
  assertAudited(url, all, ctx.run);
  await ctx.budget.take();
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = await ctx.fetch(url, { method, headers: all, body: payload, redirect: "manual", signal: AbortSignal.timeout(15000) });
  const buf = Buffer.from(await r.arrayBuffer());
  ctx.budget.spend(Buffer.byteLength(payload ?? "") + 400, buf.length + 300);
  const text = buf.toString("utf8");
  let json = null;
  if ((r.headers.get("content-type") || "").includes("json") && text) { try { json = JSON.parse(text); } catch { /* not JSON */ } }
  ctx.tally[r.status >= 400 ? "http_error" : "http_ok"]++;
  return { status: r.status, headers: r.headers, json, text };
}

// ---- Sessions ----

// mulberry32: a tiny seeded generator, so one seed gives the same plan on every machine.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const shuffle = (r, list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
};

export function planSessions({ mix, seed }) {
  const r = rng(seed);
  const toolPaths = TOOLS_CATALOG.filter(t => t.status === "live" && typeof t.path === "string").map(t => t.path);
  const sessions = [];
  for (let i = 0; i < mix.mcp; i++)
    sessions.push({ kind: "mcp", client: pick(r, CLIENTS), query: pick(r, QUERIES), calls: shuffle(r, TOOL_CALLS),
      edition: r() < 0.25 ? "/mcp/claude" : "/mcp" });
  for (let i = 0; i < mix.site; i++)
    sessions.push({ kind: "site", paths: [pick(r, SITE_EXTRA), pick(r, toolPaths), pick(r, toolPaths)] });
  for (let i = 0; i < mix.browser; i++)
    sessions.push({ kind: "browser", path: pick(r, toolPaths), device: i % 2 ? "phone" : "desktop" });
  // Interleave kinds so a stop on any cap still leaves a mixed sample.
  return shuffle(r, sessions).map((s, i) => ({ i, ...s }));
}

// Requests each kind sends, for --dry-run and the owner packet. Browser subrequests are counted
// separately because the page decides them.
export const REQUESTS_PER = { mcp: 3 + CALLS.length, site: 3, browser: 1 };

async function mcpSession(ctx, s) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  let id = 0;
  const rpc = async (method, params, notify = false) => {
    const r = await send(ctx, "POST", s.edition, { headers, body: { jsonrpc: "2.0", ...(notify ? {} : { id: ++id }), method, ...(params && { params }) } });
    return r;
  };
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: s.client, version: "1.0.0" } });
  const sid = init.headers.get("mcp-session-id");
  if (sid) headers["Mcp-Session-Id"] = sid;
  await rpc("notifications/initialized", undefined, true);
  const list = await rpc("tools/list");
  const listed = new Set((list.json?.result?.tools ?? []).map(t => t.name));
  const outcome = name => (r) => {
    const failed = r.json?.error || r.json?.result?.isError;
    ctx.tally.calls[name] ??= { ok: 0, failed: 0 };
    ctx.tally.calls[name][failed ? "failed" : "ok"]++;
  };
  outcome("find_tool")(await rpc("tools/call", { name: "find_tool", arguments: { query: s.query } }));
  // tools/list stops at MAX_DIRECT_LIST_TOOLS. An agent opens the tools past it with open_tool.
  // While the list is shorter than that, a missing tool is a fault and counts as skipped.
  const full = TOOL_CALLS.filter(name => listed.has(name)).length >= MAX_DIRECT_LIST_TOOLS;
  for (const name of s.calls) {
    if (!listed.has(name) && !full) { ctx.tally.skipped_calls++; continue; }
    outcome(name)(await rpc("tools/call", listed.has(name) ? { name, arguments: ARGS[name] ?? {} }
      : { name: "open_tool", arguments: { tool_id: TOOLS_CATALOG.find(t => t.mcpToolName === name).id } }));
  }
}

async function siteSession(ctx, s) {
  for (const p of s.paths) await send(ctx, "GET", p, { headers: { Accept: "text/html" } });
}

// A real page in headless Chrome: the page's own basic reports reach the collector. Requests
// leave only for the target origin; everything else (model mirror, fonts) is aborted, so a
// session never downloads model files. No model runs: opening a page is the affordable part.
async function browserSession(ctx, s) {
  if (!ctx.browser) { ctx.tally.skipped_browser++; return; }
  await ctx.budget.take();
  const url = qaRunUrl(new URL(s.path, ctx.base).toString(), ctx.run);
  const headers = qaRunHeaders(ctx.run);
  assertAudited(url, headers, ctx.run);
  const context = await ctx.browser.newContext({ ...DEVICES[s.device], extraHTTPHeaders: headers });
  try {
    await context.route("**/*", route => (new URL(route.request().url()).origin === ctx.base ? route.continue() : route.abort()));
    const page = await context.newPage();
    let up = 0, down = 0;
    page.on("requestfinished", async req => {
      ctx.budget.used.subrequests++;
      try { const z = await req.sizes(); up += z.requestBodySize + z.requestHeadersSize; down += z.responseBodySize + z.responseHeadersSize; } catch { /* gone */ }
    });
    await page.goto(url, { waitUntil: "load", timeout: 30000 });
    await page.waitForTimeout(3000);
    await page.close({ runBeforeUnload: true });
    await delay(500);
    ctx.budget.spend(up, down);
    ctx.tally.browser_pages++;
  } finally {
    await context.close();
  }
}

const RUNNERS = { mcp: mcpSession, site: siteSession, browser: browserSession };

export async function runSessions(ctx, sessions) {
  let stopped = null;
  for (const s of sessions) {
    try {
      ctx.budget.session();
      await RUNNERS[s.kind](ctx, s);
      ctx.tally.sessions[s.kind]++;
    } catch (e) {
      if (e instanceof BudgetExceeded) { stopped = e.cap; break; }
      if (e instanceof Refused) throw e;
      ctx.tally.session_errors++;
    }
  }
  return stopped;
}

export function newTally() {
  return { sessions: { mcp: 0, site: 0, browser: 0 }, http_ok: 0, http_error: 0, calls: {}, skipped_calls: 0,
    skipped_browser: 0, browser_pages: 0, session_errors: 0 };
}

// ---- Local sink and Worker ----

// Records every PostHog batch the audit Worker would have sent, one event per line.
export function startSink(port, file) {
  let events = 0, lastAt = 0;
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/capture") { res.writeHead(404).end(); return; }
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const batch = Array.isArray(body.batch) ? body.batch : [];
        const received_at = new Date().toISOString();
        if (batch.length) appendFileSync(file, batch.map(e => JSON.stringify({ received_at, ...e })).join("\n") + "\n");
        events += batch.length; lastAt = Date.now();
        res.writeHead(200).end("{}");
      } catch { res.writeHead(400).end(); }
    });
  });
  server.listen(port, "127.0.0.1");
  return { server, url: `http://127.0.0.1:${port}/capture`, stats: () => ({ events, lastAt }),
    ready: once(server, "listening"), close: () => new Promise(r => server.close(r)) };
}

// A heavy-job slot from scripts/loop/slots.mjs, the shared protocol: a slot another thread took by
// hand with mkdir counts as taken, and release frees the slot only while its owner file is still ours
// (an exit hook after a reap never frees another job's slot). Slots live in <home>/locks, the loop
// home being $TOOLDRAWER_LOOP_HOME or ~/.local/share/tooldrawer-loop.
export async function takeSlot(owner, { home = loopHome(), timeoutMs = 60 * 60000, pollMs = 15000, log = () => {} } = {}) {
  try {
    return await acquireSlot({ owner, home, timeoutMs, pollMs, onWait: slots => log(waitingFor(slots)) });
  } catch (e) {
    if (e.code === "SLOT_TIMEOUT") throw Error("No heavy-job slot free");
    throw e;
  }
}

function gitHead() {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { return null; }
}
// True when tracked files differ from HEAD: the audit build ran code the commit does not hold.
function gitDirty() {
  try { return execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim() !== ""; } catch { return null; }
}

export async function startWorker({ port, sink, fault, release }) {
  if (!existsSync("src/worker/html.generated.js")) execFileSync("npm", ["run", "build:ui"], { stdio: "inherit" });
  const vars = { AUDIT_SINK: sink, APP_METRICS: "on", MCP_POSTHOG: "on", MCP_METRICS: "off", POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: "phc_audit_local_sink", MCP_SESSION_KEY: "audit-local-" + "0".repeat(40), RELEASE_SHA: release,
    ...(fault && { AUDIT_FAULT: fault }) };
  const args = ["dev", "scripts/loop/audit-worker.js", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", "0", "--local-upstream", "127.0.0.1:" + port, "--persist-to", join(OUT_ROOT, "worker-state"), "--show-interactive-dev-session=false",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", k + ":" + v])];
  const server = spawn("wrangler", args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
  let err = "";
  server.stderr.on("data", d => { err = (err + d).slice(-2000); });
  const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") throw e; } };
  process.once("exit", stop);
  const base = "http://127.0.0.1:" + port;
  const deadline = Date.now() + 90000;
  for (;;) {
    if (server.exitCode !== null || Date.now() > deadline) { stop(); throw Error("Local audit Worker failed to start: " + err.trim().split("\n").slice(-3).join(" | ")); }
    const r = await fetch(base + "/__audit_worker", { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (r?.ok) { const j = await r.json(); if (j.ok) break; }
    await delay(300);
  }
  return { base, stop: () => { process.off("exit", stop); stop(); } };
}

// ---- Run ----

export function estimate(mix) {
  const requests = Object.entries(mix).reduce((t, [k, n]) => t + n * REQUESTS_PER[k], 0);
  return { sessions: Object.values(mix).reduce((a, b) => a + b, 0), requests, browser_pages: mix.browser };
}

export async function run(o, { log = console.error } = {}) {
  const run = o.qaRun || newQaRun();
  const sessions = planSessions({ mix: o.mix, seed: o.seed });
  const est = estimate(o.mix);
  const minSeconds = Math.ceil(est.requests / o.rps);
  if (o.dryRun) return { qa_run: run, target: o.targetInfo.kind, dry_run: true, mix: o.mix, estimate: { ...est, min_seconds: minSeconds },
    caps: { sessions: o.sessions, rps: o.rps, max_mb: o.mb, max_minutes: o.minutes } };
  if (o.targetInfo.kind === "production") log("Production target with the owner's OK: " + PRODUCTION);
  const dir = join(OUT_ROOT, run);
  mkdirSync(dir, { recursive: true });
  const eventsFile = join(dir, "events.jsonl");
  rmSync(eventsFile, { force: true });
  const release = gitHead();
  let slot, worker, sink, browser;
  const tally = newTally();
  const budget = new Budget({ sessions: o.sessions, rps: o.rps, mb: o.mb, minutes: o.minutes });
  const started = new Date();
  let stopped = null;
  try {
    let base = o.targetInfo.base;
    if (o.targetInfo.managed) {
      if (!o.slotHeld) slot = await takeSlot("goal7-audit-traffic " + run, { log });
      // Ctrl-C or a kill still frees the slot (the Worker has its own exit hook).
      if (slot) process.once("exit", slot.release);
      sink = startSink(PORTS.sink, eventsFile);
      await sink.ready;
      worker = await startWorker({ port: PORTS.worker, sink: sink.url, fault: o.fault, release });
      base = worker.base;
    }
    if (o.mix.browser > 0) {
      try {
        const { chromium } = await import("playwright");
        browser = await chromium.launch({ headless: true, channel: process.env.QA_CHROME_PATH ? undefined : "chrome",
          executablePath: process.env.QA_CHROME_PATH || undefined, args: ["--mute-audio"] });
      } catch (e) { log("Browser sessions skipped: " + e.message.split("\n")[0]); }
    }
    const ctx = { base, run, budget, tally, fetch, browser };
    stopped = await runSessions(ctx, sessions);
    if (sink) {
      // Let the Worker's waitUntil deliveries land: wait until the sink has been quiet for 2 s.
      const until = Date.now() + 15000;
      await delay(1000);
      while (Date.now() < until && Date.now() - sink.stats().lastAt < 2000) await delay(250);
    }
  } finally {
    await browser?.close().catch(() => {});
    worker?.stop();
    await sink?.close();
    slot?.release();
  }
  const receipt = {
    v: 1, qa_run: run, target: o.targetInfo.kind, commit: release, dirty: gitDirty(), seed: o.seed, mix: o.mix, fault: o.fault || null,
    started: started.toISOString(), finished: new Date().toISOString(), duration_ms: Date.now() - started.getTime(),
    stopped_by: stopped, caps: { sessions: o.sessions, rps: o.rps, max_mb: o.mb, max_minutes: o.minutes },
    used: { ...budget.used, bytes: budget.bytes }, tally,
    captured_events: sink ? sink.stats().events : null, events_file: sink ? eventsFile : null,
  };
  writeFileSync(join(dir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  return receipt;
}

const USAGE = `Usage: npm run loop:audit-traffic -- [--sessions ${DEFAULTS.sessions}] [--seed ${DEFAULTS.seed}] [--mix mcp=34,site=4,browser=2]
  [--target local | http://127.0.0.1:<port>] [--fault mcp-error:<tool>[:share]] [--rps ${DEFAULTS.rps}] [--max-mb ${DEFAULTS.mb}]
  [--max-minutes ${DEFAULTS.minutes}] [--qa-run <id>] [--slot-held] [--dry-run] [--json]`;

if (isMain(import.meta)) {
  guardArgs("loop:audit-traffic", USAGE);
  // Stop at once on Ctrl-C or SIGTERM; exit hooks stop the local Worker and free the slot.
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { console.error("loop:audit-traffic: stopped by " + sig); process.exit(130); });
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { refuse(e.message, USAGE); }
  try {
    const r = await run(o);
    if (o.json) console.log(JSON.stringify(r, null, 2));
    else if (r.dry_run) console.log(`Plan for ${r.qa_run}: ${r.estimate.sessions} sessions (${Object.entries(r.mix).map(([k, v]) => k + " " + v).join(", ")}), about ${r.estimate.requests} requests plus ${r.estimate.browser_pages} page loads, at least ${r.estimate.min_seconds} s at ${o.rps} requests per second.`);
    else {
      console.log(`QA run ${r.qa_run} on ${r.target}: ${Object.entries(r.tally.sessions).map(([k, v]) => v + " " + k).join(", ")} sessions, ${r.used.requests} requests, ${(r.used.bytes / 1024).toFixed(0)} KB, ${(r.duration_ms / 1000).toFixed(0)} s${r.stopped_by ? ", stopped by " + r.stopped_by : ""}.`);
      if (r.captured_events != null) console.log(`Captured ${r.captured_events} events in ${r.events_file}.`);
      console.log(`Receipt: ${join(OUT_ROOT, r.qa_run, "receipt.json")}`);
    }
    if (r.tally?.skipped_calls) console.error(`Calls not made because the server does not list the tool: ${r.tally.skipped_calls}.`);
    process.exit(r.tally?.session_errors || r.tally?.skipped_calls ? 1 : 0);
  } catch (e) {
    console.error("loop:audit-traffic: " + e.message);
    process.exit(e instanceof Refused ? 2 : 1);
  }
}
