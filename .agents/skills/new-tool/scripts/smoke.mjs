// node .agents/skills/new-tool/scripts/smoke.mjs <external evidence directory>
// Exercise the real generator and package with an offline stand-in, never weights.
import { fingerprint } from "./evidence.mjs";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve, join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const sdk = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url));
const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = sdk("@modelcontextprotocol/sdk/client/stdio.js");

const dir = process.argv[2];
if (!dir || dir === "--help") { console.log("node smoke.mjs <external directory>"); process.exit(dir ? 0 : 1); }
const insideDir = (a, b) => a === b || a.startsWith(b + sep);
const canonicalPath = (p) => {
  const tail = [];
  let cur = resolve(p);
  while (!existsSync(cur) && dirname(cur) !== cur) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length ? join(base, ...tail) : base;
};
if (insideDir(resolve(dir), resolve(process.cwd())) || insideDir(canonicalPath(dir), canonicalPath(process.cwd()))) {
  throw Error("Use a folder outside the checkout");
}
mkdirSync(dir, { recursive: true });
const cwd = mkdtempSync(join(resolve(dir), "smoke-"));
console.log(cwd);
const local = name => join(cwd, name);
const read = name => readFileSync(local(name), "utf8");
const write = (name, content) => writeFileSync(local(name), content);
for (const name of ["LICENSE", "AGENTS.md", "src", "tests", "scripts/check-fast.mjs", "scripts/edit-video-runtime.mjs", "scripts/sync-cli-shared.mjs", "scripts/model-labels.mjs", "scripts/args.mjs", "scripts/bench/tool-metrics.mjs",
  "README.md", "public/install.html", "public/.well-known/agent-skills", ".github/workflows/local-package.yml", "scripts/build-agent-skills.mjs",
  "scripts/qa-matrix.mjs", "scripts/qa/telemetry-coverage-cli.mjs", "scripts/connector-acceptance.mjs", "packages/tooldrawer/bin",
  "packages/tooldrawer/src", "packages/tooldrawer/test", "packages/tooldrawer/package.json", "packages/tooldrawer/LICENSE", "package.json"]) cpSync(name, local(name), { recursive: true });
symlinkSync(resolve("packages/tooldrawer/node_modules"), local("packages/tooldrawer/node_modules"), "dir");
const audit = () => ({ ...process.env, TOOLDRAWER_CACHE_DIR: local("cache"), TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0,10) });
function run(script, args, ok = true) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, env: audit(), encoding: "utf8", timeout: 30000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status === 0, ok, result.stderr + result.stdout);
  return result.stdout;
}
const helper = name => resolve(".agents/skills/new-tool/scripts/" + name + ".mjs");
const metadata = { id: "example/labels", sha: "a".repeat(40), private: false, gated: false,
  cardData: { license: "mit" }, pipeline_tag: "text-classification",
  siblings: [{ rfilename: "model.onnx", size: 1200 }, { rfilename: "LICENSE", size: 120 }] };
for (const [status, patch] of [
  ["blocked", { gated: "auto" }],
  ["review", { siblings: [{ rfilename: "model.onnx", size: 1200 }] }],
  ["candidate", {}],
]) {
  write("fixture.json", JSON.stringify({ ...metadata, ...patch }));
  const result = run(helper("intake"), ["https://huggingface.co/example/labels", "--fixture", "fixture.json"], status !== "blocked");
  assert.equal(JSON.parse(result).status, status);
  write(status + ".json", result);
}
run(helper("intake"), ["https://example.com/example/labels", "--fixture", "fixture.json"], false);
const id = "label-note";
const args = ["candidate.json", id, "Label Note", "Label a note and save the category.", "text", "txt", "txt"];
const scaffold = helper("scaffold");
const previous = read("packages/tooldrawer/src/catalog.mjs");
run(scaffold, ["blocked.json", ...args.slice(1), "--apply"], false);
write("dry.log", run(scaffold, args));
assert.equal(read("packages/tooldrawer/src/catalog.mjs"), previous);
assert(!existsSync(local("src/tools/" + id + ".js")));
run(scaffold, [...args, "--apply"], false);
// Synthetic receipts only exercise the contract. They cannot qualify a trial.
const identity = { model: metadata.id, revision: metadata.sha };
const digest = name => fingerprint(local(name)).sha256;
write("terms", "Synthetic license text");
write("license.json", JSON.stringify({ ...identity, card: "https://huggingface.co/" + metadata.id + "/tree/" + metadata.sha,
  file: local("terms"), licenseSha256: digest("terms"), terms: "Synthetic use only", dependencies: "Synthetic fixture only",
  trainingData: "Synthetic public domain text notes cleared for tests", flags: [], resolutions: [] }));
