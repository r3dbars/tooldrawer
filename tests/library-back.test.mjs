import assert from "node:assert/strict";
import test from "node:test";
import { Element } from "./helpers.mjs";

test("Back to the directory library focuses the rebuilt tool button after Enter", async t => {
  // Pick the directory edition before importing the shell or its metrics.
  globalThis.__TD_DIR__ = true;
  t.after(() => { delete globalThis.__TD_DIR__; });
  const { checkReports } = await import("./reports.mjs");
  checkReports(t, "home");

  const frames = [], entries = [], ids = new Map();
  const paint = () => frames.splice(0).forEach(fn => fn());
  class PageElement extends Element {
    focus() { document.activeElement = this; }
    closest() { return null; }
    appendChild(node) { this.append(node); }
    contains(node) { return this.all().includes(node); }
    get firstElementChild() { return this.firstChild; }
  }
  const create = tag => new PageElement(tag);
  const byId = id => {
    if (!ids.has(id)) ids.set(id, create("div"));
    return ids.get(id);
  };
  const body = create("body");
  const panels = byId("tool-panels");
  const all = panels.querySelectorAll.bind(panels);
  panels.querySelectorAll = s => all(s === "main[data-panel]" ? "main" : s);
  byId("intro").innerHTML = "<h1></h1><p></p>";
  byId("app").innerHTML = '<header class="hd"><span class="brand"></span></header>';
  byId("app").append(panels);
  const brand = byId("app").querySelector(".brand");
  brand.childNodes = [];
  brand.replaceWith = button => { brand.parent.replaceChildren(button); };
  globalThis.document = Object.assign(new EventTarget(), {
    body, activeElement: body, documentElement: create("html"), hasFocus: () => true,
    createElement: create, getElementById: byId, querySelector: () => null, querySelectorAll: () => [],
  });
  globalThis.requestAnimationFrame = fn => frames.push(fn);
  globalThis.location = window.location = new URL("https://example.com/claude/home");
  globalThis.history = {
    state: { other: true },
    replaceState(state) { this.state = state; },
    pushState(state, _, path) {
      entries.push({ state: this.state, href: location.href });
      this.state = state;
      location.href = new URL(path, location);
    },
    back() {
      const entry = entries.pop();
      this.state = entry.state;
      location.href = entry.href;
      window.dispatchEvent(Object.assign(new Event("popstate"), { state: this.state }));
    },
  };
  t.after(() => {
    for (const key of ["document", "location", "history", "requestAnimationFrame"]) delete globalThis[key];
  });

  const { boot } = await import("../src/ui/boot.js");
  const { state } = await import("../src/ui/app.js");
  state.mountedTools.set("transcribe", {}); // Exercise the real router without starting a tool.
  await boot(null, {});
  paint();
  assert.ok(document.activeElement === body);
  const search = panels.querySelector("input");
  search.focus();
  search.value = "Speech to Text";
  search.oninput();
  const row = () => panels.querySelector(".lib-open");
  const original = row();
  search.onkeydown({ key: "Enter" });
  assert.equal(location.pathname, "/claude/transcribe");
  assert.ok(document.activeElement === byId("toolSwitch"));
  history.back();
  paint();
  assert.equal(state.activeTab, "home");
  assert.equal(search.value, "");
  assert.notEqual(row(), original);
  assert.equal(panels.querySelector("main").hidden, false);
  assert.ok(document.activeElement === row(), "Back returns to the new button");
  assert.deepEqual(history.state, { other: true, tdReturnTool: "transcribe" });

  row().click();
  history.back();
  search.focus();
  paint();
  assert.ok(document.activeElement === search, "keep a newer focus choice");

  // Open the same tool through the switcher, without choosing a library row.
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => { delete globalThis.cancelAnimationFrame; });
  document.createDocumentFragment = () => create("fragment");
  const switcher = byId("toolSwitch");
  switcher.focus();
  switcher.click();
  const item = byId("drawerList").querySelector(".dr-item");
  item.dataset.tool = item.getAttribute("data-tool");
  item.closest = selector => selector === "button.dr-item[data-tool]" ? item : null;
  byId("toolDrawer").dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: item }));
  assert.equal(state.activeTab, "transcribe");
  assert.ok(document.activeElement === switcher);
  history.back();
  paint();
  assert.equal(state.activeTab, "home");
  assert.ok(document.activeElement === switcher, "an earlier library pick cannot override the switcher");
  assert.deepEqual(history.state, { other: true });

  row().click();
  const home = byId("app").querySelector(".brand");
  home.focus();
  home.click();
  paint();
  assert.equal(state.activeTab, "home");
  assert.equal(history.state, null);
  assert.ok(document.activeElement === home, "an explicit Home visit has no return target");
});
