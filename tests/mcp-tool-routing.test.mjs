// Tool listings route the model between siblings with overlapping jobs, and
// every "use <tool>" pointer names a tool the same edition lists.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { serverCard } from "../src/worker/server-card.js";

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
  for (const name of ["clean_audio", "cutout", "upscale", "edit_video", "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music"]) {
    const { description } = full.find((t) => t.name === name);
    assert.doesNotMatch(description, /^(Tap|Drag|Hold|Pick|Choose|Open)\b/, name);
    assert.ok(description.length <= 500, name);
  }
});

test("no hosted tool declares an open world", () => {
  const open = (tools) => tools.filter((t) => t.annotations.openWorldHint).map((t) => t.name).sort();
  assert.deepEqual(open(full), []);
  assert.deepEqual(open(focused), []);
});

test("listings share one canonical server description", () => {
  const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
  assert.equal(serverCard.description, server.description);
  assert.ok(server.description.length <= 100);
  for (const word of ["voiceovers", "transcripts", "audio", "background", "upscaling", "captions", "video", "speakers", "music"])
    assert.ok(server.description.includes(word), word);
});
