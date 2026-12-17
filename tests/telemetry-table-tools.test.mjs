// Table tools telemetry: Clean Contacts and Missing Receipts report controls with
// counts only and report CSV failures with the original error. No real DOM:
// a tiny fake document is enough for the nodes these drawers build.
import test from "node:test";
import assert from "node:assert/strict";

class Node {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.attrs = {};
    this.value = "";
    this.disabled = false;
    this.textContent = "";
    this.options = [];
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  remove() {}
  click() { this.onclick?.(); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { for (const fn of this.listeners[type] || []) fn({ type }); this["on" + type]?.({ type }); }
  add(option) { this.options.push(option); }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => ({ text }),
  body: new Node("body"),
  querySelector: () => null,
  getElementById: () => null,
};
globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
URL.createObjectURL = () => "blob:fake";
URL.revokeObjectURL = () => {};
// save() revokes its link after a minute; do not let that timer hold the test open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...args) => realSetTimeout(...args).unref?.() ?? undefined;

const { contacts, receipts, parseCSV, reconcile } = await import("../src/tools/workflow-tables.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");
const { CONTROL_SET } = await import("../src/telemetry/controls/index.js");
const { default: TABLE_CONTROLS } = await import("../src/telemetry/controls/table_tools.js");

const walk = (node, out = []) => {
  if (node && typeof node === "object" && "children" in node) {
    out.push(node);
    for (const c of node.children) walk(c, out);
  }
  return out;
};
const buttons = (nodes, label) => nodes.flatMap((n) => walk(n)).filter((n) => n.tagName === "button" && n.textContent === label);
const since = (mark) => diagnosticLog().slice(mark);
const ctxFor = (id) => {
  const ctx = { tool: { id }, signal: new AbortController().signal, shown: [] };
  ctx.show = (...nodes) => (ctx.shown = nodes);
  return ctx;
};
const file = (name, text) => ({ name, text: async () => text });

// Fictional contacts only.
const CONTACTS = "Name,Email,Phone\nAvery Quill,avery@example.test,555-0100\nAvery Quil,avery@example.test,\nRowan Pike,rowan@example.test,555-0199\n";
const PRIVATE = ["Avery", "Quill", "Rowan", "example.test", "555-0100", "Harbor Cafe"];

function assertNoPrivate(entries) {
  const text = JSON.stringify(entries);
  for (const word of PRIVATE) assert.ok(!text.includes(word), "telemetry leaked " + word);
}

test("every table_tools control is a valid, registered label", () => {
  assert.ok(TABLE_CONTROLS.length > 0);
  for (const id of TABLE_CONTROLS) {
    assert.ok(id.startsWith("table_tools."), id);
    assert.ok(CONTROL_SET.has(id), id);
  }
  assert.deepEqual([...TABLE_CONTROLS].sort(), TABLE_CONTROLS, "keep the list sorted");
});

test("Clean Contacts reports picks, edits, merge and saves with counts only", async () => {
  const mark = diagnosticLog().length;
  const ctx = ctxFor("clean-contacts");
  await contacts(ctx, file("people.csv", CONTACTS));
  const pick = buttons(ctx.shown, "Avery Quil")[0];
  assert.ok(pick, "the name card offers both values");
  pick.click();
  const inputs = ctx.shown.flatMap((n) => walk(n)).filter((n) => n.tagName === "input");
  const phone = inputs[2];
  phone.fire("focus");
  phone.value = "555-0100 ext 7";
  phone.fire("change");
  buttons(ctx.shown, "Merge pair")[0].click();
  buttons(ctx.shown, "Save changes")[0].click();
  buttons(ctx.shown, "Save CSV")[0].click();

  const controls = since(mark).filter((e) => e.event === "control");
  const by = Object.fromEntries(controls.map((e) => [e.action, e.fields]));
  assert.deepEqual(by["table_tools.contacts_pick_value"], { tool: "clean-contacts", index: 0 });
  assert.deepEqual(by["table_tools.contacts_edit_field"], { tool: "clean-contacts", index: 2, chars: 14, chars_added: 6, chars_removed: 0 });
  assert.deepEqual(by["table_tools.contacts_merge"], { tool: "clean-contacts", count: 2 });
  assert.deepEqual(by["table_tools.contacts_save_decisions"], { tool: "clean-contacts", count: 3 });
  assert.deepEqual(by["table_tools.contacts_save_csv"], { tool: "clean-contacts", count: 2 });
  assertNoPrivate(since(mark));
});

test("Keep separate reports the row count", async () => {
  const mark = diagnosticLog().length;
  const ctx = ctxFor("clean-contacts");
  await contacts(ctx, file("people.csv", CONTACTS));
  buttons(ctx.shown, "Keep separate")[0].click();
  const e = since(mark).find((x) => x.action === "table_tools.contacts_keep_separate");
  assert.deepEqual(e.fields, { tool: "clean-contacts", count: 3 });
});

test("CSV failures keep their message and report the original error with a fixed code", async () => {
  const cases = [
    ["Avery Quill only", "input_decode", "bad_format", /comma-separated CSV/],
    ["Name\n" + "Avery Quill\n".repeat(2001), "input_decode", "too_large", /2,000 rows/],
    ["Phone,City\n555-0100,Harbor Cafe\n555-0101,Harbor Cafe\n", "input_decode", "bad_format", /Name, Company or Email/],
  ];
  for (const [n, [text, stage, code, message]] of cases.entries()) {
    // reportError drops an identical stage, code and name within 2 s.
    if (n === 2) await new Promise((r) => realSetTimeout(r, 2100));
    const mark = diagnosticLog().length;
    await assert.rejects(contacts(ctxFor("clean-contacts"), file("people.csv", text)), message);
    const errors = since(mark).filter((e) => e.event === "error");
    assert.equal(errors.length, 1, text.slice(0, 20));
    assert.equal(errors[0].action, stage);
    assert.equal(errors[0].fields.err_code, code);
    assert.equal(errors[0].fields.err_name, "Error");
    assert.equal(errors[0].fields.tool, "clean-contacts");
    assertNoPrivate(since(mark));
  }
});

test("A file that cannot be read reports input_read with the original DOMException-style name", async () => {
  const mark = diagnosticLog().length;
  const err = Object.assign(new Error("The requested file could not be read"), { name: "NotReadableError" });
  await assert.rejects(contacts(ctxFor("clean-contacts"), { name: "people.csv", text: async () => { throw err; } }), err);
  const e = since(mark).find((x) => x.event === "error");
  assert.equal(e.action, "input_read");
  assert.equal(e.fields.err_name, "NotReadableError");
  assert.equal(err[Symbol.for("td.reported")], true, "the studio runner skips it");
});

test("Missing Receipts reports a wrong file set and bad statement columns", async () => {
  let mark = diagnosticLog().length;
  await assert.rejects(receipts(ctxFor("missing-receipts"), [file("statement.csv", "")]), /one CSV/);
  let e = since(mark).find((x) => x.event === "error");
  assert.equal(e.action, "input_read");
  assert.equal(e.fields.err_code, "empty_input");

  assert.throws(() => reconcile(["Item", "Cost"], [], []), (err) => err.code === "bad_format" && /Date, Merchant/.test(err.message));
});

test("parseCSV keeps its messages and adds only a fixed code", () => {
  assert.throws(() => parseCSV("a,b\n1\n"), (err) => err.code === "bad_format" && err.message === "Use a comma-separated CSV with headings and equal columns.");
  assert.deepEqual(parseCSV("a,b\n1,2\n"), [["a", "b"], ["1", "2"]]);
});
