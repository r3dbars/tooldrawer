// What the generator changes for one tool. Each edit inserts `text` right
// before or after a stable `anchor` that must occur exactly once in `file`.
// --remove deletes the same text again, so keep every fragment unique to the tool.
// A `count` edit instead adds one to the single number its pattern captures
// (and --remove subtracts one), for tests that pin how many tools exist.
import * as t from "./templates.mjs";

// The guide page needs at least two related tools (tests/qa/design/nojs.spec.mjs).
// Drawer inputs: [accept, pick, formats].
export const DRAWER_ACCEPTS = {
  audio: ["audio/*,video/*", "Choose a recording", "Audio or video"],
  video: ["video/*", "Choose a video", "Short video"],
  image: ["image/*", "Choose a photo", "JPG, PNG or WebP"],
  pdf: ["application/pdf", "Choose a PDF", "PDF"],
  text: ["text/plain,.md", "Choose a text file", "TXT or Markdown"],
  docs: ["text/plain,.md,application/pdf", "Choose a document", "TXT, Markdown or PDF"],
};
// Workflow inputs name a key of `types` in src/tools/workflow-list.js.
export const WORKFLOW_TYPES = ["docs", "receipts", "audio", "photos", "photo", "scans", "forms", "csv", "list", "subs"];
export const WORKFLOW_ALIASES = { video: "audio", image: "photos", pdf: "scans", text: "docs" };
// Which built-in sample a new tool borrows until it has its own.
const SAMPLE_FROM = { audio: "clip", video: "clip", image: "cutout", pdf: "charts", photos: "cutout", photo: "cutout", scans: "extract", forms: "extract" };

const q = JSON.stringify;

