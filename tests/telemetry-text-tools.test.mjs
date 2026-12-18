import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import textTools from "../src/telemetry/controls/text_tools.js";

// A small DOM stand-in: enough for the text workflow drawers. Setting an on* handler
// registers a listener at that moment, the same ordering a browser uses.
class Node extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.options = [];
    this.selectedIndex = 0;
    this.value = "";
    this.textContent = "";
    this.handlers = {};
  }
  get firstChild() { return this.children[0]; }
  append(...nodes) { for (const n of nodes) if (n != null) (n.parent = this, this.children.push(n)); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  replaceWith(n) { const list = this.parent?.children; if (list) list[list.indexOf(this)] = n; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  add(option) { this.options.push(option); }
  focus() { this.dispatchEvent(new Event("focus")); }
  select() {}
  click() { this.dispatchEvent(new Event("click")); }
  querySelector() { return null; }
}
for (const type of ["click", "change", "input", "keydown"]) {
  Object.defineProperty(Node.prototype, "on" + type, {
    get() { return this.handlers[type] ?? null; },
    set(fn) {
      if (!(type in this.handlers)) this.addEventListener(type, (e) => this.handlers[type]?.call(this, e));
      this.handlers[type] = fn;
    },
  });
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => Object.assign(new Node("#text"), { textContent: text }),
};
globalThis.Option = function (text, value) { return Object.assign(new Node("option"), { text, value }); };

const { textWorkflow, feedback } = await import("../src/tools/workflow-text.js");
const { trackEdits } = await import("../src/tools/workflow-kit.js");
const metrics = await import("../src/ui/metrics.js");

const walk = (node, out = []) => {
  out.push(node);
  for (const c of node.children || []) walk(c, out);
  return out;
};
const find = (root, pred) => walk(root).find(pred);
const byText = (root, text) => find(root, (n) => n.tagName === "BUTTON" && n.textContent === text);
const since = (mark) => metrics.diagnosticLog().slice(mark);
const marker = () => metrics.diagnosticLog().length;
function fakeCtx(id) {
  const body = new Node("div");
  const abort = new AbortController();
  return {
    tool: { id },
    body,
    signal: abort.signal,
    isStandalone: () => true,
    isConnected: () => false,
    show: (...nodes) => body.replaceChildren(...nodes),
    status() {},
    url: () => "blob:x",
    run: async (fn) => fn(fakeCtx(id)),
  };
}

// Synthetic content: fictional names, made-up domains.
const SECRET = ["Avery Quill", "quill@example.test", "Harbor Kite"];
const noSecrets = (entries) => {
  const text = JSON.stringify(entries);
  for (const s of SECRET) assert.ok(!text.includes(s), "telemetry must not carry person text: " + s);
};

test("text_tools control list is sorted, valid and every emitted ID is registered", async () => {
  assert.deepEqual([...textTools].sort(), textTools, "keep the list sorted");
  for (const id of textTools) assert.ok(CONTROL_SET.has(id), id);
  const source = await readFile(new URL("../src/tools/workflow-text.js", import.meta.url), "utf8");
  const used = new Set(source.match(/"text_tools\.[a-z0-9_.]+"/g).map((s) => s.slice(1, -1)));
  for (const id of used) assert.ok(textTools.includes(id), "unregistered " + id);
  for (const id of textTools) assert.ok(used.has(id), "registered but never emitted: " + id);
});

test("trackEdits sends one event per editing session with lengths only", () => {
  const area = new Node("textarea");
  area.value = "Avery Quill";
  trackEdits(area, "text_tools.private_names_edit", () => ({ tool: "private-copy" }));
  const start = marker();
  area.focus();
  area.value = "Avery Quill\nHarbor Kite";
  area.dispatchEvent(new Event("input"));
  area.dispatchEvent(new Event("input"));
  area.dispatchEvent(new Event("change"));
  const entries = since(start).filter((e) => e.event === "control");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "text_tools.private_names_edit");
  assert.deepEqual(entries[0].fields, { tool: "private-copy", chars: 23, chars_added: 12, chars_removed: 0 });
  // The next session measures from the committed value.
  area.focus();
  area.value = "Avery";
  area.dispatchEvent(new Event("change"));
  const next = since(start).filter((e) => e.event === "control");
  assert.deepEqual(next[1].fields, { tool: "private-copy", chars: 5, chars_added: 0, chars_removed: 18 });
  noSecrets(since(start));
});

