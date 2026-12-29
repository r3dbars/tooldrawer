import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as ort from "../src/core/ort.mjs";
import { trackDelivery, deliveryFields } from "../src/core/diagnostics.mjs";
import { KOKORO_VOICES } from "../src/shared/kokoro-voices.js";
import { transcribe } from "../src/tools/transcribe.mjs";
import { DEFAULT_VOICE } from "../src/tools/voices.mjs";

// Real verified weights, tokenizer, voice and WAV writer. Replace only ONNX
// inference so the bad waveform is reproducible on every runner.
async function withWaveforms(t, name, samples) {
  const { speakToBuffer, speak } = await import(`../src/tools/speak.mjs?${name}`);
  const sessions = [];
  t.mock.method(ort.InferenceSession, "create", async (model) => {
    const id = sessions.length;
    const info = { quantized: model.includes("ConvInteger"), calls: 0, disposed: 0, released: false };
    sessions.push(info);
    return {
      async run() {
        assert.equal(info.released, false);
        const data = await samples(id, ++info.calls);
        return { waveform: { data, dispose() { info.disposed++; } } };
      },
      async release() { info.released = true; },
    };
  });
  return { speak, speakToBuffer, sessions };
}

// A quiet sample as it is saved: at the default voice's fixed level.
const { gain } = KOKORO_VOICES.find(({ id }) => id === DEFAULT_VOICE);
const saved = value => Math.trunc(value * gain * 0x7fff);

const phrase = "The harbor is quiet before dawn.";
const script = `${phrase} The blue plane was ready for the trip.`;

for (const failed of [1, 2]) {
  test(`a retry on sentence ${failed} reports each sentence once and keeps progress in order`, async (t) => {
    const { speakToBuffer, sessions } = await withWaveforms(t, "progress-" + failed, (id, line) =>
      Float32Array.of(id === 0 && line === failed ? NaN : 0.5, 0));
    const text = script + " The baker opens her shop at six.";
    const messages = [];
    const onProgress = ({ stage, message, progress }) => {
      if (stage === "speech") messages.push([message, progress]);
    };
    const expected = [1, 2, 3].map(n => [`Preparing audio: ${n} of 3`, (n - 1) / 3]);
    const first = await speakToBuffer({ text, onProgress });
    assert.deepEqual(messages, expected);
    messages.length = 0;
    const again = await speakToBuffer({ text, onProgress });
    assert.deepEqual(messages, expected);
    assert.equal(first.sha256, again.sha256);
    assert.equal(first.replay, false);
    assert.equal(again.replay, true);
    assert.equal(again.warmSession, true);
    assert.equal(again.generatedGroups, 0);
    assert.deepEqual(sessions.map(s => s.calls), [failed, 3]);
  });
}

test("an invalid later sentence restarts the whole script, including cached speech, on one verified alternate", async (t) => {
  const { speakToBuffer, sessions } = await withWaveforms(t, "warm", (id, line) =>
    Float32Array.of(id ? 0.5 : line === 1 ? 0.25 : NaN, 0));
  const before = await speakToBuffer({ text: phrase });
  assert.equal(before.wav.readInt16LE(44), saved(0.25));
  await trackDelivery(async () => {
    const result = await speakToBuffer({ text: script, offline: true });
    assert.equal(result.wav.readInt16LE(44), saved(0.5));
    assert.equal(result.wav.readInt16LE(48), saved(0.5));
    assert.deepEqual(deliveryFields().fallbacks, [{ from: "other", to: "cpu", reason: "other" }]);
    const again = await speakToBuffer({ text: script, offline: true });
    assert.equal(again.sha256, result.sha256);
  });
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].quantized, sessions[1].quantized);
  assert.deepEqual(sessions.map(s => [s.calls, s.disposed, s.released]), [[2, 2, true], [2, 2, false]]);
});

test("two bad waveforms fail once without replacing an existing recording", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-speech-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outputPath = join(dir, "saved.wav");
  await writeFile(outputPath, "keep this recording");
  const { speak, sessions } = await withWaveforms(t, "silent", (id) =>
    id ? new Float32Array() : new Float32Array(512));
  await assert.rejects(speak({ text: phrase, outputPath, overwrite: true }), { code: "inference_failed" });
  assert.equal(await readFile(outputPath, "utf8"), "keep this recording");
  assert.deepEqual(sessions.map(s => [s.calls, s.disposed, s.released]), [[1, 1, false], [1, 1, true]]);
});

