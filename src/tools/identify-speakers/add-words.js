// The "Add the words" job: Speech to Text on the open recording, with its own progress and
// Cancel, so the speakers stay on screen and in use while it runs.
// No default exports.
import { button, el } from "../controls.js";
import { keepAwake } from "../keep-awake.js";
import { speechEngine } from "../speech-engine.js";
import { processingMeter, showTransfer } from "../../ui/components/model-progress.js";
import { begin, control, reportError } from "../../ui/metrics.js";
import { markReported, wasReported } from "../../telemetry/reported.js";
import { drawerDiagnostic } from "../../telemetry/vocab.js";
import { afterPress } from "./turns.js";
import { hearTurns } from "./words.js";

/**
 * Starts at once. `node` is the progress row, `cancel` its key. `done` resolves to { lines } with the words, to
 * { problem } with a sentence for the person, or to {} when stopped. It never rejects.
 */
function addWords(ctx, { pcm, turns, heard }) {
  const tool = ctx.tool?.id;
  const job = new AbortController();
  const { signal } = job;
  const stop = () => job.abort();
  const node = el("div", "activity is-words");
  const info = el("div", "readout");
  const note = el("div", "note");
  info.setAttribute("role", "status");
  info.append(note);
  const cancel = button("Cancel", () => {
    control("studio.cancel", { tool });
    stop();
  });
  node.append(info, cancel);

  const meter = processingMeter(note, "identify-speakers");
  let fraction;
  const show = (event) => {
    if (signal.aborted) return;
    if (event?.transfer && event.phase !== "ready") {
      meter.reset();
      return showTransfer(note, event.transfer);
    }
    if (event?.phase === "ready" || fraction !== undefined) meter.update("Adding the words", fraction ?? 0);
    else meter.update("Preparing model");
  };

  const work = async () => {
    const finish = begin(tool, "step", { backend: "wasm" }, { keepResult: true });
    const rest = keepAwake([signal]);
    let engine;
    let speech;
    show();
    try {
      speech = await speechEngine();
      signal.throwIfAborted();
      engine = speech.createEngine("transcribe", { tool });
      signal.addEventListener("abort", () => engine.clear(), { once: true });
      const lines = await hearTurns(pcm, turns, (samples) => engine.run(samples, show), {
        heard,
        signal,
        progress(part) {
          fraction = part;
          show();
        },
      });
      signal.throwIfAborted();
      if (!lines.length) {
        finish("empty");
        return { problem: "No English words were heard in this recording." };
      }
      finish("step_complete");
      return { lines };
    } catch (err) {
      if (signal.aborted) {
        finish("cancelled");
        return {};
      }
      if (!wasReported(err)) {
        reportError(speech ? "run" : "network", drawerDiagnostic(err), { tool, model_id: "moonshine", backend: "wasm" });
        markReported(err);
      }
      finish("failed", { stage: "work" }, err);
      const why = speech ? speech.modelError(err, !!ctx.isStandalone?.())
        : "Could not load this step. Check your connection, then try again.";
      return { problem: why + " Your speakers are still here." };
    } finally {
      rest();
      meter.reset();
      engine?.clear();
    }
  };
  return { node, cancel, signal, stop, done: work() };
}

/**
 * The "Add the words" key, and all that happens after a press. `attach` puts the words in,
 * `naming` says whether a name is being typed, `next` is the key to go to when this one is gone.
 */
export function wordsKey(ctx, { pcm, toolbar, turns, naming, next, attach, showInlineNote }) {
  const heard = new Map(); // What a stopped or failed try already heard.
  let job = null;
  let gone = false;
  const key = button("Add the words", async () => {
    if (job || gone) return;
    control("studio.add_words", { tool: ctx.tool?.id });
    const mine = job = addWords(ctx, { pcm, turns: turns(), heard });
    const held = document.activeElement === key;
    showInlineNote("");
    key.disabled = true;
    toolbar.after(mine.node);
    if (held) mine.cancel.focus({ preventScroll: true });
    const { lines, problem } = await mine.done;
    // New rows replace the name boxes. Let a name being typed, or a press, finish first.
    if (lines) await afterPress(naming, mine.signal);
    const atCancel = document.activeElement === mine.cancel;
    mine.node.remove();
    job = null;
    if (gone) return;
    key.disabled = false;
    if (lines && !mine.signal.aborted) attach(lines);
    else if (problem) showInlineNote(problem);
    if (atCancel) (key.hidden ? next() : key).focus({ preventScroll: true });
  });
  const stop = () => job?.stop();
  ctx.cleanup(() => {
    gone = true;
    stop();
  });
  // `last` is the lowest thing under the toolbar, where a message goes.
  return { key, stop, last: () => job?.node ?? toolbar };
}
