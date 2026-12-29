// Contract and sequential-addition tests for scripts/new-tool.mjs.
// Uses isolated disposable fixtures so the working checkout is never modified.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { starterWebp } from "../scripts/new-tool/art.mjs";
import { preflightTool } from "../scripts/new-tool/preflight.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(REPO, "scripts/new-tool.mjs");
const HAS_BUILD = existsSync(join(REPO, "src/worker/html.generated.js"));

const activeTempDirs = new Set();
let baseTemplate = null;
let signalHandlersInstalled = false;

function cleanupTempDir(dir) {
  if (!dir) return;
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
}

function cleanupAllFixtures() {
  if (baseTemplate) {
    const dir = baseTemplate;
    baseTemplate = null;
    cleanupTempDir(dir);
  }
  for (const dir of [...activeTempDirs]) {
    activeTempDirs.delete(dir);
    cleanupTempDir(dir);
  }
}

function installCleanupHandlers() {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  process.once("exit", cleanupAllFixtures);
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.once(sig, () => {
      cleanupAllFixtures();
      const code = sig === "SIGINT" ? 130 : 143;
      if (process.platform === "win32") process.exit(code);
      try { process.kill(process.pid, sig); } catch { process.exit(code); }
    });
  }
}

after(cleanupAllFixtures);

function ensureBaseTemplate() {
  if (baseTemplate) return baseTemplate;
  installCleanupHandlers();
  const dir = mkdtempSync(join(tmpdir(), "td-gen-contracts-base-"));
  activeTempDirs.add(dir);
  try {
    // Copy the live working tree once (tracked files + current edits, excluding heavy/ignored folders).
    // Keep public/examples copied (not symlinked) so disposable clones stay isolated and git-identical.
    const tracked = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: REPO, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    for (const rel of tracked) {
      const src = join(REPO, rel);
      if (!existsSync(src)) continue;
      cpSync(src, join(dir, rel), { recursive: true });
    }
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "fixture"], { cwd: dir });

    // Snapshots need only the built Worker and public assets. Other tests create
    // and remove scratch directories under dist while this fixture is being copied.
    const worker = "src/worker/html.generated.js";
    if (HAS_BUILD) cpSync(join(REPO, worker), join(dir, worker));
    cpSync(join(REPO, "public"), join(dir, "public"), { recursive: true, force: false });
    for (const mods of ["node_modules", "packages/tooldrawer/node_modules"]) {
      if (existsSync(join(REPO, mods))) symlinkSync(join(REPO, mods), join(dir, mods), "dir");
    }
    activeTempDirs.delete(dir);
    baseTemplate = dir;
    return dir;
  } catch (err) {
    activeTempDirs.delete(dir);
    cleanupTempDir(dir);
    throw err;
  }
}

function makeDisposableRepo(t) {
  const base = ensureBaseTemplate();
  const parent = mkdtempSync(join(tmpdir(), "td-gen-contracts-"));
  const dir = join(parent, "repo");
  activeTempDirs.add(parent);
  t.after(() => {
    activeTempDirs.delete(parent);
    rmSync(parent, { recursive: true, force: true, maxRetries: 3 });
  });
  const cpRes = process.platform === "darwin"
    ? spawnSync("cp", ["-cRp", base, dir])
    : process.platform === "linux"
      ? spawnSync("cp", ["-a", "--reflink=auto", base, dir])
      : { status: 1 };
  if (cpRes.status !== 0) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    cpSync(base, dir, { recursive: true, verbatimSymlinks: true });
  }
  return dir;
}

function runNode(cwd, args, env = {}, { timeout = 90_000 } = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    env: childEnv,
    maxBuffer: 20 * 1024 * 1024,
    timeout,
  });
  const out = (r.stdout || "") + (r.stderr || "");
  if (r.error) throw new Error(`node ${args.join(" ")} failed (${r.error.code || r.error.message}):\n${out}`, { cause: r.error });
  if (r.signal) throw new Error(`node ${args.join(" ")} terminated by ${r.signal}:\n${out}`);
  return { ...r, out };
}

test("generator fixtures keep the built Worker and leave shared scratch files behind", () => {
  const base = ensureBaseTemplate();
  assert.equal(existsSync(join(base, "src/worker/html.generated.js")), HAS_BUILD);
  assert.equal(existsSync(join(base, "dist")), false);
});

