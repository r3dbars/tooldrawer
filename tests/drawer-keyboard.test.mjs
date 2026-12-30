import test from "node:test";
import assert from "node:assert/strict";
import { createDrawer } from "../src/ui/drawer.js";
import { startingTools } from "../src/tools/registry.js";
import { read } from "./helpers.mjs";
import { createVoiceHarness } from "./voice-harness.mjs";

// Use the shared stand-in page with the picker's selectors and native focus loss
// when a render removes a button. The browser spec also exercises real Tab order.
function picker(t, makeDrawer = createDrawer) {
  createVoiceHarness(t, { chat: true, search: "?td_probe=audit" });
  document.body.innerHTML = '<button id="toolSwitch"></button>' + read("src/ui/drawer.html");
  const byId = document.getElementById = id => document.body.querySelector("#" + id);
  const list = byId("drawerList"), cats = byId("drawerCats"), search = byId("drawerSearch");
  const proto = Object.getPrototypeOf(list);
  const match = proto._m;
  proto._m = function (el, selector) {
    if (selector === "button.dr-item.kb") return el.classList.contains("dr-item") && el.classList.contains("kb");
    if (selector.startsWith("button")) selector = selector.slice(6) || "button";
    if (selector === "[data-show-all]") return !!el.dataset.showAll;
    if (selector === "[data-more-rows]") return !!el.dataset.moreRows;
    if (selector === "[data-cat]") return "cat" in el.dataset;
    return match.call(this, el, selector);
  };
  proto.matches = function (selector) { return this._m(this, selector); };
  proto.focus = function () { document.activeElement = this; };
  const fragment = Object.getPrototypeOf(document.createDocumentFragment());
  const append = fragment.appendChild;
  fragment.appendChild = function (node) {
    if (node.contains(document.activeElement)) document.body.focus();
    append.call(this, node);
  };
  const replace = list.replaceChildren.bind(list);
  list.replaceChildren = (...nodes) => {
    if (list.contains(document.activeElement)) document.body.focus();
    replace(...nodes);
  };
  document.hasFocus = () => true;
  const events = document.createElement("div");
  document.addEventListener = events.addEventListener.bind(events);
  const previousStyle = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
  globalThis.getComputedStyle = () => ({ overflowY: "auto" });
  t.after(() => {
    if (previousStyle) Object.defineProperty(globalThis, "getComputedStyle", previousStyle);
    else delete globalThis.getComputedStyle;
  });
  byId("toolDrawer").style.removeProperty = () => {};
  const drawer = makeDrawer({ activeTab: "voice" }, { tick() {}, chatRow: () => ({}) });
  drawer.setupDrawer();
  drawer.openDrawer(byId("toolSwitch"));
  const rows = () => list.querySelectorAll("button.dr-item[data-tool]");
  const click = target => {
    target.focus();
    byId("toolDrawer").dispatchEvent({ type: "click", target });
  };
  const key = (target, key, options) => {
    let prevented = false;
    events.dispatchEvent({ type: "keydown", target, key, ...options, preventDefault() { prevented = true; }, stopPropagation() {} });
    return prevented;
  };
  return { rows, list, cats, search, click, key, refresh: drawer.renderDrawerList };
}

test("Down from a category enters its first tool and a refresh keeps the focused row", t => {
  const { rows, cats, click, key, refresh, search } = picker(t);
  const images = cats.children.find(c => c.dataset.cat === "images");
  click(images);
  key(images, "ArrowDown");
  assert.equal(document.activeElement.dataset.tool, rows()[0].dataset.tool);
  key(document.activeElement, "ArrowDown");
  refresh();
  assert.equal(document.activeElement.dataset.tool, rows()[1].dataset.tool);
  assert.deepEqual(rows().filter(row => row.tabIndex === 0), [document.activeElement]);
  search.focus();
  refresh();
  assert.ok(document.activeElement === search);
});

test("arrows in search move the single Tab stop and Escape returns to the switcher", t => {
  const { rows, search, key } = picker(t);
  const tools = rows();
  const selected = () => tools.filter(row => row.classList.contains("kb"));
  assert.equal(tools[0].dataset.tool, "voice");
  assert.ok(tools.length > 1);
  search.focus();
  for (const [arrow, index] of [["ArrowDown", 1], ["ArrowUp", 0]]) {
    key(search, arrow);
    assert.ok(document.activeElement === search);
    assert.deepEqual(selected(), [tools[index]]);
    assert.deepEqual(tools.filter(row => row.tabIndex === 0), selected());
  }
  key(search, "Escape");
  assert.equal(document.activeElement.id, "toolSwitch");
});

