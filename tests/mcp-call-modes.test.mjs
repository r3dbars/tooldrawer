// Seven tools share a hosted call with a close sibling (src/tools/call-modes.js).
// tools/list drops their own calls, but each old name still opens the same panel,
// and the listed call opens it with a mode. docs/mcp-tools.md#calls-with-a-mode.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { CALL_MODES, MERGED_INTO } from "../src/tools/call-modes.js";

// html.generated.js is a git-ignored UI build. Stub only that module, as in
// mcp-tool-routing.test.mjs, so this runs before `npm run build:ui`.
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
const { rpcSummary } = await import("../src/worker/observability.js");

async function rpc(path, method, params) {
  const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  return res.json();
}
const call = (name, args, path = "/mcp") => rpc(path, "tools/call", args === undefined ? { name } : { name, arguments: args });

// The tab each absorbed call opened when it was listed (tests/mcp-smoke.mjs had these).
const BEFORE = {
  clip_proof: ["clip-proof", "clip", "context"],
  grab: ["grab", "cutout", "object"],
  handwriting: ["handwriting", "extract", "handwriting"],
  compare_estimates: ["compare-estimates", "compare", "estimates"],
  feedback: ["feedback", "cluster", "feedback"],
  find_screenshot: ["find-screenshot", "find_source", "screenshots"],
  bleep: ["bleep", "edit_audio", "mute"],
};
const FOCUSED = new Set(["compare_estimates", "feedback"]);

test("the seven merges match src/tools/call-modes.js", () => {
  assert.deepEqual(Object.keys(MERGED_INTO).sort(), Object.values(BEFORE).map(([tab]) => tab).sort());
  for (const [tab, call, mode] of Object.values(BEFORE)) assert.equal(CALL_MODES[call][mode], tab);
});

test("tools/list drops the absorbed calls and gives each surviving call a mode", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const tools = (await rpc(path, "tools/list")).result.tools;
    const names = tools.map((t) => t.name);
    for (const name of Object.keys(BEFORE)) assert.ok(!names.includes(name), `${path} lists ${name}`);
    for (const [, into, mode] of Object.values(BEFORE)) {
      const tool = tools.find((t) => t.name === into);
      if (!tool) continue;
      assert.equal(tool.inputSchema.additionalProperties, false, into);
      const prop = tool.inputSchema.properties.mode;
      if (path === "/mcp" || ["compare", "cluster"].includes(into)) {
        assert.ok(prop.enum.includes(mode), `${path} ${into} mode ${mode}`);
        assert.equal(prop.enum[0], Object.keys(CALL_MODES[into])[0], `${into} lists its default first`);
        // "Pass mode object for …" or "For bids pass mode estimates." (docs/tool-grading.md, pass 8).
        assert.match(tool.description, new RegExp(`\\b[Pp]ass mode ${mode}\\b`), `${path} ${into} says when to pass ${mode}`);
        assert.ok(!(tool.inputSchema.required ?? []).includes("mode"), `${into} mode is optional`);
      } else {
        // The focused edition has no handwriting or screenshot panel.
        assert.equal(prop, undefined, `${path} ${into} takes no mode`);
        assert.doesNotMatch(tool.description, /\bmode\b/, `${path} ${into} does not mention a mode`);
      }
    }
  }
});

test("each absorbed name still opens the same panel, the same as its call with a mode", async () => {
  for (const [name, [tab, into, mode]] of Object.entries(BEFORE)) {
    for (const path of ["/mcp", "/mcp/claude"]) {
      const old = await call(name, {}, path);
      const bare = await call(name, undefined, path);
      if (path === "/mcp/claude" && !FOCUSED.has(name)) {
        assert.equal(old.error?.code, -32602, `${path} never served ${name}`);
        continue;
      }
      assert.equal(old.result.structuredContent.tab, tab, `${path} ${name}`);
      assert.deepEqual(bare.result, old.result, `${path} ${name} without arguments`);
      const viaMode = await call(into, { mode }, path);
      assert.deepEqual(viaMode.result.structuredContent, old.result.structuredContent, `${path} ${into} mode ${mode}`);
      assert.deepEqual(viaMode.result._meta, old.result._meta, `${path} ${into} mode ${mode} meta`);
      const viaOpen = await rpc(path, "tools/call", { name: "open_tool", arguments: { tool_id: tab } });
      assert.equal(viaOpen.result.structuredContent.tab, tab, `${path} open_tool ${tab}`);
    }
  }
});

test("the default mode opens the call's own panel", async () => {
  for (const [into, modes] of Object.entries(CALL_MODES)) {
    const [mode, id] = Object.entries(modes)[0];
    const plain = await call(into, {});
    const explicit = await call(into, { mode });
    assert.equal(plain.result.structuredContent.tab, id, into);
    assert.deepEqual(explicit.result, plain.result, `${into} mode ${mode}`);
  }
});

test("a mode the call lacks, or text for a panel without a paste field, is refused without echoing", async () => {
  const bad = await call("cutout", { mode: "Alex's photo" });
  assert.equal(bad.error.code, -32602);
  assert.doesNotMatch(bad.error.message, /Alex/);
  assert.equal((await call("clip", { mode: "object" })).error.code, -32602);
  assert.equal((await call("cutout", { mode: 3 })).error.code, -32602);
  for (const [name, mode] of [["cluster", "feedback"], ["compare", "estimates"]]) {
    const reply = await call(name, { mode, text: "Synthetic line from Example Co." });
    assert.equal(reply.error.code, -32602, name);
    assert.doesNotMatch(reply.error.message, /Example Co/);
  }
  // Text still prefills the default panel.
  const text = await call("cluster", { mode: "topics", text: "Book a flight\nSend the invoice" });
  assert.equal(text.result.structuredContent.text, "Book a flight\nSend the invoice");
  assert.equal((await call("extract", { mode: "handwriting" }, "/mcp/claude")).error.code, -32602);
  assert.equal((await call("compare", { mode: "estimates" }, "/mcp/claude")).result.structuredContent.tab, "compare-estimates");
});

test("find_tool and open_tool point an absorbed tool at its call and mode", async () => {
  const all = (await call("find_tool", {})).result.structuredContent.readyNow;
  for (const [, [tab, into, mode]] of Object.entries(BEFORE)) {
    const entry = all.find((t) => t.id === tab);
    assert.equal(entry.mcpToolName, into, tab);
    assert.deepEqual(entry.mcpArgs, { mode }, tab);
    assert.equal(entry.howToOpen, `Call ${into} with {"mode":"${mode}"}, or call open_tool with {"tool_id":"${tab}"}.`);
  }
  const cutout = all.find((t) => t.id === "cutout");
  assert.equal(cutout.mcpToolName, "cutout");
  assert.equal(cutout.mcpArgs, undefined);
  const missing = (await call("open_tool", { tool_id: "zzzz" })).result.structuredContent;
  assert.ok(missing.suggestions.every((t) => !Object.hasOwn(BEFORE, t.mcpToolName)), "suggestions name listed calls");
});

test("analytics record the panel a mode opens, and the absorbed id for an old name", () => {
  const summary = (name, args) => rpcSummary({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, new Response("{}")).tool;
  for (const [name, [tab, into, mode]] of Object.entries(BEFORE)) {
    assert.equal(summary(name, {}), tab, name);
    assert.equal(summary(into, { mode }), tab, `${into} mode ${mode}`);
    assert.equal(summary(into, {}), Object.values(CALL_MODES[into])[0], into);
  }
  assert.equal(summary("cutout", { mode: "unknown" }), "cutout");
});
