#!/usr/bin/env node
// Scaffold a new ToolDrawer tool in one step, or undo one.
//   node scripts/new-tool.mjs <id> --kind drawer|workflow --title "<Title>" --does "<input → result sentence>"
//        [--accepts audio|image|video|pdf|text|docs|<workflow type>] [--wasm] [--text]
//        [--model "<Name>"] [--category Audio|Images|Text|Privacy] [--keywords "a b c"]
//        [--example "<prompt>"] [--related <tool id>] [--dry-run]
//   node scripts/new-tool.mjs <id> --remove [--dry-run] [--force]
// Every spot the author must finish is marked TODO(new-tool <id>).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DRAWER_ACCEPTS, WORKFLOW_ALIASES, WORKFLOW_TYPES, derivedFiles, plan } from "./new-tool/plan.mjs";
import { HEADER, OPTIONS_PREFIX, marker } from "./new-tool/templates.mjs";

const USAGE = `Usage:
  node scripts/new-tool.mjs <id> --kind drawer|workflow --title "<Title>" --does "<one sentence: input → result>"
       [--accepts ${Object.keys(DRAWER_ACCEPTS).join("|")}] [--wasm] [--text] [--model "<Name>"]
       [--category Audio|Images|Text|Privacy] [--keywords "a b c"] [--example "<prompt>"] [--related <id>] [--dry-run]
  node scripts/new-tool.mjs <id> --remove [--dry-run] [--force]
Workflows also take a workflow type for --accepts: ${WORKFLOW_TYPES.join(", ")}.`;

const CATEGORIES = ["Audio", "Images", "Text", "Privacy"];
// Paths the Worker serves itself. A tool here would shadow or be shadowed by them.
const RESERVED = new Set(["home", "docs", "privacy", "terms", "mcp", "api", "art", "examples", "health", "claude",
  "tools", "in-chat", "voice-engine", "llms", "components", "assets", "static", "index", "app", "open", "find"]);
const STOP = new Set("a an and the of to for from in on into with your you my it its or as by at is are be this that than".split(" "));

class Fail extends Error {}
const fail = (message) => { throw new Fail(message); };

function options(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      kind: { type: "string" }, title: { type: "string" }, does: { type: "string" }, accepts: { type: "string" },
      model: { type: "string" }, category: { type: "string" }, keywords: { type: "string" }, example: { type: "string" },
      related: { type: "string" }, wasm: { type: "boolean" }, text: { type: "boolean" }, "dry-run": { type: "boolean" },
      remove: { type: "boolean" }, force: { type: "boolean" }, root: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  return { values, positionals };
}

function validateId(id) {
  if (!id) fail("Give the tool id first, for example: node scripts/new-tool.mjs note-cleaner --kind drawer ...");
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 40)
    fail(`"${id}" is not a kebab-case id. Use lowercase letters, digits and single hyphens, starting with a letter.`);
  if (RESERVED.has(id)) fail(`"${id}" is a reserved site path. Pick another id.`);
}

// Text checks keep this offline and independent of the app's module graph.
function assertUnused(root, id) {
  const o = { id, snake: id.replaceAll("-", "_") };
  const used = [
    ["src/tools/drawers.js", `"${o.id}"`], ["src/tools/workflow-list.js", `"${o.id}"`],
    ["src/tools/registry.js", `"${o.id}"`], ["src/tools/registry.js", `"${o.snake}"`],
    ["src/worker/catalog.js", `"${o.id}"`], ["src/worker/catalog.js", `"${o.snake}"`],
    ["src/worker/index.js", `"${o.snake}"`], ["src/guides.js", `"${o.id}":`], ["src/guides.js", `  ${o.id}: {`],
  ];
  for (const [file, needle] of used) {
    const path = join(root, file);
    if (existsSync(path) && readFileSync(path, "utf8").includes(needle)) fail(`The id "${o.id}" is already used in ${file}.`);
  }
  if (existsSync(join(root, "public", o.id))) fail(`public/${o.id} exists and would shadow the /${o.id} page.`);
}

