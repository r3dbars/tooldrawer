import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { warmSlot } from "./warm.mjs";

const read = name => readFileSync(new URL("../../public/flux/" + name, import.meta.url), "utf8");
const { imageGrid } = vm.runInNewContext(read("engine.js") + "\n;({imageGrid})", { self: {} });

function setup() {
  const manifest = JSON.parse(read("manifest.json"));
  const request = { action: "generate", revision: manifest.revision, delivery: "direct",
    retain: true, width: 768, height: 1024, prompt: "A red kite" };
  const files = {}, reads = [], destroyed = [], timers = new Set();
  const entries = Object.entries(manifest.files).map(([name, pin]) => {
    files[name] = { size: pin.bytes, lastModified: 123 };
    return { name, handle: { async getFile() {
      reads.push(name);
      await state.gate;
      return files[name];
    } } };
  });
  const state = { visible: true, clock: 0 };
  const slot = warmSlot({ imageGrid, destroy: s => destroyed.push(s),
    visible: () => state.visible, now: () => state.clock,
    schedule(fn, ms) { assert.equal(ms, 60000); timers.add(fn); return fn; },
    unschedule: fn => timers.delete(fn) });
  const session = {};
  return { state, session, files, entries, destroyed, reads, timers, manifest, slot,
    park: (s = session, options) => slot.park(s, { ...request, ...options }, manifest, entries, files),
    claim: (options, signal = new AbortController().signal) =>
      slot.claim({ ...request, prompt: "A blue boat", ...options }, manifest, signal) };
}

test("all five metadata reads start before any completes; claimed device survives hide and old timers", async () => {
  const f = setup();
  assert.ok(f.park());
  const [expire] = f.timers;
  const gate = Promise.withResolvers();
  f.state.gate = gate.promise;
  const pending = f.claim();
  assert.equal(new Set(f.reads).size, 5);
  await assert.rejects(f.claim(), /already running/);
  gate.resolve();
  assert.equal(await pending, f.session);
  assert.equal(f.timers.size, 0);
  f.state.visible = false;
  f.slot.invalidate();
  assert.deepEqual(f.destroyed, []);
  f.state.visible = true;
  f.park();
  expire();
  assert.equal(await f.claim(), f.session);
});

test("cancel during stalled checks releases immediately and late replies cannot affect replacement", async () => {
  const f = setup(), gate = Promise.withResolvers(), controller = new AbortController();
  f.park();
  f.state.gate = gate.promise;
  const pending = f.claim({}, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(f.destroyed, [f.session]);
  const next = {};
  f.park(next);
  gate.resolve();
  assert.equal(await f.claim(), next);
  assert.equal(f.destroyed.length, 1);
});

test("a cancelled request cannot consume another job's idle session", async () => {
  const f = setup();
  f.park();
  await assert.rejects(f.claim({}, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(await f.claim(), f.session);
});

for (const reason of ["timer", "deadline", "deadline during check", "hidden", "device lost"]) {
  test(reason + " prevents reuse", async () => {
    const f = setup();
    f.park();
    if (reason === "timer") [...f.timers][0]();
    if (reason === "deadline") f.state.clock = 60000;
    const pending = f.claim();
    if (reason === "deadline during check") f.state.clock = 60001;
    if (reason === "hidden") f.state.visible = false;
    if (reason === "device lost") f.session.error = Error();
    assert.equal(await pending, null);
    assert.deepEqual(f.destroyed, [f.session]);
    assert.equal(f.timers.size, 0);
  });
}

for (const change of ["size", "stamp", "removed", "pins"]) {
  test("changed cache rejects reuse – " + change, async () => {
    const f = setup(), { name, handle } = f.entries.at(-1);
    f.park();
    if (change === "size") f.files[name].size--;
    if (change === "stamp") f.files[name].lastModified++;
    if (change === "removed") handle.getFile = async () => { throw Error(); };
    if (change === "pins") f.manifest.files[name].parts[0] = "changed";
    assert.equal(await f.claim(), null);
    assert.deepEqual(f.destroyed, [f.session]);
  });
}

test("rotation, revision, delivery, reference, inspection and low memory bypass reuse before reads", async () => {
  for (const options of [{ width: 1024, height: 768 }, { revision: "other" },
    { delivery: "other" }, { reference: {} }, { action: "inspect" }, { retain: false }]) {
    const f = setup();
    f.park();
    assert.equal(await f.claim(options), null);
    assert.equal(f.reads.length, 0);
    assert.deepEqual(f.destroyed, [f.session]);
  }
});

test("hidden completion and incomplete inventory cannot park", () => {
  for (const modify of [f => f.state.visible = false, f => f.entries.pop(),
    f => f.entries[0] = f.entries[1], f => Object.values(f.files)[0].lastModified = 0]) {
    const f = setup();
    modify(f);
    assert.equal(f.park(), false);
    assert.deepEqual(f.destroyed, [f.session]);
    assert.equal(f.timers.size, 0);
  }
});

test("expiry interrupts a stalled check and leaves the next session alone", async () => {
  const f = setup(), gate = Promise.withResolvers();
  f.park();
  f.state.gate = gate.promise;
  const pending = f.claim();
  [...f.timers][0]();
  assert.equal(await pending, null);
  const replacement = {};
  f.park(replacement);
  gate.resolve();
  assert.equal(await f.claim(), replacement);
  assert.deepEqual(f.destroyed, [f.session]);
});

test("hiding then returning drops idle state even if the tab is visible again", async () => {
  const f = setup();
  f.park();
  f.state.visible = false;
  f.slot.invalidate();
  f.state.visible = true;
  assert.equal(await f.claim(), null);
  assert.equal(f.reads.length, 0);
  assert.deepEqual(f.destroyed, [f.session]);
});
