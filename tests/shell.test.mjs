// The shell (src/ui/app.js and the modules it works with) and the tool panels it holds.
import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "acorn";
import { read } from "./helpers.mjs";

// Members read on a mounted panel: on what ensureTool(), mount() and mountedTools
// return, and on a variable holding one.
function panelReads(file) {
  const reads = new Set();
  const isPanel = (node, held) => {
    if (node?.type === "ChainExpression") node = node.expression;
    if (node?.type === "Identifier") return held.has(node.name);
    if (node?.type !== "CallExpression") return false;
    const { name, object, property } = node.callee;
    return ["ensureTool", "instance"].includes(name) || property?.name === "mount" ||
      (object?.property?.name === "mountedTools" && ["get", "values"].includes(property.name));
  };
  const visit = (node, held) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(child => visit(child, held));
    if (/Function|Statement$/.test(node.type)) held = new Set(held); // a new scope
    if (node.type === "ForOfStatement" && isPanel(node.right, held)) held.add(node.left.declarations[0].id.name);
    if (node.type === "VariableDeclarator" && node.init) held[isPanel(node.init, held) ? "add" : "delete"](node.id.name);
    if (node.type === "MemberExpression" && isPanel(node.object, held)) reads.add(node.property.name);
    Object.values(node).forEach(child => visit(child, held));
  };
  visit(parse(read(file), { ecmaVersion: "latest", sourceType: "module" }), new Set());
  return [...reads];
}

test("the list above def.mount names every member the shell uses on a panel", () => {
  const used = ["src/ui/app.js", "src/ui/boot.js", "src/ui/host-input.js", "src/ui/model-note.js"].flatMap(panelReads);
  const listed = [...read("src/ui/app.js").matchAll(/^ +\/\/   (\w+)[:(]/gm)].map(match => match[1]);
  assert.deepEqual(listed.sort(), [...new Set(used)].sort());
});
