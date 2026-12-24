// What the generator changes for one tool. Each edit inserts `text` right
// before or after a stable `anchor` that must occur exactly once in `file`.
// --remove deletes the same text again, so keep every fragment unique to the tool.
import { DISCOVERY_SETS } from "../../tests/discovery-sets.mjs";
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
// Which built-in sample a new tool borrows until it has its own.
const SAMPLE_FROM = { audio: "clean-audio", video: "edit-video", image: "cutout" };

const q = JSON.stringify;

export function plan(o) {
  const todo = t.marker(o.id);
  const edits = [];
  const files = [];
  const add = (file, where, anchor, text, why) => edits.push({ file, where, anchor, text, why });
  const sampleText = "A red kite flew over the harbor. The boats looked like paper folded into the blue.";
  const borrowed = SAMPLE_FROM[o.accepts];
  add("AGENTS.md", "before", "\nA command's code is",
    "| " + o.title.replaceAll("|", "&#124;") + " | `" + o.id + "` | `" + o.snake + "` | `" + o.id + "` | `src/tools/" + o.id + ".js` |\n", "tool index");

  files.push({ file: `src/tools/${o.id}.js`, content: t.runModule(o), why: "placeholder run code" });
  files.push({ file: `art/tools/${o.id}.svgfrag`, content: t.glyph(o), why: "icon source stub" });
  files.push({ file: `public/art/flat/${o.id}.svg`, content: t.flatIcon(o), why: "flat icon stub" });
  files.push({ file: `tests/queries/${o.id}.json`, content: t.phrases(o, false), why: "discovery phrases (placeholders)" });
  // Every other discovery set needs ten phrases per live tool too.
  for (const set of Object.keys(DISCOVERY_SETS).filter(s => s !== "queries"))
    files.push({ file: `tests/${set}/${o.id}.json`, content: t.phrases(o, true), why: `${set} phrases (placeholders)` });

  const [accept, pick, formats] = DRAWER_ACCEPTS[o.accepts];
  add("src/tools/drawers.js", "after", "export const DOWNLOAD_SIZE = Object.freeze({\n",
    `  // ${todo}: the honest wire size of its pinned files (raw bytes until mirrored, gzip/compact only when mirrored), here and in downloadMB in src/tools/model-storage.js. Without a model write "No download needed".
  ${q(o.id)}: "TODO",
`, "download size");
  add("src/tools/drawers.js", "before", "  {\n    ...drawer({\n      id: \"upscale\",",
    `  // ${todo}: set the model name and keywords.
  {
    ...drawer({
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
  },
`, "declaration");
  // A video tool gets the codec check now. Only its author knows where it keeps a finished video.
  const video = o.category === "Video";
  add("src/tools/studio.js", "after", "export const needs = {\n",
    `${video ? `  // ${todo}: add leftovers, as the other video tools do.\n` : ""}  ${q(o.id)}: {
    open: async (ctx, files) => (await import("./${o.id}.js")).run(ctx, files),${video ? '\n    supported: canEditVideo, verb: "edit",' : ""}
  },
`, "needs");
  const sample = borrowed
    ? `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return examples(${q(borrowed)}, ctx);\n`
    : `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return [new File([${q(sampleText)}], "Example.txt", { type: "text/plain" })];\n`;
  add("src/tools/examples.js", "after", "export async function examples(id, ctx) {\n", sample, "built-in sample");
  add("src/guides.js", "after", "export const guides = {\n",
    `  // ${todo}: write the guide from the person's sentence: input, result, how to check it, what they keep. Add the model's license to LICENSES above.
  ${q(o.id)}: {
    summary: ${q(o.does + " No account, and your file stays on your device.")},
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
    related: [${q(o.related)}, ${q(o.related === "cutout" ? "upscale" : "cutout")}],
  },
`, "guide entry");
  add("src/examples.js", "after", "export const examples = {\n",
    `  ${q(o.id)}: ${q(o.example.replace(/[.!?]$/, "") + " and save the result for review.")},\n`, "example prompt");
  add("src/worker/mcp.js", "before", "];\n\n// Every call tools/call accepts.",
    `  // ${todo}: say what the person gets, name every confusable sibling as "For <case> use <call>." in its own sentence, and end with a real limit. npm run tools:grade scores it (docs/tool-grading.md).
  drawerTool(${q(o.snake)}, ${q(o.does + " ")} + panelCall("a file") + " Check the result before sharing."${o.text ? ", \"Optional text already in chat. Omit for private work.\"" : ""}),
`, "MCP drawer tool");
  add("tests/qa/embedded.spec.mjs", "after", "const calls = [\n",
    `  [${q(o.snake)}, ${q(o.id)}, ${q(o.title)}, ${q(o.text ? "Continue" : pick)}${o.text ? ", { text: \"A short note from chat.\" }" : ""}],\n`, "embedded calls");
  add("tests/qa/embedded.spec.mjs", "after", "      const save = {\n", `        ${q(o.id)}: "Save TXT",\n`, "embedded save label");
  files.push({ file: `tests/qa/${o.id}.spec.mjs`, content: t.drawerSpec(o), why: "starter QA spec" });

  if (o.text) {
    edits.push({
      file: "src/worker/mcp.js",
      kind: "set-item",
      anchor: "const TEXT_CAPABLE_TOOL_IDS = new Set(",
      value: o.id,
      text: `[${q(o.id)}]`,
      why: "TEXT_CAPABLE_TOOL_IDS",
    });
    edits.push({
      file: "src/worker/mcp.js",
      kind: "text-desc",
      anchor: "const OPEN_TOOL_TEXT_DESCRIPTION =\n",
      id: o.id,
      title: o.title,
      text: `${o.title}, `,
      why: "open_tool text description",
    });
  }

  add("src/worker/event-schema.js", "after", "  check: [\n", `    ${q(o.snake + "_results")},\n`, "quality check name");
  files.push({ file: `scripts/bench/references/${o.id}.json`, content: t.referenceStub(o), why: "quality metric reference stub" });
  add("scripts/bench/tool-metrics.mjs", "after", "export const TOOL_METRICS = {\n",
    `  // ${todo}: build the reference fixture, add a bench task to GROUPS in scripts/bench/tool-metrics.mjs, then set tasks and thresholds.
  ${q(o.id)}: { todo: true, tasks: [], reference: ${q("scripts/bench/references/" + o.id + ".json")}, thresholds: {} },
`, "quality metric slot");
  add("tests/catalog.test.mjs", "before", "};\n\ntest(\"each live tool has one direct MCP call",
    `  ${o.snake}: ${q(o.id)},\n`, "catalog calls");
  add("tests/mcp-smoke.mjs", "before", "];\nconst DRAWERS = [",
    `  { name: ${q(o.snake)}, tab: ${q(o.id)}${o.text ? ", fields: [\"text\"]" : ""} },\n`, "FILE_DRAWERS");
  add("tests/mcp-client.mjs", "before", "};\nconst prompts = {",
    `  ${o.snake}: ${q(o.id)},\n`, "MCP client tabs");
  add("tests/mcp-client.mjs", "after", "const prompts = {\n", `  ${q(o.id)}: ${q(o.example)},\n`, "MCP client prompts");
  add("tests/model-bench.test.mjs", "after", "  assert.deepEqual(tools, {\n", `    ${q(o.id)}: ${q(o.model)},\n`, "benchmark inventory");

  return { edits, files };
}

// Files that only exist after later steps the author runs. --remove deletes them too.
export const derivedFiles = (id) => [`public/art/${id}.webp`];
