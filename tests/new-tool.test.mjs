// The tool generator works on a temporary copy of the files it touches, so this
// stays offline and fast and never changes the checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel, TRAINING_SETS } from "../scripts/build-search-model.mjs";
import { main } from "../scripts/new-tool.mjs";
import { DRAWER_ACCEPTS, plan } from "../scripts/new-tool/plan.mjs";
import { HELD_OUT_SETS } from "../scripts/new-tool/templates.mjs";
import { SEALED_SETS } from "../scripts/loop/targets.mjs";
import { TOOL_CATEGORIES } from "../src/tools/registry.js";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";
import { Element } from "./helpers.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "scripts/new-tool.mjs");
const drawer = ["paper-lantern", "--title", "Paper Lantern", "--does",
  "Pick a short story and get a TXT copy back.", "--text"];

// Every file a drawer tool can edit, plus the folders new files land in.
const touched = [...new Set(
  plan({ id: "x", snake: "x", title: "X", does: "X.", accepts: "text",
    category: "Text", related: "cutout", keywords: "x", model: "X", example: "X", text: true })
    .edits.map((e) => e.file))];

function copyRepo(...more) {
  const root = mkdtempSync(join(tmpdir(), "new-tool-"));
  // The test loads drawers.js, which imports limits.js. The generator reads registry.js.
  for (const file of [...touched, "src/tools/limits.js", "src/tools/registry.js", ...more]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repo, file), join(root, file), { recursive: true, filter: (path) => !path.endsWith(".generated.js") });
  }
  return root;
}
const snapshot = (root) => Object.fromEntries(touched.map((f) => [f, readFileSync(join(root, f), "utf8")]));
function run(root, args) {
  const r = spawnSync(process.execPath, [script, ...args, "--root", root], { encoding: "utf8" });
  return { ...r, out: r.stdout + r.stderr };
}
const read = (root, file) => readFileSync(join(root, file), "utf8");

test("only training sets can be selected for the search model", () => {
  assert.deepEqual(HELD_OUT_SETS, SEALED_SETS);
  for (const set of ["holdout-v3", "adversarial-v2"]) assert.ok(HELD_OUT_SETS.includes(set));
  for (const set of [...SEALED_SETS, "unregistered", "../tests/holdout-v3"]) {
    assert.ok(!TRAINING_SETS.includes(set));
    assert.throws(() => buildModel(["queries", set]), /training sets only/);
  }
});

test("held-out changes never train search and normalized copies block preflight and rebuild", (t) => {
  const root = copyRepo("package.json", "tests/discovery-sets.mjs", "scripts/build-search-model.mjs",
    "scripts/args.mjs", "src/tools/search-terms.js", "src/tools/search-boundary-more.js", "src/tools/video-intent.js", "src/tools/one-edit.js");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const made = run(root, drawer);
  assert.equal(made.status, 0, made.out);
  const path = (set, id = "paper-lantern") => join(root, "tests", set, id + ".json");
  const rows = set => Array.from({ length: 10 }, (_, i) => `Synthetic lantern ${set} request ${i}`);
  const put = (set, list, id) => writeFileSync(path(set, id), JSON.stringify(list));
  for (const set of Object.keys(DISCOVERY_SETS)) put(set, rows(set));
  const build = () => spawnSync(process.execPath, ["scripts/build-search-model.mjs"], { cwd: root, encoding: "utf8" });
  const preflight = () => JSON.parse(run(root, ["paper-lantern", "--preflight", "--json"]).stdout)
    .checks.find(c => c.id === "discovery");
  const model = () => read(root, "src/tools/search-model.generated.js");
  const initial = build();
  assert.equal(initial.status, 0, initial.stderr);
  const original = model();
  const [plain, agent] = HELD_OUT_SETS;
  put(plain, ["Unseen lantern sentinel", ...rows(plain).slice(1)]);
  assert.equal(build().status, 0);
  assert.equal(model(), original);
  assert.equal(preflight().status, "pass");
  const frozen = readFileSync(path(plain));
  for (const [set, id] of [["queries"], ["dev-9", "other"], ["dev-5", "unsupported"], [agent]]) {
    put(set, ["  UNSEEN   Lántern—sentinel! ", ...rows(set).slice(1)], id);
    const result = build();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Duplicate held-out/);
    const report = preflight();
    assert.equal(report.status, "blocked");
    assert.match(JSON.stringify(report), /Duplicate held-out/);
    assert.doesNotMatch(result.stderr + JSON.stringify(report), /sentinel/i);
    assert.equal(model(), original);
    assert.deepEqual(readFileSync(path(plain)), frozen);
    if (id) rmSync(path(set, id));
    else put(set, rows(set));
  }
  put("queries", ["A different training sentence", ...rows("queries").slice(1)]);
  assert.equal(build().status, 0);
  assert.notEqual(model(), original);
});

