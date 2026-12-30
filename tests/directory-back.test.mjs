import assert from "node:assert/strict";
import test from "node:test";
import { installDirectory } from "../src/ui/craft/directory.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

function directory(t) {
  checkReports(t, "home");
  const frames = [], picks = [];
  t.after(onDiagnostic(({ action, fields }) => {
    if (action === "tool_card") picks.push(fields.tool);
  }));
  const body = new Element("body"), dirSearch = new Element("input");
  function card(dataset) {
    const link = new Element("a");
    link.dataset = dataset;
    link.focus = () => { document.activeElement = link; };
    return link;
  }
  const regular = card({ tool: "transcribe", category: "audio" });
  const beta = card({ tool: "generate-image", category: "images", dirBeta: "image generator" });
  const tools = { querySelectorAll: () => [regular, beta], addEventListener(type, fn) { this[type] = fn; } };
  globalThis.history = { state: { other: true }, replaceState(state) { this.state = state; } };
  globalThis.requestAnimationFrame = fn => frames.push(fn);
  globalThis.document = Object.assign(new EventTarget(), {
    body, activeElement: body, defaultView: window, hasFocus: () => true,
    getElementById: id => ({ tools, dirSearch })[id],
  });
  t.after(() => {
    for (const key of ["document", "history", "requestAnimationFrame"]) delete globalThis[key];
  });
  installDirectory();
  const choose = (link, options) => tools.click({ target: { closest: () => link }, detail: 0, ...options });
  function show(persisted) {
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    frames.splice(0).forEach(fn => fn());
  }
  return { choose, show, regular, beta, picks };
}

test("Back restores the chosen link and respects a newer keyboard selection", t => {
  const { choose, show, regular, beta } = directory(t);
  choose(regular);
  show(false);
  assert.ok(document.activeElement === regular);
  beta.focus();
  show(true);
  assert.ok(document.activeElement === beta);
});

test("Back to All tools restores a directory-only link without reporting it", t => {
  const { choose, show, regular, beta, picks } = directory(t);
  choose(regular);
  choose(beta);
  show(false);
  assert.ok(document.activeElement === beta);
  assert.deepEqual(history.state, { other: true, tdReturnTool: "generate-image" });
  assert.deepEqual(picks, ["transcribe"]);
});

test("Back leaves a background tab alone", t => {
  const { choose, show, regular } = directory(t);
  choose(regular);
  document.hasFocus = () => false;
  show(true);
  assert.ok(document.activeElement === document.body);
});

test("Back restores a cached page even when its original load was a reload", t => {
  const { choose, show, regular, beta } = directory(t);
  t.mock.method(performance, "getEntriesByType", () => [{ type: "reload" }]);
  choose(regular);
  choose(beta, { ctrlKey: true });
  show(false);
  assert.ok(document.activeElement === document.body, "leave a reload alone");
  show(true);
  assert.ok(document.activeElement === regular);
});

test("Back still works when navigation timing is blocked", t => {
  const { choose, show, regular } = directory(t);
  t.mock.method(performance, "getEntriesByType", () => { throw new DOMException("Blocked", "SecurityError"); });
  choose(regular);
  show(false);
  assert.ok(document.activeElement === regular);
});
