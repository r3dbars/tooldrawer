// The model line under Edit Video: saved, partly saved, removed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compactBucket, downloadMB, reframeBucket, videoBucket } from "../src/tools/model-storage.js";
import { CLARITY_BYTES, CLARITY_URL } from "../src/tools/edit-video/clarity.js";
import { VIDEO_ASSETS, VIDEO_CACHE } from "../src/tools/edit-video/assets.js";
import { DOWNLOAD_SIZE, DRAWERS } from "../src/tools/drawers.js";
import { showModelNote } from "../src/ui/model-note.js";

globalThis.__SITE_BUILD__ = true;
const files = new Map([...VIDEO_ASSETS.map(file => [file.url, file.bytes]), [CLARITY_URL, CLARITY_BYTES]]);

class Element extends EventTarget {
  constructor(tag) {
    super();
    Object.assign(this, { tag, children: [], attributes: {}, className: "", text: "", hidden: false, isConnected: true, style: {} });
    const names = new Set();
    this.classList = { contains: n => names.has(n), remove: n => names.delete(n), toggle: (n, on) => on ? names.add(n) : names.delete(n) };
  }
  get textContent() { return this.text + this.children.map(c => typeof c === "string" ? c : c.textContent).join(""); }
  set textContent(value) { this.children = []; this.text = value; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  before(...nodes) { this.above = nodes; }
  replaceChildren(...nodes) { this.text = ""; this.children = nodes; }
  setAttribute(name, value) { this.attributes[name] = value; }
  closest() { return this.app; }
  remove() {}
  focus() {}
}

function page(t, saved, tool = {}, id = "edit-video") {
  const bucket = id === "reframe-video" ? reframeBucket : videoBucket;
  const buckets = new Map([[compactBucket, new Set(["https://example.com/other-tool.onnx"])]]);
  if (saved) buckets.set(bucket, new Set(saved));
  const globals = {
    document: Object.assign(new EventTarget(), { createElement: tag => new Element(tag), hidden: true }),
    window: Object.assign(new EventTarget(), { confirm: () => true }),
    location: new URL("https://tooldrawer.app/" + id),
    navigator: { onLine: true },
    MutationObserver: class { observe() {} disconnect() {} },
    caches: {
      has: async name => buckets.has(name),
      open: async name => ({ keys: async () => [...buckets.get(name)].map(url => ({ url })) }),
      delete: async name => buckets.delete(name),
    },
  };
  const before = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [key, value] of before) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key];
  });
  const bar = new Element("div");
  bar.app = new Element("div");
  showModelNote(id, bar, () => tool);
  const [note, remove] = bar.children;
  return { buckets, note, remove };
}
const until = async check => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(check(), String(check));
};

test("the stated size covers every pinned file", () => {
  assert.equal(videoBucket, VIDEO_CACHE);
  const mb = [...files.values()].reduce((sum, bytes) => sum + bytes, 0) / 1e6;
  assert.ok(Math.abs(downloadMB["edit-video"] - mb) < 5, mb + " MB pinned");
  assert.equal(DOWNLOAD_SIZE["edit-video"], downloadMB["edit-video"] + " MB");
  assert.ok(VIDEO_ASSETS.some(file => file.url === CLARITY_URL), "the list names every file the job needs");
});

test("nothing saved shows the size and no Delete button", async t => {
  const { note, remove } = page(t);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(note.textContent, "Cohere Transcribe 2 Nano · 580 MB on first use");
  assert.equal(remove.hidden, true);
});

test("every file tool with a model has a line that says its size", async t => {
  // The drawer itself says the size only for a tool that downloadMB does not list.
  for (const { id } of DRAWERS.filter(tool => tool.id in downloadMB)) {
    const { note } = page(t, null, {}, id);
    assert.match(note?.textContent ?? "", / MB on (?:open|first use)$/, id + ": add its model to models in src/ui/model-note.js");
  }
  await new Promise(r => setTimeout(r, 20));
});

test("each missing file keeps the model from reading as ready, and what is saved can be deleted", async t => {
  for (const missing of files.keys()) {
    const { note, remove } = page(t, [...files.keys()].filter(url => url !== missing));
    await until(() => !remove.hidden);
    assert.doesNotMatch(note.textContent, /Ready/, missing);
  }
});

test("Delete removes older revisions too, and only this tool's files", async t => {
  let released = 0;
  const { buckets, note, remove } = page(t, [...files.keys(), "https://example.com/older-revision.onnx"],
    { releaseModel: async () => { released++; } });
  await until(() => /Ready on this device/.test(note.textContent));
  assert.equal(remove.hidden, false);
  await remove.onclick();
  assert.equal(released, 1);
  assert.deepEqual([...buckets.keys()], [compactBucket]);
  assert.equal(remove.hidden, true);
  assert.match(note.textContent, /580 MB on first use/);
});

test("the file list is never part of a page's first load", () => {
  for (const file of ["src/ui/model-note.js", "src/tools/model-storage.js"]) {
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /^import[^\n]*edit-video/m, file);
  }
});

test("Reframe Video footer renders all 5 Hugging Face model links and 23 MB on first use", async t => {
  const { note, remove } = page(t, null, {}, "reframe-video");
  await new Promise(r => setTimeout(r, 20));
  const links = note.children.filter(c => typeof c === "object" && c.tag === "a");
  assert.deepEqual(
    links.map(a => [a.textContent, a.href]),
    [
      ["LeanScene", "https://huggingface.co/lucasjacks0n/LeanScene"],
      ["YuNet", "https://huggingface.co/pollen-robotics/face_detection_yunet_2026may"],
      ["D-FINE Nano", "https://huggingface.co/onnx-community/dfine-nano-coco-ONNX"],
      ["LR-ASD", "https://huggingface.co/saracen9/lr-asd-talkset"],
      ["Silero VAD", "https://huggingface.co/istupakov/silero-vad-onnx"],
    ],
  );
  for (const a of links) {
    assert.equal(a.target, "_blank");
    assert.equal(a.rel, "noopener noreferrer");
    assert.match(a.title, /on Hugging Face$/);
  }
  assert.equal(note.textContent, "LeanScene, YuNet, D-FINE Nano, LR-ASD, Silero VAD · 23 MB on first use");
  assert.equal(remove.hidden, true);
});
