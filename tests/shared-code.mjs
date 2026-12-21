// Helpers for the tests that keep a panel and the quality benchmark on one code path
// (tests/tool-quality-*.test.mjs). They read source as text, so they need no browser:
//   code(file)            the file with comments removed, so a commented-out call never counts;
//   body(src, name)       the text of one named function, to look inside a single panel step;
//   calls(src, name)      the argument text of each call to name(...);
//   literalCuts(src)      comparisons against a decimal number, such as `v > 0.9`: a threshold
//                         written inline instead of taken from the shared module;
//   declares(src, name)   whether src defines its own `name`, shadowing the shared one.
// assertCalls and assertShared turn these into failures that name the file and the step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Strings, template literals and regular expressions are kept; comments become spaces.
export function stripComments(src) {
  let out = "", i = 0, prev = "";
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      prev = c;
      continue;
    }
    // A slash after an operator or an opening bracket starts a regular expression literal.
    if (c === "/" && (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || /\b(return|typeof|case)$/.test(out.trimEnd()))) {
      let j = i + 1, klass = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") klass = true;
        else if (src[j] === "]") klass = false;
        else if (src[j] === "/" && !klass) break;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      prev = "/";
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

export const code = (file) => stripComments(readFileSync(file, "utf8"));

// The balanced text from the bracket at `open` to its partner, inclusive.
function balanced(src, open) {
  const pairs = { "(": ")", "{": "}", "[": "]" };
  const stack = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return src.slice(open, i + 1);
    }
  }
  throw Error("Unbalanced bracket at " + open);
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The body of `function name(...) {...}`, `name(...) {...}` (a method) or `const name = (...) => {...}`.
export function body(src, name) {
  const re = new RegExp("\\bfunction\\*?\\s+" + esc(name) + "\\s*(?=\\()|\\b(?:const|let|var)\\s+" + esc(name) +
    "\\s*=\\s*(?:async\\s*)?(?=[(\\w])|^[ \\t]*(?:async\\s+)?" + esc(name) + "\\s*(?=\\([^)]*\\)\\s*\\{)", "m");
  const m = re.exec(src);
  if (!m) throw Error("No function " + name);
  let i = m.index + m[0].length;
  if (src[i] === "(") i += balanced(src, i).length;
  return balanced(src, src.indexOf("{", i));
}

// Argument text of every call to name(...), skipping its definition, member calls such as
// x.name(...) and the import line. Whitespace is collapsed to single spaces and a trailing
// comma dropped.
export function calls(src, name) {
  // Not after a word character or a member dot; a spread (...name) is a call.
  const re = new RegExp("(?<![\\w$])(?<![^.]\\.)" + esc(name) + "\\s*\\(", "g");
  const out = [];
  for (let m; (m = re.exec(src));) {
    const before = src.slice(Math.max(0, m.index - 20), m.index);
    if (/function\s*$/.test(before)) continue;
    const args = balanced(src, m.index + m[0].length - 1);
    out.push(args.slice(1, -1).replace(/\s+/g, " ").trim().replace(/,$/, ""));
  }
  return out;
}

// Comparisons with a decimal number on either side: `v > 0.9`, `0.55 <= score`, `x >= .8`.
export function literalCuts(src) {
  const num = "(?:\\d*\\.\\d+|\\d+\\.\\d*)";
  const re = new RegExp("(?:[\\w$\\]).]\\s*(?:>=|<=|>|<)\\s*-?" + num + "(?![\\w.])|(?<![\\w.])" + num + "\\s*(?:>=|<=|>|<)\\s*[\\w$(])", "g");
  return src.match(re) ?? [];
}

// Whether src declares its own binding called name (const, let, var, function or class).
export function declares(src, name) {
  const n = esc(name);
  return new RegExp("\\b(?:function\\*?|class)\\s+" + n + "\\b|\\b(?:const|let|var)\\s+(?:[^;=]*?[,{]\\s*)?" + n + "\\s*(?:=(?!=)|[,}])").test(src)
    || new RegExp("\\b(?:const|let|var)\\s[^;]*?,\\s*" + n + "\\s*=(?!=)").test(src);
}

const squash = (s) => s.replace(/\s+/g, " ").trim();

// At least one call to name in src whose arguments match: an exact string (whitespace collapsed)
// or a RegExp. With no args, any call counts.
export function assertCalls(src, name, args, where) {
  const found = calls(src, name);
  const ok = found.some((a) => args === undefined || (args instanceof RegExp ? args.test(a) : a === squash(args)));
  assert.ok(ok, `${where} must call ${name}(${args instanceof RegExp ? args : args ?? "…"}); found ${found.length ? found.map((a) => name + "(" + a + ")").join(", ") : "no call"}`);
}

// A step that uses the shared module: no inline threshold and no local copy of a shared name.
export function assertShared(src, names, where) {
  const cuts = literalCuts(src);
  assert.deepEqual(cuts, [], `${where} compares against a number written inline; take the threshold from the shared module`);
  for (const name of names) assert.ok(!declares(src, name), `${where} defines its own ${name}; import the shared one`);
}

// Names a file imports, from its import statements (as written, before any `as` rename).
export function importedNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/^\s*import\s*\{([^}]*)\}\s*from\s*["'][^"']+["']/gm))
    for (const part of m[1].split(",")) if (part.trim()) names.add(part.trim().split(/\s+as\s+/)[0]);
  return names;
}

// Every shared name the file uses is imported or declared, so a refactor that calls a shared
// function without importing it fails here before it fails in the browser.
export function assertImported(src, names, where) {
  const own = importedNames(src);
  const body = src.replace(/^\s*import\s[^;]*;/gm, "");
  for (const name of names) {
    if (!new RegExp("(?<![\\w$.])" + name.replace(/\$/g, "\\$") + "(?![\\w$])").test(body)) continue;
    assert.ok(own.has(name), `${where} uses ${name} without importing it`);
  }
}
