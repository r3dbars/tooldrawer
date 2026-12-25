// Intern repeated string constants and dot-access member names in the final
// inline script: `a.name` becomes `a[$k]` with `$k = "name"`, which reads and
// calls the same property with the same receiver. Private
// fields and serialized worker functions keep their source text. No eval,
// external scripts or changes to the MCP wire vocabulary.
import { parse } from "acorn";
import { Script } from "node:vm";

const ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_";
const ID_ALPHA = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
// Let Terser assign local names, keeping some single letters for the
// most-used chat constants. Longer local names start with lowercase letters
// so they leave the pool's uppercase pairs free. Terser skips keywords.
const POOL_LETTERS = "IJKLMNOPQRSTUVWXYZ";
const SINGLES = ID_ALPHA.slice(0, -POOL_LETTERS.length) + "$_";
export const chatIdentifiers = {
  get(index) {
    if (index < SINGLES.length) return SINGLES[index];
    index -= SINGLES.length;
    if (index >= 26 * ID_ALPHA.length) return "$" + index;
    return ID_ALPHA[index % 26] + ID_ALPHA[Math.floor(index / 26)];
  },
};

const WORD_CHAR = /[\w$]/;

// JSON already escapes controls, lone surrogates and backslashes. Consume each
// escape as a pair so a backslash before a quote keeps its original meaning.
function jsLiteral(value, singleQuote) {
  const json = JSON.stringify(value).replace(/<(?=\/|!--)/g, "\\u003c");
  if (!singleQuote) return json;
  return "'" + json.slice(1, -1).replace(/\\.|'/g, m => m === "'" ? "\\'" : m === '\\"' ? '"' : m) + "'";
}

export function compactChat(source, options = {}) {
  const { minSavings = 6 } = options;
  const sourceType = options === "module" ? "module" : "script";
  const ast = parse(source, { ecmaVersion: "latest", sourceType });
  const members = new Set();
  const candidates = new Map();
  const names = new Set();
  // These functions are serialized as standalone worker programs. They must
  // remain independent of the document's constant pool.
  const serialized = new Set(Array.from(source.matchAll(/([\w$]+)\??\.toString\(\)/g), m => m[1]));
  const markers = [];
  for (let idx = source.indexOf("tooldrawer-compact-v1"); idx !== -1; idx = source.indexOf("tooldrawer-compact-v1", idx + 1)) {
    markers.push(idx);
  }
  const hasMarker = (start, end) => {
    for (let i = 0; i < markers.length; i++) {
      if (markers[i] >= start && markers[i] < end) return true;
    }
    return false;
  };

  function visit(node, parent) {
    if (!node || typeof node.type !== "string") return;
    const type = node.type;
    if (type === "Identifier") {
      // A static key is not a variable. Still visit shorthand values and
      // computed keys so no existing binding or reference can be captured.
      if (options.shortNames && !parent.computed && (parent.key === node || parent.property === node)) return;
      names.add(node.name);
      return;
    }
    if (type === "FunctionDeclaration") {
      if (node.id) names.add(node.id.name);
      if (serialized.has(node.id?.name) || hasMarker(node.start, node.end)) return;
    } else if (type === "VariableDeclarator" && node.id?.type === "Identifier" &&
        serialized.has(node.id.name) &&
        (node.init?.type === "FunctionExpression" || node.init?.type === "ArrowFunctionExpression")) {
      names.add(node.id.name);
      return;
    } else if (type === "Property" &&
        ((options.dataKeys && parent.type === "ObjectExpression") ||
         (options.patternKeys && parent.type === "ObjectPattern")) &&
        node.kind === "init" && !node.method && !node.shorthand && !node.computed &&
        (node.key.type === "Identifier" || typeof node.key.value === "string")) {
      // In {name: binding}, only the key becomes computed. Keep shorthand
      // bindings, methods and the special prototype setter as written.
      const value = node.key.name ?? node.key.value;
      if (value.length > 4 && value !== "__proto__") {
        let spans = candidates.get(value);
        if (!spans) candidates.set(value, spans = []);
        members.add(node.key.start);
        spans.push(node.key.start, node.key.end);
      }
    } else if (type === "MemberExpression" && (!node.optional || options.dataKeys) && !node.computed &&
        node.property.type === "Identifier" &&
        source[node.property.start - 1] === ".") {
      const value = node.property.name;
      let spans = candidates.get(value);
      if (!spans) candidates.set(value, spans = []);
      // Leave ?. intact: obj?.name becomes obj?.[key], including calls.
      const start = node.optional ? node.property.start : node.property.start - 1;
      members.add(start);
      spans.push(start, node.end);
    } else if (type === "Literal") {
      if (typeof node.value === "string" &&
          parent.key !== node && parent.source !== node && !parent.directive && parent.type !== "ImportExpression") {
        const value = node.value;
        if (value.length >= 3 && !value.includes("__KOKORO") && !value.startsWith("ui/")) {
          let spans = candidates.get(value);
          if (!spans) candidates.set(value, spans = []);
          spans.push(node.start, node.end);
        }
      }
      return;
    }
    for (const key in node) {
      const v = node[key];
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          const child = v[i];
          if (child && typeof child.type === "string") visit(child, node);
        }
      } else if (typeof v.type === "string") {
        visit(v, node);
      }
    }
  }
  visit(ast, null);

  // Short labels can repeat a complete sentence without its final period.
  // Share the exact prefix and restore the punctuation at the longer use.
  const periods = new Set();
  if (options.singleQuote) {
    for (const [value, spans] of candidates) {
      if (value.length < 20 || !value.endsWith(".") || spans.length !== 2 || members.has(spans[0])) continue;
      const prefix = candidates.get(value.slice(0, -1));
      if (!prefix) continue;
      prefix.push(...spans);
      periods.add(spans[0]);
      candidates.delete(value);
    }
  }

  // Count token-separator spaces and only pool profitable candidates.
  const ranked = [];
  const sourceLen = source.length;
  for (const [value, spans] of candidates) {
    const count = spans.length >> 1;
    if (count < 2) continue;
    const literal = jsLiteral(value, options.singleQuote);
    let rawSaved = 0;
    for (let i = 0; i < spans.length; i += 2) {
      const start = spans[i];
      const end = spans[i + 1];
      const pad = members.has(start) ? 2 : (start > 0 && WORD_CHAR.test(source[start - 1]) ? 1 : 0) +
                  (end < sourceLen && WORD_CHAR.test(source[end]) ? 1 : 0);
      rawSaved += (end - start) - pad - (periods.has(start) ? 6 : 0);
    }
    const estNet = rawSaved - count * 2 - (literal.length + 4);
    if (estNet >= minSavings) ranked.push({ value, literal, spans, count, rawSaved, estNet });
  }
  if (!ranked.length) return source;
  const available = options.shortNames ? [...POOL_LETTERS].filter(id => !names.has(id)) : [];
  if (options.shortNames) {
    // Each use saves one byte with a single letter. Give nearby constants
    // similar two-letter names so the compressed response shares prefixes.
    ranked.sort((a, b) => b.count - a.count);
    const rest = ranked.splice(available.length);
    rest.sort((a, b) => a.spans[0] - b.spans[0]);
    ranked.push(...rest);
  } else ranked.sort((a, b) => b.estNet - a.estNet);

  // Keep large embedded apps on two-character IDs longer. An uppercase
  // first letter avoids keywords. Skip all existing names, including globals.
  let idIndex = 0;
  const used = new Set();
  function nextId() {
    while (true) {
      const k = idIndex++;
      let id;
      if (k < 128) id = (k < 64 ? "$" : "_") + ID_CHARS[k & 63];
      else if (k < 648) id = ID_ALPHA[(k - 128) / 10 | 0] + ((k - 128) % 10);
      else if (k < 648 + 26 * 52) {
        const n = k - 648;
        id = ID_ALPHA[26 + Math.floor(n / 52)] + ID_ALPHA[n % 52];
      } else id = "$" + (k - 648 - 26 * 52).toString(36);
      if (!names.has(id) && !used.has(id)) {
        used.add(id);
        return id;
      }
    }
  }

  const chosen = [];
  const edits = [];
  for (let i = 0; i < ranked.length; i++) {
    const item = ranked[i];
    const id = available.shift() ?? nextId();
    const init = id + "=" + item.literal;
    if (item.rawSaved - item.count * id.length - (init.length + 1) < minSavings) continue;
    chosen.push({ value: item.value, init });
    const spans = item.spans;
    for (let j = 0; j < spans.length; j += 2) {
      edits.push({ start: spans[j], end: spans[j + 1], id });
    }
  }
  if (!chosen.length) return source;

  // Group declarations lexicographically so shared prefixes compress together.
  chosen.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  edits.sort((a, b) => a.start - b.start);

  const firstStmt = ast.body.find(node => !node.directive);
  let offset = firstStmt ? firstStmt.start : 0;
  const parts = [source.slice(0, offset), "const ", chosen.map(c => c.init).join(","), ";"];
  for (let i = 0; i < edits.length; i++) {
    const { start, end, id } = edits[i];
    parts.push(source.slice(offset, start));
    if (members.has(start)) {
      parts.push("[", id, "]");
    } else {
      if (start > 0 && WORD_CHAR.test(source[start - 1])) parts.push(" ");
      if (periods.has(start)) parts.push("(", id, "+'.')");
      else parts.push(id);
    }
    if (end < sourceLen && WORD_CHAR.test(source[end])) parts.push(" ");
    offset = end;
  }
  parts.push(source.slice(offset));
  const out = parts.join("");
  if (sourceType === "module") parse(out, { ecmaVersion: "latest", sourceType });
  else new Script(out);
  return out;
}
