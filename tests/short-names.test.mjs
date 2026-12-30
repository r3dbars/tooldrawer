import test from "node:test";
import assert from "node:assert/strict";
import { shorten } from "../scripts/short-names.mjs";

test("a private field gets one short name in every file, and nothing else changes", () => {
  const out = shorten({
    a: "class A { _count = 0; next() { return ++this._count; } } const snake_case = '__proto__';",
    b: "export const { _count } = a; a._other; _; __; x$_no; _0;",
  });
  const name = out.a.match(/_\w+/)[0];
  assert.notEqual(name, "_0", "already taken in another file");
  assert.equal(out.a, `class A { ${name} = 0; next() { return ++this.${name}; } } const snake_case = '__proto__';`);
  assert.match(out.b, new RegExp(`\\{ ${name} \\}`));
  assert.notEqual(out.b.match(/a\.(_\w+)/)[1], name);
  assert.match(out.b, /; _; __; x\$_no; _0;$/);
});

test("a private field reached by its text stops the build", () => {
  assert.throws(() => shorten({ a: "this._count; this['_count'];" }), /by its text/);
});