test("a call queued before recovery sees the new session after the old one closes", async (t) => {
  let queued;
  const { speakToBuffer, sessions } = await withWaveforms(t, "queue", (id) => {
    if (id) return Float32Array.of(0.5, 0);
    queued = speakToBuffer({ text: "A red kite." });
    return Float32Array.of(0, NaN);
  });
  await speakToBuffer({ text: phrase });
  assert.equal((await queued).wav.readInt16LE(44), saved(0.5));
  assert.deepEqual(sessions.map(s => [s.calls, s.released]), [[1, true], [2, false]]);
});

test("cancelling the retry keeps the working alternate so the next script does not rebuild the graph", async (t) => {
  const controller = new AbortController();
  const { speakToBuffer, sessions } = await withWaveforms(t, "retry-abort", (id, call) => {
    if (id) controller.abort();
    return Float32Array.of(id || call > 1 ? 0.75 : NaN);
  });
  await assert.rejects(speakToBuffer({ text: phrase, signal: controller.signal }), { name: "AbortError" });
  const recovered = await speakToBuffer({ text: phrase });
  assert.equal(recovered.warmSession, true);
  assert.equal(recovered.replay, true);
  assert.deepEqual(sessions.map(s => [s.calls, s.disposed, s.released]), [[1, 1, true], [1, 1, false]]);
});

test("cancellation before recovery disposes the invalid tensor and prevents another model run", async (t) => {
  const controller = new AbortController();
  const { speakToBuffer, sessions } = await withWaveforms(t, "abort", () => {
    controller.abort();
    return Float32Array.of(Infinity, 0);
  });
  await assert.rejects(speakToBuffer({ text: phrase, signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(sessions.map(s => s.disposed), [1]);
});

test("an ONNX execution error is not retried as an invalid waveform", async (t) => {
  const { speakToBuffer, sessions } = await withWaveforms(t, "exception", () => { throw new Error("execution stopped"); });
  await assert.rejects(speakToBuffer({ text: phrase }), /execution stopped/);
  assert.equal(sessions.length, 1);
});

test("the real alternate can voice each affected sentence and the saved WAV transcribes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-real-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { speak } = await import("../src/tools/speak.mjs?real-retry");
  const outputPath = join(dir, "take.wav");
  const create = ort.InferenceSession.create;
  const graphs = [];
  // Observe natural failures first. On an unaffected CPU, inject a bad
  // sample only after the last primary run so the real retry is tested too.
  const spy = t.mock.method(ort.InferenceSession, "create", async (model, options) => {
    const session = await create.call(ort.InferenceSession, model, options);
    const graph = { name: model.includes("ConvInteger") ? "q8" : "float", calls: 0 };
    graphs.push(graph);
    const run = session.run.bind(session);
    t.mock.method(session, "run", async feeds => {
      const result = await run(feeds);
      graph.calls++;
      const pcm = result.waveform.data;
      let peak = 0;
      for (const value of pcm) peak = Math.max(peak, Math.abs(value));
      if (!Number.isFinite(peak) || peak < 0.00001) {
        t.diagnostic(`Invalid ${graph.name} waveform at sentence ${graph.calls}, samples ${pcm.length}, peak ${peak}`);
      } else if (graph === graphs[0] && graph.calls === 4) {
        t.diagnostic(`All four ${graph.name} waveforms valid. Injecting one NaN for the retry.`);
        pcm[0] = NaN;
      }
      return result;
    });
    return session;
  });
  await speak({ text: `${script} Stack nine fresh apples. Shut the back gate.`, outputPath });
  spy.mock.restore();
  assert.equal(graphs.length, 2);
  assert.notEqual(graphs[0].name, graphs[1].name);
  assert.equal(graphs[1].calls, 4);
  const saved = await transcribe({ inputPath: outputPath });
  assert.ok(saved.durationSec > 7 && saved.durationSec < 11);
  assert.match(saved.text, /quiet.*dawn.*blue.*trip.*apples.*gate/is);
});
