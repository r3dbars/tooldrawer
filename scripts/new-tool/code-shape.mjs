// Questions preflight asks about a tool's code, answered from its syntax tree so that
// comments, strings and names in other scopes cannot confuse them. Static only: it finds
// code that can never work, and does not prove that the rest does.
import { parse } from "acorn";

const isFunction = (node) => /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node?.type);
const unwrap = (node) => {
  while (node && /^(?:ParenthesizedExpression|ChainExpression|AwaitExpression)$/.test(node.type)) node = node.expression ?? node.argument;
  return node;
};
const keyName = (node) => (node?.computed ? unwrap(node.property ?? node.key)?.value : (node?.property ?? node?.key)?.name ?? (node?.property ?? node?.key)?.value);

function* children(node) {
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || key === "scope") continue;
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child.type === "string") yield child;
  }
}

function bound(pattern, out = []) {
  if (!pattern) return out;
  if (pattern.type === "Identifier") out.push(pattern);
  else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) bound(p.value ?? p.argument, out);
  else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) bound(p, out);
  else if (pattern.type === "AssignmentPattern") bound(pattern.left, out);
  else if (pattern.type === "RestElement") bound(pattern.argument, out);
  return out;
}

/** Parse a module, or return null when it is not valid JavaScript. */
export function readCode(source) {
  let program;
  try {
    program = parse(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, allowReturnOutsideFunction: true });
  } catch {
    return null;
  }
  const nodes = [];
  const declare = (scope, pattern, value) => { for (const id of bound(pattern)) scope.names.set(id.name, { id, value: id === pattern ? value : undefined }); };
  const functionScope = (scope) => { while (!scope.isFunction) scope = scope.up; return scope; };
  (function walk(node, scope) {
    nodes.push(node);
    if (node.type === "FunctionDeclaration" && node.id) declare(scope, node.id, node);
    if (node.type === "ClassDeclaration" && node.id) declare(scope, node.id, node);
    if (node.type === "ImportDeclaration") for (const s of node.specifiers) declare(scope, s.local, s);
    if (isFunction(node) || /^(?:Program|BlockStatement|For\w*Statement|SwitchStatement|CatchClause)$/.test(node.type)) {
      scope = { up: scope, names: new Map(), isFunction: isFunction(node) || node.type === "Program" };
      if (isFunction(node)) {
        if (node.type === "FunctionExpression" && node.id) declare(scope, node.id, node);
        for (const p of node.params) declare(scope, p);
      }
      if (node.type === "CatchClause") declare(scope, node.param);
    }
    node.scope = scope;
    if (node.type === "VariableDeclaration") for (const d of node.declarations) declare(node.kind === "var" ? functionScope(scope) : scope, d.id, d.init);
    for (const child of children(node)) {
      child.parent = node;
      walk(child, scope);
    }
  })(program, null);
  return { program, nodes };
}

const lookup = (node, name) => {
  for (let scope = node.scope; scope; scope = scope.up) if (scope.names.has(name)) return scope.names.get(name);
  return undefined;
};
/** What a local name stands for: the declared value, followed through plain aliases. */
function resolve(node, depth = 0) {
  node = unwrap(node);
  if (node?.type !== "Identifier" || depth > 8) return node;
  const found = lookup(node, node.name);
  return found?.value ? resolve(found.value, depth + 1) : node;
}

// ---- Can a function ever succeed? ----

const isEmptyValue = (node) => {
  node = unwrap(node);
  if (!node) return true;
  if (node.type === "Literal") return node.value === null || node.value === "";
  if (node.type === "Identifier") return node.name === "undefined";
  if (node.type === "UnaryExpression") return node.operator === "void";
  if (node.type === "TemplateLiteral") return !node.expressions.length && !node.quasis[0].value.cooked;
  if (node.type === "ArrayExpression") return !node.elements.length;
  return node.type === "ObjectExpression" && node.properties.every((p) => p.type === "Property" && isEmptyValue(p.value));
};

/**
 * True when no input can produce a result: every path throws or rejects, apart from returns
 * of something empty before any work is done. Calls into other files count as work. With
 * `needsResult`, only ever returning something empty fails too.
 */
