// The tool generator works on a temporary copy of the files it touches, so this
// stays offline and fast and never changes the checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { plan } from "../scripts/new-tool/plan.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "scripts/new-tool.mjs");
const drawer = ["paper-lantern", "--kind", "drawer", "--title", "Paper Lantern", "--does",
  "Pick a short story and get a TXT copy back.", "--text", "--wasm"];
const flow = ["night-ferry", "--kind", "workflow", "--title", "Night Ferry", "--does",
  "Pick a recording and get a TXT note about it.", "--accepts", "audio"];

// Every file either kind of tool can edit, plus the folders new files land in.
const touched = [...new Set(["drawer", "workflow"].flatMap((kind) =>
  plan({ id: "x", snake: "x", kind, title: "X", does: "X.", accepts: kind === "drawer" ? "text" : "audio",
    category: "Text", related: "extract", keywords: "x", model: "X", example: "X", wasm: true, text: kind === "drawer" })
    .edits.map((e) => e.file)))];

function copyRepo() {
  const root = mkdtempSync(join(tmpdir(), "new-tool-"));
  for (const file of touched) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repo, file), join(root, file));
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

    const { DRAWERS } = await import(join(root, "src/tools/drawers.js"));
    const entry = DRAWERS.find((t) => t.id === "paper-lantern");
    assert.equal(entry.mcpToolName, "paper_lantern");
    assert.equal(entry.path, "/paper-lantern");
    assert.match(read(root, "tests/catalog.test.mjs"), /  paper_lantern: "paper-lantern",\n/);
    assert.match(read(root, "tests/mcp-smoke.mjs"), /\{ name: "paper_lantern", tab: "paper-lantern", fields: \["text"\] \}/);
    assert.match(read(root, "tests/qa/embedded.spec.mjs"), /\["paper_lantern", "paper-lantern", "Paper Lantern", "Continue"/);
    assert.match(read(root, "tests/mcp-client.mjs"), /paper_lantern: "paper-lantern"/);
    assert.match(read(root, "src/worker/index.js"), /drawerTool\("paper_lantern", /);
    // --text must reach all four text lists together, or chat text is silently dropped.
    assert.match(read(root, "src/worker/index.js"), /TEXT_CAPABLE_TOOL_IDS = new Set\(\["paper-lantern", /);
    assert.match(read(root, "src/worker/index.js"), /Optional text already in chat for Paper Lantern, /);
    assert.match(read(root, "src/ui/host-input.js"), /acceptsText = \["paper-lantern", /);
    assert.match(read(root, "src/tools/studio.js"), /, "paper-lantern"\]\.includes\(tool\.id\) \|\| TEXT_SAMPLE_IDS/);
    assert.match(read(root, "src/tools/studio.js"), /!tool\.visual && !\["paper-lantern", /);
    assert.match(read(root, "src/tools/studio.js"), /case "paper-lantern": return \(await import\("\.\/paper-lantern\.js"\)\)\.run\(ctx, files\);/);
    assert.match(read(root, "src/guides.js"), /"paper-lantern": \{/);
    assert.match(read(root, "src/examples.js"), /"paper-lantern": /);
    for (const folder of ["queries", "holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-3", "adversarial", "holdout-v3", "adversarial-v2", "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9"]) {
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

test("a workflow gets its route, sample, guide, QA case and count, then removes cleanly", async () => {
  const root = copyRepo();
  try {
    const before = snapshot(root);
    const made = run(root, flow);
    assert.equal(made.status, 0, made.out);
    const { workflows } = await import(join(root, "src/tools/workflow-list.js"));
    assert.equal(workflows.at(-1).id, "night-ferry");
    assert.equal(workflows.at(-1).accept, "audio/*,video/*");
    const { workflowGuides } = await import(join(root, "src/workflow-guides.js"));
    assert.ok(workflowGuides["night-ferry"].limit);
    assert.match(read(root, "src/tools/workflows.js"), /  "night-ferry": async \(ctx, files\) => \(await import\("\.\/night-ferry\.js"\)\)\.run\(ctx, files\),\n/);
    assert.match(read(root, "src/tools/workflows.js"), /  "night-ferry": \(ctx\) => examples\("clip", ctx\),\n/);
    assert.match(read(root, "tests/qa/workflows.spec.mjs"), /case "night-ferry":/);
    const count = (src) => Number(src.match(/workflows\.length, (\d+)\)/)[1]);
    assert.equal(count(read(root, "tests/workflows.test.mjs")), count(before["tests/workflows.test.mjs"]) + 1);
    // Workflows reach MCP from workflow-list.js, not DRAWER_TOOLS, and never take chat text.
    assert.doesNotMatch(read(root, "src/worker/index.js"), /night/);
    assert.match(read(root, "tests/catalog.test.mjs"), /night_ferry: "night-ferry"/);
    assert.equal(run(root, ["night-ferry", "--remove"]).status, 0);
    assert.deepEqual(snapshot(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
    assert.match(run(root, [...flow, "--text"]).out, /--text is for drawers only/);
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
