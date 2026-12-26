import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeAudioToMono } from "../../packages/tooldrawer/src/core/audio.mjs";
import { narrationTrial } from "./trial.mjs";

const accept = ({ decide }) => decide(true, true);

test("only known fixtures enter review, regardless of asserted permission", async () => {
  let prompts = 0;
  const trial = narrationTrial({ requestConsent: () => prompts++, review: accept });
  const forged = { id: "trail", consent: true, ownVoice: true, audio: new Blob(["test"]) };
  for (const id of [forged, new String("garden"), "other", "__proto__", undefined, ["trail"]]) {
    assert.deepEqual(await trial.start(id), { status: "unsupported" });
  }
  assert.equal(prompts, 0);
});

test("missing, failed, partial and nonboolean decisions fail closed at either step", async () => {
  let previews = 0;
  for (const prompt of [
    undefined, true, () => { throw Error("fixture"); }, async () => { throw Error("fixture"); },
    ({ decide }) => decide(true), ({ decide }) => decide(false, true),
    ({ decide }) => decide("true", true), ({ decide }) => decide(true, 1),
    ({ decide }) => { decide(true, false); decide(true, true); },
  ]) {
    const first = narrationTrial({ requestConsent: prompt, review: () => previews++ });
    assert.deepEqual(await first.start("garden"), { status: "declined" });
    const second = narrationTrial({ requestConsent: accept, review: prompt });
    assert.deepEqual(await second.start("garden"), { status: "discarded" });
  }
  assert.equal(previews, 0);
});

test("a prompt return value cannot approve a job, and an idle prompt expires", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const trial = narrationTrial({ requestConsent: () => true, review: accept });
  const result = trial.start("trail");
  await Promise.resolve();
  t.mock.timers.tick(120_000);
  assert.deepEqual(await result, { status: "cancelled" });
});

test("a suspended preview cannot release a WAV after the deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const trial = narrationTrial({ requestConsent: accept, review(prompt) {
    t.mock.timers.setTime(120_101);
    accept(prompt);
  } });
  assert.deepEqual(await trial.start("trail"), { status: "cancelled" });
});

test("replacing a script invalidates its decision and asking again requires fresh consent", async () => {
  const prompts = [];
  const trial = narrationTrial({ requestConsent: p => prompts.push(p), review: accept });
  const old = trial.start("garden");
  const replacement = trial.start("trail");
  assert.equal(prompts[0].signal.aborted, true);
  assert.notEqual(prompts[0].script, prompts[1].script);
  accept(prompts[0]);
  prompts[1].decide(false, false);
  assert.deepEqual(await old, { status: "cancelled" });
  assert.deepEqual(await replacement, { status: "declined" });

  const retry = trial.start("trail");
  accept(prompts[1]);
  trial.revoke();
  assert.equal(prompts.length, 3);
  assert.deepEqual(await retry, { status: "cancelled" });
});

test("revoking during review suppresses pending and just-approved saves", async () => {
  for (const before of [true, false]) {
    const ready = Promise.withResolvers();
    const trial = narrationTrial({ requestConsent: accept, review: ready.resolve });
    const work = trial.start("garden");
    const prompt = await ready.promise;
    if (before) accept(prompt);
    trial.revoke();
    if (!before) accept(prompt);
    assert.equal(prompt.signal.aborted, true);
    assert.deepEqual(await work, { status: "cancelled" });
  }
});

test("a replacement started by an abort listener remains the current attempt", async () => {
  const prompts = [];
  const trial = narrationTrial({ requestConsent: p => prompts.push(p), review: accept });
  const old = trial.start("garden");
  let newest;
  prompts[0].signal.addEventListener("abort", () => { newest = trial.start("trail"); });
  const superseded = trial.start("garden");
  assert.equal(prompts.length, 2);
  assert.deepEqual(await old, { status: "cancelled" });
  assert.deepEqual(await superseded, { status: "cancelled" });
  trial.revoke();
  assert.deepEqual(await newest, { status: "cancelled" });
});

test("each approved WAV matches its preview and reopens in the local audio reader", async t => {
  const folder = await mkdtemp(join(tmpdir(), "td-tone-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const prompts = [];
  let preview;
  const trial = narrationTrial({
    requestConsent(p) { prompts.push(p); accept(p); },
    review(p) { preview = p; accept(p); },
  });
  for (const [id, hz] of [["garden", 380], ["trail", 620], ["trail", 620]]) {
    const result = await trial.start(id);
    assert.equal(result.status, "approved");
    assert.equal(result.name, "synthetic-test-tone.wav");
    assert.equal(result.wav.type, "audio/wav");
    assert.equal(preview.signal.aborted, true);
    assert.match(preview.notice, /Synthetic test tone/);
    assert.match(prompts.at(-1).checks[0], /only my own voice/);
    assert.match(prompts.at(-1).checks[1], /synthetic/);
    const path = join(folder, prompts.length + "-" + result.name);
    await writeFile(path, await result.wav.bytes(), { flag: "wx" });
    const bytes = await readFile(path);
    assert.deepEqual(bytes, Buffer.from(await preview.wav.bytes()));
    assert.equal(bytes.length, 8044);
    const { samples, durationSec } = await decodeAudioToMono(path, 16000);
    assert.equal(durationSec, 0.25);
    const rises = samples.filter((s, i) => s > 0 && samples[i - 1] <= 0).length;
    assert.equal(rises, hz * durationSec);
  }
  assert.equal(prompts.length, 3);
});
