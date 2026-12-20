import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tasks = JSON.parse(readFileSync(new URL("./organic-100.json", import.meta.url), "utf8"));
const tools = ["speak", "transcribe", "clean_audio", "cutout", "upscale"];

test("organic requests have 15 public and 5 holdout rounds with each job once in order", () => {
  assert.equal(tasks.length, 100);
  for (const [index, row] of tasks.entries()) {
    const round = Math.floor(index / tools.length) + 1;
    assert.deepEqual(Object.keys(row).sort(), ["id", "prompt", "split", "tool"]);
    assert.equal(row.tool, tools[index % tools.length]);
    assert.equal(row.id, row.tool + "-" + String(round).padStart(2, "0"));
    assert.equal(row.split, round <= 15 ? "public" : "holdout");
  }
});

test("organic requests are distinct and contain no product or installation hints", () => {
  const seen = new Set();
  for (const { id, prompt } of tasks) {
    assert.equal(typeof prompt, "string", id);
    assert.match(prompt, /^\S[^\r\n]{18,}\S$/, id);
    const normalized = prompt.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
    assert.doesNotMatch(normalized, /tooldrawer|pocketgpu|elevenlabs|removebg|chatgpt|openai|claude|kokoro|moonshine/, id);
    assert.doesNotMatch(prompt, /https?:|\b(?:mcp|npx|npm|clean_audio|read_aloud|remove_background)\b/i, id);
    assert.ok(!seen.has(normalized), id);
    seen.add(normalized);
  }
});

test("organic adapter builds leave all four agents without MCP servers or installed skills", t => {
  // Start Node with an empty home and a PATH with no keychain executable. Build only,
  // never invoke an agent or pass through the developer's API keys or login files.
  const root = mkdtempSync(join(tmpdir(), "organic-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { mkdirSync } from "node:fs";
    import { join } from "node:path";
    import assert from "node:assert/strict";
    for (const name of ["codex", "claude", "opencode", "cursor"]) {
      const { build } = await import("./" + name + ".mjs");
      const home = join(process.env.HOME, name);
      const cwd = join(home, "work");
      mkdirSync(cwd, { recursive: true });
      const { args, env } = build({ setup: "organic", home, cwd, env: { HOME: home },
        model: "test-model", prompt: "test request" });
      assert.equal(env.HOME, home);
      assert.ok(args.includes("test request"));
      assert.doesNotMatch(args.join(" "), /tooldrawer/i);
      if (name === "claude") {
        assert.ok(args.includes("--strict-mcp-config"));
        assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
      }
    }
  `], { cwd: new URL("../scripts/agent-trials/adapters/", import.meta.url), env: { HOME: root, PATH: root } });
  const read = path => readFileSync(join(root, path), "utf8");
  assert.doesNotMatch(read("codex/config.toml"), /mcp_servers/);
  assert.deepEqual(JSON.parse(read("claude/mcp.json")).mcpServers, {});
  assert.deepEqual(JSON.parse(read("opencode/opencode.json")).mcp, {});
  assert.deepEqual(JSON.parse(read("cursor/.cursor/mcp.json")).mcpServers, {});
  for (const file of readdirSync(root, { recursive: true })) {
    assert.doesNotMatch(file, /(?:AGENTS|SKILL)\.md$|auth\.json$|tooldrawer/i);
  }
});

test("organic report requires review, counts a retry once and preserves missing coverage", t => {
  const run = "test-" + process.pid;
  const folder = join(import.meta.dirname,"../dist/organic",run);
  mkdirSync(join(folder,".."),{recursive:true});
  mkdirSync(folder);
  t.after(() => rmSync(folder, {recursive:true,force:true}));
  const base = {agent:"codex",id:tasks[0].id,hash:"example",status:"unavailable"};
  writeFileSync(join(folder,"codex.jsonl"),[base,{...base,status:"answered",mention:true},{...base,id:tasks[1].id}].map(x=>JSON.stringify(x)).join("\n"));
  function summary(){
    execFileSync(process.execPath,[join(import.meta.dirname,"../scripts/agent-trials/organic-report.mjs"),run]);
    return JSON.parse(readFileSync(join(folder,"summary.json")))[0];
  }
  assert.equal(summary().recommended,null);
  writeFileSync(join(folder,"reviews.json"),JSON.stringify({["codex/"+base.id]:"alternative"}));
  const row = summary();
  assert.deepEqual([row.attempted,row.answered,row.recommended,row.first,row.unavailable],[2,1,1,0,1]);
});
