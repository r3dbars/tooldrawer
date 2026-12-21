import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { compactChat } from "../scripts/compact-chat.mjs";

test("embedded scripts share strings without changing attributes, scopes or standalone workers", () => {
  const source = `
    const $0 = "outside";
    function worker(){ return "a shared long constant" }
    function run(x){ "use strict"; return x ? "a shared long constant" : "outside" }
    const a = {"a shared long constant":"a shared long constant"};
    JSON.stringify([$0, run(true), a["a shared long constant"], worker.toString(), "a shared long constant"])
  `;
  const packed = compactChat(source);
  assert.ok(packed.length < source.length);
  assert.equal(runInNewContext(packed),runInNewContext(source));
  assert.equal(runInNewContext("("+JSON.parse(runInNewContext(packed))[3]+")()"), "a shared long constant");
});

test("embedded constant pool keeps the strict mode directive", () => {
  const source = '"use strict"; ["a shared long constant","a shared long constant","a shared long constant"]; (function(){return this})()';
  assert.equal(runInNewContext(compactChat(source)), undefined);
});

test("shared DOM member names preserve receivers, optional chains and workers", () => {
  const src = `function worker(){ return self.querySelector("x") }
    const obj = {textContent:"ok",querySelector(){return this.textContent}};
    const a = [${"obj.querySelector(),".repeat(12)}null?.querySelector(),worker.toString()];
    JSON.stringify(a)`;
  const out = compactChat(src);
  assert.ok(out.length < src.length);
  assert.equal(runInNewContext(out), runInNewContext(src));
});

test("shared browser constants leave module imports and dynamic chunks intact", () => {
  const src = 'import a from "./module.js"; const b=import("./module.js");' +
    'const list=[' + '"./module.js",'.repeat(10) + '];';
  const out = compactChat(src, "module");
  assert.ok(out.length < src.length);
  assert.ok(out.includes('from "./module.js"'));
  assert.ok(out.includes('import("./module.js")'));
});

test("any repeated member name is shared without changing receivers, private fields or super calls", () => {
  const src = `class Base { describeItem() { return "base:" + this.label } }
    class Item extends Base {
      #hiddenCount = 0;
      constructor(label) { super(); this.label = label }
      describeItem() { this.#hiddenCount++; this.#hiddenCount++; return super.describeItem() + ":" + this.#hiddenCount }
    }
    function worker(){ return [1].map(x => x.toFixed(1)).concat(self.describeItem) }
    const item = new Item("one"), other = { describeItem() { return this === other } };
    const calls = [${"item.describeItem(),other.describeItem(),other.missingField?.describeItem(),1..toFixed(2),".repeat(6)}];
    delete other.describeItem;
    JSON.stringify([calls, other.describeItem, Base.prototype.describeItem.call({ label: "x" }), worker.toString()])`;
  const out = compactChat(src);
  assert.ok(out.length < src.length);
  assert.match(out, /\[\$\w+\]\(\)/, "dot-access calls use the shared name");
  assert.ok(out.includes("this.#hiddenCount++"), "private fields stay as written");
  assert.ok(out.includes("?.describeItem()"), "optional member access stays as written");
  assert.equal(runInNewContext(out), runInNewContext(src));
});

test("a large constant pool never hands out the same name twice", () => {
  const values = Array.from({ length: 2300 }, (_, i) => "shared constant " + i);
  const src = "JSON.stringify([" + values.map(v => JSON.stringify(v) + "," + JSON.stringify(v)).join(",") + "])";
  const out = compactChat(src);
  assert.ok(out.length < src.length);
  assert.equal(runInNewContext(out), runInNewContext(src));
});

test("pooled optional members preserve the receiver and skip arguments on null", () => {
  const source = `
    let count = 0;
    const target = { value: 3, readCurrentValue(n) { return this.value + n } };
    const empty = null;
    JSON.stringify([target?.readCurrentValue(++count), empty?.readCurrentValue(++count),
      target?.readCurrentValue(++count), target?.readCurrentValue(++count), count])
  `;
  const packed = compactChat(source, { optionalMembers: true });
  assert.ok(packed.includes("?.["));
  assert.equal(runInNewContext(packed), "[4,null,5,6,3]");
});