test("starterWebp encodes distinct, valid, sharp-decodable 360x360 transparent VP8X WebPs", async () => {
  const sharp = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const hashes = new Set();
  for (const id of ["alpha-tool", "beta-tool", "gamma-tool", "delta-tool", "epsilon-tool"]) {
    const buf = starterWebp({ id, title: id, category: "Audio" });
    assert.equal(buf.toString("ascii", 0, 4), "RIFF", id);
    assert.equal(buf.toString("ascii", 8, 12), "WEBP", id);
    assert.equal(buf.toString("ascii", 12, 16), "VP8X", id);
    assert.equal(buf.readUIntLE(24, 3) + 1, 360, id);
    assert.equal(buf.readUIntLE(27, 3) + 1, 360, id);
    assert.ok(buf.length < 32 * 1024, `${id} too large: ${buf.length}`);
    const hash = createHash("sha256").update(buf).digest("hex");
    assert.equal(hashes.has(hash), false, `${id} collided`);
    hashes.add(hash);

    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels, info.hasAlpha], [360, 360, 4, true]);
    assert.equal(data[3], 0, "corner pixel must stay transparent");
  }
});

test("raw placeholder generation never auto-passes gates and --preflight names every blocker", async (t) => {
  const dir = makeDisposableRepo(t);
  const made = runNode(dir, [
    SCRIPT, "sample-tool",
    "--title", "Sample Tool",
    "--does", "Convert local notes into a clean outline and save a TXT copy.",
    "--accepts", "text",
    "--root", dir,
  ]);
  assert.equal(made.status, 0, made.out);

  // Art contract passes immediately on starter output.
  assert.equal(runNode(dir, ["--test", "tests/tool-icons.test.mjs"]).status, 0);

  // Placeholders must still fail facts, catalog (TODO size), quality (todo: true), search-model and snapshot.
  assert.notEqual(runNode(dir, ["--test", "tests/tool-facts.test.mjs"]).status, 0);
  assert.notEqual(runNode(dir, ["--test", "tests/catalog.test.mjs"]).status, 0);
  const qual0 = runNode(dir, ["--test", "tests/tool-quality.test.mjs"]);
  assert.notEqual(qual0.status, 0, "tool-quality must fail on raw placeholder:\n" + qual0.out);
  assert.notEqual(runNode(dir, ["scripts/build-search-model.mjs", "--check"]).status, 0);
  if (HAS_BUILD) assert.notEqual(runNode(dir, ["--test", "tests/mcp-snapshot.test.mjs"]).status, 0);

  // Actionable preflight exits 1 with structured JSON detailing every blocker and human action.
  const pf = runNode(dir, [SCRIPT, "sample-tool", "--preflight", "--json", "--root", dir]);
  assert.equal(pf.status, 1, pf.out);
  const report = JSON.parse(pf.stdout);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.art.status, "action_required");
  assert.equal(byId.catalog.status, "blocked");
  assert.equal(byId.facts.status, "blocked");
  assert.equal(byId.quality.status, "blocked");
  assert.equal(byId.discovery.status, "blocked");
  assert.equal(byId.snapshot.status, "blocked");
  assert.equal(byId.implementation.status, "action_required");
  assert.ok(byId.facts.details.some((d) => /LICENSES/.test(d.message)));
  assert.ok(byId.facts.details.some((d) => /TODO/.test(d.message)));
  assert.ok(byId.quality.details.some((d) => /todo: true/.test(d.message)));
});

