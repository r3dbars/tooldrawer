// Shared helpers for unit tests. Not a test file itself, so `npm test`
// (tests/*.test.mjs) does not run it directly.
import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";

export const REPO = new URL("../", import.meta.url);

/** Text of a file, by path from the repository root. */
export const read = (path) => readFileSync(new URL(path, REPO), "utf8");

/** Parsed JSON of a file, by path from the repository root. */
export const readJson = (path) => JSON.parse(read(path));

const CONTEXT = 80;
const MAX_LINE = 2 * CONTEXT;

function clip(line, at = 0) {
  if (line.length <= MAX_LINE) return line;
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(line.length, at + CONTEXT);
  return (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "");
}

/**
 * A readable line diff of two texts: "  " for kept lines, "- " for removed and
 * "+ " for added ones. Long lines (JSON replies are one line) are cut to a
 * window around the first character that differs from the paired line.
 */
export function lineDiff(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  // Longest common subsequence table, filled from the end.
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push("  " + clip(a[i]));
      i++, j++;
      continue;
    }
    // Collect one changed run, up to the next kept line.
    const removed = [], added = [];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) removed.push(a[i++]);
      else added.push(b[j++]);
    }
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const old = removed[k], next = added[k];
      let at = 0;
      if (old !== undefined && next !== undefined) while (at < old.length && old[at] === next[at]) at++;
      if (old !== undefined) out.push("- " + clip(old, at));
      if (next !== undefined) out.push("+ " + clip(next, at));
    }
  }
  return out.join("\n");
}

/**
 * Runs the work on a mock clock. Resolves to its outcome and the milliseconds it
 * took. `each`, if given, gets the time before every step.
 */
export async function clock(t, work, each) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hashes = t.mock.method(crypto.subtle, "digest");
  let outcome, waited = 0, checked = 0;
  try {
    work().then(value => { outcome = { value }; }, error => { outcome = { error }; });
    for (; waited <= 120000; waited += 100) {
      // Only network waits advance the clock. A real digest can take any
      // number of event loop turns, and its result can start another digest.
      await nextTurn();
      while (checked < hashes.mock.callCount()) {
        await hashes.mock.calls[checked++].result;
        await nextTurn();
      }
      if (outcome) break;
      await each?.(waited);
      t.mock.timers.tick(100);
    }
  } finally {
    hashes.mock.restore();
    t.mock.timers.reset();
  }
  if (!outcome) throw Error("still waiting");
  return { ...outcome, waited };
}

// A canvas context that takes any call.
const picture = new Proxy({}, { get: (_, name) => () => name === "measureText" ? { width: 1 } : undefined, set: () => true });

/**
 * Enough of a page element to open a real panel without a browser: markup, text,
 * clicks, dialogs, and selectors made of tags, #ids and .classes.
 */
