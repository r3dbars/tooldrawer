// Test the public surfaces independently of an adapter or model download.
// The Playwright export spec is separate and must still run on a real result.
import { fileGuide } from "../../../../scripts/new-tool/templates.mjs";

// This case belongs to the package suite, outside the rehearsal. A missing
// fixture or unfinished adapter must fail before QA credits a saved result.
export function stdioCase({ id, output }, title) {
  return `  it(${JSON.stringify(title)}, async () => {
    // TODO(new-tool ${id}): keep a repeatable synthetic input and a domain check.
    const { TD_TRIAL_INPUT: inputPath, TD_TRIAL_EXPECTED: expected, TD_TRIAL_SCORER: scorer } = process.env;
    assert(inputPath && expected, "Set TD_TRIAL_INPUT and TD_TRIAL_EXPECTED to synthetic fixture paths.");
    const outputPath = path.join(tmpDir, "${id}.${output}");
    const { data } = await callToolOk(client, "${id.replaceAll("-", "_")}", { inputPath, outputPath, offline: true });
    const saved = await readFile(outputPath);
    assert(saved.length > 0);
    assert.equal(data.path, outputPath);
    assert.equal(data.bytes, saved.length);
    assert.equal(data.sha256, sha256Hex(saved));
    if (scorer) {
      const { scoreEvidence } = await import("../../../.agents/skills/new-tool/scripts/evidence.mjs");
      scoreEvidence({ input: inputPath, expected, scorer, modelOff: process.env.TD_TRIAL_MODEL_OFF }, outputPath);
    } else assert(saved.equals(await readFile(expected)), "Export differs from the synthetic reference");
  });

`;
}

export function contractContent(file) {
  const { accept, formats, pick, guide } = fileGuide(file);
  const expected = { ...file, accept, formats, pick, guide };
  return `import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DRAWERS } from "../src/tools/drawers.js";
import { guides, pageData } from "../src/guides.js";
import { ALL_TOOLS } from "../src/worker/mcp.js";

const expected = ${JSON.stringify(expected, null, 2)};
const { id, title, input, output, sentence, limit, check } = expected;
const name = id.replaceAll("-", "_");
const bin = fileURLToPath(new URL("../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const offline = ["--import", "data:text/javascript,globalThis.fetch=()=>{throw Error('Unexpected network')}", bin];
const audit = () => ({ ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) });

test(id + " picker, guide and hosted panel describe the same job", () => {
  const drawer = DRAWERS.find(row => row.id === id);
  assert.equal(drawer.name, title);
  assert.equal(drawer.tagline, sentence);
  for (const field of ["accept", "formats", "pick"]) assert.equal(drawer[field], expected[field]);
  for (const [key, value] of Object.entries(expected.guide)) assert.deepEqual(guides[id][key], value);
  const page = pageData(id, "https://example.test");
  assert.equal(page.title, expected.guide.title + " | ToolDrawer");
  assert.equal(page.description, expected.guide.description);
  assert(page.title.length <= 70 && page.description.length <= 160);
  assert.equal(page.url, "https://example.test/" + id);
  for (const fact of ["Input: " + expected.formats, "Output: " + expected.guide.output, "Limits: " + limit])
    assert(page.schema.featureList.includes(fact), fact);
  const panel = ALL_TOOLS.find(tool => tool.name === name);
  assert.equal(panel.title, title);
  assert.deepEqual(Object.keys(panel.inputSchema.properties), []);
  assert.match(panel.description, /call with \\{\\}/i);
  assert(panel.description.includes(limit));
  assert(panel.description.length <= 500);
});

test(id + " CLI and local MCP agree on input, export and limits", async t => {
  const dir = mkdtempSync(join(tmpdir(), "file-contract-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = () => ({ ...audit(), TOOLDRAWER_CACHE_DIR: join(dir, "empty") });
  const cli = (...args) => execFileSync(process.execPath, [...offline, ...args], { cwd: dir, encoding: "utf8", env: env(), timeout: 15000 });
  const schema = JSON.parse(cli("schema", id));
  assert.equal(schema.mcpName, name);
  assert.equal(schema.summary, sentence);
  assert.deepEqual(schema.composition.accepts, input === "*" ? ["*"] : input.split(",").map(ext => "." + ext));
  assert.deepEqual(schema.composition.produces, ["." + output]);
  const help = cli(id, "--help");
  for (const value of [sentence, check, limit, "result." + output]) assert(help.includes(value), value);
  const source = join(dir, "sample." + (input === "*" ? "data" : input.split(",")[0]));
  const saved = join(dir, "keep." + output);
  writeFileSync(source, "synthetic");
  writeFileSync(saved, "original");
  // Reject an ambiguous path before inference, even with overwrite requested.
  assert.throws(() => cli(id, source, "-o", saved + " ", "--overwrite", "--offline", "--json"), error =>
    error.status === 2 && /output path/i.test(JSON.parse(error.stdout).error.message));
  if (input !== "*") {
    const wrong = join(dir, "wrong.invalid");
    writeFileSync(wrong, "synthetic");
    assert.throws(() => cli(id, wrong, "--offline", "--json"), error =>
      error.status === 2 && JSON.parse(error.stdout).error.code === "invalid_input");
    assert(!existsSync(join(dir, "wrong-" + id + "." + output)));
  }
  const sdk = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url));
  const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = sdk("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "offline-contract", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...offline, "mcp"], cwd: dir, env: env() }));
    const tool = (await client.listTools()).tools.find(t => t.name === name);
    assert.equal(tool.title, title);
    assert.deepEqual(tool._meta["tooldrawer.app/composition"], schema.composition);
    for (const value of [sentence, check, limit, "." + output]) assert(tool.description.includes(value), value);
    const reply = await client.callTool({ name, arguments: {} });
    assert.equal(reply.structuredContent?.status, "awaiting_input");
    assert.equal(reply.structuredContent.completed, false);
    const conflict = await client.callTool({ name, arguments: { inputPath: source, outputPath: saved + " ", offline: true, overwrite: true } });
    assert.equal(conflict.structuredContent?.error?.code, "invalid_input");
    assert.equal(readFileSync(saved, "utf8"), "original");
  } finally { await client.close(); }
});
`;
}
