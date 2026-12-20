import { fixtures } from "./fixtures.mjs";
import { errors, audioStats, maskScores, cleanupScores } from "./metrics.mjs";
import { load, smooth3x } from "./models.mjs";
import { wordTiming, tableScores, regionScores, binaryMask, boxMask, coverage, chrF, psnr, lineScores, speakerAccuracy,
  pairScores, rankScores, enclosedHoles } from "./quality.mjs";
import { tableRows, receipt } from "/formats.js";
import { traceThreshold } from "/photo-detail.js";
import { turnAt, speakerLabel } from "/speaker-labels.js";

// Scores for the tool quality tasks. Each returns numbers only.
function toolScore(task, reference, out, input) {
  if (task === "caption") return wordTiming(reference, out);
  if (task === "spreadsheet") return tableScores(reference, tableRows(out));
  if (task === "missing-receipts")
    return tableScores(reference, out.map((text, i) => receipt({ name: "receipt-" + (i + 1), text }).slice(1)));
  if (task === "blur-faces") {
    const { width, height, objects } = reference;
    const truth = new Uint8Array(width * height);
    for (const o of objects) for (let i = 0; i < o.length; i++) truth[i] |= o[i];
    const mask = boxMask(out, width, height), cover = coverage(objects, mask);
    return { faces: cover.objects, covered: cover.covered, faceRecall: cover.recall, detections: out.length,
      iou: regionScores(truth, mask, width, height).iou };
  }
  if (task === "cutout-hard") {
    const scores = maskScores(reference, out), truth = binaryMask(reference), cut = binaryMask(out);
    const holes = enclosedHoles(truth, cut, 512, 512);
    return { ...scores, ...regionScores(truth, cut, 512, 512, 2), falseHoles: holes.falseHoles, falseHoleShare: holes.falseHoleShare };
  }
  if (task === "translate-subtitles")
    return { chrf: chrF(out, reference), cues: out.length, empty: out.filter(t => !t?.trim()).length };
  if (task === "transcribe-hard") return errors(reference, out, "word");
  if (task === "upscale") {
    // Gain over the smooth enlargement the panel starts from. A 3 px border is left out.
    const { width, height, rgba } = reference;
    const enhanced = psnr(rgba, out, width, height, 3), smooth = psnr(rgba, smooth3x(input), width, height, 3);
    return { psnr: enhanced, smoothPsnr: smooth, gainDb: enhanced - smooth };
  }
  if (task === "trace") {
    const { width, height, outline } = reference, threshold = traceThreshold();
    return lineScores(outline, Uint8Array.from(out.subarray(0, width * height), e => (e > threshold ? 1 : 0)), width, height, 3);
  }
  if (task === "speaker-turns") {
    // The panel labels each word by the turn around it, else the previous word's speaker.
    let last;
    const labelAt = t => speakerLabel(last = turnAt(out, t)?.id ?? last ?? 0);
    return { turns: out.length, ...speakerAccuracy(reference, labelAt) };
  }
  if (task === "clean-contacts") return pairScores(reference, out);
  if (task === "find-screenshot") {
    const { words, related } = rankScores(out.map(h => ({ mode: h.mode, rank: h.pages.indexOf(reference[h.query]) + 1 })));
    return { queries: words.queries, wordsTop1: words.top1, wordsMrr: words.mrr, relatedTop1: related.top1, relatedMrr: related.mrr };
  }
  return null;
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
      if (task === "transcribe-hard") {
        // Longer than one recognizer window: cut near pauses as the app does (speechCuts).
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
        // No face, speaker turn or suggested pair found is a scored miss, not a failed run.
        else if (!["blur-faces", "speaker-turns", "clean-contacts"].includes(task) && !(output.length ?? output.lines?.length)) throw Error("Empty repeat");
      }
      for (const c of cases.slice(1)) outputs.push(await run(c));
      return { repeatMs: timings, medianMs: guard ? null : [...timings].sort((a, b) => a - b)[1] };
    },
    async score() {
      const scores = [];
      for (const [i, { name, seed, input, reference }] of cases.entries()) {
        const out = outputs[i];
        const tool = toolScore(task, reference, out, input);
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
          clips.push({ reference, data: new Uint8Array(pcm.buffer).toBase64() });
          scores.push({ name, ...stats });
        } else if (task === "cleanup") {
          scores.push({ name, ...audioStats(out, 48000), ...cleanupScores(reference, input, out) });
        } else if (task === "cutout") {
          scores.push({ name, ...maskScores(reference, out) });
        } else {
          scores.push({ name, text: out, ...errors(reference, out, task === "ocr" ? "char" : "word") });
        }
      }
      return { scores, clips };
    },
    async grade(clips) {
      const results = [];
      for (const { reference, data } of clips) {
        const text = await infer(new Float32Array(Uint8Array.fromBase64(data).buffer));
        results.push({ text, ...errors(reference, text) });
      }
      return results;
    },
  };
}
