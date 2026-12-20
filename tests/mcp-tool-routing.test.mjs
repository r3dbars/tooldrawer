// Tool listings route the model between siblings with overlapping jobs, and
// every "use <tool>" pointer names a tool the same edition lists.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { workflows } from "../src/tools/workflow-list.js";
import { serverCard } from "../src/worker/server-card.js";
import { NEAR_SIBLINGS } from "../scripts/tool-grade/rubric.mjs";
import { listedCall } from "../src/tools/call-modes.js";

// html.generated.js is a git-ignored UI build. Stub only that module, as in
// voice-mcp-path.test.mjs, so this runs before `npm run build:ui`.
const workerDir = new URL("../src/worker/", import.meta.url);
const generated = new URL("html.generated.js", workerDir).href;
const exported = new Set();
for (const file of readdirSync(workerDir).filter((f) => f.endsWith(".js"))) {
  const source = readFileSync(new URL(file, workerDir), "utf8");
  for (const [, list] of source.matchAll(/import\s*{([^}]*)}\s*from\s*"\.\/html\.generated\.js"/g))
    for (const name of list.split(",").map((n) => n.trim()).filter(Boolean)) exported.add(name);
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href))
      return { url: generated, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== generated) return next(url, context);
    const source = [...exported].map((n) => `export const ${n} = ${n === "CHUNKS" ? "{}" : '"stub"'};`).join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});
const { default: worker } = await import("../src/worker/index.js");

async function list(path) {
  const request = new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const res = await worker.fetch(request, {}, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(res.status, 200);
  return (await res.json()).result.tools;
}

const full = await list("/mcp");
const focused = await list("/mcp/claude");
const fullNames = new Set(full.map((t) => t.name));

// The panel's useInstead line names the overlapping sibling. In the MCP listing,
// WORKFLOW_LEADS (src/worker/index.js) words the pointers for the pairs a model
// could confuse, which scripts/tool-grade/rubric.mjs lists as NEAR_SIBLINGS.
test("workflow tools point to their overlapping sibling", () => {
  const near = new Set(NEAR_SIBLINGS.map((pair) => [...pair].sort().join("|")));
  const groups = {
    private_copy: "redact", blur_faces: "redact", bleep: "redact",
    clip_proof: "edit_audio", edit_audio: "clip_proof", find_sound: "clip_proof",
    speaker_turns: "transcribe_audio", translate_subtitles: "caption",
    compare_estimates: "compare", find_source: "extract", support_ticket: "extract",
    searchable_pdf: "extract", feedback: "cluster", product_photos: "cutout",
  };
  // A tool absorbed into another call (src/tools/call-modes.js) is listed as that call.
  const callOf = (name) => listedCall(workflows.find((w) => w.mcpToolName === name) ?? { mcpToolName: name }).name;
  for (const [name, sibling] of Object.entries(groups)) {
    const workflow = workflows.find((w) => w.mcpToolName === name);
    assert.ok(workflow?.useInstead, name);
    assert.ok(workflow.useInstead.includes("use " + sibling), name);
    const target = callOf(sibling);
    if (callOf(name) !== name || target === name) continue;
    const listed = full.find((t) => t.name === name);
    if (near.has([name, target].sort().join("|")))
      assert.match(listed.description, new RegExp("\\buse " + target + "\\b"), name);
  }
});

test("every 'use <tool>' pointer names a tool listed in the same edition", () => {
  for (const [label, tools] of [["full", full], ["focused", focused]]) {
    const names = new Set(tools.map((t) => t.name));
    for (const tool of tools) {
      for (const [, target] of tool.description.matchAll(/\buse ([a-z][a-z_]*[a-z])\b/g)) {
        if (!fullNames.has(target)) continue;
        assert.ok(names.has(target), `${label}: ${tool.name} points to ${target}, which this edition does not list`);
      }
    }
  }
});

test("drawer descriptions lead with the result, not panel steps", () => {
  for (const name of ["attention", "charts", "whiteboard", "takes", "trace", "erase"]) {
    const { description } = full.find((t) => t.name === name);
    assert.doesNotMatch(description, /^(Tap|Drag|Hold|Pick|Choose|Open)\b/, name);
    assert.match(description, /\bUse it\b/, name);
    assert.ok(description.length <= 500, name);
  }
});

// No hosted call takes a destination to fetch. YouTube Transcript, the one tool
// that did, is off both endpoints (src/edition.js hostedMcpOmits).
test("only tools that take a destination to fetch declare an open world", () => {
  const open = (tools) => tools.filter((t) => t.annotations.openWorldHint).map((t) => t.name).sort();
  assert.deepEqual(open(full), []);
  assert.deepEqual(open(focused), []);
});

test("listings share one canonical server description", () => {
  const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
  assert.equal(serverCard.description, server.description);
  assert.ok(server.description.length <= 100);
  for (const word of ["transcripts", "voiceovers", "photos", "PDFs", "OCR", "redaction"])
    assert.ok(server.description.includes(word), word);
});

// YouTube Transcript is off the hosted endpoints (src/edition.js hostedMcpOmits).
// The catalog bench (tests/discovery-bench.mjs) still ranks it first for these
// phrases, because the website and CLI keep it. On /mcp, find_tool must never
// offer it, and a request it would have won gets the browser link instead of a
// panel that cannot take a video link.
test("YouTube requests on /mcp route to the browser link, never a hosted call", async () => {
  const { DISCOVERY_SETS, loadFixtures } = await import("./discovery-bench.mjs");
  const find = async (path, query) => {
    const request = new Request("https://tooldrawer.app" + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_tool", arguments: { query } } }),
    });
    const res = await worker.fetch(request, {}, { waitUntil() {}, passThroughOnException() {} });
    return (await res.json()).result.structuredContent;
  };
  let total = 0, routed = 0;
  for (const set of Object.keys(DISCOVERY_SETS)) {
    for (const query of loadFixtures(set).fixtures.get("youtube")) {
      total++;
      for (const path of ["/mcp", "/mcp/claude"]) {
        const result = await find(path, query);
        assert.ok(!JSON.stringify(result.readyNow).includes("youtube"), `${path} offered YouTube for ${JSON.stringify(query)}`);
        if (path === "/mcp" && result.unsupported === "youtube") {
          routed++;
          assert.deepEqual(result.readyNow, [], query);
          assert.match(result.note, /https:\/\/tooldrawer\.app\/youtube\b/, query);
        }
      }
    }
  }
  assert.ok(total >= 80, `only ${total} YouTube phrases`);
  assert.ok(routed / total >= 0.95, `${routed}/${total} YouTube phrases got the browser link`);
  console.log(`YouTube phrases on /mcp routed to the browser link: ${routed}/${total}`);
});
