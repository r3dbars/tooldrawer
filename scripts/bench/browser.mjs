import { fixtures } from "./fixtures.mjs";
import { errors, audioStats, maskScores, cleanupScores } from "./metrics.mjs";
import { load } from "./models.mjs";
import { wordTiming, tableScores, regionScores, binaryMask, boxMask, coverage, chrF } from "./quality.mjs";
import { tableRows, receipt } from "/formats.js";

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
    const scores = maskScores(reference, out);
    return { ...scores, ...regionScores(binaryMask(reference), binaryMask(out), 512, 512, 2) };
  }
  if (task === "translate-subtitles")
    return { chrf: chrF(out, reference), cues: out.length, empty: out.filter(t => !t?.trim()).length };
  if (task === "transcribe-hard") return errors(reference, out, "word");
  return null;
}

export async function prepare(task, id) {
  const cases = await fixtures(task);
  const hashes = [];
  for (const { input } of cases) {
    const value = input instanceof HTMLCanvasElement ? input.toDataURL()
      : Array.isArray(input) ? JSON.stringify(input.map(v => v instanceof HTMLCanvasElement ? v.toDataURL() : v)) : input;
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    hashes.push(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex());
  }
  let infer;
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
      outputs.push(await infer(cases[0].input));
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
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        const output = await infer(cases[0].input);
        timings.push(performance.now() - start);
        if (task === "voice" || task === "cleanup") audioStats(output, task === "voice" ? 24000 : 48000);
        // No face found is a scored miss, not a failed run.
        else if (task !== "blur-faces" && !(output.length ?? output.lines?.length)) throw Error("Empty repeat");
      }
      for (const c of cases.slice(1)) outputs.push(await infer(c.input));
      return { repeatMs: timings, medianMs: [...timings].sort((a, b) => a - b)[1] };
    },
    async score() {
      const scores = [];
      for (const [i, { name, input, reference }] of cases.entries()) {
        const out = outputs[i];
        const tool = toolScore(task, reference, out, input);
        if (tool) {
          // Synthetic words with times, for reading a result by eye in results.json.
          const words = task === "caption" && {
            words: reference.map(w => [w.text, +w.start.toFixed(3), +w.end.toFixed(3)]),
            heard: out.map(w => [w.text, +w.start.toFixed(3), +w.end.toFixed(3)]),
          };
          scores.push({ name, ...tool, ...(typeof out === "string" && { text: out }), ...words });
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
