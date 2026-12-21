import test from "node:test";
import assert from "node:assert/strict";
import { mountDrawer } from "../src/tools/studio.js";

class MockClassList {
  constructor() {
    this.set = new Set();
  }
  add(...names) {
    for (const n of names) this.set.add(n);
  }
  remove(...names) {
    for (const n of names) this.set.delete(n);
  }
  contains(name) {
    return this.set.has(name);
  }
}

class MockNode extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.classList = new MockClassList();
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.inert = false;
    this.value = "";
    this.style = {};
  }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") this.children.push({ textContent: n });
      else if (n) this.children.push(n);
    }
  }
  prepend(...nodes) {
    this.children.unshift(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.textContent = "";
    for (const n of nodes) {
      if (typeof n === "string") this.textContent += n;
      else if (n) this.children.push(n);
    }
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    const out = [];
    const match = (el) => {
      if (!el?.tagName) return false;
      if (sel.startsWith(".")) return (el.className || "").split(/\s+/).includes(sel.slice(1));
      return el.tagName.toLowerCase() === sel.toLowerCase();
    };
    const walk = (el) => {
      for (const c of el.children || []) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  contains(node) {
    if (node === this) return true;
    return (this.children || []).some((c) => c === node || c.contains?.(node));
  }
  focus() {}
  click() {
    this.onclick?.();
  }
}

function setupStudio(t, toolOverrides = {}) {
  const prevDoc = globalThis.document;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const revoked = [];
  let urlSeq = 0;

  globalThis.document = {
    hidden: false,
    activeElement: null,
    body: new MockNode("body"),
    hasFocus: () => false,
    querySelector: () => null,
    createElement: (tag) => new MockNode(tag),
  };
  URL.createObjectURL = () => `blob:mock-${++urlSeq}`;
  URL.revokeObjectURL = (u) => revoked.push(u);

  t.after(() => {
    globalThis.document = prevDoc;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  });

  const container = new MockNode("main");
  const statuses = [];
  const tool = {
    id: "upscale",
    name: "Image Upscaler",
    pick: "Choose a photo",
    accept: "image/*",
    formats: "JPG, PNG or WebP · up to 0.6 MP and 1,024 px per side",
    ...toolOverrides,
  };
  const drawer = mountDrawer(tool, {
    container,
    onStatus: (s) => statuses.push(s),
    isStandalone: () => false,
    isConnected: () => false,
    browserLink: () => new MockNode("a"),
  });
  const studio = container.children[0];
  const face = studio.querySelector(".intake");
  const body = studio.querySelector(".output");
  const notice = studio.querySelector(".note");
  const fileName = studio.querySelector(".filename");
  const retry = studio.querySelectorAll("button").find((b) => b.textContent === "Retry");
  return { drawer, studio, face, body, notice, fileName, retry, revoked, statuses };
}

test("studio drop handler accepts files directly in chat panels and calls preventDefault", (t) => {
  const { studio, fileName } = setupStudio(t, { id: "cutout", name: "Background Remover" });
  const file = new File([new Uint8Array([1, 2, 3])], "first.png", { type: "image/png" });
  const over = Object.assign(new Event("dragover", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [] },
  });
  studio.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, "copy");

  const drop = Object.assign(new Event("drop", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [file] },
  });
  studio.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.equal(fileName.textContent, "first.png");
});

test("studio replaces an active job or completed result on new drop without blocking", async (t) => {
  const { drawer, face, body, notice, fileName } = setupStudio(t, { id: "upscale" });

  // First drop starts a run.
  const first = new File([new Uint8Array([1, 2, 3])], "first.png", { type: "image/png" });
  drawer.acceptFiles([first], false, false, false, "drop");
  assert.equal(fileName.textContent, "first.png");

  // Second drop while first job is still in flight replaces it immediately instead of dropping it.
  const second = new File([new Uint8Array([4, 5, 6])], "second.png", { type: "image/png" });
  drawer.acceptFiles([second], false, false, false, "drop");
  assert.equal(fileName.textContent, "second.png");
  assert.doesNotMatch(notice.textContent, /Choose Start over/);

  // Simulate a completed result shown on screen, then accept a third file (e.g. second handoff).
  drawer.dispose();
  face.hidden = true;
  body.append(new MockNode("div"));
  const third = new File([new Uint8Array([7, 8, 9])], "third.png", { type: "image/png" });
  drawer.acceptFiles([third], false, false, false, "other");
  assert.equal(fileName.textContent, "third.png");
  assert.doesNotMatch(notice.textContent, /Choose Start over/);
  assert.equal(body.children.length, 0);
});

test("studio keeps an existing result intact when an invalid drop arrives", (t) => {
  const { drawer, face, body, notice } = setupStudio(t, { id: "cutout" });
  face.hidden = true;
  const resultNode = new MockNode("div");
  body.append(resultNode);

  // Two files dropped on a single-file tool warn without wiping the current result.
  const a = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
  const b = new File([new Uint8Array([2])], "b.png", { type: "image/png" });
  drawer.acceptFiles([a, b], false, false, false, "drop");
  assert.equal(notice.textContent, "Choose one file at a time.");
  assert.equal(face.hidden, true);
  assert.equal(body.children[0], resultNode);

  // Empty file warns without wiping the current result.
  drawer.acceptFiles([new File([], "empty.png", { type: "image/png" })], false, false, false, "drop");
  assert.equal(notice.textContent, "Empty file. Choose another copy.");
  assert.equal(face.hidden, true);
  assert.equal(body.children[0], resultNode);
});

test("redact still preserves its masked document until Start over", (t) => {
  const { drawer, face, notice } = setupStudio(t, { id: "redact", name: "Redact" });
  face.hidden = true;
  const replacement = new File([new Uint8Array([1, 2, 3])], "replacement.png", { type: "image/png" });
  drawer.acceptFiles([replacement], false, false, false, "drop");
  assert.match(notice.textContent, /Choose Start over/);
  assert.equal(face.hidden, true);
});
