// The tool generator works on a temporary copy of the files it touches, so this
// stays offline and fast and never changes the checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../scripts/new-tool.mjs";
import { DRAWER_ACCEPTS, plan } from "../scripts/new-tool/plan.mjs";
import { TOOL_CATEGORIES } from "../src/tools/registry.js";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "scripts/new-tool.mjs");
const drawer = ["paper-lantern", "--kind", "drawer", "--title", "Paper Lantern", "--does",
  "Pick a short story and get a TXT copy back.", "--text"];

// Every file a drawer tool can edit, plus the folders new files land in.
const touched = [...new Set(
  plan({ id: "x", snake: "x", kind: "drawer", title: "X", does: "X.", accepts: "text",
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
      assert.equal(new Set(phrases.map((p) => p.toLowerCase())).size, 10);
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
    // Rendered icons are removed with the rest.
    writeFileSync(join(root, "public/art/paper-lantern.webp"), "x");

    const gone = run(root, ["paper-lantern", "--remove"]);
    assert.equal(gone.status, 0, gone.out);
    assert.deepEqual(snapshot(root), before);
    for (const file of ["src/tools/paper-lantern.js", "tests/qa/paper-lantern.spec.mjs", "public/art/paper-lantern.webp",
      "scripts/bench/references/paper-lantern.json"])
      assert.equal(existsSync(join(root, file)), false, file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every kind and category the help offers works, and the app's categories are all there", (t) => {
  const root = copyRepo();
  try {
    const help = run(root, ["--help"]).out;
    const offered = (option) => help.match(RegExp(`--${option} ([\\w|]+)`))[1].split("|");
    const chips = TOOL_CATEGORIES.slice(1).map((c) => c.label);
    assert.deepEqual(chips.filter((label) => !offered("category").includes(label)), []);
    t.mock.method(console, "log", () => {});
    for (const kind of offered("kind")) for (const accepts of offered("accepts")) for (const category of offered("category"))
      assert.doesNotThrow(() => main(["paper-lantern", "--kind", kind, "--accepts", accepts, "--category", category, "--title", "Paper Lantern",
        "--does", "Fold a lantern.", "--dry-run", "--root", root]), `--kind ${kind} --accepts ${accepts} --category ${category}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Just enough of a page to open a panel and read what it shows.
class Element extends EventTarget {
  children = []; dataset = {}; className = ""; textContent = "";
  classList = { add() {}, remove() {}, toggle() {} }; style = { removeProperty() {} };
  constructor(tag) { super(); this.tag = tag; }
  get firstChild() { return this.children[0]; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute() {}
  removeAttribute() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  all() { return this.children.flatMap((n) => n instanceof Element ? [n, ...n.all()] : []); }
}

test("a new tool of every kind opens on the website, runs its file and offers the result", async (t) => {
  const root = copyRepo("package.json", "src");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = snapshot(root);
  // Its category, and the tool whose sample it borrows. Text kinds make their own.
  const kinds = { audio: ["Audio", "clean-audio"], video: ["Video", "edit-video"], image: ["Images", "cutout"],
    pdf: ["Text"], text: ["Text"], docs: ["Text"] };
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
    // Only the license is left for the author to add.
    assert.doesNotMatch(renderGuide(tool.id).replace("undefined license", ""), /undefined/, kind + ": its guide has every field the page prints");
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
    assert.match(run(root, ["Paper_Lantern", "--kind", "drawer", "--title", "X", "--does", "X."]).out, /not a kebab-case id/);
    assert.match(run(root, ["docs", "--kind", "drawer", "--title", "X", "--does", "X."]).out, /reserved/);
    assert.match(run(root, ["cutout", "--kind", "drawer", "--title", "X", "--does", "X."]).out, /already used/);
    assert.match(run(root, ["paper-lantern", "--kind", "tab", "--title", "X", "--does", "X."]).out, /--kind must be/);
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
