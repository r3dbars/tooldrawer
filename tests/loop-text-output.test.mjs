// Held-out output checks. Supply model answers directly so the test measures
// what the panel does to them, independently of recognition or translation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { parseCues, exportCues } from "../src/tools/subtitle-cues.js";

const mocks = {
  "./workflow-models.js": "export const timeModel = async (ctx, tool, run) => run(ctx);",
  "./inference.js": "export const infer = ctx => ctx.answers;",
  "./controls.js": `
    export const el = () => ({ append() {} }), line = (...buttons) => buttons;
    export const button = (label, onclick) => ({ label, onclick });
    export const editor = value => ({ value }), followWords = null, playFile = null, select = null;
    export const saved = [], save = blob => saved.push(blob);`,
  "./workflow-kit.js": `
    export const field = null, note = () => {}, report = null, coded = null, ctl = () => {},
      editSession = () => {}, markReported = null;`,
};

// Expose the panel's actual queue consumer with a one-chunk engine. Keep
// imports intact so any new postprocessing runs on preview and final text.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/workflow-audio.js") && Object.hasOwn(mocks, specifier))
      return { shortCircuit: true, url: "mock:" + specifier };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("mock:")) return { shortCircuit: true, format: "module", source: mocks[url.slice(5)] };
    const mod = next(url, context);
    if (!url.endsWith("/src/tools/transcribe.js")) return mod;
    const source = String(mod.source);
    const start = source.indexOf("const work = async eng =>");
    const end = source.indexOf("if (engine.ready) processing();", start);
    assert.ok(start >= 0 && end > start, "update the test harness for the current chunk consumer");
    return { ...mod, source: source + `
      export async function replay(text) {
        const engine = { run: async () => ({ text }), ready: false };
        const queue = [-1, 0], job = 1, current = 1, totalChunks = 1, pcm = new Float32Array(16);
        const youtube = false, stats = {}, segments = [], texts = [], draft = {};
        const firstWords = () => {}, flush = () => {};
        let heardAudio = false, compute = 0, processed = 0;
        ${source.slice(start, end)}
        await work(engine);
        return [draft.textContent, texts[0]];
      }` };
  },
});
const { replay } = await import("../src/tools/transcribe.js");
const { subtitlesWorkflow } = await import("../src/tools/workflow-audio.js");
const { saved } = await import("mock:./controls.js");
hooks.deregister();

test("Transcribe preserves deliberate repetition in the preview and final chunk", async () => {
  for (const text of [
    "Turn and clap. Turn and clap. Turn and clap.",
    "Left right, left right, left right, left right.",
    "Can you hear me? Can you hear me? Can you hear me?",
    "Wait, wait, wait. Now!",
  ]) {
    const [preview, final] = await replay("  " + text + "  ");
    assert.ok(preview.endsWith("] " + text));
    assert.equal(final, text);
  }
});

test("Translate Subtitles preserves distinct spellings and ambiguous model output in both exports", async () => {
  const pairs = [
    ["Llegaron Tomás y Tomas.", "Tomas and Tomás arrived."],
    ["Llegaron Tomás y Tomas.", "Tomas and Tomas arrived."],
    ["Aquí están Sofía y Sofia.", "Sofía and Sofia are here."],
    ["Viajamos a Canadá.", "We traveled to Canada."],
    ["Ya está aquí Inés.", "Inés is here now."],
  ];
  const cues = pairs.map(([text], i) => ({ id: String(i + 1), timing: `00:00:0${i},000 --> 00:00:0${i + 1},000`, text }));
  const answers = pairs.map(([, text]) => text);
  let buttons;
  await subtitlesWorkflow({ answers: [...answers], show: (_, bar) => { buttons = bar; } },
    new Blob([exportCues(cues, false)]));
  assert.equal(buttons.length, 2);
  for (const button of buttons) button.onclick();
  assert.deepEqual(saved.map(b => b.type), ["text/plain", "text/vtt"]);
  for (const blob of saved) {
    const actual = parseCues(await blob.text());
    assert.deepEqual(actual.map(c => c.text), answers);
    assert.deepEqual(actual.map(c => c.timing.replaceAll(".", ",")), cues.map(c => c.timing));
  }
});
