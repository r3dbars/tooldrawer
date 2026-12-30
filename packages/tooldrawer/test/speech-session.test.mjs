import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as ort from "../src/core/ort.mjs";
import { encodeWav } from "../src/shared/encode-wav.js";
import { voiceSessionCache } from "../src/tools/speak.mjs";

const phrase = "The harbor is quiet before dawn.";

async function withWaveforms(t, name, samples) {
  const { speakToBuffer } = await import(`../src/tools/speak.mjs?session-${name}`);
  const sessions = [];
  t.mock.method(ort.InferenceSession, "create", async (model) => {
    const id = sessions.length;
    const info = { quantized: model.includes("ConvInteger"), calls: 0, released: false };
    sessions.push(info);
    return {
      async run() {
        assert.equal(info.released, false);
        const data = await samples(id, ++info.calls);
        return { waveform: { data, dispose() {} } };
      },
      async release() { info.released = true; },
    };
  });
  return { speakToBuffer, sessions };
}

test("a cancelled waiter does not abort a shared load, and a later call can still join it", async () => {
  let loads = 0;
  const session = voiceSessionCache(async ({ signal }) => {
    loads++;
    await delay(60, undefined, { signal });
    return { session: "small", initialCached: false };
  });
  const a = new AbortController();
  const b = new AbortController();
  const first = session({ compact: true, signal: a.signal });
  const second = session({ compact: true, signal: b.signal });
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await second).session, "small");
  assert.equal(loads, 1);

  const c = new AbortController();
  const d = new AbortController();
  const third = session({ compact: false, signal: c.signal });
  const fourth = session({ compact: false, signal: d.signal });
  c.abort();
  d.abort();
  await assert.rejects(third, { name: "AbortError" });
  await assert.rejects(fourth, { name: "AbortError" });
  assert.equal((await session({ compact: false })).session, "small");
  assert.equal((await session({ compact: false })).warmSession, true);
  assert.equal(loads, 2);
});

