import assert from "node:assert/strict";
import test from "node:test";
import { library } from "../src/ui/library.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

function openLibrary(t) {
  checkReports(t, "home");
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  globalThis.document = { createElement: tag => new Element(tag) };
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else delete globalThis.document;
  });
  const panel = new Element("main");
  const chosen = [];
  library(panel, id => chosen.push(id), null, null, null, () => false).onActivate();
  const input = panel.querySelector("input");
  const type = value => {
    input.value = value;
    input.oninput();
  };
  const key = (key, options) => input.onkeydown({ key, ...options });
  return { panel, chosen, type, key };
}

test("Enter leaves uncertain results for manual selection", t => {
  const { panel, chosen, type, key } = openLibrary(t);
  const actions = [];
  t.after(onDiagnostic(({ action }) => actions.push(action)));
  const query = "design a photo calendar";
  const ranked = rankTools(query, startingTools);
  assert.ok(ranked.message && ranked.matched > 0);
  type(query);
  assert.equal(panel.querySelector("h3").textContent, ranked.message);
  key("Enter");
  assert.deepEqual(chosen, []);
  assert.ok(!actions.includes("library.open_tool") && !actions.includes("tool_card"));

  panel.querySelector(".lib-open").click();
  assert.deepEqual(chosen, [ranked.tools[0].id]);
  assert.ok(actions.includes("library.open_tool") && actions.includes("tool_card"));
});

test("Enter waits for composition to finish, including legacy IME key code 229", t => {
  const { chosen, type, key } = openLibrary(t);
  type("Speech to Text");
  key("Enter", { isComposing: true });
  key("Enter", { isComposing: false, keyCode: 229 });
  assert.deepEqual(chosen, []);
  key("Enter", { keyCode: 13 });
  assert.deepEqual(chosen, ["transcribe"]);
});

test("typing and navigation keep the library open until Enter on a match or browse list", t => {
  const { chosen, type, key } = openLibrary(t);
  for (const query of ["zx", "convert jpg to webp"]) {
    type(query);
    key("Enter");
  }
  type("sharpen a photo");
  for (const name of ["ArrowDown", "ArrowUp", "Tab", "a"]) key(name);
  assert.deepEqual(chosen, []);
  key("Enter");
  type("");
  key("Enter");
  assert.deepEqual(chosen, ["upscale", startingTools[0].id]);
});