test("Private Copy reports the original detection failure and counts review and restore", async () => {
  const ctx = fakeCtx("private-copy");
  const start = marker();
  await textWorkflow(ctx, [{ name: "Note.txt", text: "Write to quill@example.test about Avery Quill." }]);
  const error = since(start).find((e) => e.event === "error");
  assert.equal(error?.action, "model_infer", "the swallowed detection error is reported");
  assert.equal(error.fields.tool, "private-copy");
  assert.ok(error.fields.err_name, "keeps the original error name");
  // Still shows the manual path the person relies on.
  assert.ok(find(ctx.body, (n) => /Name detection unavailable/.test(n.textContent)));

  const names = find(ctx.body, (n) => n.tagName === "TEXTAREA");
  names.focus();
  names.value = "Avery Quill";
  names.dispatchEvent(new Event("change"));
  byText(ctx.body, "Review replacements").click();
  const reply = find(ctx.body, (n) => n.tagName === "TEXTAREA" && n.placeholder === "Paste the rewritten reply here");
  reply.value = "Thanks [Private 1] and [Private 2] and [Private 9].";
  byText(ctx.body, "Restore names locally").click();
  assert.match(reply.value, /Avery Quill/, "restore still works");
  const controls = since(start).filter((e) => e.event === "control");
  assert.deepEqual(controls.map((e) => e.action), [
    "text_tools.private_names_edit", "text_tools.private_review", "text_tools.private_restore",
  ]);
  assert.equal(controls[1].fields.count, 2);
  assert.equal(controls[2].fields.count, 2, "only known aliases count as restored");
  noSecrets(since(start));
});

test("Compare Estimates counts items on a press, not on first render", async () => {
  const ctx = fakeCtx("compare-estimates");
  const start = marker();
  await textWorkflow(ctx, [{ name: "North.txt", text: "Installation $250\nDelivery $40" }]);
  assert.equal(since(start).filter((e) => e.event === "control").length, 0, "the automatic first compare is not a press");
  byText(ctx.body, "Compare items").click();
  const [press] = since(start).filter((e) => e.event === "control");
  assert.equal(press.action, "text_tools.estimate_compare");
  assert.equal(press.fields.count, 2);
});

test("Support Ticket logs include toggles, section edits and the build with counts", async () => {
  const ctx = fakeCtx("support-ticket");
  const start = marker();
  await textWorkflow(ctx, [
    { name: "One.txt", text: "Open the account for quill@example.test." },
    { name: "Two.txt", text: "Error 409. Could not save." },
  ]);
  const boxes = walk(ctx.body).filter((n) => n.type === "checkbox");
  boxes[1].checked = false;
  boxes[1].onchange();
  const area = walk(ctx.body).filter((n) => n.tagName === "TEXTAREA")[0];
  area.focus();
  area.value += " Then press Save.";
  area.dispatchEvent(new Event("change"));
  byText(ctx.body, "Build report").click();
  const controls = since(start).filter((e) => e.event === "control");
  assert.deepEqual(controls.map((e) => [e.action, e.fields.index ?? null, e.fields.on ?? null]), [
    ["text_tools.section_include", 1, false],
    ["text_tools.section_edit", 0, null],
    ["text_tools.ticket_build", null, null],
  ]);
  assert.equal(controls[1].fields.chars_added, 17);
  assert.equal(controls[2].fields.count, 1);
  noSecrets(since(start));
});

test("Feedback column change and group press carry counts only", async () => {
  const csv = "Name,Comment\nAvery Quill,Too slow\nHarbor Kite,Loved it\nSam,Needs dark mode\n";
  const file = { name: "survey.csv", type: "text/csv", size: csv.length, text: async () => csv };
  const ctx = fakeCtx("feedback");
  ctx.run = () => {};
  const start = marker();
  await feedback(ctx, file);
  const column = find(ctx.body, (n) => n.tagName === "SELECT");
  column.selectedIndex = 0;
  column.dispatchEvent(new Event("change"));
  column.selectedIndex = 1;
  column.dispatchEvent(new Event("change"));
  byText(ctx.body, "Group responses").click();
  const controls = since(start).filter((e) => e.event === "control");
  assert.deepEqual(controls.map((e) => [e.action, e.fields.index ?? null, e.fields.count]), [
    ["text_tools.feedback_column", 0, 3],
    ["text_tools.feedback_column", 1, 3],
    ["text_tools.feedback_group", null, 3],
  ]);
  noSecrets(since(start));
});

test("Find Source: Enter and the button are the same single search event; picks log rank only", async () => {
  const ctx = fakeCtx("find-source");
  const start = marker();
  await textWorkflow(ctx, [{ name: "Notes.txt", text: "Harbor Kite delivery is included.\nInstallation extra." }]);
  const query = find(ctx.body, (n) => n.tagName === "INPUT");
  query.focus();
  query.value = "Harbor Kite";
  query.dispatchEvent(new Event("change"));
  query.onkeydown({ key: "Enter", isComposing: false });
  await new Promise((r) => setTimeout(r));
  const pick = walk(ctx.body).find((n) => n.type === "checkbox");
  pick.checked = true;
  pick.onchange();
  const controls = since(start).filter((e) => e.event === "control");
  assert.deepEqual(controls.map((e) => e.action), [
    "text_tools.search_query_edit", "text_tools.search_words", "text_tools.search_select",
  ]);
  assert.equal(controls[1].fields.chars, 11);
  assert.deepEqual(controls[2].fields, { tool: "find-source", on: true, index: 0, count: 1 });
  noSecrets(since(start));
});
