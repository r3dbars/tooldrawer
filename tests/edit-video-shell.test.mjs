import test from "node:test";
import assert from "node:assert/strict";
import { mountDrawer, privacyLine } from "../src/tools/studio.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { downloadMB } from "../src/tools/model-storage.js";

const tool = DRAWERS.find((t) => t.id === "edit-video");
const CODECS = ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder", "OffscreenCanvas"];

// Just enough of a page to mount the shared drawer.
class Node extends EventTarget {
  constructor(tag) {
    super();
    Object.assign(this, { tag, children: [], attributes: {}, dataset: {}, className: "", text: "", hidden: false, style: {}, clicks: 0 });
    this.classList = { add() {}, remove() {} };
  }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(""); }
  set textContent(value) { this.children = []; this.text = value; }
  append(...nodes) { this.children.push(...nodes.filter((n) => n != null).map((n) => typeof n === "string" ? { textContent: n } : n)); }
  replaceChildren(...nodes) { this.textContent = ""; this.append(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  querySelectorAll(query) {
    const found = [];
    for (const child of this.children) {
      if (query.split(",").some((q) => q[0] === "." ? child.className?.split(" ").includes(q.slice(1)) : child.tag === q)) found.push(child);
      found.push(...child.querySelectorAll?.(query) ?? []);
    }
    return found;
  }
  querySelector(query) { return this.querySelectorAll(query)[0] ?? null; }
  focus() {}
  click() { this.clicks++; this.onclick?.(new Event("click")); }
}

function mount(t, { codecs = true, standalone = true, drawn = tool } = {}) {
  const before = CODECS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const page = globalThis.document;
  for (const name of CODECS) {
    if (codecs) globalThis[name] = class {};
    else delete globalThis[name];
  }
  globalThis.document = { createElement: (tag) => new Node(tag), body: new Node("body"), hasFocus: () => false, querySelector: () => null };
  const container = new Node("main"), statuses = [];
  const drawer = mountDrawer(drawn, {
    container, isStandalone: () => standalone, isConnected: () => false, onStatus: (text) => statuses.push(text),
    browserLink: () => Object.assign(new Node("a"), { text: "tooldrawer.app/edit-video" }),
  });
  t.after(() => {
    drawer.dispose();
    globalThis.document = page;
    for (const [name, value] of before) {
      if (value) Object.defineProperty(globalThis, name, value);
      else delete globalThis[name];
    }
  });
  const find = (query) => container.querySelector(query);
  return { drawer, statuses, container, find, picker: find("input"), note: () => find(".note").textContent,
    button: (label) => container.querySelectorAll("button").find((b) => b.textContent === label) };
}

test("the first screen names the input, its privacy and the download", (t) => {
  const { find, picker, statuses } = mount(t);
  assert.equal(find(".pick").attributes["aria-label"], "Choose a video");
  assert.equal(picker.accept, "video/*");
  assert.match(find(".pick").textContent, /First use downloads about \d+ MB/);
  assert.equal(privacyLine(tool), "Your video stays on this device");
  assert.equal(statuses.at(-1), "Your video stays on this device");
});

test("choosing a video opens the picker when the browser can edit video", (t) => {
  const { find, picker, note } = mount(t);
  find(".pick").click();
  assert.equal(picker.clicks, 1);
  assert.equal(note(), "");
});

test("a browser without video codecs is told before it picks a file or runs the sample", (t) => {
  const asked = t.mock.method(globalThis, "fetch", async () => { throw new Error("no request expected"); });
  const { find, picker, note, button } = mount(t, { codecs: false });
  find(".pick").click();
  assert.equal(picker.clicks, 0);
  assert.equal(note(), "This browser can't edit video. Use Chrome on a computer.");
  button("Try a sample").onclick();
  assert.equal(asked.mock.callCount(), 0);
  assert.equal(find(".filename").textContent, "");
});

test("a chat without video codecs links to the website", (t) => {
  const { find, picker, note } = mount(t, { codecs: false, standalone: false });
  find(".pick").click();
  assert.equal(picker.clicks, 0);
  assert.equal(note(), "This chat can't edit video. Open tooldrawer.app/edit-video in your browser.");
});

test("the website asks before any file tool fetches a model of 1 GB or more, or of unknown size", (t) => {
  const questions = [], sizes = { ...downloadMB };
  globalThis.__SITE_BUILD__ = true;
  globalThis.window = { confirm: (question) => { questions.push(question); return false; } };
  t.after(() => { delete globalThis.__SITE_BUILD__; delete globalThis.window; Object.assign(downloadMB, sizes); });
  for (const [i, drawn] of DRAWERS.entries()) {
    downloadMB[drawn.id] = i % 2 ? 1200 : undefined;
    const { drawer, find } = mount(t, { drawn });
    drawer.acceptFiles([new File(["x"], "file")]);
    assert.deepEqual(questions.splice(0), [`Download this model (${i % 2 ? "1.2 GB" : "size unknown"}) to this device?`], drawn.id);
    assert.equal(find(".filename").textContent, "", drawn.id + " opens nothing after No");
  }
});

test("Cancel stops the sample and leaves the panel ready to try again", async (t) => {
  const signals = [];
  t.mock.method(globalThis, "fetch", (url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const { statuses, note, button, find } = mount(t);
  button("Try a sample").onclick();
  for (let i = 0; i < 100 && !signals.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(statuses.at(-1), "Working on this device");
  button("Cancel").onclick();
  assert.ok(signals.length && signals.every((s) => s.aborted), "every request was cancelled");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(note(), "Stopped. You can try again.");
  assert.equal(button("Retry").hidden, false);
  assert.equal(find(".intake").hidden, false);
  assert.equal(statuses.at(-1), "Your video stays on this device");
});
