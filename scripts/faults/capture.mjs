// Capture what the app really emits for each template visit of the fault suite.
//
// Browser visits run in worker threads (page.mjs), local package runs too (cli.mjs). Every request
// they send then goes through the real Worker (src/worker/index.js): its collector validates and
// forwards to PostHog and Sentry, its routes record failures in Analytics Engine, Sentry and
// PostHog, its MCP handler records each call. A fake network records what the Worker delivered;
// a destination can be made to fail (503) to inject a PostHog or Sentry outage. Captures are
// fixed labels and numbers only, like the telemetry itself.
import { Worker } from "node:worker_threads";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueTicket } from "../../src/worker/panel-ticket.js";
import { DEV_FAULT } from "../../src/worker/dev-fault.js";
import { workerConcurrency } from "../loop/test-concurrency.mjs";

export const SITE = "https://tooldrawer.app";
export const RELEASE = "fa17c0de5e";
const DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
const KEY = "f".repeat(64);
const PAGE = new URL("./page.mjs", import.meta.url);
const CLI = new URL("./cli.mjs", import.meta.url);

const thread = (file, workerData, options = {}) => new Promise((resolve, reject) => {
  const w = new Worker(file, { workerData, ...options });
  // A visit's idle timers (the engine's 60 s reset, retry waits) would keep the thread alive.
  w.once("message", m => { resolve(m); w.terminate(); });
  w.once("error", reject);
  w.once("exit", code => code && code !== 1 && reject(Error("capture thread exited " + code)));
});

// Run promise-returning jobs with a bound on how many run at once.
async function pool(jobs, size = 6) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); }
  }));
  return out;
}

// ---- Producing requests: browser visits and local runs ----

const FAMILY = { Claude: "claude", ChatGPT: "openai" };
async function browserVisit(spec) {
  const run = async s => thread(PAGE, { ...s, ...(s.embedded && { ticket: await issueTicket(KEY, Date.now(), FAMILY[s.embedded.client] ?? "other") }) });
  const first = await run(spec);
  if (!spec.die) return first.posts;
  // The tab died: the next load in the same tab and visit reports the lost run.
  const next = await run({ ua: spec.ua, gpu: spec.gpu, nav: "reload", session: first.session, program: "recover" });
  return [...first.posts, ...next.posts];
}

async function cliRun(spec, dir) {
  const cache = join(dir, spec.id);
  if (spec.cli === "cache_unusable") writeFileSync(cache, "a file where the cache folder belongs");
  const env = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "1", TOOLDRAWER_CACHE_DIR: cache, QA_MODEL_DIR: join(dir, "no-models"),
    DO_NOT_TRACK: "", TOOLDRAWER_QA_RUN: "" };
  const { posts } = await thread(CLI, { kind: spec.cli, tool: spec.tool, client: spec.client ?? null }, { env });
  return posts;
}

// ---- The real Worker with a recording network ----

export async function workerHarness() {
  const { default: worker } = await import("../../src/worker/index.js");
  const realFetch = globalThis.fetch, realNow = Date.now;
  let offset = 0;
  const down = new Set();
  let sink = null;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const dest = u.includes(".sentry.io") ? "sentry" : u.includes("posthog.com") ? "posthog" : "other";
    const status = down.has(dest) ? 503 : 200;
    if (status === 200 && sink && dest !== "other") sink.push({ dest, body: init?.body });
    return new Response("{}", { status });
  };
  Date.now = () => realNow() + offset;
  const points = [];
  const env = (extra = {}) => ({ APP_METRICS: "on", MCP_METRICS: "on", MCP_POSTHOG: "on", RELEASE_SHA: RELEASE, SENTRY_DSN: DSN,
    POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us", MCP_SESSION_KEY: KEY,
    EVENT_LIMIT: { limit: async () => ({ success: true }) }, MCP_USAGE: { writeDataPoint: p => points.push(p) }, ...extra });

  // Run `fn` and return everything it delivered: PostHog events, Sentry events, AE rows.
  async function record(fn) {
    const delivered = [];
    sink = delivered;
    points.length = 0;
    const jobs = [];
    const ctx = { waitUntil: p => jobs.push(p) };
    try { await fn(ctx); } finally { await Promise.allSettled(jobs); sink = null; }
    const posthog = [], sentry = [];
    for (const d of delivered) {
      if (d.dest === "posthog") for (const e of JSON.parse(d.body).batch ?? []) posthog.push(e);
      else {
        const lines = String(d.body).split("\n").filter(Boolean).map(l => JSON.parse(l));
        if (lines[1]?.type === "event") sentry.push(lines[2]);
      }
    }
    return { posthog, sentry, ae: points.splice(0) };
  }
  const send = (ctx, request, extra) => worker.fetch(request, env(extra), ctx).catch(() => null);
  const collect = (ctx, posts) => Promise.all(posts.map(p => send(ctx, new Request(p.url.startsWith("http") ? p.url : SITE + p.url, {
    method: "POST", body: p.body,
    headers: p.url.startsWith("http") ? { origin: "null", "content-type": p.contentType } : { origin: SITE, "content-type": p.contentType },
  }))));
  return {
    worker, env, record, collect, send, down,
    tick: ms => { offset += ms; },
    close() { globalThis.fetch = realFetch; Date.now = realNow; },
  };
}

