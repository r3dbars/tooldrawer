#!/usr/bin/env node
// Writes a fresh discovery set for tests/discovery-bench.mjs with separate
// agent CLI processes (claude -p and codex exec). Each writer sees only the
// public MCP description of every tool and a short brief: never the ranker,
// the job vocabulary or an older set. See docs/search-measurement.md.
//
//   node scripts/write-discovery-set.mjs --set holdout-v4 --style plain --out dist/discovery-drafts/holdout-v4
//   node scripts/write-discovery-set.mjs --set adversarial-v3 --style agent --unsupported 80 --out ...
//
// It writes raw drafts (one JSON file per writer call) to --out. A person then
// reviews every label by hand and copies the kept requests into tests/<set>/
// with --assemble. Runs are a heavy job: hold a slot (AGENTS.md).
//
//   node scripts/write-discovery-set.mjs --assemble dist/discovery-drafts/holdout-v4 --set holdout-v4
//
// --descriptions takes a JSON file of [{ id, call, description }] instead of
// reading the Worker's tools/list (which needs npm run build:ui first).
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    set: { type: "string" }, style: { type: "string", default: "plain" }, out: { type: "string" },
    per: { type: "string", default: "6" }, batch: { type: "string", default: "6" }, unsupported: { type: "string", default: "0" },
    writers: { type: "string", default: "claude,codex" }, descriptions: { type: "string" }, assemble: { type: "string" },
    concurrency: { type: "string", default: "4" }, seed: { type: "string", default: "1" },
  },
});

const PLAIN = `Write requests the way ordinary people type them to an AI assistant when they need a job done: everyday words, varied situations and lengths (3 to 30 words), some short and blunt, some with a sentence of context. Do not copy wording from the descriptions. Never name the tool, its call or the product.`;
const AGENT = `Write requests the way an AI agent phrases a search for a tool when it cannot do the job itself: terse keyword strings, long task sentences with file paths (./notes/a.m4a), near-miss words, constraints such as offline, free, private or no upload, several wants in one request with the main job first, a few typos and trade jargon. Do not copy wording from the descriptions. Never name the tool, its call or the product.`;
const RULES = `Each request must clearly belong to the one tool it is written for, not a sibling: read each description's "use X instead" sentences. Use only fictional names and example.com addresses. No request may repeat another.`;

// Each writer call gets a few different people to write as, so sets written
// with the same brief do not repeat one another's phrasing.
const PEOPLE = [
  "a nurse", "a high school teacher", "a wedding planner", "a landlord", "a podcaster", "a paralegal", "a retiree",
  "a college student", "a small shop owner", "a youth soccer coach", "a church volunteer", "a real estate agent",
  "a UX designer", "a field researcher", "a journalist", "a bookkeeper", "a parent of twins", "a contractor",
  "an HR manager", "a musician", "a librarian", "a startup founder", "a translator", "a museum guide",
  "a software tester", "a city council aide", "a travel blogger", "a home baker", "a grant writer", "a lab technician",
];
function people(seed, n = 4) {
  return shuffle(PEOPLE, seed).slice(0, n).join(", ");
}

function describe(list) {
  return list.map((t) => `- ${t.id} (call ${t.call}): ${t.description}`).join("\n");
}

function toolPrompt(all, batch, per, style, seed) {
  return `You are writing test data for a search that picks a tool for a request.

The tools:
${describe(all)}

${style === "agent" ? AGENT : PLAIN}
${RULES}

Write as different people with their own situations and words, for example ${people(seed)}.
Write ${per} requests for each of these tool ids: ${batch.map((t) => t.id).join(", ")}.
Reply with only a JSON object mapping each of those tool ids to an array of ${per} strings. No other text.`;
}

function unsupportedPrompt(all, count, style) {
  return `You are writing test data for a search that picks a tool for a request, or says no tool can do it.

The tools:
${describe(all)}

Write ${count} requests that NO tool above can do. About half are near misses: file, audio, image, video or document jobs close to a real tool but outside what any description says it does (for example a format conversion, compressing, editing a video, changing PDF pages, cloning a voice, writing or summarizing). The rest are everyday jobs outside the list (travel, shopping, code, math, general questions, email). Each must be impossible with every tool above, even partly as its main job.
${style === "agent" ? AGENT : PLAIN}
Use only fictional names and example.com addresses. No request may repeat another.
Reply with only a JSON object {"unsupported": [ ... ${count} strings ... ]}. No other text.`;
}

function run(writer, prompt, cwd, name) {
  const last = join(cwd, `${name}.last.txt`);
  // No tools, no MCP servers and no saved session: the writer sees only the prompt.
  const [cmd, args] = writer === "claude"
    ? ["claude", ["-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--no-session-persistence"]]
    : ["codex", ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--disable", "apps", "--disable", "plugins", "-o", last, "-"]];
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ code, out: writer === "codex" && existsSync(last) ? readFileSync(last, "utf8") : out, err }));
    child.stdin.end(prompt);
  });
}

function parseJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

