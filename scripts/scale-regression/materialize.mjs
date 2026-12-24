// Materializes a ToolDrawer workspace at scale N (current, 25, 50, 100) inside an isolated clone
// while strictly preserving the 8 featured homepage slots (src/home/parts/bits.mjs is never edited).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { sliceSynthetic } from "../../tests/fixtures/scale-catalog.mjs";
import { cloneRepoInto, makeUniqueToolSvg, makeUniqueWebp, REPO_ROOT } from "./workspace.mjs";

const q = JSON.stringify;

const DRAWER_ACCEPTS = {
  audio: ["audio/*,video/*", "Choose a recording", "Audio or video"],
  video: ["video/*", "Choose a video", "Short video"],
  image: ["image/*", "Choose a photo", "JPG, PNG or WebP"],
  pdf: ["application/pdf", "Choose a PDF", "PDF"],
  text: ["text/plain,.md", "Choose a text file", "TXT or Markdown"],
  docs: ["text/plain,.md,application/pdf", "Choose a document", "TXT, Markdown or PDF"],
};

const SAMPLE_FROM = { audio: "clean-audio", video: "edit-video", image: "cutout" };

function insertBefore(file, anchor, text, { optional = false } = {}) {
  if (!existsSync(file)) {
    if (optional) return false;
    throw new Error(`Missing file for anchor edit: ${file}`);
  }
  const src = readFileSync(file, "utf8");
  const idx = src.indexOf(anchor);
  if (idx === -1) {
    if (optional) return false;
    throw new Error(`Anchor not found in ${file}: ${JSON.stringify(anchor)}`);
  }
  if (src.indexOf(anchor, idx + 1) !== -1) {
    throw new Error(`Anchor not unique in ${file}: ${JSON.stringify(anchor)}`);
  }
  writeFileSync(file, src.slice(0, idx) + text + src.slice(idx));
  return true;
}

function insertAfter(file, anchor, text, { optional = false } = {}) {
  if (!existsSync(file)) {
    if (optional) return false;
    throw new Error(`Missing file for anchor edit: ${file}`);
  }
  const src = readFileSync(file, "utf8");
  const idx = src.indexOf(anchor);
  if (idx === -1) {
    if (optional) return false;
    throw new Error(`Anchor not found in ${file}: ${JSON.stringify(anchor)}`);
  }
  if (src.indexOf(anchor, idx + 1) !== -1) {
    throw new Error(`Anchor not unique in ${file}: ${JSON.stringify(anchor)}`);
  }
  const at = idx + anchor.length;
  writeFileSync(file, src.slice(0, at) + text + src.slice(at));
  return true;
}

function runCmd(cwd, cmd, args) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 40 * 1024 * 1024,
  });
  return {
    status: r.status,
    ms: Math.round(performance.now() - t0),
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  };
}

function filterSiblingHints(hint, activeSnakes) {
  const sentences = hint.match(/[^.!?]+[.!?]/g) || [];
  return sentences
    .filter((s) => {
      const m = s.match(/\buse ([a-z][a-z0-9_]+)\./);
      return !m || activeSnakes.has(m[1]);
    })
    .join(" ")
    .trim();
}

export function readLiveCatalogIds(dir) {
  const src = readFileSync(join(dir, "src/website.js"), "utf8");
  const block = src.match(/export const websiteApps = Object\.freeze\(\{([\s\S]*?)\}\);/);
  if (!block) return [];
  const ids = [];
  for (const m of block[1].matchAll(/^\s*(?:"([^"]+)"|([a-z][a-z0-9-]*))\s*:/gm)) {
    ids.push(m[1] || m[2]);
  }
  return ids;
}

