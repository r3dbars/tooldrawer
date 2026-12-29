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
  any: ["*/*", "Choose a file", "Any file"],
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
  const cliCol = o.cli ? "`" + o.id + "`" : "none";
  add("AGENTS.md", "before", "\nA command's code is",
    "| " + o.title.replaceAll("|", "&#124;") + " | `" + o.id + "` | `" + o.snake + "` | " + cliCol + " | `src/tools/" + o.id + ".js` |\n", "tool index");
  add("scripts/check-fast.mjs", "after", "export const PANELS = {\n",
    `  ${q(o.id)}: ${q("src/tools/" + o.id + ".js")},\n`, "fast-check panel map");

  files.push({ file: `src/tools/${o.id}.js`, content: t.runModule(o), why: "placeholder run code" });
  files.push({ file: `art/tools/${o.id}.svgfrag`, content: t.glyph(o), why: "icon source stub" });
  files.push({ file: `public/art/flat/${o.id}.svg`, content: t.flatIcon(o), why: "flat icon stub" });
  files.push({ file: `public/art/tools/${o.id}.svg`, content: t.toolArt(o), why: "directory and switcher SVG stub" });
  files.push({ file: `public/art/${o.id}.webp`, content: t.starterWebp(o), why: "starter 360x360 VP8X WebP icon" });
  files.push({ file: `tests/queries/${o.id}.json`, content: t.phrases(o, "queries"), why: "discovery phrases (starter)" });
  // Every other discovery set needs ten phrases per live tool too.
  for (const set of Object.keys(DISCOVERY_SETS).filter(s => s !== "queries"))
    files.push({ file: `tests/${set}/${o.id}.json`, content: t.phrases(o, set), why: `${set} phrases (starter)` });

  const draft = o.file && t.fileGuide(o.file);
  const [accept, pick, formats] = draft ? [draft.accept, draft.pick, draft.formats] : DRAWER_ACCEPTS[o.accepts];
  // wireSize comes from scaffold.mjs --origins, which measures the pinned files and
  // writes downloadMB and the model note itself.
  const downloadSize = o.noDownload
    ? "No download needed"
    : o.downloadMb
      ? `${Math.round(o.downloadMb)} MB`
      : o.wireSize ?? "TODO";
  const downloadComment = downloadSize === "TODO"
    ? `  // ${todo}: the honest wire size of its pinned files (raw bytes until mirrored, gzip/compact only when mirrored), here and in downloadMB in src/tools/model-storage.js. Without a model write "No download needed".\n`
    : "";
  add("src/tools/drawers.js", "after", "export const DOWNLOAD_SIZE = Object.freeze({\n",
    `${downloadComment}  ${q(o.id)}: ${q(downloadSize)},\n`, "download size");
  if (o.downloadMb) {
    add("src/tools/model-storage.js", "after", "export const downloadMB = {\n",
      `  ${q(o.id)}: ${o.downloadMb},\n`, "model download size");
    const repoNote = o.repo ? "" : `  // ${todo}: set the Hugging Face repo and wire cache deletion.\n`;
    add("src/ui/model-note.js", "after", "export const models = {\n",
      `${repoNote}  ${q(o.id)}: { name: ${q(o.model)}, repo: ${q(o.repo || "models?search=" + o.id)} },\n`, "website model note");
  }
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
  // A video tool gets the codec check and an honest no-op leftovers hook until it writes OPFS files.
  const video = o.category === "Video";
  add("src/tools/studio.js", "after", "export const needs = {\n",
    `${video ? `  // ${todo}: wire leftovers cleanup if this video tool writes to private storage.\n` : ""}  ${q(o.id)}: {
    open: async (ctx, files) => (await import("./${o.id}.js")).run(ctx, files),${video ? `\n    supported: canEditVideo, verb: "edit", leftovers: [${q(o.id)}, async () => {}],` : ""}
  },
`, "needs");
  const sample = draft
    ? `  // ${todo}: provide a tested sample that meets the file contract.\n  if (id === ${q(o.id)}) throw Error(${q("Sample pending. " + pick + ".")});\n`
    : borrowed
    ? `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return examples(${q(borrowed)}, ctx);\n`
    : `  // ${todo}: give the tool its own sample that shows the real result.\n  if (id === ${q(o.id)}) return [new File([${q(sampleText)}], "Example.txt", { type: "text/plain" })];\n`;
  add("src/tools/examples.js", "after", "export async function examples(id, ctx) {\n", sample, "built-in sample");
  if (o.license) {
    add("src/guides.js", "after", "const LICENSES = {\n", `  ${q(o.id)}: ${q(o.license)},\n`, "model license");
  }
  if (draft) {
    const related = { audio: ["clean-audio", "transcribe"], video: ["edit-video", "add-captions"],
      image: ["cutout", "upscale"] }[o.accepts] ?? ["transcribe", "voice"];
    const guide = { ...draft.guide, related };
    const lines = Object.entries(guide).map(([name, value]) => `    ${name}: ${q(value)},`);
    add("src/guides.js", "after", "export const guides = {\n",
      `  // ${todo}: verify the search draft against the reopened export.\n  ${q(o.id)}: {\n${lines.join("\n")}\n  },\n`, "guide entry");
  } else add("src/guides.js", "after", "export const guides = {\n",
    `  // ${todo}: write the guide from the person's sentence: input, result, how to check it, what they keep.${o.license ? "" : " Add the model's license to LICENSES above."}
  ${q(o.id)}: {
    summary: ${q(o.does + " No account, and your file stays on your device.")},
    input: ${q(formats)},
    output: "TXT placeholder result",
    limit: ${q(o.limit || "Placeholder. Say what the model can miss and how to check it.")},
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
    `  ${q(o.id)}: ${q(draft ? o.example : o.example.replace(/[.!?]$/, "") + " and save the result for review.")},\n`, "example prompt");
  add("src/worker/mcp.js", "before", "];\n\n// Every call tools/call accepts.",
    `  // ${todo}: verify sibling pointers with npm run tools:grade -- -v and refine limits once the real model is wired.
  ${t.mcpDrawerTool(o)}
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
export const derivedFiles = () => [];