test("Shift with navigation keys in website search cannot select a tool after a miss", async t => {
  globalThis.__SITE_BUILD__ = true;
  t.after(() => { delete globalThis.__SITE_BUILD__; });
  const site = await import("../src/ui/drawer.js?site");
  const { rows, search, key } = picker(t, site.createDrawer);
  search.focus();
  search.value = "interview-take-2.wav";
  search.dispatchEvent({ type: "input" });
  const selected = () => rows().find(row => row.classList.contains("kb"));
  assert.ok(!selected());
  for (const move of ["ArrowUp", "ArrowDown", "PageUp", "PageDown"]) {
    assert.equal(key(search, move, { shiftKey: true }), false, move);
    assert.ok(!selected());
  }
  assert.equal(key(search, "ArrowDown"), true);
  assert.equal(selected()?.dataset.tool, "voice");
});

test("Show other tools puts focus on the first newly revealed button", t => {
  const { list, search, rows, click, refresh } = picker(t);
  search.value = "remove hiss";
  search.dispatchEvent({ type: "input" });
  const before = rows().length;
  assert.equal(before, 1);
  click(list.querySelector(".dr-more"));
  assert.equal(document.activeElement.dataset.tool, rows()[before].dataset.tool);
  assert.equal(document.activeElement.tabIndex, 0);
  document.hasFocus = () => false;
  refresh();
  assert.ok(document.activeElement === document.body, "a background panel must not reclaim focus");
});

test("scrolling a focused Show more into view waits for activation before adding rows", t => {
  const count = startingTools.length;
  t.after(() => { startingTools.length = count; });
  for (let i = 0; i < 20; i++)
    startingTools.push({ id: "sample-" + i, label: "Sample " + i, category: "audio" });
  const { list, rows, click } = picker(t);
  const before = rows().length;
  const more = list.querySelector("[data-more-rows]");
  more.focus();
  list.dispatchEvent({ type: "scroll" });
  assert.equal(rows().length, before);
  click(more);
  assert.equal(document.activeElement.dataset.tool, rows()[before].dataset.tool);
});

test("category counts distinguish matches from tools and Show in All focuses the match", t => {
  const { list, search, cats, click, rows } = picker(t);
  const images = cats.children.find(c => c.dataset.cat === "images");
  assert.match(images.getAttribute("aria-label"), /^Images, \d+ tools$/);
  search.value = "remove hiss";
  search.dispatchEvent({ type: "input" });
  assert.equal(images.getAttribute("aria-label"), "Images, 0 matches");
  click(images);
  assert.equal(document.getElementById("drawerCount").textContent, "No matches in Images.");
  assert.equal(rows().some(row => row.classList.contains("kb")), false);
  click(list.querySelector(".dr-more-inline"));
  assert.equal(document.activeElement.dataset.tool, "clean-audio");
  assert.equal(document.activeElement.tabIndex, 0);
});

test("a category miss needs an explicit choice, which survives refresh until the query changes", t => {
  const { rows, search, cats, click, key, refresh } = picker(t);
  search.value = "remove hiss";
  search.dispatchEvent({ type: "input" });
  const images = cats.children.find(c => c.dataset.cat === "images");
  click(images);
  search.focus();
  const opened = [];
  for (const row of rows()) row.addEventListener("click", () => opened.push(row.dataset.tool));
  refresh();
  key(search, "Enter");
  assert.deepEqual(opened, []);

  key(search, "ArrowDown");
  refresh();
  assert.ok(document.activeElement === search);
  key(search, "Enter");
  assert.deepEqual(opened, [rows()[0].dataset.tool]);

  search.value = "remove hiss ";
  search.dispatchEvent({ type: "input" });
  key(search, "Enter");
  assert.equal(opened.length, 1);
  const clear = document.getElementById("drawerClear");
  clear.focus();
  clear.click();
  assert.ok(document.activeElement === search);
  assert.equal(search.value, "");
  assert.equal(clear.hidden, true);
  assert.equal(images.getAttribute("aria-pressed"), "true");
  assert.deepEqual(rows().filter(row => row.tabIndex === 0), [rows()[0]]);
});
