import test from "node:test";
import assert from "node:assert/strict";
import { mountModelStorage } from "../src/ui/model-storage.js";
import { installModelStorage } from "../src/ui/model-storage-entry.js";

class Element {
  constructor(tag) {
    this.tag = tag;
    this.dataset = {};
    this.children = [];
    this.attributes = {};
  }
  get firstChild() { return this.children[0]; }
  get textContent() { return this.children.map(child => child.textContent ?? child).join(" "); }
  set textContent(text) { this.replaceChildren(text); }
  append(...children) {
    for (const child of children) if (child instanceof Element) child.parent = this;
    this.children.push(...children);
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  after(node) {
    node.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, node);
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  setAttribute(key, value) { this.attributes[key] = value; }
  focus() { document.activeElement = this; }
  nodes() { return [this, ...this.children.flatMap(child => child.nodes?.() ?? [])]; }
  contains(node) { return this.nodes().includes(node); }
  find(tag, name) {
    return this.nodes().find(node => node.tag === tag && !node.hidden &&
      (!name || (node.attributes["aria-label"] || node.textContent) === name));
  }
}

const ready = { id: "a", label: "Sketch", state: "ready", stored: 2e9, total: 2e9 };
const part = { id: "b", label: "Ink", state: "partial", stored: 250e6, total: 1e9 };
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t, listLocalModels, removeModel) {
  globalThis.document = { createElement: tag => new Element(tag) };
  t.after(() => { delete globalThis.document; });
  const root = new Element("main");
  const dispose = mountModelStorage(root, { listLocalModels, removeModel });
  return { root, dispose, action: name => root.find("button", name) };
}

test("browser scope, measured bytes and unknown storage stay distinct from missing", async t => {
  const { root, action } = setup(t, async () => [ready, part,
    { ...ready, id: "c", label: "Cloud", state: "unknown" },
    { ...ready, id: "d", label: "Moon", state: "unchecked" },
    { ...ready, id: "e", label: "Sun", state: "missing" }], () => assert.fail("unexpected removal"));
  assert.match(root.textContent, /Checking storage/);
  await tick();
  assert.match(root.textContent, /download it again.*Downloaded, 2 GB.*250 MB of 1 GB.*Storage unavailable.*Not yet verified/);
  assert.doesNotMatch(root.textContent, /Sun/);
  assert.equal(action("Remove Cloud"), undefined);
  assert.ok(action("Remove Moon"));
  assert.equal(root.find("progress").value, part.stored);
  assert.equal(root.find("progress").max, part.total);
  assert.equal(root.find("ul").attributes["aria-busy"], "false");
});

test("only the explicitly confirmed ID is removed once and checked again", async t => {
  const gate = Promise.withResolvers();
  const calls = [];
  const { root, action } = setup(t, async () => calls.length ? [ready] : [ready, part],
    async id => { calls.push(id); await gate.promise; });
  await tick();
  const remove = action("Remove Ink");
  remove.onclick();
  assert.equal(document.activeElement, action("Keep"));
  const stale = action("Remove model Ink");
  action("Keep").onclick();
  assert.equal(document.activeElement, remove);
  stale.onclick();
  assert.deepEqual(calls, []);
  remove.onclick();
  const confirm = action("Remove model Ink");
  assert.equal(confirm.dataset.tdControl, "app.clear_cache");
  const pending = confirm.onclick();
  confirm.onclick();
  assert.deepEqual(calls, ["b"]);
  assert.match(root.textContent, /Removing Ink/);
  assert.equal(document.activeElement.attributes.role, "status");
  gate.resolve();
  await pending;
  assert.match(root.textContent, /Removed Ink/);
  assert.ok(action("Remove Sketch"));
  assert.equal(action("Remove Ink"), undefined);
});

test("failed, incomplete and unverifiable removal never claim success or leak errors", async t => {
  let attempts = 0;
  const { root, action } = setup(t, async () => {
    if (attempts === 3) throw Error("private detail");
    return [ready];
  }, async () => { if (++attempts === 1) throw Error("private detail"); });
  await tick();
  for (const message of [/confirm removal/, /remain/, /confirm removal/]) {
    action("Remove Sketch").onclick();
    await action("Remove model Sketch").onclick();
    assert.match(root.textContent, message);
    assert.doesNotMatch(root.textContent, /Removed Sketch|private detail/);
  }
  assert.ok(action("Check again"));
});