async function descriptions() {
  if (values.descriptions) return JSON.parse(readFileSync(values.descriptions, "utf8"));
  const worker = (await import("../src/worker/index.js")).default;
  const { TOOLS_CATALOG } = await import("../src/worker/catalog.js");
  const res = await worker.fetch(new Request("https://tooldrawer.app/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  const { result } = await res.json();
  // A live tool's id is its catalog id; a merged call may serve several ids, so key by call.
  const ids = new Map();
  for (const t of TOOLS_CATALOG.filter((t) => t.status === "live")) ids.set(t.mcpToolName, [...(ids.get(t.mcpToolName) ?? []), t]);
  const calls = new Map(result.tools.map((t) => [t.name, t.description]));
  // A tool served through a sibling's call with a mode (src/tools/call-modes.js)
  // gets that call's description, its own name and tagline, and the mode.
  const listedCall = await import("../src/tools/call-modes.js").then((m) => m.listedCall, () => null);
  return TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => {
    const listed = listedCall?.(t);
    if (listed && calls.has(listed.name) && listed.args.mode) {
      return { id: t.id, call: `${listed.name} with mode ${listed.args.mode}`, description: `${t.name}: ${t.tagline} ${calls.get(listed.name)}` };
    }
    return {
      id: t.id,
      call: calls.has(t.mcpToolName) ? t.mcpToolName : "open_tool",
      description: calls.get(t.mcpToolName) ?? `${t.name}: ${t.tagline}`,
    };
  });
}

// Deterministic shuffle so batches mix unrelated tools.
function shuffle(list, seed) {
  const out = list.slice();
  let s = Number(seed) || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function write() {
  if (!values.set || !values.out) throw new Error("--set and --out are required");
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const all = await descriptions();
  writeFileSync(join(out, "descriptions.json"), JSON.stringify(all, null, 1));
  const writers = values.writers.split(",");
  const per = Number(values.per);
  const size = Number(values.batch);
  const order = shuffle(all, values.seed);
  const jobs = [];
  for (let i = 0; i < order.length; i += size) {
    const batch = order.slice(i, i + size);
    writers.forEach((writer, w) => jobs.push({
      name: `${writer}-tools-${i / size + 1}`, writer,
      prompt: toolPrompt(all, batch, per, values.style, `${values.seed}${i}${w}`.split("").reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 2147483647),
    }));
  }
  const unsupported = Number(values.unsupported);
  if (unsupported) {
    for (const writer of writers) jobs.push({ name: `${writer}-unsupported`, writer, prompt: unsupportedPrompt(all, Math.ceil(unsupported / writers.length), values.style) });
  }
  // A neutral working folder, so no project instructions reach the writer.
  const cwd = join(out, "work");
  mkdirSync(cwd, { recursive: true });
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const file = join(out, `${job.name}.json`);
      if (existsSync(file)) continue;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const { code, out: text, err } = await run(job.writer, job.prompt, cwd, job.name);
        try {
          const parsed = parseJson(text);
          writeFileSync(file, JSON.stringify(parsed, null, 1));
          console.log(`${job.name}: ${Object.values(parsed).flat().length} requests`);
          break;
        } catch (error) {
          console.error(`${job.name} attempt ${attempt}: exit ${code}, ${error.message}${err ? `\n${err.slice(-400)}` : ""}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
}

// Collect reviewed drafts: every *.json except descriptions.json, merged by tool
// id, exact duplicates (and any phrase already in another set) dropped, at most ten per tool.
function assemble() {
  const dir = resolve(values.assemble);
  const set = values.set;
  if (!set) throw new Error("--set is required");
  const tests = new URL("../tests/", import.meta.url);
  const key = (q) => q.trim().toLowerCase().replace(/\s+/g, " ");
  const seen = new Set();
  // Near duplicates too: a request whose words mostly match a phrase in another set.
  const words = (q) => new Set(q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 2));
  const others = [];
  const near = (q) => {
    const a = words(q);
    return others.some((b) => {
      let shared = 0;
      for (const w of a) if (b.has(w)) shared++;
      return shared / Math.max(a.size, b.size, 1) >= 0.8;
    });
  };
  let dropped = 0;
  for (const other of readdirSync(tests, { withFileTypes: true })) {
    if (!other.isDirectory() || other.name === set) continue;
    const folder = new URL(`${other.name}/`, tests);
    for (const f of readdirSync(folder).filter((f) => f.endsWith(".json"))) {
      try {
        const list = JSON.parse(readFileSync(new URL(f, folder), "utf8"));
        if (Array.isArray(list)) for (const q of list) if (typeof q === "string") { seen.add(key(q)); others.push(words(q)); }
      } catch {}
    }
  }
  // Per tool, take requests from each draft file in turn, so no writer dominates.
  const drafts = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "descriptions.json").sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  const ids = [...new Set(drafts.flatMap((d) => Object.keys(d)))];
  const target = new URL(`${set}/`, tests);
  mkdirSync(target, { recursive: true });
  for (const id of ids) {
    const queues = drafts.map((d) => (Array.isArray(d[id]) ? d[id].slice() : [])).filter((q) => q.length);
    const kept = [];
    const limit = id === "unsupported" ? Infinity : 10;
    while (kept.length < limit && queues.some((q) => q.length)) {
      for (const queue of queues) {
        const q = queue.shift();
        if (typeof q !== "string" || !q.trim() || seen.has(key(q)) || kept.length >= limit) continue;
        if (near(q)) { dropped++; continue; }
        seen.add(key(q));
        kept.push(q.trim());
      }
    }
    writeFileSync(new URL(`${id}.json`, target), JSON.stringify(kept, null, 2) + "\n");
    console.log(`${id}: ${kept.length}`);
  }
  console.log(`near duplicates of other sets dropped: ${dropped}`);
}

if (values.assemble) assemble();
else await write();