function neverSucceeds(fn, seen = new Set(), needsResult = false) {
  if (!isFunction(fn) || seen.has(fn)) return false;
  seen = new Set(seen).add(fn);
  const failing = (node) => neverSucceeds(resolve(node), seen);
  const rejects = (node) => {
    node = unwrap(node);
    if (node?.type === "CallExpression") {
      const callee = unwrap(node.callee);
      if (callee.type === "MemberExpression") return callee.object.name === "Promise" && keyName(callee) === "reject";
      return failing(callee);
    }
    // new Promise((_, reject) => reject(...))
    if (node?.type !== "NewExpression" || node.callee.name !== "Promise" || !isFunction(node.arguments[0])) return false;
    const [ok, no] = node.arguments[0].params;
    const calls = [];
    (function walk(n) { if (n.type === "CallExpression" && n.callee.type === "Identifier") calls.push(n.callee.name); for (const c of children(n)) walk(c); })(node.arguments[0].body);
    return Boolean(no?.name) && calls.includes(no.name) && !calls.includes(ok?.name);
  };
  // Evaluated for certain, so not inside a nested function or the optional side of a test.
  const mustFail = (node) => {
    if (!node || isFunction(node) || /^Class/.test(node.type)) return false;
    if (node.type === "AwaitExpression" && rejects(node.argument)) return true;
    if (node.type === "CallExpression" && node.callee.type === "Identifier") {
      const target = resolve(node.callee);
      if (isFunction(target) && !target.async && neverThrowsBack(target, seen)) return true;
    }
    if (node.type === "LogicalExpression") return mustFail(node.left);
    if (node.type === "ConditionalExpression") return mustFail(node.test) || (mustFail(node.consequent) && mustFail(node.alternate));
    return [...children(node)].some(mustFail);
  };
  const doesWork = (node) => {
    if (!node || isFunction(node)) return false;
    if (/^(?:AwaitExpression|YieldExpression|AssignmentExpression)$/.test(node.type)) return true;
    return [...children(node)].some(doesWork);
  };
  let failed = false;
  let worked = false;
  // Each result says whether the next statement can run, and whether a success was returned.
  const returned = (value) => {
    if (value && (rejects(value) || mustFail(value))) { failed = true; return { next: false, ok: false }; }
    if (isEmptyValue(value) && !worked) return { next: false, ok: false, empty: true };
    return { next: false, ok: true };
  };
  const both = (...all) => ({ next: all.some((r) => r.next), ok: all.some((r) => r.ok), empty: all.some((r) => r.empty), leaves: all.some((r) => r.leaves) });
  const list = (body) => {
    let result = { next: true, ok: false };
    for (const statement of body) {
      const step = run(statement);
      result = { ...both(result, step), next: step.next };
      if (!step.next) break;
    }
    return result;
  };
  const run = (node) => {
    if (!node) return { next: true, ok: false };
    switch (node.type) {
      case "BlockStatement": return list(node.body);
      case "ThrowStatement": failed = true; return { next: false, ok: false };
      case "ReturnStatement": return returned(node.argument);
      case "IfStatement": return mustFail(node.test) ? ((failed = true), { next: false, ok: false }) : both(run(node.consequent), run(node.alternate));
      case "LabeledStatement": return { ...run(node.body), next: true };
      case "BreakStatement": case "ContinueStatement": return { next: false, ok: false, leaves: true };
      case "TryStatement": {
        const main = run(node.block);
        const caught = node.handler ? both(main, run(node.handler.body)) : main;
        const last = run(node.finalizer);
        return last.next ? caught : last;
      }
      case "SwitchStatement": {
        const cases = node.cases.map((c) => list(c.consequent));
        const all = cases.length ? both(...cases) : { next: true, ok: false };
        return { ...all, next: all.leaves || !node.cases.some((c) => !c.test) || cases.at(-1).next, leaves: false };
      }
      case "DoWhileStatement": { const body = run(node.body); return { ...body, next: body.next || Boolean(body.leaves), leaves: false }; }
      case "WhileStatement": case "ForStatement": case "ForInStatement": case "ForOfStatement": {
        const body = run(node.body);
        worked ||= doesWork(node.right) || node.await === true;
        return { next: true, ok: body.ok, empty: body.empty };
      }
      case "ExpressionStatement": case "VariableDeclaration":
        if (mustFail(node)) { failed = true; return { next: false, ok: false }; }
        worked ||= doesWork(node);
        return { next: true, ok: false };
      default: return { next: true, ok: false };
    }
  };
  const result = fn.body.type === "BlockStatement" ? run(fn.body) : returned(fn.body);
  return !result.next && !result.ok && (failed || (needsResult && Boolean(result.empty)));
}
// A plain helper stops its caller only by throwing, not by returning a rejected promise.
function neverThrowsBack(fn, seen) {
  if (!neverSucceeds(fn, seen) || fn.body.type !== "BlockStatement") return false;
  let returns = false;
  (function walk(node) { if (node.type === "ReturnStatement") returns = true; if (!isFunction(node)) for (const c of children(node)) walk(c); })(fn.body);
  return !returns;
}