test("preflight reads the code: pending adapters, blob locations, name keys and missing next steps", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "td-implementation-"));
  t.after(() => cleanupTempDir(dir));
  const id = "sort-notes";
  const adapterRel = `packages/tooldrawer/src/tools/${id}.mjs`;
  const base = {
    [`src/tools/${id}.js`]: "export async function run() {}\n",
    [`src/tools/${id}/worker.js`]: 'import "./core.js";\nconst base = new URL("./", import.meta.url).href;\n',
    [`src/tools/${id}/core.js`]: "export {};\n",
    [adapterRel]: "export async function sortNotes(x) { return go(x); }\n",
    "packages/tooldrawer/src/core/composition.mjs": `const COMPOSITIONS = { "${id}": { accepts: [".txt"], next: [{ tool: "speak", goal: "Hear it." }] } };\n`,
  };
  const check = async (changes = {}) => {
    for (const [rel, body] of Object.entries({ ...base, ...changes })) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    return (await preflightTool(dir, id)).checks.find((c) => c.id === "implementation");
  };
  assert.equal((await check()).status, "pass");

  const worker = `src/tools/${id}/worker.js`;
  for (const code of [
    "fetch(new URL('a.wasm', self.location));", "const { location } = globalThis; use(location);",
    'const at = self["location"].href;', "const at = `${location.origin}/a`;", "const ok = /[/*]/; load(self?.location?.href);",
    "const u = new URL('.', location.href); function f(location) {}", "const g = self; use(g.location.href);", "const at = self.location; use(at.href);",
    "function f({ location } = self) { return location.href; }",
  ]) assert.equal((await check({ [worker]: code })).status, "blocked", code);
  assert.equal((await check({ [`src/tools/${id}/core.js`]: "export const at = self.location.href;" })).status, "blocked");
  for (const code of [
    "// never self.location.href\n", 'const note = "self.location.href";', "const location = face.location; use(location.x);", "use(node.location.href);",
    "faces.map(({ location }) => location.origin);", "if (self.location.protocol === 'blob:') start();",
    "const { protocol } = self.location;", "post({ location: 1 });", "function f(self) { return self.location.href; }",
    'const base = self.location.protocol === "blob:" ? import.meta.url : self.location.href;',
  ]) assert.equal((await check({ [worker]: code })).status, "pass", code);

  for (const file of [worker, adapterRel, `src/tools/${id}.js`]) {
    const res = await check({ [file]: 'throw Error("Model adapter pending.");\n' });
    assert.equal(res.status, "blocked");
    assert.equal(res.details[0].file, file);
  }
  for (const code of [
    'export async function run() { throw new Error("Not implemented yet"); }', 'export const run = async ({ a } = {}) => { throw new Error("Nope"); };',
    'async function infer() {\n  throw new ToolError("Inference is not implemented");\n}\nexport async function run(x) { return infer(x); }',
    'export async function run(x) { await open(x); throw Error("TODO"); }',
    'export function run() { return Promise.reject(new Error("Later")); }', 'export const run = () => Promise.reject(new Error("Later"));',
    'export const run = () => new Promise((resolve, reject) => reject(new Error("Later")));',
    'async function run() { throw new Error("Nope"); }\nexport { run };', 'async function go() { throw new Error("Nope"); }\nexport { go as run };',
    'export default { async run() { throw new Error("Nope"); } };', 'export default async () => { throw new Error("Nope"); };',
    'export async function run() { const e = new Error("Not yet"); throw e; }', 'export async function run(x) { if (!x) return null; throw new Error("Nope"); }',
    'const fail = () => { throw new Error("Nope"); };\nexport async function run(x) { fail(); return x; }',
    'async function infer() { throw new Error("Nope"); }\nexport async function run(x) { const data = await infer(x); return { data }; }',
    'export async function run() { try { throw new Error("Nope"); } finally { close(); } }',
    'export async function run(x) { if (x) { throw new Error("A"); } else { throw new Error("B"); } }',
    'export const LIMIT = 3;\nexport function label(x) { return "x"; }\nexport async function sortNotes() { throw new Error("Nope"); }',
    'export async function run() { return { text: "" }; }', "export async function run( {",
    // A stub behind a method, a chained promise, a constant test or a loop.
    'class M { async infer() { throw new Error("Nope"); } }\nexport async function run(x) { return new M().infer(x); }',
    'const model = { async infer() { throw new Error("Nope"); } };\nexport async function run(x) { return model.infer(x); }',
    'async function infer() { throw new Error("Nope"); }\nexport async function run(x) { return infer(x).then((r) => r); }',
    'export async function run(x) { if (true) throw new Error("Nope"); return x; }', 'export async function run(x) { for (const y of x) { throw new Error("Nope"); } }',
    'export async function run(x) { await open(x); return null; }', 'export async function run(x) { const text = ""; return { text }; }',
    'export async function run() { process.exit(1); }',
  ]) assert.equal((await check({ [adapterRel]: code })).status, "blocked", code);
  for (const code of [
    '// throw new Error("Not implemented yet")\nexport async function run() { return 1; }',
    'export async function run(x) { if (x.stereo) { throw new Error("Stereo is not implemented"); } return 1; }',
    'export async function run(x) { if (!x) throw new Error("Not implemented"); await save(x); }',
    'export async function run(x) { await save(x); if (!x.ok) throw new Error("Not implemented"); }',
    'export function fail(message) { throw new Error(message); }\nexport async function run() { return 1; }', "export function fail(message) { throw new Error(message); }",
    'const HELP = "Not implemented yet";\nexport async function run() { return HELP; }',
    'function unsupported() { throw new Error("Stereo is not implemented"); }\nexport async function run(x) { return x.stereo ? unsupported() : x; }',
    'export function stereo() { throw new Error("Stereo is not implemented"); }\nexport async function run(x) { return x; }',
    'export async function run(x) { switch (x.t) { case 1: await save(x); break; default: throw new Error("Unsupported"); } }',
    'export async function run(x) { try { return await fast(x); } catch { throw new Error("Failed"); } }',
    'export async function run(x) { try { throw new Error("skip"); } catch { return slow(x); } }',
    'export async function run(x) { for (const y of x) { if (await save(y)) return y; } throw new Error("None worked"); }',
    'export async function run(x) { if (!x) throw new Error("Choose a file"); await save(x); return; }',
    'export function stereo() { throw new Error("Unsupported"); }\nexport async function other(x) { return x; }',
    'export { run } from "./other.mjs";', "export const run = (x) => save(x);",
    // The result can arrive through a callback, a file or a name filled in later.
    'export function run(x) { return new Promise((resolve, reject) => { x.on("error", (e) => reject(e)); x.on("close", resolve); }); }',
    'export async function run(x) { writeFileSync(x.out, encode(x)); return null; }',
    'let infer = () => { throw new Error("Not loaded"); };\nasync function load() { infer = (await import("./m.mjs")).infer; }\nexport async function run(x) { await load(); return infer(x); }',
    'async function finish(x) { await writeFile(x.out, infer(x)); }\nexport async function run(x) { await finish(x); return { warnings: [] }; }',
    ...["await fetchAndSave(x);", "await createExport(x);", "console.log(await readText(x.in));"].map((line) => `export async function run(x) { ${line} return null; }`),
    "async function save(f) { await writeFile(f, infer(f)); }\nexport async function run(x) { await Promise.all(x.map(save)); return null; }",
    "export async function run(x) { await sharp(x.in).toFile(x.out); return null; }",
    "export async function run(x) { await Promise.all(x.map(async (f) => { await writeFile(f, infer(f)); })); return null; }",
    'const model = { infer() { throw new Error("Load first"); } };\nexport async function run(x) { Object.assign(model, await import("./m.mjs")); return model.infer(x); }',
    'const model = { infer() { throw new Error("Load first"); }, ...real };\nexport async function run(x) { return model.infer(x); }',
    ...["const { a = fail() } = x;", "const [a = fail()] = x;", "x.a ??= fail();", "x.a ||= fail();", "x.a || fail();"].map((line) =>
      `const fail = () => { throw new Error("Choose a file"); };\nexport async function run(x) { ${line} return go(x); }`),
    'export async function sortNotes(x) { return go(x); }\nexport async function run() { throw new Error("Use sortNotes"); }',
    'export async function run(x) { while (busy()) { throw new Error("Busy"); } return go(x); }',
  ]) assert.equal((await check({ [adapterRel]: code })).status, "pass", code);
  // Only a command has to return something. A panel may mount and return nothing useful.
  assert.equal((await check({ [`src/tools/${id}.js`]: "export function mount() { return {}; }\n" })).status, "pass");
  assert.equal((await check({ [`src/tools/${id}.js`]: 'export async function run() { throw Error("Later"); }\n' })).status, "blocked");
  assert.equal((await check({ [adapterRel]: "// Replaced: Model adapter pending.\nexport async function sortNotes(x) { return go(x); }\n" })).status, "pass");
  assert.equal((await check({ [adapterRel]: `// TODO(new-tool ${id}): finish\n` })).status, "action_required");

  const loader = (body) => `export async function loadAssets(options = {}) { const assets = new Map(); ${body} return assets; }\n`;
  for (const body of [
    "for (const item of models) assets.set(item.name, await get(item));",
    "for (const { name } of models) { assets.set(name, 1); }",
    "for (const m of models) { const key = m.name; assets.set(key, 1); }",
    "return new Map(models.map((m) => [m.name, m]));", "return new Map(await Promise.all(models.map(async (m) => [m.name, await get(m)])));",
    "const sizes = new Map(); for (const m of models) { sizes.set(m.file, 1); assets.set(m.name, 1); }",
  ]) assert.equal((await check({ [adapterRel]: loader(body) })).status, "action_required", body);
  for (const body of [
    "for (const m of models) assets.set(m.file, m.name);",
    "const labels = new Map(); for (const m of models) { labels.set(m.name, 1); assets.set(m.file, 1); }",
    "for (const m of models) { if (twice.has(m.file)) assets.set(m.name, 1); else assets.set(m.file, 1); }",
    "for (const model of models) { const key = counts.get(model.file) === 1 ? model.file : model.name; assets.set(key, 1); }",
    "for (const m of models) for (const f of m.files) assets.set(f.name, 1);",
  ]) assert.equal((await check({ [adapterRel]: loader(body) })).status, "pass", body);
  assert.equal((await check({ [adapterRel]: `${loader("")}byName.set(voice.name, voice);\n` })).status, "pass");

  const composition = "packages/tooldrawer/src/core/composition.mjs";
  for (const entry of [`"${id}": { next: [\n  // later\n] }`, `"${id}": { accepts: ["{"] }`, `"${id}": { accepts: [], next: null }`, `"${id}": { next: [{}] }`, `"${id}": { next: [null] }`, `"${id}": { accepts: [], meta: { next: [{ tool: "x" }] } }`, `"${id}": { accepts: [], next: [...[]] }`, `"${id}": { purpose: "what comes next: x" }`, `"${id}": Object.freeze({ accepts: [], next: [] })`, `"${id}": { accepts: [], next: [{ tool: "${id}" }] }`, '"other-tool": { next: [{ tool: "speak" }] }']) {
    assert.equal((await check({ [composition]: `const COMPOSITIONS = { ${entry} };\n` })).status, "action_required", entry);
  }
  assert.equal((await check({ [composition]: `const STEPS = [{ tool: "speak" }];\nconst COMPOSITIONS = { "${id}": { accepts: [], next: [...STEPS] } };\n` })).status, "pass");
  for (const entry of [`"${id}": Object.freeze({ accepts: [], next: ["speak"] })`, `"${id}": { ...base, accepts: [] }`])
    assert.equal((await check({ [composition]: `const base = { next: ["speak"] };\nconst COMPOSITIONS = { ${entry} };\n` })).status, "pass", entry);
});