export function materializeScale(destDir, targetTotal, {
  repoRoot = REPO_ROOT,
  buildSearchModel = true,
  buildUi = true,
  reuseClone = false,
} = {}) {
  const timings = {};
  if (!reuseClone) {
    const tClone = performance.now();
    cloneRepoInto(destDir, { repoRoot });
    timings.cloneMs = Math.round(performance.now() - tClone);
  } else {
    timings.cloneMs = 0;
  }

  const liveIds = readLiveCatalogIds(destDir);
  const resolvedTotal = targetTotal === "current" ? liveIds.length : Number(targetTotal);
  const synthetic = sliceSynthetic(resolvedTotal, liveIds);

  const liveSnakes = new Set(liveIds.map((id) => (
    id === "voice" ? "read_aloud" : id === "transcribe" ? "transcribe_audio" : id.replaceAll("-", "_")
  )));
  const activeIds = new Set([...liveIds, ...synthetic.map((t) => t.id)]);
  const activeSnakes = new Set([...liveSnakes, ...synthetic.map((t) => t.snake)]);

  if (synthetic.length > 0) {
    const tWire = performance.now();
    const discSetsSrc = readFileSync(join(destDir, "tests/discovery-sets.mjs"), "utf8");
    const discSetNames = [...discSetsSrc.matchAll(/^\s*(?:"([^"]+)"|([a-z0-9-]+)):\s*\{/gm)].map((m) => m[1] || m[2]);

    let downloadSizes = "";
    let drawerEntries = "";
    let studioNeeds = "";
    let exampleCases = "";
    let guideEntries = "";
    let examplePrompts = "";
    let mcpDrawerTools = "";
    let websiteAppEntries = "";
    let websiteIntroEntries = "";
    let editionIds = "";
    let modelStorageMB = "";
    let libraryFeatured = "";
    let eventChecks = "";
    let catalogTestCalls = "";
    let mcpSmokeDrawers = "";
    let mcpClientTabs = "";
    let mcpClientPrompts = "";
    let modelBenchTools = "";
    let embeddedCalls = "";
    let embeddedSaves = "";
    let toolMetricsEntries = "";
    const textCapableIds = [];
    const textCapableTitles = [];

    mkdirSync(join(destDir, "public/art/tools"), { recursive: true });
    mkdirSync(join(destDir, "public/art/flat"), { recursive: true });
    mkdirSync(join(destDir, "art/tools"), { recursive: true });

    for (const t of synthetic) {
      const [accept, pick, formats] = DRAWER_ACCEPTS[t.accepts];
      const related = activeIds.has(t.related) ? t.related : "cutout";
      const secondRelated = related === "cutout" ? "upscale" : "cutout";
      const video = t.category === "Video";
      const borrowed = SAMPLE_FROM[t.accepts];
      const sib = filterSiblingHints(t.siblingHint, activeSnakes);
      const descPrefix = [t.does, sib].filter(Boolean).join(" ") + " ";

      writeFileSync(
        join(destDir, `src/tools/${t.id}.js`),
        `import { actions, editor, el } from "./controls.js";\n` +
        `const TEXT = /\\.(txt|md|markdown|csv|srt|vtt)$/i;\n` +
        `export async function run(ctx, files) {\n` +
        `  const file = files[0];\n` +
        `  ctx.status("Reading the file…");\n` +
        `  const text = file.type.startsWith("text/") || TEXT.test(file.name) ? (await file.text()).slice(0, 4000) : "";\n` +
        `  ctx.signal.throwIfAborted();\n` +
        `  const lines = [${q("Result for " + t.title + ".")}, "Input: " + (file.type || "unknown") + ", " + file.size + " bytes"];\n` +
        `  if (text) lines.push("", text);\n` +
        `  ctx.measure?.(${q(t.snake + "_results")}, 1, 0);\n` +
        `  const area = editor(lines.join("\\n"), "Review result");\n` +
        `  const { bar } = actions(ctx, area, ctx.tool.id);\n` +
        `  ctx.show(el("div", "note", ${q(t.title + " completed locally.")}), area, bar);\n` +
        `}\n`,
      );

      const r = (t.id.length * 7) % 24 - 12;
      writeFileSync(
        join(destDir, `art/tools/${t.id}.svgfrag`),
        `<g transform="rotate(${r} 60 58)"><rect x="26" y="26" width="68" height="64" rx="14" fill="url(#main)"/></g><circle cx="84" cy="84" r="14" fill="url(#accent)"/>\n`,
      );
      writeFileSync(join(destDir, `public/art/${t.id}.webp`), makeUniqueWebp(t.id, repoRoot));
      writeFileSync(join(destDir, `public/art/tools/${t.id}.svg`), makeUniqueToolSvg(t.id, t.title));
      writeFileSync(join(destDir, `public/art/flat/${t.id}.svg`), makeUniqueToolSvg(t.id, t.title));

      for (const set of discSetNames) {
        writeFileSync(join(destDir, `tests/${set}/${t.id}.json`), JSON.stringify(t.trainQueries, null, 2) + "\n");
      }

      writeFileSync(
        join(destDir, `scripts/bench/references/${t.id}.json`),
        JSON.stringify({ tool: t.id, seed: 1, cases: [{ name: "sample", score: 1 }] }, null, 2) + "\n",
      );

      downloadSizes += `  ${q(t.id)}: ${q(t.mb + " MB")},\n`;
      drawerEntries += `  {\n    ...drawer({\n` +
        `      id: ${q(t.id)},\n      name: ${q(t.title)},\n      category: ${q(t.category)},\n` +
        `      model: ${q(t.model)},\n      tagline: ${q(t.does)},\n      keywords: ${q(t.keywords)},\n` +
        `      examplePrompt: ${q(t.example)},\n      accept: ${q(accept)},\n      pick: ${q(pick)},\n` +
        `      formats: ${q(formats)},\n    }),\n  },\n`;
      studioNeeds += `  ${q(t.id)}: {\n` +
        `    open: async (ctx, files) => (await import("./${t.id}.js")).run(ctx, files),${video ? '\n    supported: canEditVideo, verb: "edit",' : ""}\n  },\n`;
      exampleCases += borrowed
        ? `  if (id === ${q(t.id)}) return examples(${q(borrowed)}, ctx);\n`
        : `  if (id === ${q(t.id)}) return [new File(["Sample text for ${t.title}."], "Example.txt", { type: "text/plain" })];\n`;
      guideEntries += `  ${q(t.id)}: {\n` +
        `    summary: ${q(t.does + " No account, and your file stays on your device.")},\n` +
        `    input: ${q(formats)},\n` +
        `    output: ${q(t.category === "Images" ? "PNG file" : t.category === "Audio" ? "WAV file" : t.category === "Video" ? "MP4 file" : "TXT or JSON file")},\n` +
        `    limit: ${q(t.limit)},\n` +
        `    linkText: ${q(t.title)},\n` +
        `    title: ${q(t.title + " | " + t.does.replace(/\.$/, ""))},\n` +
        `    description: ${q(t.does + " Review the result and save a copy on your device.")},\n` +
        `    heading: ${q("How to use " + t.title)},\n` +
        `    steps: ["Choose a file or try the sample.", "Review the result.", "Save a copy on your device."],\n` +
        `    question: "What should I check?",\n` +
        `    answer: "Inspect the exported file before sharing.",\n` +
        `    related: [${q(related)}, ${q(secondRelated)}],\n` +
        `  },\n`;
      examplePrompts += `  ${q(t.id)}: ${q(t.example.replace(/[.!?]$/, "") + " and save the result.")},\n`;
      mcpDrawerTools += `  drawerTool(${q(t.snake)}, ${q(descPrefix)} + panelCall(${q(t.inputLabel)}) + ${q(" " + t.limit)}${t.text ? ', "Optional text already in chat. Omit for private work."' : ""}),\n`;
      websiteAppEntries += `  ${q(t.id)}: ${q(t.title)},\n`;
      websiteIntroEntries += `  ${q(t.id)}: ${q(t.does)},\n`;
      editionIds += `  ${q(t.id)},\n`;
      modelStorageMB += `  ${q(t.id)}: ${t.mb},\n`;
      libraryFeatured += `  ${q(t.id)}: [${q(t.does.replace(/\.$/, ""))}, ${q(t.category)}],\n`;
      eventChecks += `    ${q(t.snake + "_results")},\n`;
      catalogTestCalls += `  ${t.snake}: ${q(t.id)},\n`;
      mcpSmokeDrawers += `  { name: ${q(t.snake)}, tab: ${q(t.id)}${t.text ? ', fields: ["text"]' : ""} },\n`;
      mcpClientTabs += `  ${t.snake}: ${q(t.id)},\n`;
      mcpClientPrompts += `  ${q(t.id)}: ${q(t.example)},\n`;
      modelBenchTools += `    ${q(t.id)}: ${q(t.model)},\n`;
      embeddedCalls += `  [${q(t.snake)}, ${q(t.id)}, ${q(t.title)}, ${q(t.text ? "Continue" : pick)}${t.text ? ', { text: "A short note from chat." }' : ""}],\n`;
      embeddedSaves += `        ${q(t.id)}: "Save TXT",\n`;
      toolMetricsEntries += `  ${q(t.id)}: { todo: true, tasks: [], reference: ${q("scripts/bench/references/" + t.id + ".json")}, thresholds: {} },\n`;

      if (t.text) {
        textCapableIds.push(t.id);
        textCapableTitles.push(t.title);
      }
    }

    insertAfter(join(destDir, "src/tools/drawers.js"), "export const DOWNLOAD_SIZE = Object.freeze({\n", downloadSizes);
    insertBefore(join(destDir, "src/tools/drawers.js"), '  {\n    ...drawer({\n      id: "upscale",', drawerEntries);
    insertAfter(join(destDir, "src/tools/studio.js"), "export const needs = {\n", studioNeeds);
    insertAfter(join(destDir, "src/tools/examples.js"), "export async function examples(id, ctx) {\n", exampleCases);
    insertAfter(join(destDir, "src/guides.js"), "export const guides = {\n", guideEntries);
    insertAfter(join(destDir, "src/examples.js"), "export const examples = {\n", examplePrompts);
    insertBefore(join(destDir, "src/worker/mcp.js"), "];\n\n// Every call tools/call accepts.", mcpDrawerTools);
    insertBefore(join(destDir, "src/website.js"), "});\n\n// The line under a tool's name", websiteAppEntries);
    insertBefore(join(destDir, "src/website.js"), "});\n\n// The catalog describes each tool", websiteIntroEntries);
    insertBefore(join(destDir, "src/edition.js"), "];\nexport const directoryBuild", editionIds, { optional: true });
    insertAfter(join(destDir, "src/tools/model-storage.js"), "export const downloadMB = {\n", modelStorageMB);
    insertBefore(join(destDir, "src/ui/library.js"), "};\n\nexport function library(", libraryFeatured, { optional: true });
    insertAfter(join(destDir, "src/worker/event-schema.js"), "  check: [\n", eventChecks, { optional: true });
    insertBefore(join(destDir, "tests/catalog.test.mjs"), '};\n\ntest("each live tool has one direct MCP call', catalogTestCalls, { optional: true });
    insertBefore(join(destDir, "tests/mcp-smoke.mjs"), "];\nconst DRAWERS = [", mcpSmokeDrawers, { optional: true });
    insertBefore(join(destDir, "tests/mcp-client.mjs"), "};\nconst prompts = {", mcpClientTabs, { optional: true });
    insertAfter(join(destDir, "tests/mcp-client.mjs"), "const prompts = {\n", mcpClientPrompts, { optional: true });
    insertAfter(join(destDir, "tests/model-bench.test.mjs"), "  assert.deepEqual(tools, {\n", modelBenchTools, { optional: true });
    insertAfter(join(destDir, "tests/qa/embedded.spec.mjs"), "const calls = [\n", embeddedCalls, { optional: true });
    insertAfter(join(destDir, "tests/qa/embedded.spec.mjs"), "      const save = {\n", embeddedSaves, { optional: true });
    insertAfter(join(destDir, "scripts/bench/tool-metrics.mjs"), "export const TOOL_METRICS = {\n", toolMetricsEntries, { optional: true });

    // Wire TEXT_CAPABLE_TOOL_IDS resiliently whether it is single-line `new Set()` or multi-line `new Set([\n])`.
    if (textCapableIds.length > 0) {
      const mcpPath = join(destDir, "src/worker/mcp.js");
      let mcpSrc = readFileSync(mcpPath, "utf8");
      if (/const TEXT_CAPABLE_TOOL_IDS = new Set\(\s*(?:\[\s*\])?\s*\);/.test(mcpSrc)) {
        mcpSrc = mcpSrc.replace(
          /const TEXT_CAPABLE_TOOL_IDS = new Set\(\s*(?:\[\s*\])?\s*\);/,
          `const TEXT_CAPABLE_TOOL_IDS = new Set(${JSON.stringify(textCapableIds)});`,
        );
      }
      if (mcpSrc.includes('"Optional text already in chat for Text to Speech.')) {
        mcpSrc = mcpSrc.replace(
          '"Optional text already in chat for Text to Speech.',
          `"Optional text already in chat for ${textCapableTitles.join(", ")}, Text to Speech.`,
        );
      }
      writeFileSync(mcpPath, mcpSrc);
    }

    timings.wireMs = Math.round(performance.now() - tWire);
  } else {
    timings.wireMs = 0;
  }

  if (buildSearchModel) {
    const sm = runCmd(destDir, process.execPath, ["scripts/build-search-model.mjs"]);
    timings.buildSearchModelMs = sm.ms;
    timings.buildSearchModelExit = sm.status;
    if (sm.status !== 0) {
      throw new Error(`build-search-model failed at N=${resolvedTotal}: ${sm.stderr || sm.stdout}`);
    }
  }

  if (buildUi) {
    const g = runCmd(destDir, "bun", ["build", "src/guides.js", "--target=browser", "--minify", "--outdir=dist"]);
    if (g.status !== 0) throw new Error(`guides build failed at N=${resolvedTotal}: ${g.stderr || g.stdout}`);
    const ui = runCmd(destDir, "bun", ["scripts/build-html.mjs"]);
    timings.buildGuidesMs = g.ms;
    timings.buildUiMs = ui.ms;
    timings.buildTotalUiMs = g.ms + ui.ms;
    timings.buildUiExit = ui.status;
    if (ui.status !== 0) {
      throw new Error(`build-html failed at N=${resolvedTotal}: ${ui.stderr || ui.stdout}`);
    }
  }

  return {
    scale: targetTotal,
    catalogTotal: resolvedTotal,
    baseCount: liveIds.length,
    added: synthetic.length,
    liveIds,
    timings,
  };
}
