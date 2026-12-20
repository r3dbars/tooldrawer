import test from "node:test";
import assert from "node:assert/strict";
import atelier from "../src/telemetry/controls/atelier.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { read as readRepo } from "./helpers.mjs";

const read = f => readRepo("src/ui/" + f);
const html = { "atelier/in-chat.html": read("atelier/in-chat.html"), "atelier/home.html": read("atelier/home.html") };
const js = Object.fromEntries(
  ["atelier/chat-search.js", "atelier/home.client.js", "atelier/walk.js", "craft/commands.js", "craft/directory.js"]
    .map(f => [f, read(f)]),
);
// The story page script (bundled with chat-search.js) also sends atelier labels.
const page = readRepo("public/in-chat/page.js");
const tagged = src => [...src.matchAll(/data-td-control="([^"]+)"|dataset\.tdControl = "([^"]+)"/g)].map(m => m[1] || m[2]);
const called = src => [...src.matchAll(/"(atelier\.[a-z0-9_.]+)"/g)].map(m => m[1]);

test("atelier control IDs are valid, sorted, unique and merged", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("atelier:")), []);
  assert.deepEqual([...atelier].sort(), atelier);
  assert.equal(new Set(atelier).size, atelier.length);
  for (const id of atelier) assert.ok(CONTROL_SET.has(id), id);
});

test("every atelier label in the pages and scripts is listed, and every listed label is used", () => {
  const used = new Set();
  for (const src of Object.values(html)) for (const id of tagged(src)) used.add(id);
  for (const src of Object.values(js)) for (const id of called(src)) used.add(id);
  for (const id of [...tagged(page), ...called(page)]) used.add(id);
  for (const id of used) assert.ok(atelier.includes(id), "unlisted " + id);
  for (const id of atelier) assert.ok(used.has(id), "never used " + id);
});

test("a press is counted once: labels tagged in markup are never also sent from script", () => {
  const markup = new Set([...Object.values(html), ...Object.values(js)].flatMap(tagged));
  for (const [file, src] of Object.entries(js))
    for (const [, id] of src.matchAll(/control\("(atelier\.[a-z0-9_.]+)"/g))
      assert.ok(!markup.has(id), file + " sends " + id + " that markup already tags");
  // The homepage tags only plain links and the replay button. Search, the menu, rail stops,
  // pips and the footer wave keep their own script handlers and are not tagged.
  const chat = html["atelier/in-chat.html"];
  for (const sel of [/data-search[^>]*data-td-control/, /menu-btn[^>]*data-td-control/, /class="st"[^>]*data-td-control/,
    /<a [^>]*data-k=[^>]*data-td-control/, /id="peg"[^>]*data-td-control/, /peg-hint[^>]*data-td-control/])
    assert.doesNotMatch(chat, sel);
});

test("atelier control calls pass only fixed fields, never text, links or names", () => {
  for (const [file, src] of Object.entries(js)) {
    for (const [call] of src.matchAll(/control\((?:"atelier\.[a-z_]+"|how)[^;]*\);/g)) {
      // A slider position coerced to a number (+range.value) is the only field value allowed.
      const fields = call.replace(/^control\((?:"[^"]+"|how)/, "").replaceAll("+range.value", "0");
      assert.doesNotMatch(fields, /textContent|innerText|\.value\b|\.name\b|href|aria-label|quote|input\b/, file + ": " + call);
    }
  }
  // The search dialog never reports the query; it already sends matches and an intent class.
  assert.doesNotMatch(js["atelier/chat-search.js"], /control\([^)]*input\.value/);
});

test("search and sample failures report the original error before the existing fallback", () => {
  const search = js["atelier/chat-search.js"];
  assert.match(search, /\.catch\(err => \{\n\s+reportError\("network", err, \{ err_site: "chat_search" \}\);\n\s+searchDataP = null;/);
  assert.match(search, /takeAudio\(\)\.catch\(err => reportError\("storage", err, \{ err_site: "file_handoff" \}\)\)/);
  const home = js["atelier/home.client.js"];
  assert.match(home, /reportError\("playback", error, \{ tool: d\.id \}\);\n\s+clear\(\);/);
  assert.match(home, /reportError\("storage", err, \{ tool: "transcribe", err_site: "file_handoff" \}\);\n\s+notify\(/);
  assert.match(home, /reportError\("output", err\);\n\s+metric\("action_taken", "copy_failed"/);
  assert.match(js["atelier/walk.js"], /reportError\("output", err, \{ tool: d\.id \}\);/);
});

test("/tools keyboard search shortcut and clear send one control each, kept only in the local log while reporting is off", async () => {
  const { installDirectory } = await import("../src/ui/craft/directory.js");
  const { diagnosticLog } = await import("../src/ui/metrics.js");
  const listeners = {};
  const input = { value: "noisy", tagName: "INPUT", focus() {}, select() {}, dispatchEvent() {} };
  const doc = {
    defaultView: { location: { pathname: "/tools" }, HTMLAnchorElement: class {} },
    querySelector: () => input,
    getElementById: () => ({ querySelectorAll: () => [], contains: () => false }),
    addEventListener: (type, fn) => (listeners[type] = fn),
    removeEventListener() {},
  };
  const stop = installDirectory(doc);
  const key = (k, extra = {}) => {
    const e = { key: k, target: extra.target ?? { tagName: "BODY" }, metaKey: false, ctrlKey: false, altKey: false,
      shiftKey: false, defaultPrevented: false, isComposing: false, keyCode: 0, preventDefault() { this.defaultPrevented = true; }, ...extra };
    listeners.keydown(e);
    return e;
  };
  const before = diagnosticLog().length;
  assert.ok(key("k", { metaKey: true }).defaultPrevented);
  assert.ok(key("/").defaultPrevented);
  assert.ok(key("Escape", { target: input }).defaultPrevented);
  assert.equal(input.value, "");
  key("Escape", { target: input }); // already empty: nothing to clear, nothing sent
  stop();
  const entries = diagnosticLog().slice(before).filter(e => e.event === "control");
  assert.deepEqual(entries.map(e => e.action),
    ["atelier.directory_search_shortcut", "atelier.directory_search_shortcut", "atelier.directory_search_clear"]);
  for (const e of entries) {
    assert.equal(e.sent, false);
    assert.deepEqual(e.fields, {});
  }
});
