// Documents telemetry: extract, redact, spreadsheet, review and quote checks
// report fixed control labels with counts and lengths only, and failures keep
// the original error. A tiny fake document is enough for these views.
import test from "node:test";
import assert from "node:assert/strict";

class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    this.textContent = "";
    this.value = "";
    this.classList = { add() {}, toggle() {} };
  }
  get lastChild() { return this.children.at(-1) ?? null; }
  get rows() { return this.tagName === "TABLE" ? this.children.flatMap((c) => (c.tagName === "TBODY" ? c.children : [])) : this._rows; }
  set rows(v) { this._rows = v; }
  click() { this.onclick?.(); }
  remove() {}
  add(option) { this.append(option); }
  get cells() { return this.children; }
  set className(v) { this._class = v; }
  get className() { return this._class; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  removeAttribute(k) { delete this.attributes[k]; }
  getAttribute(k) { return this.attributes[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, target = this) {
    const event = { type, target, isTrusted: true, preventDefault() {} };
    for (const fn of this.listeners[type] || []) fn(event);
    this["on" + type]?.(event);
  }
  focus() { globalThis.document.activeElement = this; }
  append(...nodes) { for (const n of nodes) this.children.push(typeof n === "string" ? Object.assign(new Node("#text"), { textContent: n }) : n); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  insertRow() {
    if (!this.children.length) this.append(new Node("tbody"));
    const tr = new Node("tr");
    this.children.at(-1).append(tr);
    return tr;
  }
  insertCell() { const td = new Node("td"); this.append(td); return td; }
}
globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
globalThis.document = {
  activeElement: null,
  createElement: (tag) => new Node(tag),
  querySelector: () => null,
  getElementById: () => null,
  body: new Node("body"),
};

const { documentTool, bookInput } = await import("../src/tools/documents.js");
const { openReview, passages } = await import("../src/tools/review.js");
const { quoteReview } = await import("../src/tools/quote-review.js");
const { bindReviewPlayer } = await import("../src/ui/components/review.js");
const { clearOCR } = await import("../src/ui/clear-ocr.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");
const { CONTROL_SET } = await import("../src/telemetry/controls/index.js");
const { default: DOCUMENT_CONTROLS } = await import("../src/telemetry/controls/documents.js");
const { classifyError } = await import("../src/telemetry/vocab.js");

const SECRET = "Ada Quill, 12 Lantern Row";
const walk = (node, out = []) => {
  if (node && typeof node === "object" && "children" in node) {
    out.push(node);
    for (const c of node.children) walk(c, out);
  }
  return out;
};
const find = (nodes, label) => nodes.flatMap((n) => walk(n)).find((n) => n.tagName === "BUTTON" && n.textContent === label);
const since = (mark) => diagnosticLog().slice(mark);
const controls = (mark) => since(mark).filter((e) => e.event === "control");
const noText = (entries) => {
  const json = JSON.stringify(entries);
  assert.ok(!json.includes("Ada") && !json.includes("Lantern") && !json.includes(".txt"), json);
};
const ctxFor = (id, extra = {}) => {
  const ctx = { tool: { id }, signal: new AbortController().signal, status() {}, isStandalone: () => true,
    isConnected: () => false, cleanup() {}, shown: [], ...extra };
  ctx.show = (...nodes) => (ctx.shown = nodes);
  ctx.run = async (fn) => fn(ctx);
  return ctx;
};
const txt = (text) => new File([text], "private-notes.txt", { type: "text/plain" });

test("every documents control is a valid, sorted label in the merged set", () => {
  assert.ok(DOCUMENT_CONTROLS.length > 20);
  assert.deepEqual([...DOCUMENT_CONTROLS].sort(), DOCUMENT_CONTROLS);
  for (const id of DOCUMENT_CONTROLS) assert.ok(CONTROL_SET.has(id), id);
});

test("extract: one edit event with lengths only, and tagged hand-off buttons", async () => {
  const ctx = ctxFor("extract", { onOpenInVoice() {}, openLocal() {} });
  const mark = diagnosticLog().length;
  await documentTool(ctx, [txt(SECRET)]);
  const area = walk({ children: ctx.shown }).find((n) => n.tagName === "TEXTAREA" && n.attributes["aria-label"] === "Extracted text");
  area.dispatch("focusin");
  area.value = SECRET + " and more";
  area.dispatch("change");
  const [edit] = controls(mark);
  assert.equal(edit.action, "documents.extract_text_edit");
  assert.deepEqual(edit.fields, { chars: SECRET.length + 9, chars_added: 9, chars_removed: 0, count: 1 });
  assert.equal(find(ctx.shown, "Redact").dataset.tdControl, "documents.extract_to_redact");
  assert.equal(find(ctx.shown, "Text to Speech").dataset.tdControl, "documents.extract_to_voice");
  noText(since(mark));
});

test("redact text: phrase, result and reset report labels without the phrase", async () => {
  const ctx = ctxFor("redact");
  const mark = diagnosticLog().length;
  await documentTool(ctx, [txt(SECRET)]);
  const fields = ctx.shown.filter((n) => n.tagName === "INPUT" || n.tagName === "TEXTAREA");
  const phrase = fields.find((n) => n.tagName === "INPUT");
  phrase.dispatch("focusin");
  phrase.value = "Ada Quill";
  phrase.dispatch("change");
  const got = controls(mark);
  assert.deepEqual(got.map((e) => e.action), ["documents.redact_phrase_edit"]);
  assert.equal(got[0].fields.chars, 9);
  assert.equal(find(ctx.shown, "Reset manual edits").dataset.tdControl, "documents.redact_text_reset");
  noText(since(mark));
});

test("spreadsheet: buttons are tagged, cell edits and saves send counts only", async () => {
  const ctx = ctxFor("spreadsheet", { mode: "table" });
  const mark = diagnosticLog().length;
  await documentTool(ctx, [txt("Ada, 1\nBo, 2")]);
  for (const [label, id] of [["+ Row", "sheet_add_row"], ["+ Column", "sheet_add_column"], ["Undo delete", "sheet_undo_delete"]])
    assert.equal(find(ctx.shown, label).dataset.tdControl, "documents." + id);
  const table = walk({ children: ctx.shown }).find((n) => n.tagName === "TABLE");
  assert.equal(table.rows[0].cells[0].children[0].dataset.tdControl, "documents.sheet_remove_row");
  const cell = table.rows[0].cells[1].lastChild;
  table.dispatch("focusin", cell);
  cell.value = "Lantern";
  table.dispatch("change", cell);
  const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL, origTimeout = globalThis.setTimeout;
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  // The download link is revoked a minute later. Do not hold the test open for it.
  globalThis.setTimeout = (fn, ms) => Object.assign(origTimeout(fn, ms), {}).unref?.() ?? 0;
  try { find(ctx.shown, "Save CSV").onclick(); }
  finally { URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke; globalThis.setTimeout = origTimeout; }
  const got = controls(mark);
  assert.deepEqual(got.map((e) => e.action), ["documents.sheet_cell_edit", "documents.sheet_save_csv"]);
  assert.deepEqual(got[0].fields, { chars: 7, chars_added: 4, chars_removed: 0 });
  assert.deepEqual(got[1].fields, { count: 2, index: 2 });
  noText(since(mark));
});

test("spreadsheet: a failed send reports the original host error once", async () => {
  const ctx = ctxFor("spreadsheet", { mode: "table", isStandalone: () => false, isConnected: () => true,
    onSendToHost: async () => { throw new TypeError("Failed to fetch"); } });
  await documentTool(ctx, [txt("a, b")]);
  const mark = diagnosticLog().length;
  await find(ctx.shown, "Send to chat").onclick();
  const errors = since(mark).filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "host");
  assert.equal(errors[0].fields.err_name, "TypeError");
  assert.equal(errors[0].fields.err_code, "fetch_failed");
});

test("guidance errors carry fixed codes and keep their message", async () => {
  await assert.rejects(documentTool(ctxFor("extract"), [txt("")]), (e) => classifyError(e) === "empty_input" && /No text found/.test(e.message));
  await assert.rejects(bookInput(ctxFor("audiobook"), txt(" "), () => {}), (e) => classifyError(e) === "empty_input");
  assert.throws(() => passages("x".repeat(60001)), (e) => classifyError(e) === "too_large");
  assert.throws(() => passages("\n\n"), (e) => classifyError(e) === "empty_input");
  assert.throws(() => passages(Array.from({ length: 301 }, (_, i) => "row " + i).join("\n")), (e) => classifyError(e) === "too_large");
});

test("review: budget, run and line edits are labelled without text", async () => {
  const ctx = ctxFor("fit-thread");
  ctx.run = () => {};
  const mark = diagnosticLog().length;
  await openReview(ctx, txt("Mira: delivery May 12\nSam: noon works"), true);
  const select = walk({ children: ctx.shown }).find((n) => n.tagName === "SELECT");
  select.value = "1500";
  select.dispatch("change");
  const second = ctx.shown.find((n) => n.tagName === "INPUT" && n.attributes["aria-label"]?.startsWith("What"));
  second.dispatch("focusin");
  second.value = "Ada";
  second.dispatch("change");
  find(ctx.shown, "Find excerpts").onclick();
  const got = controls(mark).map((e) => [e.action, e.fields]);
  assert.deepEqual(got, [
    ["documents.review_budget", { count: 1500 }],
    ["documents.review_second_edit", { chars: 3, chars_added: 0, chars_removed: 27 }],
    ["documents.review_run", { count: 2 }],
  ]);
  noText(since(mark));
});

test("quote check: toggle and one edit per session", () => {
  const details = quoteReview(() => SECRET);
  const quote = details.children.find((n) => n.tagName === "TEXTAREA");
  const mark = diagnosticLog().length;
  details.open = true;
  details.dispatch("toggle");
  quote.dispatch("focusin");
  quote.value = "Ada";
  quote.oninput();
  quote.value = "Ada Quill";
  quote.dispatch("change");
  const got = controls(mark).map((e) => [e.action, e.fields]);
  assert.deepEqual(got, [
    ["documents.quote_check_toggle", { on: true }],
    ["documents.quote_check_edit", { chars: 9, chars_added: 9, chars_removed: 0 }],
  ]);
  noText(since(mark));
});

function player() {
  const listen = new Node("div");
  const audio = Object.assign(new Node("audio"), { paused: true, currentTime: 0, error: null,
    hasAttribute: () => false, pause() { this.paused = true; }, play: async () => { throw new DOMException("denied", "NotAllowedError"); } });
  const play = new Node("button"), seek = new Node("input"), clock = new Node("span"), canvas = new Node("canvas");
  seek.max = 120;
  Object.defineProperty(seek, "valueAsNumber", { get() { return Number(this.value) || 0; }, set(v) { this.value = String(v); } });
  canvas.getContext = () => null;
  listen.querySelector = (sel) => ({ audio, button: play, input: seek, span: clock, canvas })[sel];
  globalThis.requestAnimationFrame ??= () => 0;
  globalThis.cancelAnimationFrame ??= () => {};
  const shown = [];
  bindReviewPlayer(listen, (m) => shown.push(m));
  return { audio, play, seek, shown };
}

test("review player: one seek per drag with positions, play failure keeps the original error", async () => {
  const { audio, play, seek, shown } = player();
  const mark = diagnosticLog().length;
  audio.currentTime = 10;
  seek.dispatch("pointerdown");
  for (const v of [20, 30, 40]) { seek.value = String(v); seek.dispatch("input"); }
  seek.dispatch("change");
  seek.onkeydown({ key: "ArrowLeft", preventDefault() {} });
  play.onclick();
  await new Promise((r) => setTimeout(r, 0));
  const got = controls(mark);
  assert.deepEqual(got.map((e) => e.action), ["documents.review_player_seek", "documents.review_player_seek", "documents.review_player_play"]);
  assert.equal(got[0].fields.drag, true);
  assert.equal(got[0].fields.position_s, 40);
  assert.equal(got[0].fields.jump_s, 30);
  assert.equal(got[0].fields.direction, "forward");
  assert.ok("drag_ms" in got[0].fields);
  assert.deepEqual(got[1].fields, { position_s: 35, jump_s: 5, direction: "backward", drag: false });
  assert.equal(got[2].fields.on, true);
  const errors = since(mark).filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "playback");
  assert.equal(errors[0].fields.err_name, "NotAllowedError");
  assert.deepEqual(shown, ["Could not play this recording."]);
});

test("clearing the OCR cache reports a blocked store and still rejects", async () => {
  const previous = globalThis.indexedDB;
  globalThis.indexedDB = {
    databases: async () => [{ name: "keyval-store" }],
    open() { const req = {}; setTimeout(() => req.onblocked()); return req; },
  };
  const mark = diagnosticLog().length;
  try {
    await assert.rejects(clearOCR(), /Storage blocked/);
  } finally { globalThis.indexedDB = previous; }
  const [error] = since(mark).filter((e) => e.event === "error");
  assert.equal(error.action, "storage");
  assert.equal(error.fields.err_code, "storage_blocked");
  assert.equal(error.fields.model_id, "ocr");
});
