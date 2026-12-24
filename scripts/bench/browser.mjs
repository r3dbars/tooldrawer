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
  if (task === "find-moments") return (await import("./tasks/media-tools.mjs")).findMomentsScore(reference, out);
  if (task === "identify-speakers") return (await import("./tasks/media-tools.mjs")).identifySpeakersScore(reference, out);
  if (task === "remove-music") return (await import("./tasks/media-tools.mjs")).removeMusicScore(reference, out);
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

async function hashInput(input) {
  if (input instanceof HTMLCanvasElement) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.toDataURL()))).toHex();
  }
  if (typeof input === "string") {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))).toHex();
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", input)).toHex();
  }
  if (Array.isArray(input)) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(input)))).toHex();
  }
  if (input && typeof input === "object") {
    const parts = [];
    for (const k of Object.keys(input).sort()) {
      const v = input[k];
      parts.push([k, ArrayBuffer.isView(v) ? await hashInput(v) : v]);
    }
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)))).toHex();
  }
  throw Error("Unsupported benchmark input for hashing");
}

// guard: score the task's guard set instead of its tuning cases, with the same code. The guard
// run skips the three timing repeats: only its quality values are recorded.
export async function prepare(task, id, { guard = false } = {}) {
  const cases = await fixtures(task, { guard });
  const missingFixtures = Array.isArray(cases.missingFixtures) ? cases.missingFixtures : [];
  if (!cases.length && missingFixtures.length) {
    throw Error("No runnable fixtures for " + task + ": " + missingFixtures.map((m) => `${m.name} (${m.blocker})`).join("; "));
  }
  const hashes = [];
  for (const { input } of cases) hashes.push(await hashInput(input));
  let infer;
  const outputs = [];
  const clips = [];
  const timings = [];
  return {
    hashes,
    missingFixtures,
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
      const ready = performance.now();
      outputs.push(await infer(cases[0].input));
      const done = performance.now();
      return { loadMs: ready - start, firstMs: done - start };
    },
    async repeat() {
      for (let i = 0; i < (guard ? 0 : 3); i++) {
        const start = performance.now();
        const output = await infer(cases[0].input);
        timings.push(performance.now() - start);
        if (task === "voice" || task === "cleanup") audioStats(output, task === "voice" ? 24000 : 48000);
        else if (!(output.length ?? output.pieces?.length ?? output.segments?.length ?? output.words?.length ?? output.turns?.length ?? output.voiceL?.length ?? output.rankings?.length)) throw Error("Empty repeat");
      }
      for (const c of cases.slice(1)) outputs.push(await infer(c.input));
      return { repeatMs: timings, medianMs: guard ? null : [...timings].sort((a, b) => a - b)[1] };
    },
    async score() {
      const scores = [];
      for (const [i, { name, seed, input, reference, spoken }] of cases.entries()) {
        const out = outputs[i];
        const tool = await toolScore(task, reference, out, input);
        if (tool) {
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), ...tool, ...(typeof out === "string" && { text: out }) });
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
          scores.push({ name, ...(Number.isInteger(seed) && { seed }), text: out, ...errors(reference, out) });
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