export class Element extends EventTarget {
  nodes = []; attributes = {}; dataset = {}; className = ""; value = ""; hidden = false; clicks = 0;
  style = { setProperty() {}, removeProperty() {} };
  classList = {
    contains: name => this.classes().includes(name),
    add: (...names) => { this.className = [...this.classes(), ...names].join(" "); },
    remove: (...names) => { this.className = this.classes().filter(name => !names.includes(name)).join(" "); },
    toggle: (name, on = !this.classes().includes(name)) => this.classList[on ? "add" : "remove"](name),
  };
  constructor(tag) { super(); this.tag = tag; }
  set innerHTML(html) {
    const open = [this];
    for (const [, end, tag, attributes, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
      if (text?.trim()) open.at(-1).append(text);
      if (end) open.pop();
      if (!tag || end) continue;
      const node = new Element(tag);
      for (const [, name, value = ""] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.setAttribute(name, value);
      open.at(-1).append(node);
      if (tag !== "input" && !attributes.endsWith("/")) open.push(node);
    }
  }
  get parentElement() { return this.parent ?? null; }
  get children() { return this.nodes.filter(n => n instanceof Element); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.nodes[0] ?? null; }
  get textContent() { return this.nodes.map(n => n.textContent ?? n).join(""); }
  set textContent(text) { this.nodes = text === "" ? [] : [String(text)]; }
  append(...nodes) {
    for (const node of nodes) {
      node.parent?.nodes.splice(node.parent.nodes.indexOf(node), 1);
      if (node instanceof Element) node.parent = this;
      this.nodes.push(node);
    }
  }
  replaceChildren(...nodes) { this.nodes = []; this.append(...nodes); }
  insertBefore(node) { this.append(node); }
  before(node) { this.parent.append(node); }
  after(node) { this.parent.append(node); }
  insertAdjacentHTML() {}
  remove() { this.parent?.nodes.splice(this.parent.nodes.indexOf(this), 1); }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "class") this.className = value;
    if (name === "hidden") this.hidden = true;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  hasAttribute(name) { return name in this.attributes; }
  removeAttribute(name) { delete this.attributes[name]; }
  classes() { return this.className.split(" ").filter(Boolean); }
  is(name) { return name[0] === "#" ? this.attributes.id === name.slice(1) : name[0] === "." ? this.classes().includes(name.slice(1)) : this.tag === name; }
  closest(name) { return this.is(name) ? this : this.parent?.closest(name) ?? null; }
  all() { return this.children.flatMap(n => [n, ...n.all()]); }
  querySelectorAll(query) {
    const found = query.split(",").flatMap(selector => selector.trim().split(" ").reduce((from, name) => from.flatMap(n => n.all().filter(n => n.is(name))), [this]));
    return this.all().filter(n => found.includes(n));
  }
  querySelector(query) { return this.querySelectorAll(query)[0] ?? null; }
  getContext() { return picture; }
  focus() {}
  load() {}
  pause() {}
  click() { this.clicks++; const event = new Event("click"); this.onclick?.(event); this.dispatchEvent(event); }
  showModal() { this.open = true; }
  close(value) { this.open = false; this.returnValue = value; this.dispatchEvent(new Event("close")); }
}

/** Named text records as "### <name>\n<text>" blocks, as MCP_SNAPSHOT_DUMP writes them. */
export const formatDump = (entries) => Object.entries(entries).map(([k, v]) => "### " + k + "\n" + v).join("\n\n");

/** Reads formatDump output back into { name: text }. */
export function parseDump(text) {
  const out = {};
  for (const block of ("\n\n" + text).split(/\n\n### /).slice(1)) {
    const end = block.indexOf("\n");
    out[end < 0 ? block : block.slice(0, end)] = end < 0 ? "" : block.slice(end + 1);
  }
  return out;
}

// What wrangler prints about past deployments, newest first in the list given.
export function cloudflare(versions) {
  return (command, action, id) => {
    if (command === "deployments") return JSON.stringify(versions.map((version, i) => ({
      created_on: "2026-01-0" + (9 - i) + "T00:00:00Z",
      versions: version.split ? [{ version_id: version.id, percentage: 50 }, { version_id: "other", percentage: 50 }]
        : [{ version_id: version.id, percentage: 100 }],
    })).reverse());
    const { beta, sha = "c".repeat(40) } = versions.find(version => version.id === id);
    return JSON.stringify({ id, annotations: { "workers/message": "ToolDrawer " + sha },
      resources: { bindings: beta === undefined ? [] : [{ type: "plain_text", name: "FLUX_BETA", text: beta }] } });
  };
}

// A site's private folders in memory. A number is a file of that many bytes.
export function privateFiles() {
  const items = new Map();
  const folder = files => ({ kind: "directory", async *values() {
    for (const value of Object.values(files))
      yield typeof value === "number" ? { kind: "file", getFile: async () => ({ size: value }) } : folder(value);
  } });
  const root = {
    async *entries() { yield* [...items]; },
    async removeEntry(name, options) {
      if (!items.has(name)) throw new DOMException("", "NotFoundError");
      if (!options?.recursive) throw new DOMException("", "InvalidModificationError");
      items.delete(name);
    },
  };
  return { root, getDirectory: async () => root, names: () => [...items.keys()], add: (name, files) => items.set(name, folder(files)) };
}

// Return the annotated tag object, its peeled commit and the main ref as Git would.
export function tagReceipt(cmd, arg, ref, sha, { object = "e".repeat(40), main = sha } = {}) {
  if (cmd === "rev-parse" && arg.startsWith("refs/tags/")) return arg.endsWith("^{}") ? sha : object;
  if (cmd === "ls-remote" && ref?.startsWith("refs/tags/"))
    return main + "\trefs/heads/main\n" + object + "\t" + ref + "\n" + sha + "\t" + ref + "^{}";
}