export function plan(o) {
  const todo = t.marker(o.id);
  const edits = [];
  const files = [];
  const add = (file, where, anchor, text, why) => edits.push({ file, where, anchor, text, why });
  const sampleText = "A red kite flew over the harbor. The boats looked like paper folded into the blue.";
  const borrowed = SAMPLE_FROM[o.accepts];

  files.push({ file: `src/tools/${o.id}.js`, content: t.runModule(o), why: "placeholder run code" });
  files.push({ file: `art/tools/${o.id}.svgfrag`, content: t.glyph(o), why: "icon source stub" });
  files.push({ file: `public/art/flat/${o.id}.svg`, content: t.flatIcon(o), why: "flat icon stub" });
  files.push({ file: `tests/queries/${o.id}.json`, content: t.phrases(o, false), why: "discovery phrases (placeholders)" });
  // Every discovery set in tests/discovery-bench.mjs needs ten phrases per live tool.
  for (const set of ["holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-3", "adversarial", "holdout-v3", "adversarial-v2", "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9"])
    files.push({ file: `tests/${set}/${o.id}.json`, content: t.phrases(o, true), why: `${set} phrases (placeholders)` });

  if (o.kind === "drawer") {
    const [accept, pick, formats] = DRAWER_ACCEPTS[o.accepts];
    add("src/tools/drawers.js", "before", "  ...workflows,\n",
      `  // ${todo}: set the model name and keywords; add size (and visual: true for a visual model) once chosen.
  drawer({
    id: ${q(o.id)},
    name: ${q(o.title)},
    category: ${q(o.category)},
    model: ${q(o.model)},
    tagline: ${q(o.does)},
    keywords: ${q(o.keywords)},
    examplePrompt: ${q(o.example)},
    accept: ${q(accept)},
    pick: ${q(pick)},
    formats: ${q(formats)},
  }),
`, "declaration");
    add("src/tools/studio.js", "before", "        default:\n          return (await import(\"./documents.js\")).documentTool(ctx, files);",
      `        case ${q(o.id)}: return (await import("./${o.id}.js")).run(ctx, files);\n`, "run route");
    const sample = borrowed
      ? `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return examples(${q(borrowed)}, ctx);\n`
      : `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return [new File([${q(sampleText)}], "Example.txt", { type: "text/plain" })];\n`;
    add("src/tools/examples.js", "after", "export async function examples(id, ctx) {\n", sample, "built-in sample");
    add("src/guides.js", "after", "  ...workflowGuides,\n",
      `  // ${todo}: write the guide from the person's sentence: input, result, how to check it, what they keep.
  ${q(o.id)}: {
    input: ${q(formats)},
    output: "TXT placeholder result",
    limit: "Placeholder. Say what the model can miss and how to check it.",
    linkText: ${q(o.title)},
    title: ${q(o.title + " | " + o.does.replace(/\.$/, ""))},
    description: ${q(o.does + " Review the result and save a copy on your device.")},
    heading: ${q("How to use " + o.title)},
    steps: [
      "Choose a file or try the sample.",
      "Review the result.",
      "Save a copy on your device.",
    ],
    question: "What should I check?",
    answer: "Placeholder. Say what the person should check before using the result.",
    related: [${q(o.related)}, ${q(o.related === "extract" ? "redact" : "extract")}],
  },
`, "guide entry");
    add("src/examples.js", "after", "  ...Object.fromEntries(workflows.map(t=>[t.id,t.examplePrompt])),\n",
      `  ${q(o.id)}: ${q(o.example.replace(/[.!?]$/, "") + " and save the result for review.")},\n`, "example prompt");
    add("src/worker/index.js", "before", "];\n\n// Every call tools/call accepts.",
      `  // ${todo}: say what the person gets, name every confusable sibling as \"For <case> use <call>.\" in its own sentence, and end with a real limit. npm run tools:grade scores it (docs/tool-grading.md).
  drawerTool(${q(o.snake)}, ${q(o.does + " ")} + panelCall(\"a file\") + \" Check the result before sharing.\"${o.text ? ", \"Optional text already in chat. Omit for private work.\"" : ""}),
`, "MCP drawer tool");
    add("tests/qa/embedded.spec.mjs", "after", "const calls = [\n",
      `  [${q(o.snake)}, ${q(o.id)}, ${q(o.title)}, ${q(o.text ? "Continue" : pick)}${o.text ? ", { text: \"A short note from chat.\" }" : ""}],\n`, "embedded calls");
    add("tests/qa/embedded.spec.mjs", "after", "      const save = {\n", `        ${q(o.id)}: "Save TXT",\n`, "embedded save label");
    files.push({ file: `tests/qa/${o.id}.spec.mjs`, content: t.drawerSpec(o), why: "starter QA spec" });
  } else {
    add("src/tools/workflow-list.js", "before", "\n];\n",
      `
  // ${todo}: set the model name and keywords once chosen.
  workflow({
    id: ${q(o.id)},
    name: ${q(o.title)},
    category: ${q(o.category)},
    model: ${q(o.model)},
    relatedTool: ${q(o.related)},
    type: ${q(o.accepts)},
    tagline: ${q(o.does)},
    keywords: ${q(o.keywords)},
    examplePrompt: ${q(o.example)},
  }),`, "declaration");
    add("src/tools/workflows.js", "after", "const RUNNERS = {\n",
      `  ${q(o.id)}: async (ctx, files) => (await import("./${o.id}.js")).run(ctx, files),\n`, "run route");
    const sample = borrowed
      ? `  // ${todo}: give the tool its own sample that shows the real result.\n  ${q(o.id)}: (ctx) => examples(${q(borrowed)}, ctx),\n`
      : `  // ${todo}: give the tool its own sample that shows the real result.\n  ${q(o.id)}: () => [text(${q(sampleText)})],\n`;
    add("src/tools/workflows.js", "after", "const SAMPLES = {\n", sample, "built-in sample");
    add("src/workflow-guides.js", "after", "const instructions = {\n",
      `  // ${todo}: [what the person does, what they keep, the limit]. The limit also ends the MCP description.
  ${q(o.id)}: [
    "Review the placeholder result.",
    "TXT placeholder result",
    "Placeholder. Say what the model can miss and how to check it.",
  ],
`, "guide entry");
    edits.push({ file: "tests/workflows.test.mjs", count: /assert\.equal\(workflows\.length, (\d+)\);/, why: "workflow count" });
    add("tests/qa/workflows.spec.mjs", "after", "    switch (tool.id) {\n",
      `      // ${todo}: check the real result and the saved file's contents.
      case ${q(o.id)}:
        expect(await txt()).toContain(${q("Placeholder result for " + o.title)});
        break;
`, "QA case");
  }

  if (o.wasm) add("src/tools/studio.js", "after", "if (!tool.visual && ![", `${q(o.id)}, `, "WebAssembly guard (canOpen)");
  if (o.text) {
    add("src/tools/studio.js", "before", "].includes(tool.id) || TEXT_SAMPLE_IDS.has(tool.id)", `, ${q(o.id)}`, "paste field");
    add("src/tools/studio.js", "after", "    const [hint, action] = {\n", `      ${q(o.id)}: ["Or paste the text…", "Continue"],\n`, "paste hint");
    add("src/worker/index.js", "after", "const TEXT_CAPABLE_TOOL_IDS = new Set([", `${q(o.id)}, `, "TEXT_CAPABLE_TOOL_IDS");
    add("src/worker/index.js", "after", "\"Optional text already in chat for ", `${o.title}, `, "open_tool text description");
    add("src/ui/host-input.js", "after", "const acceptsText = [", `${q(o.id)}, `, "acceptsText");
  }

  add("src/worker/observability.js", "after", "  check: [\n", `    ${q(o.snake + "_results")},\n`, "quality check name");
  files.push({ file: `scripts/bench/references/${o.id}.json`, content: t.referenceStub(o), why: "quality metric reference stub" });
  add("scripts/bench/tool-metrics.mjs", "after", "export const TOOL_METRICS = {\n",
    `  // ${todo}: build the reference fixture, add a bench task in scripts/bench/run.mjs, then set tasks and thresholds.
  ${q(o.id)}: { todo: true, tasks: [], reference: ${q("scripts/bench/references/" + o.id + ".json")}, thresholds: {} },
`, "quality metric slot");
  add("src/ui/atelier/icons.json", "after", "{\n", `  ${q(o.id)}: ${q(t.atelierIcon)},\n`, "site search icon stub");
  add("tests/catalog.test.mjs", "before", "};\n\ntest(\"each live tool has one direct MCP call",
    `  ${o.snake}: ${q(o.id)},\n`, "catalog calls");
  add("tests/mcp-smoke.mjs", "before", "];\nconst DRAWERS = [",
    `  { name: ${q(o.snake)}, tab: ${q(o.id)}${o.text ? ", fields: [\"text\"]" : ""} },\n`, "FILE_DRAWERS");
  add("tests/mcp-client.mjs", "before", "};\n// These exercise ToolDrawer discovery",
    `  ${o.snake}: ${q(o.id)},\n`, "MCP client tabs");
  add("tests/mcp-client.mjs", "after", "const prompts = {\n", `  ${q(o.id)}: ${q(o.example)},\n`, "MCP client prompts");
  add("tests/model-bench.test.mjs", "after", "  assert.deepEqual(tools, {\n", `    ${q(o.id)}: ${q(o.model)},\n`, "benchmark inventory");

  return { edits, files };
}

// Files that only exist after later steps the author runs. --remove deletes them too.
export const derivedFiles = (id) => [`public/art/${id}.webp`, `public/art/grid/${id}.webp`];