test("leaving storage cancels a removal still waiting for a busy tool", async t => {
  const gate = Promise.withResolvers();
  let signal;
  const { action, dispose } = setup(t, async () => [ready], async (_, options) => {
    signal = options.signal;
    await gate.promise;
  });
  await tick();
  action("Remove Sketch").onclick();
  const pending = action("Remove model Sketch").onclick();
  dispose();
  assert.ok(signal.aborted);
  gate.resolve();
  await pending;
});

test("retry recovers from unavailable inventory and unmount ignores late results", async t => {
  let count = 0;
  const { root, action, dispose } = setup(t, async () => {
    if (!count++) throw Error();
    return [];
  });
  await tick();
  assert.match(root.textContent, /Couldn’t check/);
  const retry = action("Check again");
  await retry.onclick();
  assert.match(root.textContent, /No models saved/);
  dispose();
  const gate = Promise.withResolvers();
  const close = mountModelStorage(root, { listLocalModels: () => gate.promise });
  close();
  root.textContent = "Another view";
  gate.resolve([ready]);
  await tick();
  assert.equal(root.textContent, "Another view");
});

test("near-complete downloads still show the missing bytes", async t => {
  const { root } = setup(t, async () => [{ ...part, total: 2e9, stored: 2e9 - 1 }]);
  await tick();
  assert.match(root.textContent, /1999999999 of 2000000000 bytes/);
});

function website(t) {
  const root = new Element("footer");
  const clear = new Element("button");
  clear.textContent = "Clear cache";
  root.append(clear);
  const events = new EventTarget();
  clear.addEventListener = events.addEventListener.bind(events);
  clear.removeEventListener = events.removeEventListener.bind(events);
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: tag => new Element(tag),
    getElementById: id => id === "clearCacheBtn" ? clear : null,
  });
  t.after(() => { delete globalThis.document; });
  return { root, events };
}

test("website disclosure waits for inventory and opens read-only without removal", async t => {
  const { root } = website(t);
  installModelStorage({});
  assert.equal(root.find("details"), undefined);
  let reads = 0;
  const dispose = installModelStorage({ listLocalModels: async () => { reads++; return [ready]; } });
  const details = root.find("details");
  assert.equal(reads, 0);
  assert.equal(details.find("summary").textContent, "Saved models");
  details.open = true;
  await details.ontoggle();
  assert.equal(reads, 1);
  assert.match(details.textContent, /Individual removal is unavailable.*Sketch/);
  assert.equal(details.find("button"), undefined);
  details.open = false;
  await details.ontoggle();
  assert.doesNotMatch(details.textContent, /Sketch/);
  details.open = true;
  await details.ontoggle();
  assert.equal(reads, 2);
  dispose();
  assert.equal(root.textContent, "Clear cache");
});