function words(text) {
  return [...new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}

function buildOptions(id, v) {
  const kind = v.kind || "drawer";
  if (kind !== "drawer") fail("--kind must be drawer.");
  const title = v.title?.trim();
  if (!title) fail("--title is required, for example --title \"Note Cleaner\".");
  if (/["\\`]/.test(title)) fail("--title cannot contain quotes, backslashes or backticks.");
  let does = v.does?.trim().replace(/\s+/g, " ");
  if (!does) fail("--does is required: one sentence from input to result.");
  if (!/[.!?]$/.test(does)) does += ".";
  if (does.length > 120) fail("--does should be one short sentence (120 characters or fewer).");
  let accepts = v.accepts || "text";
  if (kind === "drawer" && !DRAWER_ACCEPTS[accepts])
    fail(`--accepts for a drawer must be one of: ${Object.keys(DRAWER_ACCEPTS).join(", ")}.`);
  if (kind === "workflow") {
    accepts = WORKFLOW_ALIASES[accepts] || accepts;
    if (!WORKFLOW_TYPES.includes(accepts))
      fail(`--accepts for a workflow must be one of: ${[...Object.keys(WORKFLOW_ALIASES), ...WORKFLOW_TYPES].join(", ")}.`);
  }
  if (v.text && kind !== "drawer") fail("--text is for drawers only. Workflow MCP calls take no chat text.");
  const media = ["audio", "video"].includes(accepts) ? "Audio" : ["image", "photos", "photo"].includes(accepts) ? "Images" : "Text";
  const category = v.category || media;
  if (!CATEGORIES.includes(category)) fail(`--category must be one of: ${CATEGORIES.join(", ")}.`);
  const related = v.related || ({ Audio: "clean-audio", Images: "cutout" })[category] || "transcribe";
  if (related === id) fail("--related must name another tool.");
  const keywords = (v.keywords || words(id.replaceAll("-", " ") + " " + title + " " + does).join(" ")).trim();
  if (!keywords) fail("--keywords is empty.");
  return {
    id, snake: id.replaceAll("-", "_"), kind, title, does, accepts, category, related, keywords,
    model: v.model?.trim() || "Placeholder",
    example: (v.example || does).trim(),
    wasm: !!v.wasm, text: !!v.text,
  };
}

const count = (text, needle) => text.split(needle).length - 1;
const preview = (text) => text.trim().split("\n")[0].slice(0, 100);

function bump(src, e, delta) {
  const matches = src.match(new RegExp(e.count.source, "g")) || [];
  if (matches.length !== 1) fail(`${e.file}: pattern for ${e.why} ${matches.length ? "matches more than once" : "not found"}: ${e.count}. Update scripts/new-tool/plan.mjs.`);
  return src.replace(e.count, (whole, n) => whole.replace(n, String(Number(n) + delta)));
}

// Read each touched file once, apply every edit in memory, then write.
function applyEdits(root, edits) {
  const changed = new Map();
  for (const e of edits) {
    const path = join(root, e.file);
    if (!changed.has(path)) {
      if (!existsSync(path)) fail(`${e.file} is missing. Is --root the repo root?`);
      changed.set(path, readFileSync(path, "utf8"));
    }
    const src = changed.get(path);
    if (e.count) {
      changed.set(path, bump(src, e, +1));
      continue;
    }
    const n = count(src, e.anchor);
    if (n !== 1)
      fail(`${e.file}: anchor for ${e.why} ${n ? `occurs ${n} times` : "not found"}: ${JSON.stringify(e.anchor)}. Update scripts/new-tool/plan.mjs.`);
    const at = src.indexOf(e.anchor) + (e.where === "after" ? e.anchor.length : 0);
    changed.set(path, src.slice(0, at) + e.text + src.slice(at));
  }
  return changed;
}

function removeEdits(root, edits, force) {
  const changed = new Map(), skipped = [];
  for (const e of edits) {
    const path = join(root, e.file);
    if (!existsSync(path)) { skipped.push(`${e.file} (missing)`); continue; }
    if (!changed.has(path)) changed.set(path, readFileSync(path, "utf8"));
    const src = changed.get(path);
    if (e.count) {
      changed.set(path, bump(src, e, -1));
      continue;
    }
    // Prefer the exact spot next to its anchor. Fall back to a unique copy elsewhere.
    const joined = e.where === "after" ? e.anchor + e.text : e.text + e.anchor;
    if (count(src, joined) === 1) changed.set(path, src.replace(joined, e.anchor));
    else if (count(src, e.text) === 1) changed.set(path, src.replace(e.text, ""));
    else if (!src.includes(e.text)) skipped.push(`${e.file}: ${e.why} not found (already removed or edited by hand)`);
    else fail(`${e.file}: the ${e.why} appears more than once. Remove it by hand.`);
  }
  if (skipped.length && !force)
    fail("Some generated edits no longer match. Clean these up by hand or rerun with --force to remove the rest:\n  " + skipped.join("\n  "));
  return { changed, skipped };
}

function readStoredOptions(root, id) {
  const path = join(root, "src/tools", id + ".js");
  if (!existsSync(path)) fail(`src/tools/${id}.js is missing, so there is nothing generated to remove for "${id}".`);
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines[0] !== HEADER || !lines[1]?.startsWith(OPTIONS_PREFIX))
    fail(`src/tools/${id}.js has no generator header. It was not made by this script, or the header was removed.`);
  return { o: JSON.parse(lines[1].slice(OPTIONS_PREFIX.length)), source: lines.join("\n") };
}

function todoList(root, o, { edits, files }) {
  const tag = marker(o.id), spots = [];
  const paths = [...new Set([...edits.map((e) => e.file), ...files.map((f) => f.file)])];
  for (const file of paths) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    readFileSync(path, "utf8").split("\n").forEach((line, i) => {
      if (line.includes(tag)) spots.push(`  ${file}:${i + 1}  ${line.trim().replace(/^(\/\/|<!--)\s*/, "").replace(/\s*-->$/, "")}`);
    });
  }
  spots.push(`  tests/<every discovery set>/${o.id}.json  replace the placeholder phrases with real requests, then run node scripts/build-search-model.mjs`);
  return spots;
}

function nextSteps(o) {
  return `
Next steps
  1. Fill every ${marker(o.id)} above (search: grep -rn "${marker(o.id)}" src tests art public scripts).
  2. Add the model: npm run add-model, then set model, size and keywords in the declaration
     and add the tool to the warm table in src/tools/studio.js if it keeps a worker warm.
  3. Add the CLI command and local MCP tool (docs/agent-cli.md).
     Check docs/app-design.md#agent-first-product-rules and prove a handoff without a UI.
  4. npm run build:ui
  5. Check the MCP change, then refresh the snapshot for this intended change only:
       node --test tests/catalog.test.mjs tests/perf-build-bundle.test.mjs tests/mcp-snapshot.test.mjs
       UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs
  6. Draw the icon in art/tools/${o.id}.svgfrag and public/art/flat/${o.id}.svg, then:
       node scripts/render-tool-icons.mjs ${o.id}
  7. Give it a quality metric: scripts/bench/references/${o.id}.json, a bench task, then its
     TOOL_METRICS entry in scripts/bench/tool-metrics.mjs (tests/tool-quality.test.mjs fails until then).
  8. npm test, then QA_PORT=8979 npm run qa -- --grep "${o.id}"
  9. Work through docs/tool-quality.md on phone and desktop widths, light and dark, keyboard only.
  Optional: directoryIds in src/edition.js, an intentFor rule in src/tools/intent.js,
  and websiteApps in src/website.js.
  Undo everything: node scripts/new-tool.mjs ${o.id} --remove`;
}

function generate(root, o, dry) {
  const p = plan(o);
  for (const f of p.files) if (existsSync(join(root, f.file))) fail(`${f.file} already exists.`);
  const changed = applyEdits(root, p.edits); // validates every anchor before anything is written
  console.log(`${dry ? "Would create" : "Creating"} ${o.kind} "${o.id}" (${o.title})`);
  for (const f of p.files) console.log(`  new   ${f.file}  (${f.why})`);
  for (const e of p.edits) console.log(`  edit  ${e.file}  ${e.why}: ${e.count ? "add one" : preview(e.text)}`);
  if (dry) return console.log("\nDry run: nothing written.");
  for (const f of p.files) {
    mkdirSync(dirname(join(root, f.file)), { recursive: true });
    writeFileSync(join(root, f.file), f.content);
  }
  for (const [path, text] of changed) writeFileSync(path, text);
  console.log(`\nFinish these (${marker(o.id)}):\n` + todoList(root, o, p).join("\n"));
  console.log(nextSteps(o));
}

function remove(root, id, dry, force) {
  const { o, source } = readStoredOptions(root, id);
  if (!source.includes(`ctx.measure?.("${o.snake}_results"`) && !force)
    fail(`src/tools/${id}.js has real code in it now. Rerun with --force to delete it anyway.`);
  const p = plan(o);
  const { changed, skipped } = removeEdits(root, p.edits, force);
  const doomed = [...p.files.map((f) => f.file), ...derivedFiles(id)].filter((f) => existsSync(join(root, f)));
  console.log(`${dry ? "Would remove" : "Removing"} ${o.kind} "${id}"`);
  for (const f of doomed) console.log(`  delete  ${f}`);
  for (const e of p.edits) console.log(`  revert  ${e.file}  ${e.why}`);
  for (const s of skipped) console.log(`  skipped ${s}`);
  if (dry) return console.log("\nDry run: nothing changed.");
  for (const [path, text] of changed) writeFileSync(path, text);
  for (const f of doomed) rmSync(join(root, f));
  console.log(`
Removed. If you refreshed the MCP snapshot for this tool, restore it:
  git checkout -- tests/fixtures/mcp-responses.json   (or rebuild and rerun UPDATE_MCP_SNAPSHOT=1)
Run npm run build:ui to drop the tool from the built panel.`);
}

export function main(argv = process.argv.slice(2)) {
  const { values: v, positionals } = options(argv);
  if (v.help) return console.log(USAGE);
  const root = resolve(v.root || fileURLToPath(new URL("..", import.meta.url)));
  const id = positionals[0];
  validateId(id);
  if (positionals.length > 1) fail(`Unexpected argument "${positionals[1]}". Quote --title and --does values.`);
  if (v.remove) return remove(root, id, !!v["dry-run"], !!v.force);
  assertUnused(root, id);
  generate(root, buildOptions(id, v), !!v["dry-run"]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof Fail) && error?.code !== "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw error;
    console.error("new-tool: " + error.message + (error instanceof Fail ? "" : "\n\n" + USAGE));
    process.exitCode = 1;
  }
}
