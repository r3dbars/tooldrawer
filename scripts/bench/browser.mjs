import { fixtures } from "./fixtures.mjs";
import { errors, audioStats, maskScores, cleanupScores } from "./metrics.mjs";
import { load } from "./models.mjs";

export async function prepare(task, id) {
  const cases = await fixtures(task);
  const hashes = [];
  for (const { input } of cases) {
    const value = input instanceof HTMLCanvasElement ? input.toDataURL() : input;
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
      infer = await load(id);
      const ready = performance.now();
      outputs.push(await infer(cases[0].input));
      const done = performance.now();
      return { loadMs: ready - start, firstMs: done - start };
    },
    async firstDigest() {
      const out = outputs[0];
      if (!out?.length) throw Error("Empty first result");
      if (task === "voice") audioStats(out, 24000);
      const bytes = typeof out === "string" ? new TextEncoder().encode(out) : out;
      return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
    },
    async repeat() {
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        const output = await infer(cases[0].input);
        timings.push(performance.now() - start);
        if (task === "voice" || task === "cleanup") audioStats(output, task === "voice" ? 24000 : 48000);
        else if (!output.length) throw Error("Empty repeat");
      }
      for (const c of cases.slice(1)) outputs.push(await infer(c.input));
      return { repeatMs: timings, medianMs: [...timings].sort((a, b) => a - b)[1] };
    },
    async score() {
      const scores = [];
      for (const [i, { name, input, reference }] of cases.entries()) {
        const out = outputs[i];
        if (task === "voice") {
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
