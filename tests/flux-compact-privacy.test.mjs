import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { setHostSave } from "../src/tools/controls.js";
import { fluxCompact } from "../src/tools/flux-compact.js";
import { createImageTool } from "../src/tools/generate-image.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import imageControls from "../src/telemetry/controls/image.js";
import { Element, readJson } from "./helpers.mjs";

const { revision } = readJson("public/flux/manifest.json");
const ready = { revision, ready: true, stored: fluxCompact.q4.bytes, total: fluxCompact.q4.bytes };
const partial = { ...ready, ready: false, stored: 4 * 1024 ** 2 };
const prompt = "Turn the ceramic canary violet";
const frame = () => ({ width: 32, height: 32, close() {} });
function png(name, shade, width = 32, height = 32) {
  const pixels = Buffer.alloc(width * height * 4, Buffer.from([shade, 16, 48, 255]));
  return new File([encodePng(width, height, pixels)], name, { type: "image/png" });
}

// Use the panel's real object URLs and picker replacement. Reply even after
// termination to simulate messages that were queued just before cancellation.
class Control extends Element {
  cloneNode() { return new Control(this.tag); }
  replaceWith(next) {
    next.parent = this.parent;
    this.parent.nodes[this.parent.nodes.indexOf(this)] = next;
  }
}
async function panel(t, options = {}) {
  const requests = [], jobs = [], saved = [], events = [], writes = [], diagnostics = [];
  const storage = new Proxy({ getItem: () => null, setItem: (...args) => writes.push(args) }, {
    set(_, key, value) { writes.push([key, value]); return true; },
  });
  const window = Object.assign(new EventTarget(), {
    localStorage: storage, sessionStorage: storage, confirm: () => true,
  });
  class Worker {
    postMessage(data) { this.sent = data; jobs.push({ worker: this, data }); }
    terminate() { this.stopped = true; }
    reply(data) { this.onmessage({ data }); }
  }
  const restore = [];
  for (const [key, value] of Object.entries({
    __FLUX_COMPACT__: true, window, Worker, localStorage: storage, sessionStorage: storage,
    document: Object.assign(new EventTarget(), { createElement: tag => new Control(tag), querySelector: () => null }),
    createImageBitmap: frame,
    fetch: async (url, init) => { requests.push([url, init]); return new Response("engine"); },
    ...options,
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restore.push(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const unsubscribe = onDiagnostic(event => diagnostics.push(event));
  setHostSave(async (blob, name) => { saved.push({ blob, name }); return true; });
  let tool;
  t.after(() => {
    tool?.dispose();
    unsubscribe();
    setHostSave(undefined);
    for (const undo of restore) undo();
    assert.deepEqual(writes, []);
    assert.deepEqual(diagnostics, []);
    for (const args of events) assert.ok(args.length === 1 && imageControls.includes("image." + args[0]));
    for (const [url, init] of requests) {
      assert.ok(["/flux/engine.js", fluxCompact.q4.engine, fluxCompact.q8.engine].includes(url));
      assert.deepEqual(Object.keys(init ?? {}), ["signal"]);
    }
    for (const { data } of jobs) {
      assert.equal(data.delivery, "local");
      if (data.action === "generate") continue;
      assert.equal(data.allowDownload, false);
      assert.ok(!data.allowEditDownload && !("prompt" in data) && !("reference" in data));
    }
  });
  const container = new Element("main");
  tool = createImageTool({ container, onBusyChange() {}, onImageEvent: (...args) => events.push(args) });
  await settle();
  const select = label => container.querySelectorAll("select").find(n => n.getAttribute("aria-label") === label);
  const model = select("Image model"), size = select("Image dimensions");
  for (const menu of [model, size]) menu.value = menu.firstChild.value;
  const field = container.querySelector("textarea");
  assert.equal(field.value, "");
  field.value = prompt;
  field.dispatchEvent(new Event("input"));
  const current = () => jobs.at(-1)?.worker;
  return {
    container, model, field, size, jobs, current, saved, events,
    submit: container.querySelector(".primary"),
    button: label => container.querySelectorAll("button").find(n => n.textContent === label),
    async choose(value) {
      assert.ok(!model.disabled);
      model.value = value;
      model.onchange();
      await settle();
      return current();
    },
    attach(file) {
      const input = container.querySelector("input");
      assert.ok(!input.disabled);
      input.files = [file];
      return input.onchange();
    },
    dispose() { tool.dispose(); tool = null; },
    modelRemoved() { tool.modelRemoved(); },
  };
}

test("a pending replacement cannot lose its place to a model switch, removal or queued submit", async t => {
  const decode = Promise.withResolvers(), started = Promise.withResolvers();
  const replacement = png("second-canary.png", 99);
  const p = await panel(t, {
    createImageBitmap(file) {
      if (file !== replacement) return frame();
      started.resolve();
      return decode.promise;
    },
  });
  p.current().reply(ready);
  (await p.choose("original")).reply(ready);
  await p.attach(png("first-canary.png", 70));
  const pending = p.attach(replacement);
  await started.promise;
  p.submit.onclick();
  assert.deepEqual(p.jobs.map(j => j.data.action), ["inspect", "inspect"]);
  assert.ok(p.submit.disabled);
  assert.ok(p.model.disabled);
  assert.ok(p.button("Remove model").disabled);
  decode.resolve(frame());
  await pending;
  assert.ok(!p.submit.disabled && !p.model.disabled);
  p.submit.click();
  assert.equal(p.current().sent.reference, replacement);
  assert.equal(p.current().sent.prompt, prompt);
});

test("disposing during an engine fetch aborts the request and ignores a late response", async t => {
  const response = Promise.withResolvers();
  let signal;
  const p = await panel(t, {
    fetch(url, init) {
      assert.equal(url, fluxCompact.q4.engine);
      signal = init.signal;
      return response.promise;
    },
  });
  assert.ok(p.button("Add reference").disabled);
  assert.equal(signal.aborted, false);
  p.dispose();
  assert.equal(signal.aborted, true);
  response.resolve(new Response("engine"));
  await settle();
  assert.equal(p.jobs.length, 0);
});

test("partial model consent expires on cancellation and cannot be used for a different model", async t => {
  const p = await panel(t);
  assert.equal(p.model.value, "q4");
  p.current().reply(partial);
  assert.match(p.submit.textContent, /resume/i);
  const resume = p.submit.onclick;
  resume();
  const first = p.current();
  assert.equal(first.sent.allowDownload, true);
  first.reply({ transfer: { received: 1024, total: partial.total - partial.stored } });
  p.button("Cancel").click();
  assert.ok(first.stopped);
  const recheck = p.current();
  assert.equal(recheck.sent.action, "inspect");
  const larger = await p.choose("q8");
  assert.ok(recheck.stopped);
  larger.reply({ ...ready, stored: fluxCompact.q8.bytes, total: fluxCompact.q8.bytes });
  recheck.reply(partial);
  resume();
  assert.equal(p.jobs.length, 4);
  assert.equal(p.field.value, prompt);
  p.submit.click();
  assert.equal(p.current().sent.allowDownload, false);
  assert.equal(p.current().sent.revision, revision);
  assert.ok(!p.current().sent.reference);
});

test("late progress, errors and PNGs cannot replace a newer portrait or enter its export", async t => {
  const p = await panel(t);
  p.current().reply(ready);
  p.submit.click();
  const old = p.current();
  p.button("Cancel").click();
  p.current().reply(ready);
  p.size.value = "768x1024";
  p.size.dispatchEvent(new Event("change"));
  p.field.value = "A blue canary in a pine forest";
  p.submit.click();
  const next = p.current();
  assert.deepEqual([next.sent.width, next.sent.height, next.sent.prompt], [768, 1024, p.field.value]);
  const blob = png("portrait.png", 55, 768, 1024);
  next.reply({ ...ready, width: 768, height: 1024, blob });
  const link = p.container.querySelectorAll("a").find(n => n.textContent === "View full size");
  assert.equal(link.hidden, false);
  assert.equal(link.rel, "noopener noreferrer");
  const url = link.href;
  const before = p.container.textContent;
  old.reply({ status: "Finishing image…" });
  old.reply({ ...ready, width: 512, height: 512, blob: png("old.png", 20) });
  old.onerror();
  assert.equal(p.container.textContent, before);
  assert.equal(link.href, url);
  assert.equal(p.events.flat().filter(label => label === "generate_completed").length, 1);
  p.submit.click();
  const interrupted = p.current();
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(interrupted.stopped);
  interrupted.reply({ ...ready, blob: png("late.png", 79) });
  assert.equal(link.href, url);
  assert.equal(p.field.value, "A blue canary in a pine forest");
  await p.button("Save PNG").onclick();
  const [saved] = p.saved;
  assert.equal(saved.name, "tooldrawer-image.png");
  assert.deepEqual(await resolveObjectURL(url).bytes(), await saved.blob.bytes());
  assert.deepEqual(await saved.blob.bytes(), await blob.bytes());
  const { width, height } = parsePng(Buffer.from(await saved.blob.bytes()));
  assert.deepEqual([width, height], [768, 1024]);
  p.dispose();
  assert.equal(resolveObjectURL(url), undefined);
});

test("offline removal respects a busy lock and clears only the selected compact cache", async t => {
  let lock = null;
  const removed = [];
  const p = await panel(t, {
    fetch: async () => new Response("", { status: 503 }),
    navigator: {
      locks: { request(name, options, run) {
        assert.equal(name, "td-klein");
        assert.deepEqual(options, { ifAvailable: true });
        return run(lock);
      } },
      storage: { getDirectory: () => ({ removeEntry: (...args) => removed.push(args) }) },
    },
  });
  await p.choose("q8");
  const remove = p.button("Remove model");
  assert.equal(remove.hidden, false);
  await remove.onclick();
  assert.deepEqual(removed, []);
  assert.equal(remove.hidden, false);
  lock = {};
  await remove.onclick();
  assert.deepEqual(removed, [[fluxCompact.q8.directory, { recursive: true }]]);
  assert.equal(p.field.value, prompt);
  assert.equal(p.jobs.length, 0);
});

const edit = { total: 68_851_712, stored: 4 * 1024 ** 2, ready: false };
const savedEdit = { ...edit, stored: edit.total, ready: true };

test("a warm text worker cannot reuse edit consent across reference replacements", async t => {
  const p = await panel(t);
  p.current().reply({ ...ready, edit });
  p.submit.click();
  const text = p.current();
  assert.ok(!text.sent.allowDownload && !text.sent.allowEditDownload && !text.sent.reference);
  text.reply({ ...ready, edit, width: 512, height: 512, blob: png("lamp.png", 70, 512, 512), resident: true });
  await p.attach(png("canary-cup.png", 40));
  const previousOffer = p.submit.onclick;
  const file = png("canary-lamp.png", 110);
  await p.attach(file);
  previousOffer();
  assert.equal(p.jobs.length, 2, "the old offer must not start a transfer for the new picture");
  assert.match(p.submit.textContent, /69 MB/);
  p.submit.click();
  assert.equal(p.current().sent.reference, file);
  assert.equal(p.current().sent.allowEditDownload, true);
  assert.equal(p.current().sent.allowDownload, false);
});

test("a cancelled edit cannot carry consent or cached readiness from Q4 to Q8", async t => {
  const p = await panel(t);
  p.current().reply({ ...partial, edit });
  const file = png("ceramic-canary.png", 45);
  p.size.value = "1024x576";
  p.size.dispatchEvent(new Event("change"));
  await p.attach(file);
  assert.match(p.submit.textContent, /4\.04 GB.*69 MB/);
  assert.equal(p.jobs.length, 1);
  p.submit.click();
  const both = p.current();
  assert.equal(both.sent.allowDownload, true);
  assert.equal(both.sent.allowEditDownload, true);
  both.reply({ transfer: { edit: true, received: edit.stored, total: edit.total } });
  p.button("Cancel").click();
  const check = p.current();
  const larger = await p.choose("q8");
  larger.reply({ ...partial, total: fluxCompact.q8.bytes, edit: savedEdit });
  check.reply({ ...ready, edit });
  both.reply({ error: "Download interrupted. Retry to resume." });
  assert.equal(p.jobs.length, 4);
  assert.equal(p.field.value, prompt);
  assert.match(p.submit.textContent, /download|resume/i);
  p.submit.click();
  const { sent } = p.current();
  assert.deepEqual([sent.width, sent.height], [1024, 576]);
  assert.equal(sent.reference, file);
  assert.equal(sent.allowDownload, true);
  assert.ok(!sent.allowEditDownload);
});

test("a partial encoder remains removable when the base files are missing", async t => {
  const p = await panel(t);
  p.current().reply({ ...partial, stored: 0, edit });
  const remove = p.button("Remove model");
  assert.equal(remove.hidden, false);
  remove.click();
  assert.equal(p.jobs.length, 2);
  assert.equal(p.current().sent.action, "remove");
  assert.equal(p.current().sent.revision, revision);
  p.current().reply({ stored: 0, ready: false });
  assert.equal(remove.hidden, true);
  assert.equal(p.field.value, prompt);
});

test("discarding a pending reference closes the late bitmap and leaves no draft on a fresh mount", async t => {
  const decode = Promise.withResolvers(), started = Promise.withResolvers();
  const p = await panel(t, {
    createImageBitmap() { started.resolve(); return decode.promise; },
  });
  p.current().reply({ ...ready, edit });
  const pending = p.attach(png("canary-sketch.png", 15));
  await started.promise;
  p.button("Cancel reference check").click();
  const close = t.mock.fn();
  decode.resolve({ ...frame(), close });
  await pending;
  assert.equal(close.mock.callCount(), 1);
  assert.equal(p.field.value, prompt);
  assert.equal(p.submit.textContent, "Generate image");
  p.submit.click();
  assert.ok(!p.current().sent.reference && !p.current().sent.allowEditDownload);
  p.dispose();
  const container = new Element("main");
  const fresh = createImageTool({ container, onBusyChange() {} });
  try {
    await settle();
    p.current().reply({ ...ready, edit });
    assert.equal(container.querySelector("textarea").value, "");
    assert.ok(container.querySelectorAll("img").every(n => !n.src));
  } finally {
    fresh.dispose();
  }
});

test("a silent start or download says so, keeps its measured bytes and recovers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await panel(t);
  const note = p.container.all().find(n => n.role === "status");
  const quiet = /No update for 30 seconds\. You can wait or cancel\.$/;
  p.current().reply(partial);
  p.submit.click();
  const worker = p.current();
  t.mock.timers.tick(30000);
  assert.match(note.textContent, quiet);
  worker.reply({ status: "Checking saved model · 40%" });
  assert.equal(note.textContent, "Checking saved model · 40%");
  t.mock.timers.tick(29999);
  assert.doesNotMatch(note.textContent, quiet);
  worker.reply({ transfer: { received: 1e9, total: 4e9 } });
  t.mock.timers.tick(30000);
  assert.match(note.textContent, /^Downloading model\. .*No update/);
  assert.equal(p.container.querySelector(".td-meter").children[2].getAttribute("aria-valuenow"), "25");
  assert.ok(!worker.stopped && !p.button("Cancel").hidden);
  worker.reply({ transfer: { received: 2e9, total: 4e9 } });
  assert.equal(note.textContent, "Downloading model. Cancel to resume later.");
  p.button("Cancel").click();
  const after = note.textContent;
  t.mock.timers.tick(60000);
  assert.equal(note.textContent, after);
});

test("Clear cache drops the loaded model and asks for a check, keeping the picture and prompt", async t => {
  const p = await panel(t);
  p.current().reply(ready);
  p.submit.click();
  const worker = p.current();
  worker.reply({ ...ready, resident: true, width: 512, height: 512, blob: png("kept.png", 60, 512, 512) });
  assert.ok(!worker.stopped, "the loaded model is kept warm");
  p.modelRemoved();
  assert.ok(worker.stopped);
  assert.equal(p.submit.textContent, "Check model");
  assert.equal(p.field.value, prompt);
  assert.equal(p.button("Save PNG").hidden, false);
  p.submit.click();
  assert.equal(p.current().sent.action, "inspect");
});
