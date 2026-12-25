import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { minify } from "terser";
import { chatIdentifiers, compactChat } from "../scripts/compact-chat.mjs";

test("chat shares renamed destructuring keys without changing reads, defaults, rest or workers", () => {
  const source = `
    "use strict";
    const seen = [];
    const input = new Proxy({other: 12}, {
      get(obj, key) { seen.push(key); return obj[key] }
    });
    function worker({repeatedProperty: a}) { return a }
    function read({repeatedProperty: I = 5, ...rest}) { return [I, rest] }
    const {repeatedProperty: J = read(input)} = input;
    let K;
    ({"repeatedProperty": K = J} = input);
    const {nested: {repeatedProperty: L = K}} = {nested: input};
    const {repeatedProperty = L} = input;
    JSON.stringify([seen, repeatedProperty, worker.toString()])
  `;
  const options = { minSavings: 4, dataKeys: true, singleQuote: true, shortNames: true, patternKeys: true };
  const packed = compactChat(source, options);
  assert.match(packed, /\{\[M\]: I = 5, \.\.\.rest\}/);
  assert.ok(packed.includes("{repeatedProperty = L}"), "shorthand still binds the original name");
  const result = runInNewContext(JSON.parse(JSON.stringify(packed)));
  assert.equal(result, runInNewContext(source));
  assert.equal(runInNewContext("(" + JSON.parse(result)[2] + ")({repeatedProperty: 7})"), 7);
});

test("chat shares single letters with the constant pool without capturing references", () => {
  const src = `
    function worker(){return "lookupResult"}
    function read(I){return I + J}
    const obj = {K, [L]:2, M:3, lookupResult(){return this.M}};
    JSON.stringify([read(5), obj.K, obj.key, worker.toString(),
      ${"obj?.lookupResult(),".repeat(24)}
      "a longer label with fewer uses", "a longer label with fewer uses"])
  `;
  const options = { dataKeys: true, singleQuote: true };
  const packed = compactChat(src, { ...options, shortNames: true });
  const globals = { J: 5, K: 6, L: "key" };
  assert.match(packed, /\bM='lookupResult'/, "only static keys are free to reuse");
  assert.ok(packed.length < compactChat(src, options).length);
  assert.equal(runInNewContext(packed, { ...globals }), runInNewContext(src, { ...globals }));
});

test("chat minification keeps distinct names across the two-letter boundary", async () => {
  const vars = Array.from({ length: 1500 }, (_, i) => "item" + i);
  const src = "function collect(" + vars.join() + "){return [" + vars.join() + "]}";
  const { code } = await minify(src, { compress: false, mangle: { nth_identifier: chatIdentifiers } });
  const collect = runInNewContext("(" + code + ")");
  assert.deepEqual([...collect(...vars)], vars);
});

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