test("a drawer lands in every contract list and --remove restores each file byte for byte", async () => {
  const root = copyRepo();
  try {
    const before = snapshot(root);
    const made = run(root, drawer);
    assert.equal(made.status, 0, made.out);
    assert.match(made.out, /TODO\(new-tool paper-lantern\)/);
    assert.match(made.out, /UPDATE_MCP_SNAPSHOT=1/);
    const [required, optional] = made.out.split("Next steps")[1].split("Optional:");
    assert.match(required, /CLI command and local MCP/);
    assert.doesNotMatch(optional, /\bCLI\b/);
    // The last step is a search for the lists that are still typed by hand.
    const search = spawnSync("sh", ["-c", required.match(/git grep -L[^]*\)\n/)[0]], { cwd: repo, encoding: "utf8" });
    for (const file of ["src/ui/library.js", "packages/tooldrawer/src/cli.mjs"]) assert.ok(search.stdout.split("\n").includes(file), file);

    const { DRAWERS } = await import(join(root, "src/tools/drawers.js"));
    const entry = DRAWERS.find((t) => t.id === "paper-lantern");
    assert.equal(entry.mcpToolName, "paper_lantern");
    assert.equal(entry.path, "/paper-lantern");
    assert.match(read(root, "tests/catalog.test.mjs"), /  paper_lantern: "paper-lantern",\n/);
    assert.match(read(root, "tests/mcp-smoke.mjs"), /\{ name: "paper_lantern", tab: "paper-lantern", fields: \["text"\] \}/);
    assert.match(read(root, "tests/qa/embedded.spec.mjs"), /\["paper_lantern", "paper-lantern", "Paper Lantern", "Continue"/);
    assert.match(read(root, "tests/mcp-client.mjs"), /paper_lantern: "paper-lantern"/);
    assert.match(read(root, "src/worker/mcp.js"), /drawerTool\("paper_lantern", /);
    assert.match(read(root, "src/worker/mcp.js"), /TEXT_CAPABLE_TOOL_IDS = new Set\(\["paper-lantern"\]\)/);
    assert.match(read(root, "src/worker/mcp.js"), /Optional text already in chat for Paper Lantern, /);
    assert.match(read(root, "src/guides.js"), /"paper-lantern": \{/);
    assert.match(read(root, "src/examples.js"), /"paper-lantern": /);
    for (const folder of Object.keys(DISCOVERY_SETS)) {
      const phrases = JSON.parse(read(root, `tests/${folder}/paper-lantern.json`));
      // One starter file. No repeated templates and no synthetic evaluation rows.
      assert.equal(new Set(phrases.map((p) => p.toLowerCase())).size, folder === "queries" ? 10 : 0, folder);
    }
    for (const file of ["src/tools/paper-lantern.js", "art/tools/paper-lantern.svgfrag", "tests/qa/paper-lantern.spec.mjs"])
      assert.match(read(root, file), /TODO\(new-tool paper-lantern\)/, file);
    assert.match(read(root, "art/tools/paper-lantern.svgfrag"), /url\(#accent\)/);
    // A quality metric slot that fails tests/tool-quality.test.mjs until it is filled.
    const { TOOL_METRICS } = await import(join(root, "scripts/bench/tool-metrics.mjs"));
    assert.deepEqual(TOOL_METRICS["paper-lantern"], { todo: true, tasks: [],
      reference: "scripts/bench/references/paper-lantern.json", thresholds: {} });
    const stub = JSON.parse(read(root, "scripts/bench/references/paper-lantern.json"));
    assert.match(stub.todo, /TODO\(new-tool paper-lantern\)/);
    assert.deepEqual(stub.cases, []);
    assert.match(made.out, /scripts\/bench\/tool-metrics\.mjs:\d+ +TODO\(new-tool paper-lantern\)/);

    // A second run must refuse rather than insert twice.
    assert.match(run(root, drawer).out, /already used in src\/tools\/drawers\.js/);
    // Starter artwork files (WebP + switcher SVG) are generated directly and removed with the rest.
    const webp = readFileSync(join(root, "public/art/paper-lantern.webp"));
    assert.equal(webp.toString("ascii", 0, 4), "RIFF");
    assert.equal(webp.toString("ascii", 8, 12), "WEBP");
    assert.equal(webp.toString("ascii", 12, 16), "VP8X");
    assert.equal(webp.readUIntLE(24, 3) + 1, 360);
    assert.equal(webp.readUIntLE(27, 3) + 1, 360);
    assert.ok(webp.length < 32 * 1024);
    assert.match(read(root, "public/art/tools/paper-lantern.svg"), /viewBox="0 0 88 60"/);

    const gone = run(root, ["paper-lantern", "--remove"]);
    assert.equal(gone.status, 0, gone.out);
    assert.deepEqual(snapshot(root), before);
    for (const file of ["src/tools/paper-lantern.js", "tests/qa/paper-lantern.spec.mjs", "public/art/paper-lantern.webp",
      "public/art/tools/paper-lantern.svg", "scripts/bench/references/paper-lantern.json"])
      assert.equal(existsSync(join(root, file)), false, file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every input and category the help offers works, and the app's categories are all there", (t) => {
  const root = copyRepo();
  try {
    const help = run(root, ["--help"]).out;
    const offered = (option) => help.match(RegExp(`--${option} ([\\w|]+)`))[1].split("|");
    const chips = TOOL_CATEGORIES.slice(1).map((c) => c.label);
    assert.deepEqual(chips.filter((label) => !offered("category").includes(label)), []);
    t.mock.method(console, "log", () => {});
    for (const accepts of offered("accepts")) for (const category of offered("category"))
      assert.doesNotThrow(() => main(["paper-lantern", "--accepts", accepts, "--category", category, "--title", "Paper Lantern",
        "--does", "Fold a lantern.", "--dry-run", "--root", root]), `--accepts ${accepts} --category ${category}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a new tool of every kind opens on the website, runs its file and offers the result", async (t) => {
  const root = copyRepo("package.json", "src");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = snapshot(root);
  // Its category, and the tool whose sample it borrows. Text kinds make their own.
  const kinds = { audio: ["Audio", "clean-audio"], video: ["Video", "edit-video"], image: ["Images", "cutout"],
    pdf: ["Text"], text: ["Text"], docs: ["Text"], any: ["Text"] };
  assert.deepEqual(Object.keys(kinds).sort(), Object.keys(DRAWER_ACCEPTS).sort());
  for (const kind in kinds) {
    const made = run(root, ["new-" + kind, "--title", "New " + kind, "--does", `Make a ${kind} file better.`, "--accepts", kind]);
    assert.equal(made.status, 0, made.out);
    const filtered = TOOL_CATEGORIES.some((c) => c.label === kinds[kind][0]);
    assert.equal(made.out.includes("TOOL_CATEGORIES"), !filtered, kind + ": says when the app has no filter for its category");
  }

  const set = (name, value) => { globalThis[name] = value; t.after(() => delete globalThis[name]); };
  const questions = [], fetched = [];
  set("__SITE_BUILD__", true);
  set("window", { confirm: (question) => { questions.push(question); return false; } });
  set("document", { createElement: (tag) => new Element(tag), body: new Element("body"), hasFocus: () => false });
  for (const name of ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder"]) set(name, class {});
  t.mock.method(globalThis, "fetch", async (url) => { fetched.push(String(url)); throw new Error("offline"); });
  const [{ DRAWERS }, { mountDrawer, needs }, { examples }, { renderGuide }] = await Promise.all(["tools/drawers", "tools/studio", "tools/examples", "guides"]
    .map((name) => import(join(root, "src", name + ".js"))));
  for (const [kind, [category, sample]] of Object.entries(kinds)) {
    const tool = DRAWERS.find((d) => d.id === "new-" + kind), panel = new Element("main");
    assert.deepEqual([tool.category, tool.size, !!needs[tool.id].supported], [category, "TODO", category === "Video"], kind);
    mountDrawer(tool, { container: panel, isStandalone: () => true, onStatus() {} })
      .acceptFiles([new File(["Some words."], "File.txt", { type: "text/plain" })]);
    const result = () => panel.all().find((n) => n.tag === "textarea")?.value;
    for (let i = 0; i < 400 && !result(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.match(result() ?? panel.all().map((n) => n.textContent).join(" "), RegExp(`^Placeholder result for New ${kind}\\.[^]*Some words\\.$`));
    assert.ok(panel.all().some((n) => n.textContent === "Save TXT"), kind);
    // Its size is still a word, as it stays for a tool without a model.
    const shown = panel.all().map((n) => n.textContent), guide = renderGuide(tool.id);
    assert.ok(shown.includes("TODO") && guide.includes("<dd>TODO</dd>"), kind + ": the panel and the guide print the size as written");
    assert.doesNotMatch(guide.replace("undefined license", ""), /undefined/, kind + ": only the license is left to add");
    if (!sample) continue;
    const asksFor = async (id) => { await assert.rejects(examples(id, { tool })); return fetched.splice(0); };
    assert.deepEqual(await asksFor(tool.id), await asksFor(sample), kind + " borrows a sample of its own kind");
  }
  assert.deepEqual(questions, [], "nobody is asked to download a model that is not there yet");

  for (const kind in kinds) {
    const gone = run(root, ["new-" + kind, "--remove"]);
    assert.equal(gone.status, 0, gone.out);
  }
  assert.deepEqual(snapshot(root), before);
});

test("--dry-run lists the plan and writes nothing, for generate and remove", () => {
  const root = copyRepo();
  try {
    const before = snapshot(root);
    const dry = run(root, [...drawer, "--dry-run"]);
    assert.equal(dry.status, 0, dry.out);
    assert.match(dry.out, /edit  tests\/catalog\.test\.mjs  catalog calls/);
    assert.match(dry.out, /Dry run: nothing written/);
    assert.deepEqual(snapshot(root), before);
    assert.equal(existsSync(join(root, "src/tools/paper-lantern.js")), false);
    assert.equal(run(root, drawer).status, 0);
    const after = snapshot(root);
    assert.match(run(root, ["paper-lantern", "--remove", "--dry-run"]).out, /Dry run: nothing changed/);
    assert.deepEqual(snapshot(root), after);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bad input fails loudly with the reason and changes nothing", () => {
  const root = copyRepo();
  try {
    const before = snapshot(root);
    assert.match(run(root, ["Paper_Lantern", "--title", "X", "--does", "X."]).out, /not a kebab-case id/);
    assert.match(run(root, ["docs", "--title", "X", "--does", "X."]).out, /reserved/);
    assert.match(run(root, ["cutout", "--title", "X", "--does", "X."]).out, /already used/);
    assert.match(run(root, ["paper-lantern", "--accepts", "tab", "--title", "X", "--does", "X."]).out, /--accepts must be one of/);
    assert.match(run(root, ["paper-lantern", "--remove"]).out, /nothing generated to remove/);
    // A moved anchor names its file instead of guessing, and nothing is half-written.
    const examples = join(root, "src/tools/examples.js");
    writeFileSync(examples, read(root, "src/tools/examples.js").replace("export async function examples(id, ctx) {", "export async function examples(id) {"));
    const moved = run(root, drawer);
    assert.equal(moved.status, 1);
    assert.match(moved.out, /src\/tools\/examples\.js: anchor for built-in sample not found/);
    assert.equal(existsSync(join(root, "src/tools/paper-lantern.js")), false);
    assert.equal(read(root, "src/tools/drawers.js"), before["src/tools/drawers.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--remove without --force preserves user-edited generated files, even when ctx.measure remains", (t) => {
  const root = copyRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = "note-polish";
  assert.equal(run(root, [id, "--title", "Note Polish", "--does", "Clean up rough notes into a TXT copy.", "--accepts", "text"]).status, 0);

  const customFiles = {
    [`src/tools/${id}.js`]: read(root, `src/tools/${id}.js`)
      .replace("Placeholder result for ", "Real ONNX pipeline result for ") + "\n// Real user implementation\n",
    [`art/tools/${id}.svgfrag`]: "<!-- handcrafted custom icon -->\n<circle cx='60' cy='60' r='40'/>\n",
    [`public/art/flat/${id}.svg`]: "<svg xmlns='http://www.w3.org/2000/svg'><path d='M0 0h64v64z'/></svg>\n",
    [`tests/queries/${id}.json`]: JSON.stringify(["polish my meeting notes", "clean up draft notes"], null, 2) + "\n",
    [`tests/qa/${id}.spec.mjs`]: "// handcrafted end-to-end Playwright test\n",
    [`scripts/bench/references/${id}.json`]: JSON.stringify({ tool: id, cases: [{ id: "real-1" }] }) + "\n",
    [`public/art/${id}.webp`]: "CUSTOM-RENDERED-WEBP-BYTES",
  };
  for (const [rel, content] of Object.entries(customFiles)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }

  const refused = run(root, [id, "--remove"]);
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /Refusing to delete edited generated file/);
  for (const [rel, content] of Object.entries(customFiles)) {
    assert.equal(existsSync(join(root, rel)), true, `${rel} must be preserved without --force`);
    assert.equal(read(root, rel), content, `${rel} contents must stay intact`);
  }

  const forced = run(root, [id, "--remove", "--force"]);
  assert.equal(forced.status, 0, forced.out);
  for (const rel of Object.keys(customFiles)) {
    assert.equal(existsSync(join(root, rel)), false, `${rel} should be removed with --force`);
  }
});

test("sequential --text additions (2, 3 and 6 tools) keep TEXT_CAPABLE_TOOL_IDS valid, importable and <= 240 chars", async (t) => {
  const root = copyRepo("package.json", "server.json", "src", "packages/tooldrawer/src/skills.mjs", "packages/tooldrawer/src/skills.generated.json");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Provide the generated UI bundle stub only when html.generated.js is not present yet.
  const htmlGen = join(root, "src/worker/html.generated.js");
  if (!existsSync(htmlGen)) {
    writeFileSync(htmlGen, 'export const UI_HASH = "test"; export const DIRECTORY_HASH = "test"; export const UI_HTML_JSON = "\\"\\""; export const DIRECTORY_HTML_JSON = "\\"\\"";\n');
  }
  cpSync(join(repo, "src/tools/search-model.generated.js"), join(root, "src/tools/search-model.generated.js"));
  const before = snapshot(root);

  const tools = [
    ["first-note", "First Note", "Clean one note into TXT."],
    ["second-note", "Second Note", "Format another note into TXT."],
    ["third-note", "Third Note", "Tidy a third note into TXT."],
    ["fourth-note", "Fourth Note", "Polish a fourth note into TXT."],
    ["fifth-note", "Fifth Note", "Tighten a fifth note into TXT."],
    ["sixth-note", "Sixth Note", "Proofread a sixth note into TXT."],
  ];

  const inspectMcp = () => {
    const mcp = read(root, "src/worker/mcp.js");
    const setMatch = mcp.match(/const TEXT_CAPABLE_TOOL_IDS = new Set\(([^)]*)\);/);
    assert.ok(setMatch, "TEXT_CAPABLE_TOOL_IDS declaration should exist");
    const items = setMatch[1].trim() ? JSON.parse(setMatch[1].trim()) : [];
    const descMatch = mcp.match(/const OPEN_TOOL_TEXT_DESCRIPTION =\n\s*("(?:\\.|[^"\\])*");/);
    assert.ok(descMatch, "OPEN_TOOL_TEXT_DESCRIPTION should exist");
    const desc = JSON.parse(descMatch[1]);
    return { set: new Set(items), desc };
  };

  for (const [idx, [id, title, does]] of tools.entries()) {
    const res = run(root, [id, "--title", title, "--does", does, "--text"]);
    assert.equal(res.status, 0, res.out);
    const n = idx + 1;
    const { set, desc } = inspectMcp();
    assert.equal(set.size, n, `Set must contain all ${n} --text tools`);
    for (let j = 0; j < n; j++) assert.ok(set.has(tools[j][0]), `Set missing ${tools[j][0]} at N=${n}`);
    assert.ok(desc.length >= 30 && desc.length <= 240, `OPEN_TOOL_TEXT_DESCRIPTION at N=${n} is ${desc.length} chars (>240): ${desc}`);
    assert.doesNotMatch(desc, /[—–]/);

    // At 3 sequential --text tools, import src/worker/mcp.js directly to prove no module-load TypeError.
    if (n === 3) {
      const mod = await import(join(root, "src/worker/mcp.js") + `?n=${n}`);
      assert.ok(mod.SERVER_INFO?.name === "tooldrawer");
    }
  }

  // Remove all 6 in mixed order and verify exact byte-for-byte restoration.
  for (const i of [2, 0, 5, 1, 4, 3]) {
    const rmRes = run(root, [tools[i][0], "--remove"]);
    assert.equal(rmRes.status, 0, rmRes.out);
    const { desc } = inspectMcp();
    assert.ok(desc.length <= 240, `description stays <= 240 during remove (${desc.length})`);
  }
  assert.deepEqual(snapshot(root), before);
});

test("assertUnused checks every edited target and prevents silent duplicates", (t) => {
  const root = copyRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = "ghost-entry";
  const snake = "ghost_entry";

  const examplesPath = join(root, "src/tools/examples.js");
  writeFileSync(
    examplesPath,
    read(root, "src/tools/examples.js").replace(
      "export async function examples(id, ctx) {\n",
      `export async function examples(id, ctx) {\n  if (id === "${id}") return [new File(["sample"], "Example.txt", { type: "text/plain" })];\n`,
    ),
  );
  const schemaPath = join(root, "src/worker/event-schema.js");
  writeFileSync(
    schemaPath,
    read(root, "src/worker/event-schema.js").replace("  check: [\n", `  check: [\n    "${snake}_results",\n`),
  );
  const before = snapshot(root);

  const res = run(root, [id, "--title", "Ghost Entry", "--does", "Read a file into TXT."]);
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /already used in src\/tools\/examples\.js|already used in src\/worker\/event-schema\.js/);
  assert.equal(existsSync(join(root, `src/tools/${id}.js`)), false);
  assert.deepEqual(snapshot(root), before);
});

test("partial or truncated panel files, interrupted generates and hand-edited shared files stay recoverable", (t) => {
  // 1) Truncated or 0-byte src/tools/<id>.js: no raw SyntaxError, recoverable via --remove --force.
  const root1 = copyRepo();
  t.after(() => rmSync(root1, { recursive: true, force: true }));
  const before1 = snapshot(root1);
  assert.equal(run(root1, ["half-tool", "--title", "Half Tool", "--does", "Summarize a note into TXT."]).status, 0);

  writeFileSync(join(root1, "src/tools/half-tool.js"), "");
  assert.notEqual(run(root1, ["half-tool", "--title", "Half Tool", "--does", "Summarize a note into TXT."]).status, 0);
  const rmZeroPlain = run(root1, ["half-tool", "--remove"]);
  assert.equal(rmZeroPlain.status, 1);
  assert.doesNotMatch(rmZeroPlain.stderr, /SyntaxError/);

  writeFileSync(
    join(root1, "src/tools/half-tool.js"),
    "// Generated by scripts/new-tool.mjs. Keep the next line until the tool ships: --remove reads it.\n// new-tool options: {\"id\":\"half-tool\"",
  );
  const rmTruncPlain = run(root1, ["half-tool", "--remove"]);
  assert.equal(rmTruncPlain.status, 1);
  assert.doesNotMatch(rmTruncPlain.stderr, /SyntaxError/);

  const rmTruncForce = run(root1, ["half-tool", "--remove", "--force"]);
  assert.equal(rmTruncForce.status, 0, rmTruncForce.out);
  assert.equal(existsSync(join(root1, "src/tools/half-tool.js")), false);
  assert.deepEqual(snapshot(root1), before1);

  // 2) Interrupted generate (files written, shared files untouched): resumes cleanly AND removes cleanly without --force.
  const root2 = copyRepo();
  t.after(() => rmSync(root2, { recursive: true, force: true }));
  const before2 = snapshot(root2);
  const cutArgs = ["cut-midway", "--title", "Cut Midway", "--does", "Read a file into TXT."];
  assert.equal(run(root2, cutArgs).status, 0);
  for (const [f, content] of Object.entries(before2)) writeFileSync(join(root2, f), content);

  const resumed = run(root2, cutArgs);
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /Resuming "cut-midway"/);
  assert.equal(read(root2, "src/tools/drawers.js").split('"cut-midway"').length - 1, 2); // DOWNLOAD_SIZE + drawer entry

  // Simulate another interrupted state and confirm plain --remove works without --force.
  for (const [f, content] of Object.entries(before2)) writeFileSync(join(root2, f), content);
  const rmPlain = run(root2, ["cut-midway", "--remove"]);
  assert.equal(rmPlain.status, 0, rmPlain.out);
  assert.equal(existsSync(join(root2, "src/tools/cut-midway.js")), false);
  assert.deepEqual(snapshot(root2), before2);

  // 3) Hand-edited shared entry (src/guides.js): neither --remove nor --remove --force orphans the panel.
  const root3 = copyRepo();
  t.after(() => rmSync(root3, { recursive: true, force: true }));
  assert.equal(run(root3, ["edited-guide", "--title", "Edited Guide", "--does", "Clean a file into TXT."]).status, 0);
  const guidesPath = join(root3, "src/guides.js");
  writeFileSync(guidesPath, read(root3, "src/guides.js").replace("TXT placeholder result", "Cleaned Markdown notes"));
  const beforeHand = snapshot(root3);

  const rmHand = run(root3, ["edited-guide", "--remove"]);
  assert.equal(rmHand.status, 1);
  assert.equal(existsSync(join(root3, "src/tools/edited-guide.js")), true);
  assert.deepEqual(snapshot(root3), beforeHand);

  const rmHandForce = run(root3, ["edited-guide", "--remove", "--force"]);
  assert.equal(rmHandForce.status, 1);
  assert.match(rmHandForce.out, /modified by hand/);
  assert.equal(existsSync(join(root3, "src/tools/edited-guide.js")), true, "Panel must stay intact rather than leaving a dangling guide");
  assert.deepEqual(snapshot(root3), beforeHand);
});