test("the last waiter stops loading and a late session cannot replace an immediate retry", async () => {
  let signal, finish, released = 0;
  const session = voiceSessionCache(opts => {
    if (finish) return { modelHash: "fresh" };
    signal = opts.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  const a = new AbortController(), b = new AbortController();
  const first = session({ signal: a.signal });
  const second = session({ signal: b.signal });
  await Promise.resolve();
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.ok(!signal?.aborted);
  b.abort();
  const retry = session();
  finish({ modelHash: "late", engine: { active: { session: { async release() { released++; } } } } });
  await assert.rejects(second, { name: "AbortError" });
  assert.equal((await retry).modelHash, "fresh");
  assert.equal(signal.aborted, true);
  assert.equal(released, 1);
  assert.equal((await session()).modelHash, "fresh");
});

for (const offline of [true, false]) {
  test(`a cancelled offline=${offline} caller stops waiting for a different loading mode`, async () => {
    let finish, loads = 0;
    const session = voiceSessionCache(() => {
      loads++;
      return new Promise(resolve => { finish = resolve; });
    });
    const owner = session({ offline: !offline });
    await Promise.resolve();
    const controller = new AbortController();
    const waiter = session({ offline, signal: controller.signal });
    controller.abort();
    const cancelled = assert.rejects(waiter, { name: "AbortError" });
    // Keep the owner pending for a full turn. Cancellation must be independent of it.
    const prompt = await Promise.race([
      cancelled.then(() => true),
      new Promise(resolve => setImmediate(resolve, false)),
    ]);
    finish({ session: "shared", initialCached: true });
    await cancelled;
    assert.equal((await owner).session, "shared");
    assert.equal((await session({ offline })).warmSession, true);
    assert.equal(loads, 1);
    assert.equal(prompt, true);
  });
}

test("a failed load is dropped so the next call can recover, with a per-voice offline hint", async () => {
  let loads = 0;
  const session = voiceSessionCache(async ({ voiceId }) => {
    loads++;
    await delay(15);
    const error = new Error("This tool's model is not on this computer yet, and offline mode is on.");
    error.code = "network_error";
    error.errCode = "offline";
    error.hint = `While online, run \`tooldrawer cache prepare speak --voice ${voiceId}\`, then try again offline.`;
    throw error;
  });
  await Promise.all(["af_bella", "af_nova"].map((voiceId) => assert.rejects(
    session({ compact: true, offline: true, voiceId }),
    (error) => {
      assert.match(error.hint, new RegExp(`tooldrawer cache prepare speak --voice ${voiceId}\``));
      return true;
    },
  )));
  assert.equal(loads, 1);
  assert.equal(session.inspect().length, 0);
});

test("a warm process reuses the session, labels replay, and switches voice without a new graph", async (t) => {
  const { speakToBuffer, sessions } = await withWaveforms(t, "reuse", () => Float32Array.of(0.5, 0));
  const stages = [];
  const first = await speakToBuffer({
    text: phrase,
    onProgress: (event) => stages.push(event.stage),
  });
  assert.equal(first.warmSession, false);
  assert.equal(first.replay, false);
  assert.ok(first.generatedGroups > 0);
  assert.ok(first.firstAudioMs <= first.wavMs);
  assert.ok(stages.includes("first_audio"));
  assert.equal(sessions.length, 1);

  const second = await speakToBuffer({ text: "A red kite sailed over the dunes." });
  assert.equal(second.warmSession, true);
  assert.equal(second.replay, false);
  assert.ok(second.generatedGroups > 0);
  assert.equal(sessions.length, 1);

  const again = await speakToBuffer({ text: "A red kite sailed over the dunes." });
  assert.equal(again.replay, true);
  assert.equal(again.generatedGroups, 0);
  assert.ok(again.reusedGroups > 0);
  assert.equal(again.sha256, second.sha256);
  assert.equal(sessions[0].calls, first.generatedGroups + second.generatedGroups);

  const switched = await speakToBuffer({ text: "The baker opens her shop at six.", voice: "af_bella" });
  assert.equal(switched.voice, "af_bella");
  assert.equal(switched.warmSession, true);
  assert.equal(switched.replay, false);
  assert.equal(sessions.length, 1);
});

test("cancelling a warm job leaves the session for the next script", async (t) => {
  const controller = new AbortController();
  const { speakToBuffer, sessions } = await withWaveforms(t, "cancel", (_id, call) => {
    if (call === 2) controller.abort();
    return Float32Array.of(0.5, 0);
  });
  await speakToBuffer({ text: phrase });
  await assert.rejects(speakToBuffer({ text: "Stack nine fresh apples.", signal: controller.signal }), { name: "AbortError" });
  const recovered = await speakToBuffer({ text: "Nobody hurries in this town." });
  assert.equal(recovered.warmSession, true);
  assert.equal(recovered.replay, false);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].released, false);
});

// These kernels change words on newer Apple chips. The parity run hears the difference; this
// catches a lost option on every computer.
test("every speech session keeps the KleidiAI kernels off", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "td-kernels-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { speakToBuffer } = await import("../src/tools/speak.mjs?session-kernels");
  const { transcribe } = await import("../src/tools/transcribe.mjs?session-kernels");
  const opened = [];
  t.mock.method(ort.InferenceSession, "create", async (model, options) => {
    opened.push(options);
    throw new Error("Stop after opening");
  });
  await assert.rejects(speakToBuffer({ text: phrase }));
  const voice = opened.length;
  assert.ok(voice, "Text to Speech opened a session");
  const inputPath = path.join(dir, "tone.wav");
  const tone = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 10) / 4);
  await writeFile(inputPath, new Uint8Array(await new Blob([encodeWav([tone], 16000)]).arrayBuffer()));
  await assert.rejects(transcribe({ inputPath }));
  assert.equal(opened.length, voice + 2, "Speech to Text opened its encoder and decoder");
  for (const options of opened) assert.equal(options.extra?.mlas?.disable_kleidiai, "1");
});