test("shipped tools pass the code checks, including commands under another name", async () => {
  for (const id of ["voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video",
    "find-moments", "identify-speakers", "remove-music", "speak"]) {
    const check = (await preflightTool(REPO, id)).checks.find((c) => c.id === "implementation");
    assert.equal(check.status, "pass", id + JSON.stringify(check.details));
  }
});

test("preflight catches examplePrompt hijack, tool-names alias collision and boundary rule conflicts", async (t) => {
  const dir = makeDisposableRepo(t);
  // 1) Example prompt hijacked by clean-audio ("room echo").
  assert.equal(runNode(dir, [
    SCRIPT, "dampen-reverb",
    "--title", "Dampen Reverb",
    "--does", "Reduce room reverb in speech recordings and save a dry WAV.",
    "--accepts", "audio",
    "--example", "Remove the room echo from my podcast recording",
    "--license", "MIT",
    "--no-download",
    "--root", dir,
  ]).status, 0);
  const pf1 = await preflightTool(dir, "dampen-reverb");
  const cat1 = pf1.checks.find((c) => c.id === "catalog");
  assert.equal(cat1.status, "blocked");
  assert.ok(cat1.details.some((d) => d.message.includes("routed to \"clean-audio\"")), JSON.stringify(cat1.details));

  // 2) Alias collision with OTHER_NAMES ("crop video" -> reframe-video).
  assert.equal(runNode(dir, [
    SCRIPT, "crop-video",
    "--title", "Crop Video",
    "--does", "Trim edges of a local clip and save an MP4 copy.",
    "--accepts", "video",
    "--license", "MIT",
    "--no-download",
    "--root", dir,
  ]).status, 0);
  const pf2 = await preflightTool(dir, "crop-video");
  const cat2 = pf2.checks.find((c) => c.id === "catalog");
  assert.equal(cat2.status, "blocked");
  assert.ok(cat2.details.some((d) => d.message.includes("OTHER_NAMES")), JSON.stringify(cat2.details));

  // 3) Stale negative boundary rule conflict ("compress pdf").
  assert.equal(runNode(dir, [
    SCRIPT, "compress-pdf",
    "--title", "Compress PDF",
    "--does", "Shrink a PDF file locally and save a smaller copy.",
    "--accepts", "pdf",
    "--example", "Compress my PDF file so it is smaller",
    "--license", "MIT",
    "--no-download",
    "--root", dir,
  ]).status, 0);
  const pf3 = await preflightTool(dir, "compress-pdf");
  const disc3 = pf3.checks.find((c) => c.id === "discovery");
  assert.equal(disc3.status, "blocked");
  assert.ok(disc3.details.some((d) => /boundary rule/i.test(d.message)), JSON.stringify(disc3.details));

  // 4) Title-word collision with existing tool query ("Turn Scans Upright" vs "turn text into speech").
  const dir4 = makeDisposableRepo(t);
  assert.equal(runNode(dir4, [
    SCRIPT, "turn-scans",
    "--title", "Turn Scans Upright",
    "--does", "Turn sideways scanned pages upright and save a clean PNG.",
    "--accepts", "image",
    "--keywords", "turn scans upright rotate sideways",
    "--example", "Turn my sideways scanned document upright",
    "--license", "Apache-2.0",
    "--no-download",
    "--root", dir4,
  ]).status, 0);
  const pf4 = await preflightTool(dir4, "turn-scans");
  const cat4 = pf4.checks.find((c) => c.id === "catalog");
  assert.equal(cat4.status, "blocked");
  assert.ok(cat4.details.some((d) => d.message.includes('Title/keywords collide with "voice"')), JSON.stringify(cat4.details));
});

