// A stand-in page for the shared file drawer: no layout, no browser, no model.
import assert from "node:assert/strict";
import { mountDrawer, needs, registerNeed } from "../src/tools/studio.js";
import { checkReports } from "./reports.mjs";

class MockClassList {
  constructor() { this.set = new Set(); }
  add(...names) { for (const n of names) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(name) { return this.set.has(name); }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : !!force;
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
}

export class MockNode extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.classList = new MockClassList();
    this.className = "";
    this._text = "";
    this.hidden = false;
    this.disabled = false;
    this.inert = false;
    this.value = "";
    this.style = { removeProperty(k) { delete this[k]; } };
    this.dataset = {};
    this.open = false;
    this.returnValue = "";
  }
  get textContent() { return this._text; }
  set textContent(v) {
    this._text = v == null ? "" : String(v);
    this.children = [];
  }
  get firstChild() { return this.children[0] ?? null; }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") this.children.push({ textContent: n });
      else if (n) { n.parentNode = this; this.children.push(n); }
    }
  }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) {
    this.children = [];
    this._text = "";
    for (const n of nodes) {
      if (typeof n === "string") this._text += n;
      else if (n) {
        n.parentNode = this;
        this.children.push(n);
        if (n.textContent) this._text += n.textContent;
      }
    }
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  removeAttribute(k) { this.attributes.delete(k); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const match = (el) => {
      if (!el?.tagName) return false;
      if (sel === "dialog[open]") return el.tagName === "DIALOG" && el.open;
      if (sel.startsWith(".")) return (el.className || "").split(/\s+/).includes(sel.slice(1));
      if (sel.startsWith("[") && sel.endsWith("]")) return el.attributes?.has(sel.slice(1, -1));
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
  contains(node) { return node === this || (this.children || []).some((c) => c === node || c.contains?.(node)); }
  focus() { if (globalThis.document) globalThis.document.activeElement = this; }
  click() {
    if (this.disabled) return;
    const event = new Event("click");
    this.onclick?.(event);
    this.dispatchEvent(event);
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  showModal() { this.open = true; }
  close(value) {
    if (!this.open) return;
    this.open = false;
    this.returnValue = value ?? "";
    this.dispatchEvent(new Event("close"));
  }
  cloneNode() {
    const copy = new MockNode(this.tagName);
    Object.assign(copy, { type: this.type, accept: this.accept, multiple: this.multiple, hidden: this.hidden, className: this.className });
    return copy;
  }
  replaceWith(next) {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) { this.parentNode.children[i] = next; next.parentNode = this.parentNode; this.parentNode = null; }
  }
}

export function stubNeed(t, id, open) {
  const prev = needs[id];
  t.after(() => registerNeed(id, prev));
  registerNeed(id, { open });
}
export function withSiteBuild(t) {
  const prev = globalThis.__SITE_BUILD__;
  globalThis.__SITE_BUILD__ = true;
  t.after(() => {
    if (prev === undefined) delete globalThis.__SITE_BUILD__;
    else globalThis.__SITE_BUILD__ = prev;
  });
}

export function setupStudio(t, toolOverrides = {}, options = {}) {
  checkReports(t, toolOverrides.id ?? "upscale");
  const prevDoc = globalThis.document;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const revoked = [];
  let urlSeq = 0;

  const docBody = new MockNode("body");
  globalThis.document = {
    hidden: false,
    activeElement: null,
    body: docBody,
    hasFocus: () => false,
    querySelector: (sel) => docBody.querySelector(sel),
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
    isStandalone: () => !!globalThis.__SITE_BUILD__,
    isConnected: () => false,
    browserLink: () => new MockNode("a"),
    ...options,
  });
  const studio = container.children[0];
  const face = studio.querySelector(".intake");
  const body = studio.querySelector(".output");
  const notice = studio.querySelector(".note");
  const fileName = studio.querySelector(".filename");
  const retry = studio.querySelectorAll("button").find((b) => / again$/.test(b.textContent));
  return { drawer, studio, face, body, notice, fileName, retry, revoked, statuses };
}

export const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2));
};
export const until = async (check) => {
  for (let i = 0; i < 120 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check(), String(check));
};

// An error carrying text that must never reach the panel, the log or a report.
export const privateText = "orchid-canary transcript https://example.com/secret.wav";
export const privateError = fields => Object.assign(new Error(privateText), { plain: true, ...fields });
