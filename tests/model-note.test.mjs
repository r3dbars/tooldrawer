// The model line under a tool: its size, what is saved, and what Delete removes.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cachedModel } from "../src/tools/cached-model.js";
import { REFRAME_ASSETS } from "../src/tools/reframe-video/assets.js";
import { compactBucket, downloadMB, reframeBucket, videoBucket } from "../src/tools/model-storage.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { models as pins } from "../src/tools/model-manifest.js";
import { phononRuntime } from "../src/tools/phonon.js";
import { PHONON_VOICES } from "../src/tools/phonon-voices.js";
import { CLARITY_BYTES, CLARITY_URL } from "../src/tools/edit-video/clarity.js";
import { VIDEO_ASSETS, VIDEO_CACHE } from "../src/tools/edit-video/assets.js";
import { DOWNLOAD_SIZE, DRAWERS } from "../src/tools/drawers.js";
import { models, showModelNote, refreshModelNote } from "../src/ui/model-note.js";

globalThis.__SITE_BUILD__ = true;
const files = new Map([...VIDEO_ASSETS.map(file => [file.url, file.bytes]), [CLARITY_URL, CLARITY_BYTES]]);

let answer = true;
const asked = [];

class Element extends EventTarget {
  constructor(tag) {
    super();
    Object.assign(this, { tag, children: [], attributes: {}, className: "", text: "", hidden: false, isConnected: true, style: {} });
    const names = new Set();
    this.classList = { contains: n => names.has(n), remove: (...all) => all.forEach(n => names.delete(n)), toggle: (n, on) => on ? names.add(n) : names.delete(n) };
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
  // The Delete question: press one of its two keys, or Escape.
  showModal() {
    asked.push(this.textContent);
    if (answer === "escape") this.close("");
    else this.children[2].children[answer ? 1 : 0].onclick();
  }
  close(value) { this.returnValue = value; this.dispatchEvent(new Event("close")); }
}

function page(t, saved, tool = {}, id = "edit-video", engine) {
  const bucket = engine ? compactBucket : id === "reframe-video" ? reframeBucket : videoBucket;
  const buckets = new Map([[compactBucket, new Map([["https://example.com/other-tool.onnx", null]])]]);
  if (saved) {
    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    for (const url of saved) buckets.get(bucket).set(url, null);
  }
  const storage = {
    has: async name => buckets.has(name),
    open: async name => {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const entries = buckets.get(name);
      return {
        keys: async () => [...entries.keys()].map(url => ({ url })),
        delete: async (r, { ignoreSearch } = {}) => {
          const url = r.url ?? r, same = [...entries.keys()].filter(key => key === url || (ignoreSearch && key.split("?")[0] === url));
          return same.map(key => entries.delete(key)).length > 0;
        },
        match: async url => entries.get(url)?.clone(),
        put: async (url, response) => {
          if (url === storage.fullAt) throw new DOMException("Full", "QuotaExceededError");
          entries.set(url, response);
        },
      };
    },
    delete: async name => buckets.delete(name),
  };
  const globals = {
    document: Object.assign(new EventTarget(), { createElement: tag => new Element(tag), hidden: true, body: new Element("body"), getElementById: () => ({ dataset: { engine } }) }),
    window: new EventTarget(),
    location: new URL("https://tooldrawer.app/" + id),
    navigator: { onLine: true },
    MutationObserver: class { observe() {} disconnect() {} },
    caches: storage,
  };
  const before = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [key, value] of before) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key];
  });
  return { buckets, storage, ...mount(id, tool) };
}

function mount(id, tool = {}) {
  const bar = new Element("div");
  bar.app = new Element("div");
  showModelNote(id, bar, () => tool);
  const [note, remove] = bar.children;
  return { note, remove };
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
  assert.equal(note.textContent, "Cohere Transcribe 2 Nano 580 MB download");
  assert.equal(remove.hidden, true);
});

test("every file tool with a model has a line that says its size", async t => {
  // The drawer itself says the size only for a tool that downloadMB does not list.
  for (const { id } of DRAWERS.filter(tool => tool.id in downloadMB)) {
    const { note } = page(t, null, {}, id);
    assert.match(note?.textContent ?? "", / MB download$/, id + ": add its model to models in src/ui/model-note.js");
  }
  await new Promise(r => setTimeout(r, 20));
});

