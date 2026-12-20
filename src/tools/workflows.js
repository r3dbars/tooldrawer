import { assetBase, examples } from "./examples.js";
import { editSample, sampleRate } from "./edit-sample.js";
import { encodeWav } from "./encode-wav.js";
import { scanFiles } from "./local-vision.js";
import { textWorkflow, feedback } from "./workflow-text.js";
import { contacts, receipts } from "./workflow-tables.js";
import { audioWorkflow, subtitlesWorkflow } from "./workflow-audio.js";
import { images, forms, formSample, searchable } from "./workflow-images.js";
import { guardSteps, markStage, reportStep } from "./workflow-kit.js";
import { workflows, workflowSpecs, unknownWorkflow } from "./workflow-list.js";

// A plain message stays the same for people; code and status classify it.
const inputError = (message, code) => markStage(Object.assign(Error(message), { code }), "input_read");
const unavailable = (message, response) => markStage(Object.assign(Error(message), { status: response.status }), "input_read");

const text = (s, name = "Example.txt") => new File([s], name, { type: "text/plain" });
const estimateSample = () => [
  text("Installation included $250\nDelivery $40\nCleanup excluded", "North.txt"),
  text("Delivery included\nInstallation $300", "South.txt"),
];
// The built-in sample for each workflow, keyed by id. Every workflow in
// workflow-list.js needs one; the check below fails at load when one is missing.
const SAMPLES = {
  "edit-audio": async (ctx) => {
    const response = await fetch(assetBase + "/examples/heart.mp3", { signal: ctx.signal });
    if (!response.ok) throw unavailable("Sample unavailable. Choose a recording instead.", response);
    const [take] = await editSample(await response.arrayBuffer());
    return [new File([encodeWav([take], sampleRate)], "Lemons.wav", { type: "audio/wav" })];
  },
  "find-source": estimateSample,
  "compare-estimates": estimateSample,
  "private-copy": () => [
    text("Please contact Jordan at hello@example.com."),
    text("Follow up with hello@example.com on Friday.", "Reply.txt"),
  ],
  "support-ticket": () => [text("Open the account for test@example.com."), text("Error 409. Could not save.", "Save.txt")],
  "listening-queue": () => [text("A red kite flew over the harbor."), text("The sun was setting.", "Evening.txt")],
  "missing-receipts": () => [
    text("Date,Merchant,Amount\n12/11/2026,River Market,32.95\n12/12/2026,South Books,14.00", "Statement.csv"),
    text("River Market\n12/11/2026\nTotal $32.95"),
  ],
  "clean-contacts": () => [
    text(
      "Name,Email,City\nAlex Kim,alex@example.com,\nAlex K,alex@example.com,Dover\nRowan Hill,rowan@example.org,York",
      "Contacts.csv",
    ),
  ],
  feedback: () => [
    text(
      "My order arrived late.\nThe new price is too high.\nDelivery took a week.\nPlease reduce the subscription price.",
    ),
  ],
  "translate-subtitles": () => [
    text(
      "1\n00:00:00,000 --> 00:00:02,500\nHola, buenos días.\n\n2\n00:00:03,000 --> 00:00:05,000\nGracias por venir.",
      "Hola.srt",
    ),
  ],
  "fill-forms": async () => [await formSample()],
  "searchable-pdf": (ctx) => examples("extract", ctx),
  "find-screenshot": (ctx) => examples("extract", ctx),
  "blur-faces": async () => {
    const c = document.createElement("canvas");
    c.width = c.height = 400;
    const g = c.getContext("2d");
    function oval(x, y, w, h, color) {
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = "#a7bdc8";

    g.fillRect(0, 0, 400, 400);
    oval(200, 173, 123, 149, "#482919");
    oval(200, 202, 108, 136, "#efc5a3");
    for (const x of [153, 247]) {
      oval(x, 157, 32, 7, "#62351b");
      oval(x, 181, 23, 10, "#ffffff");
      oval(x, 181, 10, 10, "#352618");
      oval(x, 181, 6, 6, "#151213");
      oval(x - 4, 178, 3, 3, "#ffffff");
    }
    oval(200, 222, 12, 17, "#dca683");
    oval(200, 235, 20, 7, "#c28e71");
    oval(200, 237, 10, 4, "#de9f7f");
    oval(200, 274, 38, 12, "#b65b49");
    oval(200, 268, 35, 6, "#fff9ee");
    return [new File([await new Promise((r) => c.toBlob(r))], "Portrait.png", { type: "image/png" })];
  },
  "product-photos": (ctx) => examples("cutout", ctx),
  handwriting: async (ctx) => {
    // Use the same pixels on every device. Generic cursive fonts change the OCR input.
    const response = await fetch(assetBase + "/examples/handwriting.png", { signal: ctx.signal });
    if (!response.ok) throw unavailable("Sample unavailable. Choose a photo instead.", response);
    return [new File([await response.blob()], "Practice.png", { type: "image/png" })];
  },
  "speaker-turns": (ctx) => examples("clip", ctx),
  bleep: (ctx) => examples("clip", ctx),
  "clip-proof": (ctx) => examples("clip", ctx),
  "find-sound": (ctx) => examples("clip", ctx),
};
// Read every page's text, then open the text workflow on it.
async function pagesWorkflow(ctx, files) {
  const pages = [];
  for (const file of files) {
    const preview = file.type.startsWith("image/") ? ctx.url(file) : null;
    const pageFile = /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? file : null;
    let pageIndex = 0;
    await scanFiles(ctx, [file], ({ name, text }) =>
      pages.push({ name, text, preview, pageFile, pageIndex: ++pageIndex }),
    );
  }
  return textWorkflow(ctx, pages);
}
// Call imported run code through a function, never store it directly: the
// directory build swaps unused workflow modules for undefined stand-ins
// (scripts/build-html.mjs), and the load check below must still pass there.
const audio = (ctx, files) => audioWorkflow(ctx, files[0]);
const photos = (ctx, files) => images(ctx, files);
// The run code for each workflow, keyed by id. Each gets the chosen files.
const RUNNERS = {
  "speaker-turns": audio,
  bleep: audio,
  "clip-proof": audio,
  "edit-audio": audio,
  "find-sound": audio,
  "translate-subtitles": (ctx, files) => subtitlesWorkflow(ctx, files[0]),
  "clean-contacts": (ctx, files) => contacts(ctx, files[0]),
  "missing-receipts": (ctx, files) => receipts(ctx, files),
  feedback: (ctx, files) => feedback(ctx, files[0]),
  "fill-forms": (ctx, files) => forms(ctx, files),
  "searchable-pdf": (ctx, files) => searchable(ctx, files),
  handwriting: photos,
  "blur-faces": photos,
  "product-photos": photos,
  "find-source": pagesWorkflow,
  "private-copy": pagesWorkflow,
  "support-ticket": pagesWorkflow,
  "compare-estimates": pagesWorkflow,
  "listening-queue": pagesWorkflow,
  "find-screenshot": pagesWorkflow,
};
// A workflow without a sample or run code fails here, at load, instead of
// silently borrowing another workflow's.
for (const [what, table] of [["sample", SAMPLES], ["run code", RUNNERS]]) {
  for (const { id } of workflows) if (typeof table[id] !== "function") throw Error(`workflow ${id} has no ${what} in workflows.js`);
  for (const id in table) if (!workflowSpecs[id]) throw Error(`workflows.js has ${what} for unknown workflow ${id}`);
}
// The step runner for every workflow drawer: the first step here, later steps
// through ctx.run. Each failure is reported once with its stage, then rethrown
// unchanged so the drawer shows the same message.
export async function runWorkflow(ctx, files, sample) {
  guardSteps(ctx);
  try {
    return await openWorkflow(ctx, files, sample);
  } catch (e) {
    reportStep(ctx, e);
    throw e;
  }
}
async function openWorkflow(ctx, files, sample) {
  const id = ctx.tool.id;
  const spec = workflowSpecs[id];
  if (!spec || !RUNNERS[id]) throw markStage(unknownWorkflow(id), "input_read");
  if (sample)
    try {
      files = await SAMPLES[id](ctx);
    } catch (e) {
      throw markStage(e, "input_read");
    }
  ctx.signal.throwIfAborted();
  if (files.length > 12) throw inputError("Choose up to 12 files per batch.", "too_large");
  if (spec.countHint && (files.length < spec.minFiles || files.length > spec.maxFiles))
    throw inputError(spec.countHint, files.length < spec.minFiles ? "empty_input" : "too_large");
  if (files.some((f) => /\.(txt|md|csv|srt|vtt)$/i.test(f.name) && f.size > 3000000))
    throw inputError("Keep text and CSV files below 3 MB each.", "too_large");
  return RUNNERS[id](ctx, files);
}
