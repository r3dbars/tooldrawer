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
  t.mock.method(Element.prototype, "focus", function () { document.activeElement = this; });
  note.contains = node => note.children.includes(node);
  const chosen = [];
  const cards = siteTools.map(({ id, name, tagline, category }) => {
    const card = new Element("a");
    card.dataset = { tool: id, category };
    card.innerHTML = `<h2>${name}</h2><p>${tagline}</p>`;
    card.onclick = () => chosen.push(id);
    return card;
  });
  grid.append(...cards); // The real directory arrives in the document in catalog order.
  grid.querySelectorAll = selector => selector === "a.tool" ? cards
    : selector === "a.tool:not([hidden])" ? grid.children.filter(c => !c.hidden) : [];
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

test("Enter ignores unmatched scripts and opens accented titles before and after ranking", async t => {
  const { type, enter, chosen } = directory(t);
  function check() {
    const count = chosen.length;
    type("該当なし");
    enter();
    assert.equal(chosen.length, count);
    type("Spéech to Téxt");
    enter();
    assert.deepEqual(chosen.slice(count), ["transcribe"]);
  }
  check();
  await import("../src/tools/intent.js");
  await nextTurn();
  check();
});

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

// What the search reported, in order, as [action, matches].
function searches(t) {
  checkReports(t, "home");
  const rows = [];
  t.after(onDiagnostic(({ event, action, fields }) => {
    if (event === "action_taken" && action.startsWith("search_")) rows.push({ action, ...fields });
  }));
  return { rows, counts: () => rows.map(e => [e.action, e.matches]) };
}
const ranked = async () => { await import("../src/tools/intent.js"); await nextTurn(); };

test("after a miss Shift+Down selects text and plain Down enters the tool list", async t => {
  const { type, search, enter, chosen, grid, browse } = directory(t);
  search.focus();
  type("interview-take-2.wav");
  await ranked();
  browse();
  const down = shiftKey => search.dispatchEvent(
    Object.assign(new Event("keydown", { cancelable: true }), { key: "ArrowDown", shiftKey }));
  assert.equal(down(true), true, "leave text selection to the browser");
  assert.ok(document.activeElement === search);
  enter();
  assert.deepEqual(chosen, []);
  assert.equal(down(false), false);
  assert.ok(document.activeElement === grid.children[0]);
});

test("Clear search keeps focus when ranking confirms a miss", async t => {
  const { type, search, note } = directory(t);
  type("interview-take-2.wav");
  note.querySelector("button").focus();
  await ranked();
  assert.ok(document.activeElement === note.querySelector("button"));
  document.activeElement.click();
  assert.equal(search.value, "");
  assert.ok(document.activeElement === search);
});

test("a late match returns focus to search when Clear search disappears", async t => {
  const { type, search, note } = directory(t);
  type("transcirbe");
  note.querySelector("button").focus();
  await ranked();
  assert.ok(note.hidden);
  assert.ok(document.activeElement === search);
});

test("Enter alone reports an immediate match once, before it opens", async t => {
  const { counts, rows } = searches(t);
  const { type, enter, search, chosen, grid } = directory(t);
  let atOpen;
  const card = grid.children.find(c => c.dataset.tool === "transcribe"), open = card.onclick;
  card.onclick = () => { atOpen = counts(); open(); };
  type("Speech to Text");
  enter();
  assert.deepEqual(chosen, ["transcribe"], "opened in the same turn");
  assert.deepEqual(atOpen, [["search_hit", 2]], "one report, naming the two tools the title lists");
  search.dispatchEvent(new Event("change"));
  await ranked();
  enter();
  assert.deepEqual(counts(), [["search_hit", 2]], "leaving the field or pressing Enter again adds nothing");
  assert.doesNotMatch(JSON.stringify(rows), /speech to text/i);
});

test("Enter alone reports a delayed match once, with or without a change behind it", async t => {
  const { counts } = searches(t);
  for (const leave of [false, true]) {
    const { type, enter, search, chosen } = directory(t);
    type('"Transcribe audio.wav"');
    enter();
    if (leave) search.dispatchEvent(new Event("change"));
    await ranked();
    assert.deepEqual(chosen, ["transcribe"]);
  }
  assert.deepEqual(counts(), [["search_hit", 1], ["search_hit", 1]]);
});

test("Enter on no match reports one miss, and a new query reports again", async t => {
  const { counts } = searches(t);
  const { type, enter, search, chosen } = directory(t);
  type("voice.wav");
  enter();
  enter();
  await ranked();
  assert.deepEqual(counts(), [["search_empty", 0]]);
  search.dispatchEvent(new Event("change"));
  await nextTurn();
  assert.deepEqual(counts(), [["search_empty", 0]], "leaving the field adds nothing");
  type("Speech to Text");
  search.dispatchEvent(new Event("change"));
  await nextTurn();
  assert.deepEqual(counts(), [["search_empty", 0], ["search_hit", 2]]);
  assert.deepEqual(chosen, []);
});

test("Enter reports nothing for a blank search, while composing or after the words change", async t => {
  const { counts } = searches(t);
  const { type, enter, search, chosen } = directory(t);
  type("   ");
  enter();
  type("Speech to Text");
  for (const composing of [{ isComposing: true }, { keyCode: 229 }])
    search.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", ...composing }));
  assert.deepEqual([counts(), chosen], [[], []]);
  type('"Transcribe audio.wav"');
  enter();
  type("");
  await ranked();
  assert.deepEqual([counts(), chosen], [[], []]);
});

for (const [key, ime] of [["ArrowUp", { isComposing: true }], ["Escape", { keyCode: 229 }]]) {
  test(`directory leaves ${key} to the IME after ranking replaces the focused result`, async t => {
    const { grid, search, type, chosen } = directory(t);
    const visible = () => grid.children.filter(card => !card.hidden);
    grid.querySelectorAll = selector => selector === "a.tool:not([hidden])" ? visible() : [];
    for (const el of [search, ...grid.children]) {
      el.focus = () => { document.activeElement = el; };
      el.closest = selector => selector === "a.tool" && el !== search ? el : null;
    }
    const press = (key, flags) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key }, flags);
      const target = document.activeElement;
      Object.defineProperty(event, "target", { value: target });
      (target === search ? search : grid).dispatchEvent(event);
      return event.defaultPrevented;
    };
    search.focus();
    type("transcirbe");
    assert.ok(press("ArrowDown"));
    assert.ok(document.activeElement === visible()[0]);
    assert.notEqual(document.activeElement.dataset.tool, "transcribe");
    await import("../src/tools/intent.js");
    await nextTurn();
    assert.equal(document.activeElement.dataset.tool, "transcribe");
    assert.ok(document.activeElement.is(".is-top"));
    assert.equal(press(key, ime), false);
    assert.equal(document.activeElement.dataset.tool, "transcribe");
    assert.ok(press("ArrowUp"));
    assert.ok(document.activeElement === search);
    assert.ok(press("ArrowDown"));
    assert.equal(document.activeElement.dataset.tool, "transcribe");
    assert.ok(press("Escape"));
    assert.ok(document.activeElement === search);
    assert.equal(search.value, "transcirbe");
    assert.deepEqual(chosen, []);
  });
}