write("synthetic-weights", "Synthetic weight bytes");
write("source", "Synthetic note");
write("reference", "category");
write("category", "category");
write("disabled", "other");
write("quality", "Synthetic comparison");
write("cpu.json", JSON.stringify({ ...identity, id, backend: "cpu", elapsedMs: 1, input: local("source"),
  expected: local("reference"), inputSha256: digest("source"), outputSha256: digest("category"),
  licenseSha256: digest("license.json"), modelFile: local("synthetic-weights"), modelSha256: digest("synthetic-weights") }));
write("checks.json", JSON.stringify({ ...identity, id, rights: "pass", cpu: "pass", licenseEvidence: local("license.json"),
  cpuEvidence: local("cpu.json"), outputEvidence: local("category"), modelOff: local("disabled"), qualityEvidence: local("quality") }));
run(scaffold, ["review.json", ...args.slice(1), "--apply", "--evidence", "checks.json"], false);
write("model.onnx", read("synthetic-weights"));
write("model.onnx.data", "Synthetic tensor bytes");
run(resolve("scripts/add-model.mjs"), [metadata.id, "--revision", metadata.sha, "--files", "model.onnx,model.onnx.data",
  "--from", cwd, "--manifest", "pins.json", "--out", local("packed")]);
const partialPins = JSON.parse(read("pins.json"));
delete partialPins.labels.files["model.onnx.data"];
write("partialPins.json", JSON.stringify(partialPins, null, 2) + "\n");
write("tensor.json", JSON.stringify({ ...metadata, siblings: [...metadata.siblings, { rfilename: "model.onnx.data", size: 100 }] }));
write("tensor-intake.json", run(helper("intake"), [metadata.id, "--fixture", "tensor.json"]));
run(scaffold, ["tensor-intake.json", ...args.slice(1), "--origins", "partialPins.json"], false);
run(scaffold, ["tensor-intake.json", ...args.slice(1), "--origins", "pins.json"]);
const direct = [...args, "--origins", "pins.json"];
run(scaffold, direct);
assert(!existsSync(local("src/tools/label-note/assets.js")));
write("apply.log", run(scaffold, [...direct, "--apply", "--evidence", "checks.json"]));
assert(read("AGENTS.md").includes("| Label Note | `label-note` | `label_note` |"));
run("scripts/sync-cli-shared.mjs", ["--check"]);
run("scripts/model-labels.mjs", ["--check"]);
assert(read("src/telemetry/model-labels.js").includes(metadata.id));
const browser = await import(local("src/tools/label-note/assets.js"));
assert.equal(browser.assets.length, 2);
const { ownedBuckets, downloadMB } = await import(local("src/tools/model-storage.js"));
assert(ownedBuckets.includes("td-label-note-v1") && downloadMB[id] > 0);
run("--check", ["src/ui/model-note.js"]);
run("--check", ["scripts/edit-video-runtime.mjs"]);
assert(read("src/tools/label-note/worker.js").includes('new URL("./", import.meta.url).href'));
write("offline.mjs", `import assert from "node:assert/strict";
import { mkdirSync, copyFileSync } from "node:fs";
import { loadAssets } from "./packages/tooldrawer/src/tools/label-note.mjs";
import { prepareCache } from "./packages/tooldrawer/src/core/prepare.mjs";
import { modelIdentity } from "./packages/tooldrawer/src/core/model-identity.mjs";
import { assets } from "./src/tools/label-note/assets.js";
globalThis.fetch = () => { throw Error("Unexpected network"); };
await assert.rejects(loadAssets({ offline: true }), /Label Note.*offline/);
mkdirSync("cache/label-note", { recursive: true });
for (const { key, file, pin } of assets) {
  assert(modelIdentity(key, file, "cache").model_rev);
  copyFileSync(file, "cache/label-note/" + pin.sha256 + ".bin");
}
const found = await loadAssets({ offline: true });
assert.equal(found.size, 2);
assert(found.has("model.onnx") && found.has("model.onnx.data"));
assert([...found.values()].every(a => a.cached));
assert.equal((await prepareCache("label-note", { offline: true })).hashes.length, 2);
`);
run("offline.mjs", []);
run(scaffold, args, false);
write("options.log", run("--test", ["packages/tooldrawer/test/options.test.mjs"]));
run("--check", ["tests/qa/" + id + ".spec.mjs"]);
const panel = await import(local("src/tools/" + id + ".js"));
await assert.rejects(panel.run({ status() {} }, [new Blob(["pear"])]), /Model adapter pending/);
const bin = local("packages/tooldrawer/bin/tooldrawer.mjs");
const cli = (...args) => run(bin, [...args, "--offline", "--json"]);
assert.match(run(bin, [id, "--help"]), /--out/);
write("note.txt", "A pear");
run(bin, [id, "note.txt", "--offline"], false);
assert(!existsSync(local("note-label-note.txt")));
const adapter = "packages/tooldrawer/src/tools/" + id + ".mjs";
write(adapter, read(adapter).replace('async function infer() {\n  throw new ToolError("Model adapter pending.");',
  'async function infer(path) {\n  return Buffer.from((await import("node:fs")).readFileSync(path,"utf8").includes("pear") ? "fruit" : "other");'));