test("each missing file keeps the model from reading as ready, and what is saved can be deleted", async t => {
  const optional = VIDEO_ASSETS.filter(file => file.optional).map(file => file.url);
  for (const missing of [...files.keys()].filter(url => !optional.includes(url))) {
    const { note, remove } = page(t, [...files.keys()].filter(url => url !== missing));
    await until(() => !remove.hidden);
    assert.doesNotMatch(note.textContent, /Ready/, missing);
  }
});

test("a quota failure keeps other downloads ready and only the missing file needs a retry", async t => {
  const { storage } = page(t);
  const loads = [], notes = [];
  async function load(bucket, url) {
    const bytes = new TextEncoder().encode(url);
    const integrity = "sha256-" + createHash("sha256").update(bytes).digest("base64");
    const result = await cachedModel(url, integrity, bytes.length, undefined, async () => {
      loads.push(url);
      return bytes;
    }, bucket, note => notes.push(note));
    assert.deepEqual(result, bytes);
  }
  async function ready(id) {
    const { note, remove } = mount(id);
    await until(() => !remove.hidden);
    return note.textContent.includes("Ready on this device");
  }
  // Captions uses a subset of Edit Video's bucket. Reframe has a separate one.
  const missing = VIDEO_ASSETS.find(f => f.path === "fire.onnx").url;
  const fill = async () => {
    for (const { url } of REFRAME_ASSETS) await load(reframeBucket, url);
    for (const url of files.keys()) if (url !== missing) await load(videoBucket, url);
    await load(videoBucket, missing);
  };
  storage.fullAt = missing;
  await fill();
  assert.deepEqual(notes.filter(n => n.kind === "error").map(n => n.err.code), ["quota_exceeded"]);
  assert.equal(await ready("edit-video"), false);
  assert.equal(await ready("add-captions"), true);
  assert.equal(await ready("reframe-video"), true);

  storage.fullAt = undefined;
  loads.length = 0;
  await fill();
  assert.deepEqual(loads, [missing]);
  assert.equal(await ready("edit-video"), true);
  loads.length = 0;
  await fill();
  assert.deepEqual(loads, []);
});

test("a model saved by a job reads as ready without the two files the job never asks for", async t => {
  const asked = VIDEO_ASSETS.filter(file => !/special_tokens_map|chat_template/.test(file.path)).map(file => file.url);
  assert.equal(asked.length, VIDEO_ASSETS.length - 2);
  for (const id of ["edit-video", "add-captions"]) {
    const { note } = page(t, asked, {}, id);
    await until(() => /Ready on this device/.test(note.textContent));
  }
});

test("Delete asks first, and Keep it or Escape keeps the files", async t => {
  t.after(() => { answer = true; });
  let released = 0;
  const { buckets, note, remove } = page(t, [...files.keys()], { releaseModel: async () => { released++; } });
  await until(() => /Ready on this device/.test(note.textContent));
  for (answer of [false, "escape"]) {
    asked.length = 0;
    await remove.onclick();
    assert.deepEqual(asked, ["Delete Cohere Transcribe 2 Nano?It will download again when you need it.Keep itDelete"]);
    assert.equal(released, 0);
    assert.equal(buckets.get(videoBucket).size, files.size);
    assert.equal(remove.hidden, false);
  }
});

test("captions needs all encoder parts and Delete clears those parts without touching detectors", async t => {
  const { url, cacheParts: { urls } } = VIDEO_ASSETS.find(f => f.cacheParts);
  const detector = VIDEO_ASSETS.find(f => f.path === "silero.onnx").url;
  const speech = VIDEO_ASSETS.filter(f => f.path.startsWith("nano/")).map(f => f.url);
  const { buckets, note, remove } = page(t, [...speech, detector, ...urls.slice(1, -1)], {}, "add-captions");
  const entries = buckets.get(videoBucket);
  entries.set(url, new Response("", { headers: { "x-tooldrawer-parts": String(urls.length) } }));
  await until(() => !remove.hidden);
  assert.doesNotMatch(note.textContent, /Ready/);
  entries.set(urls.at(-1), new Response(""));
  entries.set(speech[0] + "?td-block=0", new Response(""));
  const complete = mount("add-captions");
  await until(() => complete.note.textContent.includes("Ready on this device"));
  await complete.remove.onclick();
  assert.deepEqual([...entries.keys()], [detector]);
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
  assert.match(note.textContent, /580 MB download/);
});