function exportsOf({ program }) {
  const out = new Map();
  const methods = (object) => {
    if (object?.type !== "ObjectExpression") return;
    for (const p of object.properties) if (p.type === "Property" && isFunction(resolve(p.value))) out.set(keyName(p), resolve(p.value));
  };
  for (const node of program.body) {
    if (node.type === "ExportDefaultDeclaration") {
      const value = isFunction(node.declaration) ? node.declaration : resolve(node.declaration);
      if (isFunction(value)) out.set("default", value);
      methods(value);
    } else if (node.type === "ExportNamedDeclaration" && !node.source) {
      const d = node.declaration;
      if (isFunction(d)) out.set(d.id.name, d);
      for (const v of d?.declarations ?? []) {
        const value = resolve(v.init);
        if (v.id.type !== "Identifier") continue;
        if (isFunction(value)) out.set(v.id.name, value);
        if (/^(?:run|tool|command)$/i.test(v.id.name)) methods(value);
      }
      for (const s of node.specifiers) {
        const value = resolve(s.local);
        if (isFunction(value)) out.set(s.exported.name ?? s.exported.value, value);
      }
    }
  }
  return out;
}

const throwsItsArgument = (fn) => {
  const names = new Set(fn.params.flatMap((p) => bound(p)).map((id) => id.name));
  const first = fn.body.type === "BlockStatement" ? fn.body.body[0] : null;
  if (first?.type !== "ThrowStatement") return false;
  return (function uses(node) { return (node.type === "Identifier" && names.has(node.name)) || [...children(node)].some(uses); })(first.argument);
};

/**
 * Whether the functions a caller starts can never give a result. `entries` are the names
 * callers use, given only for a command, which has to return a result. When none of them
 * is exported, every export has to be hopeless, leaving out error helpers.
 */
export function entryNeverWorks(code, entries) {
  const all = exportsOf(code);
  const named = ["run", "default", ...(entries ?? [])].filter((name) => all.has(name));
  const others = named.length ? [] : [...all.values()].filter((fn) => !throwsItsArgument(fn));
  if (others.length && others.every((fn) => neverSucceeds(fn))) return true;
  const start = named.map((name) => all.get(name));
  // A worker starts from its message handler.
  for (const node of code.nodes) {
    if (node.type === "AssignmentExpression" && (node.left.name === "onmessage" || keyName(node.left) === "onmessage")) start.push(resolve(node.right));
    if (node.type === "CallExpression" && (node.callee.name === "addEventListener" || keyName(node.callee) === "addEventListener")
      && node.arguments[0]?.value === "message") start.push(resolve(node.arguments[1]));
  }
  return start.filter(isFunction).some((fn) => neverSucceeds(fn, new Set(), Boolean(entries) && named.length > 0));
}

// ---- Worker location ----

const GLOBALS = new Set(["self", "globalThis", "window"]);
/**
 * Whether a worker uses its own address for more than the protocol. videoWorker() starts
 * it from a blob: wrapper, where that address has no usable folder.
 */
export function usesWorkerLocation({ nodes }) {
  const isGlobal = (node) => {
    const value = resolve(node);
    return value?.type === "Identifier" && GLOBALS.has(value.name) && !lookup(value, value.name);
  };
  const onlyProtocol = (pattern) => pattern?.type === "ObjectPattern" && pattern.properties.every((p) => p.type === "Property" && keyName(p) === "protocol");
  return nodes.some((node) => {
    // const { location } = self
    if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern" && node.init && isGlobal(node.init)) {
      const taken = node.id.properties.find((p) => p.type === "Property" && keyName(p) === "location");
      return Boolean(taken) && !onlyProtocol(taken.value);
    }
    let use = null;
    if (node.type === "MemberExpression" && keyName(node) === "location" && isGlobal(node.object)) use = node;
    if (node.type === "Identifier" && node.name === "location" && !lookup(node, "location")) {
      const p = node.parent;
      const isName = (p.type === "MemberExpression" && p.property === node && !p.computed)
        || (/^(?:Property|MethodDefinition|PropertyDefinition)$/.test(p.type) && p.key === node && !p.computed && !p.shorthand)
        || /^(?:LabeledStatement|BreakStatement|ContinueStatement|ExportSpecifier|ImportSpecifier)$/.test(p.type);
      if (!isName) use = node;
    }
    if (!use) return false;
    let parent = use.parent;
    while (parent.type === "ChainExpression") { use = parent; parent = parent.parent; }
    if (parent.type === "MemberExpression" && parent.object === use) return keyName(parent) !== "protocol";
    if (parent.type === "VariableDeclarator" && parent.init === use) return !onlyProtocol(parent.id);
    return !(parent.type === "UnaryExpression" && parent.operator === "typeof");
  });
}