const receipt = JSON.parse(cli(id, "note.txt"));
assert.equal(readFileSync(receipt.path, "utf8"), "fruit");
run(bin, [id, "note.txt", "--offline"], false);
write("cli.json", JSON.stringify(receipt));
const client = new Client({ name: "offline-test", version: "1" });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], cwd, env: audit() }));
  assert((await client.listTools()).tools.some(t => t.name === "label_note"));
  const reply = await client.callTool({ name: "label_note", arguments: {
    inputPath: local("note.txt"), outputPath: local("stdio.txt"), offline: true,
  } });
  write("stdio.json", JSON.stringify(reply));
  assert(!reply.isError, JSON.stringify(reply));
  assert.equal(read("stdio.txt"), "fruit");
} finally { await client.close(); }
write("second.txt", "A chair");
write("batch.json", cli("batch", "note.txt", "second.txt", "--steps", id, "-o", "out"));
const manifest = JSON.parse(read("out/tooldrawer-batch.json"));
assert.equal(manifest.summary.succeeded, 2);
assert.deepEqual(manifest.items.map(i => readFileSync(i.outputs[0].path, "utf8")), ["fruit", "other"]);
console.log("Passed offline qualification, dry run, apply, collision, pending adapter, CLI, overwrite, stdio and batch.");

// Simulate interruption deterministically from inside the disposable adapter.
mkdirSync(local("notes"));
for (let i = 0; i < 100; i++) write("notes/" + i + ".txt", i === 99 ? "" : "pear");
write(adapter, read(adapter).replace("async function infer(path) {", `async function infer(path) {
  const fs = await import("node:fs");
  if (path.endsWith("/20.txt") && !fs.existsSync("resume")) process.kill(process.pid, "SIGINT");
  if (!fs.statSync(path).size) throw inputError("Empty note.");`));
const batch = ["batch", "notes", "--steps", id, "-o", "many", "--offline", "--json"];
run(bin, batch, false);
const partial = JSON.parse(read("many/tooldrawer-batch.json"));
assert(partial.summary.succeeded > 0 && partial.summary.succeeded < 99);
write("interrupted.json", JSON.stringify(partial.summary));
write("resume", "yes");
write("resumed.json", run(bin, batch, false));
const resumed = JSON.parse(read("resumed.json"));
assert.equal(resumed.succeeded, 99);
assert.equal(resumed.failed, 1);
assert.equal(resumed.skipped, partial.summary.succeeded);
const finished = JSON.parse(read("many/tooldrawer-batch.json"));
const paths = new Set(finished.items.flatMap(item => item.outputs.map(output => output.path)));
assert.equal(paths.size, 99);
for (const path of paths) assert.equal(readFileSync(path, "utf8"), "fruit");
console.log("Interrupted and resumed 100 inputs, inspected 99 distinct files and one failure.");

// Capture synthetic diagnostic calls in-process. Never contact the collector.
if (!/^(1|true)$/i.test(process.env.DO_NOT_TRACK)) {
  write("capture.mjs", [
    'import { appendFileSync } from "node:fs";',
    'globalThis.fetch = async (_, { headers, body }) => {',
    '  appendFileSync("audit.jsonl", JSON.stringify({ headers, row: JSON.parse(body) }) + "\\n");',
    '  return new Response(null, { status: 204 });',
    '};',
  ].join("\n"));
  const capture = [local("capture.mjs"), bin, id, "note.txt", "--json", "-o", "audit.txt"];
  run("--import", capture);
  run("--import", capture, false);
  const { validLocalEvent } = await import(local("src/worker/local-events.js"));
  const events = read("audit.jsonl").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.map(e => e.row.ok), [true, false]);
  for (const { headers, row } of events) {
    assert.equal(headers["X-ToolDrawer-Probe"], "audit");
    assert.match(headers["X-ToolDrawer-QA-Run"], /^[a-z0-9]{10}$/);
    assert.equal(row.tool, id);
    assert(validLocalEvent(row));
    assert.doesNotMatch(JSON.stringify(row), /pear|fruit|note\.txt|audit\.txt/);
  }
  console.log("Captured and validated local success and failure events, no network.");
}
