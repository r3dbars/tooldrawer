// Intern repeated string constants in the final inline
// script. No eval, external scripts or changes to the MCP wire vocabulary.
import { parse } from "acorn";

export function compactChat(source, sourceType = "script") {
  const parseScript = code => parse(code, { ecmaVersion: "latest", sourceType });
  const ast = parseScript(source);
  const candidates = new Map(), names = new Set();
  // These functions are serialized as standalone worker programs. They must
  // remain independent of the document's constant pool.
  const serialized = new Set(Array.from(source.matchAll(/([\w$]+)\??\.toString\(\)/g), m => m[1]));
  function add(value, start, end, member = false) {
    if (value.length < 5 || value.includes("__KOKORO") || value.startsWith("ui/")) return;
    if (!candidates.has(value)) candidates.set(value, []);
    candidates.get(value).push({ start, end, member });
  }
  function visit(node, parent) {
    if (!node?.type) return;
    if (node.type === "Identifier") names.add(node.name);
    if (node.type === "FunctionDeclaration" && (serialized.has(node.id?.name) ||
        source.slice(node.start,node.end).includes("tooldrawer-compact-v1"))) return;
    // Reuse the names of frequent DOM operations without renaming APIs.
    // Keep optional chains and serialized worker scopes untouched.
    if (node.type === "MemberExpression" && !node.optional && !node.computed &&
        /^(?:addEventListener|removeEventListener|querySelector|querySelectorAll|createElement|textContent|classList|setAttribute|getAttribute|preventDefault|appendChild|removeAttribute|stopPropagation|getBoundingClientRect|dispatchEvent)$/.test(node.property.name) &&
        source[node.property.start - 1] === ".")
      add(node.property.name, node.property.start - 1, node.end, true);
    if (node.type === "Literal" && typeof node.value === "string" &&
        parent.key !== node && parent.source !== node && !parent.directive && parent.type !== "ImportExpression")
      add(node.value, node.start, node.end);
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) for (const child of v) visit(child, node);
      else if (v?.type) visit(v, node);
    }
  }
  visit(ast);
  const edits = [], declarations = [];
  let n = 0;
  for (const [value, spans] of candidates) {
    if (spans.length < 2) continue;
    let id;
    do { id = "$" + (n++).toString(36); } while (names.has(id));
    const init = id + "=" + JSON.stringify(value).replaceAll("<", "\\u003c");
    if (spans.reduce((sum, s) => sum + s.end-s.start-id.length-(s.member ? 2 : 0), 0) <= init.length+1) {
      n--;
      continue;
    }
    declarations.push(init);
    for (const s of spans) edits.push({ ...s, replacement: s.member ? "[" + id + "]" : id });
  }
  if (!declarations.length) return source;
  let offset = ast.body.find(node => !node.directive)?.start ?? 0;
  let out = source.slice(0, offset) + "const " + declarations.join(",") + ";";
  for (const {start, end, replacement, member} of edits.sort((a,b) => a.start - b.start)) {
    out += source.slice(offset, start);
    if (!member && /[\w$]/.test(source[start-1])) out += " ";
    out += replacement;
    if (/[\w$]/.test(source[end])) out += " ";
    offset = end;
  }
  out += source.slice(offset);
  parseScript(out);
  return out;
}