// Every pinned file of the tools whose files are listed by hand in src/ui/model-note.js.
const phonon = phononRuntime(false).phononAssets(), kitten = kittenRuntime(false).kittenAssets;
const fromHub = repo => Object.keys(pins[repo].files).map(file => `https://huggingface.co/onnx-community/${repo}/resolve/${pins[repo].revision}/${file}`);
const pinned = {
  kokoro: fromHub("Kokoro-82M-v1.0-ONNX"), transcribe: fromHub("moonshine-tiny-ONNX"), cutout: fromHub("ormbg-ONNX"),
  kitten08: kitten(true).map(([url]) => url), kitten: kitten(false).map(([url]) => url),
  phonon: [phonon.weights.url, phonon.tokenizer.url, phonon.config.url, ...PHONON_VOICES.map(voice => phonon.voicesRoot + voice.file)],
};

test("the hand-written model list names the pinned repositories and files", () => {
  assert.deepEqual(Object.keys(pinned).sort(), Object.keys(models).filter(key => models[key].files).sort());
  for (const [key, urls] of Object.entries(pinned)) {
    const { repo, voices, files: needed } = models[key];
    const strays = urls.filter(url => ![repo, voices].some(name => name && url.startsWith(`https://huggingface.co/${name}/resolve/`)));
    assert.deepEqual(strays, [], key + ": Delete would leave these on the device");
    for (const file of needed) assert.ok(urls.some(url => url.endsWith("/" + file)), `${key}: ${file} is not pinned`);
  }
});

test("Delete removes a downloadable voice model with the voices saved for it", async t => {
  const saved = pinned.phonon.slice(0, 4);
  const { buckets, note, remove } = page(t, saved, { clearCache() {} }, "voice", "phonon");
  await until(() => /Ready on this device/.test(note.textContent));
  assert.match(note.textContent, /^Phonon 31M/);
  await remove.onclick();
  assert.deepEqual([...buckets.get(compactBucket).keys()], ["https://example.com/other-tool.onnx"]);
  assert.equal(remove.hidden, true);
});

test("the file list is never part of a page's first load", () => {
  for (const file of ["src/ui/model-note.js", "src/tools/model-storage.js"]) {
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /^import[^\n]*edit-video/m, file);
  }
});

test("Reframe Video footer renders all 5 Hugging Face model links and the 23 MB download", async t => {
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
  assert.equal(note.textContent, "LeanScene, YuNet, D-FINE Nano, LR-ASD, Silero VAD 23 MB download");
  assert.equal(remove.hidden, true);
});

test("a finished job clears the download size, even when a file could not be saved", async t => {
  const { note, remove } = page(t, [...files.keys()].slice(1));
  await until(() => !remove.hidden);
  assert.match(note.textContent, /580 MB download/);
  refreshModelNote("edit-video");
  await until(() => !/580/.test(note.textContent));
  refreshModelNote("cleared");
  await until(() => /580 MB download/.test(note.textContent));
});

test("a job that never loaded the model leaves the download size in place", async t => {
  const { note } = page(t);
  refreshModelNote(undefined);
  await new Promise(r => setTimeout(r, 20));
  assert.match(note.textContent, /580 MB download/);
});

test("Delete leaves saved files alone while the storage view is repairing that bucket", async t => {
  const { buckets, note, remove } = page(t, [...files.keys()]);
  await until(() => /Ready on this device/.test(note.textContent));
  let requested;
  navigator.locks = { request(name, options, work) {
    requested = [name, options.ifAvailable];
    return work(null);
  } };
  await remove.onclick();
  assert.deepEqual(requested, ["td-model-removal:" + videoBucket, true]);
  assert.deepEqual([...buckets.get(videoBucket).keys()], [...files.keys()]);
});