test("mixed inventory respects per-entry restrictions and leaves Clear cache intact", async t => {
  const { root, events } = website(t);
  let clears = 0, removals = 0;
  events.addEventListener("click", () => clears++);
  const dispose = installModelStorage({
    listLocalModels: async () => [ready, { ...part, canRemove: false }],
    removeModel: async () => { removals++; },
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  assert.equal(details.find("button", "Remove Ink"), undefined);
  assert.match(details.textContent, /Ink.*can’t be removed on its own/);
  details.find("button", "Remove Sketch").onclick();
  const stale = details.find("button", "Remove model Sketch");
  events.dispatchEvent(new Event("click"));
  assert.equal(clears, 1);
  assert.equal(details.open, false);
  await stale.onclick();
  assert.equal(removals, 0);
  dispose();
  events.dispatchEvent(new Event("click"));
  assert.equal(clears, 2);
});

test("Saved models cannot reopen while Clear cache is asking or deleting", async t => {
  const { root, events } = website(t);
  const clear = document.getElementById("clearCacheBtn");
  let saved = [ready];
  const dispose = installModelStorage({ listLocalModels: async () => saved });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  assert.match(details.textContent, /Sketch/);
  events.dispatchEvent(new Event("click"));
  for (const state of ["hidden", "disabled"]) {
    clear[state] = true;
    details.open = true;
    await details.ontoggle();
    assert.equal(details.open, false);
    assert.doesNotMatch(details.textContent, /Sketch/);
    clear[state] = false;
  }
  saved = [];
  details.open = true;
  await details.ontoggle();
  assert.match(details.textContent, /No models saved/);
  dispose();
});

test("another tab clearing the cache invalidates removal even if the same model returns", async t => {
  const { root } = website(t);
  const channel = {};
  globalThis.window = new EventTarget();
  window.self = window.top = window;
  globalThis.isSecureContext = true;
  navigator.serviceWorker = {};
  t.after(() => { delete globalThis.window; delete globalThis.isSecureContext; delete navigator.serviceWorker; });
  t.mock.method(globalThis, "BroadcastChannel", function () { return channel; });
  t.mock.method(globalThis, "PerformanceObserver", function () { return { observe() {} }; });
  const { watchCode } = await import("../src/ui/offline.js?storage");
  watchCode();
  const saved = new Map([[ready.id, ready]]);
  const dispose = installModelStorage({
    listLocalModels: async () => [...saved.values()],
    removeModel: async id => saved.delete(id),
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  root.find("button", "Remove Sketch").onclick();
  const stale = root.find("button", "Remove model Sketch");
  channel.onmessage({ data: [] });
  assert.equal(details.open, true);
  saved.clear();
  channel.onmessage({ data: { forget: true } });
  saved.set(ready.id, { ...ready });
  await stale.onclick();
  assert.ok(saved.has(ready.id));
  assert.equal(details.open, false);
  assert.doesNotMatch(details.textContent, /Sketch/);
  dispose();
});

test("disposing while the website chunk loads skips inventory entirely", async t => {
  const { root } = website(t);
  let reads = 0;
  const dispose = installModelStorage({ listLocalModels: async () => { reads++; return []; } });
  const details = root.find("details");
  details.open = true;
  const opening = details.ontoggle();
  dispose();
  await opening;
  assert.equal(reads, 0);
  assert.equal(root.textContent, "Clear cache");
});

test("removing the last saved model keeps focus visible through the storage check", async t => {
  const { root } = website(t);
  const removed = [];
  const recheck = Promise.withResolvers();
  const dispose = installModelStorage({
    listLocalModels: async () => removed.length ? recheck.promise : [ready],
    removeModel: async id => { removed.push(id); },
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  details.find("button", "Remove Sketch").onclick();
  assert.deepEqual(removed, []);
  const confirm = details.find("button", "Remove model Sketch");
  confirm.focus();
  const pending = confirm.onclick();
  await tick();
  assert.deepEqual(removed, ["a"]);
  const status = document.activeElement;
  assert.equal(status.attributes.role, "status");
  assert.equal(status.tabIndex, -1);
  assert.equal(status.textContent, "Checking storage…");
  assert.doesNotMatch(status.className, /\broutine\b/);
  recheck.resolve([{ ...ready, state: "missing", stored: 0 }]);
  await pending;
  assert.equal(details.find("li"), undefined);
  assert.ok(details.contains(status));
  assert.equal(document.activeElement, status);
  assert.doesNotMatch(status.className, /\broutine\b/);
  assert.match(status.textContent, /Removed Sketch from this browser/);
  dispose();
});

test("each opening loads a fresh adapter and ignores a late inventory from a closed view", async t => {
  const { root } = website(t);
  let loads = 0, reads = 0, release;
  const pending = new Promise(resolve => { release = resolve; });
  const dispose = installModelStorage({ async load() {
    if (++loads === 1) await pending;
    return { async listLocalModels() { reads++; return [ready]; } };
  } });
  const details = root.find("details");
  assert.equal(loads, 0);
  details.open = true;
  const first = details.ontoggle();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads, 1);
  details.open = false;
  await details.ontoggle();
  details.open = true;
  await details.ontoggle();
  release();
  await first;
  assert.equal(loads, 2);
  assert.equal(reads, 1);
  assert.match(details.textContent, /Sketch/);
  dispose();
});

test("repair explains its scope and size, waits for confirmation and reports measured progress", async t => {
  const { root } = website(t);
  const calls = [], gate = Promise.withResolvers();
  const model = { ...part, canRepair: true, repairBytes: 3500, shared: 1, hasShared: true };
  const dispose = installModelStorage({
    listLocalModels: async () => [calls.length ? { ...model, state: "ready" } : model],
    async repairModel(id, { signal, progress }) {
      calls.push(id);
      assert.ok(!signal.aborted);
      progress(2, 4);
      await gate.promise;
      return { repaired: 1 };
    },
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  const action = name => root.find("button", name);
  action("Repair Ink").onclick();
  assert.match(root.textContent, /files used only by Ink.*3.5 KB.*Shared files stay in place/);
  const stale = action("Repair model Ink");
  assert.equal(document.activeElement, action("Cancel"));
  action("Cancel").onclick();
  stale.onclick();
  assert.deepEqual(calls, []);
  action("Repair Ink").onclick();
  const confirm = action("Repair model Ink");
  assert.equal(confirm.dataset.tdControl, "app.model_repair");
  const transfer = confirm.onclick();
  confirm.onclick();
  assert.equal(root.find("progress").value, 2);
  assert.equal(root.find("progress").max, 4);
  assert.deepEqual(calls, ["b"]);
  gate.resolve();
  await transfer;
  assert.match(root.textContent, /Repaired 1 file for Ink/);
  dispose();
});

test("cancel and closing the disclosure abort repairs without a success message", async t => {
  const { root } = website(t);
  let cancelled = 0;
  const dispose = installModelStorage({
    listLocalModels: async () => [{ ...part, canRepair: true, repairBytes: 1000 }],
    repairModel: (_id, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { cancelled++; reject({ code: "cancelled" }); });
    }),
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  const start = () => {
    root.find("button", "Repair Ink").onclick();
    return root.find("button", "Repair model Ink").onclick();
  };
  const transfer = start();
  root.find("button", "Cancel repair").onclick();
  await transfer;
  assert.match(root.textContent, /Repair stopped/);
  const second = start();
  details.open = false;
  await details.ontoggle();
  await second;
  assert.equal(cancelled, 2);
  assert.doesNotMatch(root.textContent, /Repaired|Ink/);
  dispose();
});

test("cancel during the final storage refresh takes precedence over a late success", async t => {
  const { root } = website(t);
  const saved = Promise.withResolvers();
  const dispose = installModelStorage({
    listLocalModels: async () => [{ ...part, canRepair: true, repairBytes: 1000 }],
    repairModel: () => saved.promise,
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  root.find("button", "Repair Ink").onclick();
  const transfer = root.find("button", "Repair model Ink").onclick();
  root.find("button", "Cancel repair").onclick();
  saved.resolve({ repaired: 1 });
  await transfer;
  assert.match(root.textContent, /Repair stopped\. Completed files are kept\./);
  assert.doesNotMatch(root.textContent, /Repaired 1/);
  dispose();
});

test("a blocked removal can be retried and retained shared files are explained", async t => {
  let calls = 0;
  const { root, action } = setup(t, async () => [{ ...part, shared: 2, hasShared: true, canRemove: calls < 2 }],
    async () => {
      if (!calls++) throw Object.assign(Error("private"), { code: "busy" });
      return { removed: 1, shared: 2 };
    });
  await tick();
  action("Remove Ink").onclick();
  assert.match(root.textContent, /Shared files stay in place/);
  await action("Remove model Ink").onclick();
  assert.match(root.textContent, /busy.*Try again/);
  assert.doesNotMatch(root.textContent, /private|Removed/);
  action("Remove Ink").onclick();
  await action("Remove model Ink").onclick();
  assert.match(root.textContent, /Removed files used only by Ink. Shared files were kept/);
  assert.equal(action("Remove Ink"), undefined);
});

test("a full cache explains recovery and checking again does not restart repair", async t => {
  const { root } = website(t);
  let calls = 0;
  const dispose = installModelStorage({
    listLocalModels: async () => [{ ...part, canRepair: true, repairBytes: 1000 }],
    async repairModel() {
      calls++;
      throw Object.assign(Error("private detail"), { code: "quota_exceeded" });
    },
  });
  const details = root.find("details");
  details.open = true;
  await details.ontoggle();
  const action = name => root.find("button", name);
  action("Repair Ink").onclick();
  await action("Repair model Ink").onclick();
  assert.match(root.textContent, /Free some space and try again/);
  assert.doesNotMatch(root.textContent, /private|Repaired|No repairs needed/);
  await action("Check again").onclick();
  assert.equal(calls, 1);
  assert.ok(action("Repair Ink"));
  dispose();
});