// ---- Asset map keys ----

/**
 * Whether the map loadAssets() returns is keyed only by model name. Other maps in the
 * function do not matter. A key that also uses .file has decided which one it needs.
 */
export function assetsKeyedByName({ nodes }) {
  const loader = nodes.find((n) => (n.type === "FunctionDeclaration" && n.id?.name === "loadAssets"))
    ?? resolve(nodes.find((n) => n.type === "VariableDeclarator" && n.id.name === "loadAssets")?.init);
  if (!isFunction(loader)) return false;
  const inside = [];
  (function walk(node) { inside.push(node); for (const c of children(node)) walk(c); })(loader.body);
  const uses = (node, field, depth = 0) => {
    node = unwrap(node);
    if (!node || depth > 8) return false;
    if (node.type === "MemberExpression") return keyName(node) === field;
    if (node.type === "Identifier") {
      const found = lookup(node, node.name);
      if (found?.value) return uses(found.value, field, depth + 1);
      const p = found?.id.parent;
      return p?.type === "Property" && p.parent.type === "ObjectPattern" && keyName(p) === field;
    }
    return !isFunction(node) && [...children(node)].some((c) => uses(c, field, depth + 1));
  };
  const keys = [];
  const mapped = (node) => {
    // new Map(models.map((m) => [m.name, m])) and Object.fromEntries(...)
    const source = unwrap(node?.arguments?.[0]);
    const fn = source?.type === "CallExpression" && keyName(source.callee) === "map" ? resolve(source.arguments[0]) : null;
    if (!isFunction(fn)) return;
    const results = fn.body.type === "BlockStatement" ? fn.body.body.filter((s) => s.type === "ReturnStatement").map((s) => s.argument) : [fn.body];
    for (const r of results) if (unwrap(r)?.type === "ArrayExpression") keys.push(unwrap(r).elements[0]);
  };
  const returned = loader.body.type === "BlockStatement" ? inside.filter((n) => n.type === "ReturnStatement").map((n) => unwrap(n.argument)) : [unwrap(loader.body)];
  const maps = new Set();
  for (const value of returned.flatMap((v) => v?.type === "ObjectExpression" ? v.properties.map((p) => unwrap(p.value)) : [v])) {
    if (value?.type === "Identifier") {
      const found = lookup(value, value.name);
      if (found) maps.add(found.id);
      if (found?.value) mapped(unwrap(found.value));
    } else mapped(value);
  }
  const isReturned = (node) => node?.type === "Identifier" && maps.has(lookup(node, node.name)?.id);
  for (const node of inside) {
    if (node.type === "CallExpression" && keyName(node.callee) === "set" && isReturned(node.callee.object)) keys.push(node.arguments[0]);
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" && node.left.computed && isReturned(node.left.object)) keys.push(node.left.property);
  }
  return keys.some((key) => uses(key, "name")) && !keys.some((key) => uses(key, "file"));
}

// ---- Composition ----

/** Whether composition.mjs has an entry for a tool, and whether its own `next` names a step. */
export function compositionShape({ nodes }, id) {
  const fields = (object) => new Map(object.properties.filter((p) => p.type === "Property").map((p) => [String(keyName(p)), p.value]));
  const entry = nodes.filter((n) => n.type === "Property" && String(keyName(n)) === id).map((n) => resolve(n.value))
    .find((v) => v?.type === "ObjectExpression" && ["accepts", "produces", "purpose", "next"].some((name) => fields(v).has(name)));
  if (!entry) return { found: false, hasNext: false };
  const next = resolve(fields(entry).get("next"));
  const isStep = (node) => {
    if (node?.type === "SpreadElement") {
      const list = resolve(node.argument);
      return list?.type === "ArrayExpression" ? list.elements.some(isStep) : true;
    }
    return !isEmptyValue(resolve(node));
  };
  return { found: true, hasNext: next?.type === "ArrayExpression" ? next.elements.some(isStep) : !isEmptyValue(next) && next?.value !== false };
}