test("sequential tool 12, 13 and 14 additions satisfy catalog, art, facts, grade, discovery and snapshot contracts while keeping quality gated", { skip: !HAS_BUILD && "run npm run build:ui first" }, async (t) => {
  const dir = makeDisposableRepo(t);
  const trackedFiles = [
    "AGENTS.md", "scripts/check-fast.mjs", "src/tools/drawers.js", "src/tools/model-storage.js",
    "src/ui/model-note.js", "src/tools/studio.js", "src/tools/examples.js", "src/guides.js",
    "src/examples.js", "src/worker/mcp.js", "src/worker/event-schema.js",
    "scripts/bench/tool-metrics.mjs", "tests/catalog.test.mjs", "tests/mcp-smoke.mjs",
    "tests/mcp-client.mjs", "tests/model-bench.test.mjs", "tests/qa/embedded.spec.mjs",
  ];
  const before = Object.fromEntries(trackedFiles.map((f) => [f, readFileSync(join(dir, f), "utf8")]));

  const batch = [
    [
      "redact-plates",
      "--title", "Redact Plates",
      "--does", "Blur license plates in dashcam footage and save a masked MP4 copy.",
      "--accepts", "video",
      "--model", "PlateBlur-Tiny",
      "--license", "MIT",
      "--download-mb", "19",
      "--repo", "example/plateblur-tiny",
      "--keywords", "license plate dashcam privacy blur mask plates",
      "--example", "Redact license plates in my dashcam footage",
      "--when", "masking license plates in dashcam clips",
      "--for-other", "cutting spoken filler words",
      "--related", "edit-video",
    ],
    [
      "palette-swatch",
      "--title", "Palette Swatch",
      "--does", "Extract dominant hex swatches from a picture and save a CSS palette copy.",
      "--accepts", "image",
      "--model", "KMeans-Local",
      "--license", "MIT",
      "--no-download",
      "--keywords", "palette swatch hex dominant colors css theme",
      "--example", "Extract a hex color palette swatch from my brand poster",
      "--when", "pulling hex color palettes from artwork",
      "--for-other", "removing photo backgrounds",
      "--related", "cutout",
    ],
    [
      "markdown-outline",
      "--title", "Markdown Outline",
      "--does", "Build a linked table of contents from a Markdown file and save a TXT copy.",
      "--accepts", "text",
      "--text",
      "--model", "Outline-Rules",
      "--license", "Apache 2.0",
      "--download-mb", "4",
      "--repo", "example/outline-rules",
      "--keywords", "markdown outline toc table contents headings links",
      "--example", "Build a Markdown outline table of contents from my handbook",
      "--when", "generating Markdown heading outlines",
      "--for-other", "transcribing spoken recordings",
      "--related", "transcribe",
    ],
  ];

  for (const args of batch) {
    const res = runNode(dir, [SCRIPT, ...args, "--root", dir]);
    assert.equal(res.status, 0, res.out);
  }

  // Rebuild search model for the 3 newly generated discovery sets.
  const smBuild = runNode(dir, ["scripts/build-search-model.mjs"]);
  assert.equal(smBuild.status, 0, smBuild.out);

  // Verify every non-human-gated contract passes at N=14 (batched node --test instead of 8 serial spawns)!
  const batchTest = runNode(dir, [
    "--test",
    "tests/catalog.test.mjs",
    "tests/tool-icons.test.mjs",
    "tests/tool-facts.test.mjs",
    "tests/model-note.test.mjs",
    "tests/model-bench.test.mjs",
    "tests/tool-grade.test.mjs",
    "tests/mcp-tool-quality.test.mjs",
    "tests/navigation.test.mjs",
  ]);
  assert.equal(batchTest.status, 0, `N=14 contract tests failed:\n${batchTest.out}`);
  for (const [label, args] of [
    ["search-model-check", ["scripts/build-search-model.mjs", "--check"]],
    ["discovery-queries", ["tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries", "--no-scores"]],
  ]) {
    const r = runNode(dir, args);
    assert.equal(r.status, 0, `${label} failed:\n${r.out}`);
  }

  // Quality gate MUST still block (todo: true is never auto-passed).
  const qual = runNode(dir, ["--test", "tests/tool-quality.test.mjs"]);
  assert.notEqual(qual.status, 0, "tool-quality must stay blocked until real benchmark metrics exist:\n" + qual.out);

  // Snapshot gate MUST fail until explicit UPDATE_MCP_SNAPSHOT=1, then pass cleanly.
  assert.notEqual(runNode(dir, ["--test", "tests/mcp-snapshot.test.mjs"]).status, 0);
  const snapUpd = runNode(dir, ["--test", "tests/mcp-snapshot.test.mjs"], { UPDATE_MCP_SNAPSHOT: "1" });
  assert.equal(snapUpd.status, 0, snapUpd.out);
  const snapCheck = runNode(dir, ["--test", "tests/mcp-snapshot.test.mjs"]);
  assert.equal(snapCheck.status, 0, snapCheck.out);

  // Preflight reports ONLY quality blocked; catalog/facts/snapshot pass and mcp_grade has zero blockers
  // (at N=14 it rightly emits only the approaching 16.5 KB flat-list budget advisory).
  const pf = await preflightTool(dir, "redact-plates");
  const byId = Object.fromEntries(pf.checks.map((c) => [c.id, c]));
  assert.equal(byId.catalog.status, "pass", JSON.stringify(byId.catalog));
  assert.notEqual(byId.mcp_grade.status, "blocked", JSON.stringify(byId.mcp_grade));
  assert.equal(byId.snapshot.status, "pass", JSON.stringify(byId.snapshot));
  assert.equal(byId.quality.status, "blocked", JSON.stringify(byId.quality));

  // Reverse removal in mixed order restores every tracked file byte for byte.
  for (const id of ["palette-swatch", "redact-plates", "markdown-outline"]) {
    const rm = runNode(dir, [SCRIPT, id, "--remove", "--root", dir]);
    assert.equal(rm.status, 0, rm.out);
    for (const rel of [`src/tools/${id}.js`, `public/art/${id}.webp`, `public/art/tools/${id}.svg`]) {
      assert.equal(existsSync(join(dir, rel)), false, `${rel} should be removed`);
    }
  }
  for (const f of trackedFiles) {
    assert.equal(readFileSync(join(dir, f), "utf8"), before[f], `${f} not restored byte-for-byte`);
  }
});