// MCP JSON-RPC calls as a client sends them (the user agent names the client family).
const rpc = (ua, body) => new Request(SITE + "/mcp", { method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": ua } });
const call = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
export const MCP = {
  find: { ua: "claude-user", body: call("find_tool", { query: "read this page aloud" }) },
  read_claude: { ua: "claude-user", body: call("read_aloud", { text: "A short synthetic line." }) },
  read_openai: { ua: "openai-mcp/1.0", body: call("read_aloud", { text: "A short synthetic line." }) },
  // Wrong argument type: the server rejects it with -32602.
  bad_openai: { ua: "openai-mcp/1.0", body: call("read_aloud", { text: 5 }) },
  // A spec method the server does not answer: -32601 Method not found.
  prompts_claude: { ua: "claude-user", body: { jsonrpc: "2.0", id: 1, method: "prompts/list" } },
};
const DISCOVERY = SITE + "/.well-known/agent-skills/example/SKILL.md";

// ---- Capture every template ----

// A template: { id, kind: browser|cli|mcp|route|delivery|rpc_thrown, ... } (catalog.mjs).
// Returns Map id → { posthog, sentry, ae } as delivered.
export async function captureTemplates(templates, { concurrency } = {}) {
  const limit = concurrency ?? workerConcurrency(6);
  const dir = mkdtempSync(join(tmpdir(), "td-faults-"));
  try {
    // 1. Produce every visit's requests in threads.
    const produced = await pool(templates.map(t => async () =>
      t.kind === "browser" ? browserVisit(t) : t.kind === "cli" ? cliRun(t, dir) : null), limit);
    // 2. Pass them through the Worker one template at a time.
    const h = await workerHarness();
    const out = new Map();
    try {
      for (const [i, t] of templates.entries()) {
        if (t.kind === "browser") out.set(t.id, await h.record(ctx => h.collect(ctx, produced[i])));
        else if (t.kind === "cli") out.set(t.id, await h.record(ctx => Promise.all(produced[i].map(p => h.send(ctx,
          new Request(SITE + "/api/local-events", { method: "POST", body: p.body,
            headers: { "content-type": "application/json", "content-length": String(p.body.length) } }))))));
        else if (t.kind === "mcp") out.set(t.id, await h.record(ctx => h.send(ctx, rpc(MCP[t.call].ua, MCP[t.call].body))));
        else if (t.kind === "route") {
          // A discovery route whose asset fetch throws or answers with a 5xx.
          const ASSETS = { fetch: async () => {
            if (t.route === "throw") throw new TypeError("Failed to fetch");
            return new Response("upstream", { status: t.status });
          } };
          out.set(t.id, await h.record(ctx => h.send(ctx, new Request(DISCOVERY), { ASSETS })));
        } else if (t.kind === "delivery") {
          // One destination answers 503. A request fails to deliver, a minute later the next request
          // flushes the failure summary: to PostHog, and to Sentry as well when PostHog failed.
          // The Worker logs each failed send (Workers Logs); keep the suite's output quiet.
          const warn = console.warn;
          console.warn = () => {};
          try {
            h.down.add(t.dest);
            await h.record(ctx => h.collect(ctx, produced[templates.findIndex(x => x.id === t.via)]));
            h.tick(61_000);
            out.set(t.id, await h.record(ctx => h.send(ctx, new Request(SITE + "/health"))));
            h.down.delete(t.dest);
            // Drain what the outage left counted, so the next template starts clean.
            h.tick(61_000);
            await h.record(ctx => h.send(ctx, new Request(SITE + "/health")));
          } finally { h.down.delete(t.dest); console.warn = warn; }
        } else if (t.kind === "rpc_thrown") {
          const { ua, body } = MCP[t.call];
          let injected = false;
          out.set(t.id, await h.record(ctx => h.send(ctx, rpc(ua, body), {
            [DEV_FAULT](message) {
              if (message.method !== body.method || message.params?.name !== body.params.name) return;
              injected = true;
              throw new Error("Synthetic handler failure");
            },
          })));
          if (!injected) throw Error("MCP fault missed the requested handler");
        } else throw Error("Unknown template kind " + t.kind);
      }
    } finally { h.close(); }
    return out;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
