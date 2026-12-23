import { fixtures } from "./fixtures.mjs";
import { errors, audioStats, maskScores, cleanupScores } from "./metrics.mjs";
import { load, smooth3x } from "./models.mjs";
import { regionScores, binaryMask, psnr, enclosedHoles } from "./quality.mjs";
import { speakable } from "./references-legacy.mjs";

// Scores for the tool quality tasks. Each returns numbers only.
async function toolScore(task, reference, out, input) {
  if (task === "add-captions") {
    const { wordScores } = await import("./tasks/edit-video-refs.mjs");
    return { ...wordScores(reference, out.words), text: out.words.map(w => w.text).join(" ") };
  }
  if (task === "edit-video") return (await import("./tasks/edit-video.mjs")).editVideoScore(reference, out, input);
  if (task === "reframe-video") return (await import("./tasks/reframe-video.mjs")).reframeVideoScore(reference, out);
  if (task === "cutout-hard") {
    // Square fixtures: 512 px, and pet-dark at 1024.
    const scores = maskScores(reference, out), truth = binaryMask(reference), cut = binaryMask(out), side = Math.sqrt(reference.length);
    const holes = enclosedHoles(truth, cut, side, side);
    return { ...scores, ...regionScores(truth, cut, side, side, 2), falseHoles: holes.falseHoles, falseHoleShare: holes.falseHoleShare };
  }
  if (task === "transcribe-hard") return errors(reference, out, "word");
  if (task === "upscale") {
    // Gain over the smooth enlargement the panel starts from. A 3 px border is left out.
    const { width, height, rgba } = reference;
    const enhanced = psnr(rgba, out, width, height, 3), smooth = psnr(rgba, smooth3x(input), width, height, 3);
    return { psnr: enhanced, smoothPsnr: smooth, gainDb: enhanced - smooth };
  }
}

// guard: score the task's guard set instead of its tuning cases, with the same code. The guard
// run skips the three timing repeats: only its quality values are recorded.
export async function prepare(task, id, { guard = false } = {}) {
  const cases = await fixtures(task, { guard });
  const hashes = [];
  for (const { input, args } of cases) {
    const value = input instanceof HTMLCanvasElement ? input.toDataURL()
      : Array.isArray(input) ? JSON.stringify(input.map(v => v instanceof HTMLCanvasElement ? v.toDataURL() : v)) : input;
    const bytes = typeof value === "string" ? new TextEncoder().encode(value + (args ? JSON.stringify(args) : "")) : value;
    hashes.push(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex());
  }
  let infer;
  // A case may carry more inputs for the adapter (a guard set's own search phrases).
  const run = c => infer(c.input, ...(c.args ?? []));
  const outputs = [];
  const clips = [];
  const timings = [];
  return {
    hashes,
    async first() {
      const start = performance.now();
      infer = await load(id, task);
      if (task === "transcribe-hard" && id !== "moonshine") {
        // Longer than one recognizer window: cut near pauses as the app does (speechCuts). The
        // shipped adapter cuts inside, as the panel does (tasks/legacy.mjs transcribe).
        const one = infer;
        infer = async pcm => {
          const cuts = window.appSpeech.speechCuts(pcm, 16000), texts = [];
          for (let k = 0; k + 1 < cuts.length; k++) texts.push(await one(pcm.slice(cuts[k], cuts[k + 1])));
          return texts.join(" ");
        };
      }
      if (task === "missing-receipts") {
        // One receipt photo per file.
        const one = infer;
        infer = async images => { const out = []; for (const image of images) out.push(await one(image)); return out; };
      }
      const ready = performance.now();
      outputs.push(await run(cases[0]));
      const done = performance.now();
      return { loadMs: ready - start, firstMs: done - start };
    },
    async firstDigest() {
      const out = outputs[0];
      if (!out?.length) throw Error("Empty first result");
      if (task === "voice") audioStats(out, 24000);
      const bytes = typeof out === "string" ? new TextEncoder().encode(out)
        : ArrayBuffer.isView(out) ? out : new TextEncoder().encode(JSON.stringify(out));
      return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
    },
    async repeat() {
      for (let i = 0; i < (guard ? 0 : 3); i++) {
        const start = performance.now();
        const output = await run(cases[0]);
        timings.push(performance.now() - start);
        if (task === "voice" || task === "cleanup") audioStats(output, task === "voice" ? 24000 : 48000);
        else if (!(output.length ?? output.lines?.length ?? output.pieces?.length ?? output.segments?.length ?? output.words?.length)) throw Error("Empty repeat");
      }
      for (const c of cases.slice(1)) outputs.push(await run(c));
      return { repeatMs: timings, medianMs: guard ? null : [...timings].sort((a, b) => a - b)[1] };
    },
    async score() {
      const scores = [];
      for (const [i, { name, seed, input, reference, spoken }] of cases.entries()) {
        const out = outputs[i];
        const tool = await toolScore(task, reference, out, input);
        if (tool) {
          // Synthetic words with times, for reading a result by eye in results.json.
          const words = task === "caption" && {
            words: reference.map(w => [w.text, +w.start.toFixed(3), +w.end.toFixed(3)]),
            heard: out.map(w => [w.text, +w.start.toFixed(3), +w.end.toFixed(3)]),
          };
          // Turns heard, as [speaker, start, end], for the same reason.
          const turns = task === "speaker-turns" && {
            said: reference.map(t => [t.id, +t.start.toFixed(2), +t.end.toFixed(2)]),
            heard: out.map(t => [t.id, +t.start.toFixed(2), +t.end.toFixed(2)]),
          };
          // Synthetic text read from each case (one per receipt), so a fixer that cannot run the
          // bench can see what the app's parser was given.
          const texts = Array.isArray(out) && out.length && out.every(t => typeof t === "string") && { texts: out };
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), ...tool, ...(typeof out === "string" && { text: out }), ...texts, ...words, ...turns });
        } else if (task === "voice") {
          const stats = audioStats(out, 24000);
          const ctx = new OfflineAudioContext(1, Math.round(out.length * 2 / 3), 16000);
          const src = ctx.createBufferSource();
          src.buffer = ctx.createBuffer(1, out.length, 24000);
          src.buffer.copyToChannel(out, 0);
          src.connect(ctx.destination);
          src.start();
          const pcm = (await ctx.startRendering()).getChannelData(0);
          clips.push({ reference, spoken, data: new Uint8Array(pcm.buffer).toBase64() });
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), ...stats });
        } else if (task === "cleanup") {
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), ...audioStats(out, 48000), ...cleanupScores(reference, input, out) });
        } else if (task === "cutout") {
          scores.push({ name, ...maskScores(reference, out) });
        } else {
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), text: out, ...errors(reference, out, task === "ocr" ? "char" : "word") });
        }
      }
      return { scores, clips };
    },
    async grade(clips) {
      const results = [];
      for (const { reference, data, spoken } of clips) {
        const text = await infer(new Float32Array(Uint8Array.fromBase64(data).buffer));
        // Seeded passages score the words a listener hears, so "$42.50" heard as words counts.
        results.push({ text, ...(spoken ? errors(speakable(reference), speakable(text)) : errors(reference, text)) });
      }
      return results;
    },
  };
}
