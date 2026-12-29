import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { onDiagnostic } from "../src/ui/metrics.js";
import { checkReports } from "./reports.mjs";
import { installDirectory } from "../src/ui/craft/directory.js";
import { siteTools } from "../src/worker/site-tools.js";
import { Element } from "./helpers.mjs";

function directory(t) {
  const grid = new Element("div"), search = new Element("input"), note = new Element("div");
  const chosen = [];
  const cards = siteTools.map(({ id, name, tagline, category }) => {
    const card = new Element("a");
    card.dataset = { tool: id, category };
    card.innerHTML = `<h2>${name}</h2><p>${tagline}</p>`;
    card.onclick = () => chosen.push(id);
    return card;
  });
  grid.append(...cards); // The real directory arrives in the document in catalog order.
  grid.querySelectorAll = selector => selector === "a.tool" ? cards : [];
  grid.appendChild = fragment => grid.replaceChildren(...fragment.children);
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: id => ({ tools: grid, dirSearch: search, dirNote: note })[id],
    createElement: tag => new Element(tag),
    createDocumentFragment: () => Object.assign(new Element("fragment"), { appendChild: Element.prototype.append }),
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else delete globalThis.document;
  });
  installDirectory();
  const type = value => {
    search.value = value;
    search.dispatchEvent(new Event("input"));
  };
  const enter = () => search.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter" }));
  function browse() {
    assert.deepEqual(grid.children.filter(c => !c.hidden).map(c => c.dataset.tool), siteTools.map(t => t.id));
    assert.ok(grid.children.every(c => !c.is(".is-top")));
  }
  return { search, type, enter, browse, chosen, note, grid };
}

test("Enter on a bare filename opens nothing while search loads or after it resolves", async t => {
  const { type, enter, browse, chosen, note, grid } = directory(t);
  type("「voice.wav」");
  enter();
  assert.deepEqual(chosen, []);
  browse();
  assert.match(note.textContent, /No clear match/);
  await import("../src/tools/intent.js");
  await nextTurn();
  enter();
  assert.deepEqual(chosen, []);
  browse();
  grid.children.find(card => card.dataset.tool === "cutout").click();
  assert.deepEqual(chosen, ["cutout"]);
});

test("Enter on a quoted instruction can still wait for the ranker", async t => {
  const { type, enter, chosen } = directory(t);
  type('"Transcribe audio.wav"');
  enter();
  assert.deepEqual(chosen, []);
  await import("../src/tools/intent.js");
  await nextTurn();
  assert.deepEqual(chosen, ["transcribe"]);
});

test("a failed ranker import keeps filename searches browsable and ordinary matches usable", async t => {
  let failures = 0;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/craft/directory.js") && specifier.endsWith("/tools/intent.js")) {
        failures++;
        throw new Error("offline");
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { type, enter, browse, chosen, note, grid } = directory(t);
  for (const q of ["voice.wav", "“cutout.png”", "voice.wav；"]) {
    type(q);
    await nextTurn();
    enter();
    assert.deepEqual(chosen, []);
    browse();
    assert.match(note.textContent, /No clear match/);
  }
  assert.ok(failures > 0);
  grid.children[0].click();
  assert.deepEqual(chosen, [siteTools[0].id]);
  type("");
  browse();
  assert.ok(note.hidden);
  type('"clean audio"');
  enter();
  assert.deepEqual(chosen, [siteTools[0].id, "clean-audio"]);
});

test("cold Enter reports the ranked hit without reporting the filename", async t => {
  checkReports(t, "home");
  const rows = [];
  t.after(onDiagnostic(({ event, action, fields }) => {
    if (event === "action_taken") rows.push({ action, ...fields });
  }));
  const { type, enter, search, chosen } = directory(t);
  type('"Transcribe audio.wav"');
  enter();
  search.dispatchEvent(new Event("change"));
  await import("../src/tools/intent.js");
  await nextTurn();
  assert.deepEqual(chosen, ["transcribe"]);
  assert.deepEqual(rows.map(e => [e.action, e.matches]), [["search_hit", 1]]);
  assert.doesNotMatch(JSON.stringify(rows), /audio\.wav/);
});

test("a superseded cold search never borrows the next query's result", async t => {
  checkReports(t, "home");
  const actions = [];
  t.after(onDiagnostic(({ event, action }) => {
    if (event === "action_taken") actions.push(action);
  }));
  const { type, search } = directory(t);
  type('"Transcribe audio.wav"');
  search.dispatchEvent(new Event("change"));
  type("voice.wav");
  search.dispatchEvent(new Event("change"));
  await import("../src/tools/intent.js");
  await nextTurn();
  assert.deepEqual(actions, ["search_empty"]);
});
