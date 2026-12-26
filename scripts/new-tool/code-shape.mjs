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
    if (key === "parent" || key === "scope" || key === "program" || key === "replaced") continue;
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
  // A name or method that is given a new value later does not stand for its first one.
  const replaced = new Set();
  for (const node of nodes) {
    if (node.type !== "AssignmentExpression" && !/^For(?:In|Of)Statement$/.test(node.type)) continue;
    if (node.left.type === "MemberExpression") replaced.add(keyName(node.left));
    else if (node.left.type !== "VariableDeclaration") for (const id of bound(node.left)) { const found = lookup(node, id.name); if (found) found.reassigned = true; }
  }
  // Object.assign(model, real), setup(model) and model[name] = fn can all fill methods in.
  const mayChange = (object) => { const found = object?.type === "Identifier" && lookup(object, object.name); if (found) found.changed = true; };
  for (const node of nodes) {
    if (node.type === "CallExpression") node.arguments.forEach(mayChange);
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" && node.left.computed) mayChange(node.left.object);
  }
  program.replaced = replaced;
  for (const node of nodes) node.program = program;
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
  return found?.value && !found.reassigned ? resolve(found.value, depth + 1) : node;
}

/** The function a call runs, when this file defines it: a name, or a method of a local object or class. */
function calledFunction(callee) {
  callee = unwrap(callee);
  if (callee?.type !== "MemberExpression") return resolve(callee);
  const name = keyName(callee);
  if (callee.program.replaced.has(name)) return undefined;
  const object = unwrap(callee.object);
  if (object?.type === "Identifier" && lookup(object, object.name)?.changed) return undefined;
  let owner = resolve(object);
  if (owner?.type === "NewExpression") {
    owner = resolve(owner.callee);
    return /^Class/.test(owner?.type) ? owner.body.body.find((m) => m.type === "MethodDefinition" && !m.static && m.kind === "method" && keyName(m) === name)?.value : undefined;
  }
  return owner?.type === "ObjectExpression" && owner.properties.every((p) => p.type === "Property" && !p.computed) ? resolve(owner.properties.find((p) => p.type === "Property" && p.kind === "init" && keyName(p) === name)?.value) : undefined;
}

// ---- Can a function ever succeed? ----

/** The value of a test that never changes, or undefined. */
const constant = (node) => {
  node = unwrap(node);
  if (node?.type === "Literal") return Boolean(node.value);
  if (node?.type === "UnaryExpression" && node.operator === "!") { const inner = constant(node.argument); return inner === undefined ? undefined : !inner; }
  return undefined;
};
// Calls that only fetch or check something. Any other call may have saved the result.
const SAVES_RE = /(?:write|save|export|output|emit|print|post|send|rename|copy|pipe|store|upload)/i;
const ONLY_READS_RE = /^(?:open|load|read|fetch|get|create|init|import|check|validate|parse|log|info|warn|debug|start|now|stat|exists|resolve|require|map|filter|join|push|all)(?![a-z])/;

const isEmptyValue = (node) => {
  node = unwrap(node);
  if (!node) return true;
  if (node.type === "Literal") return node.value === null || node.value === "";
  if (node.type === "Identifier") {
    const value = resolve(node);
    return node.name === "undefined" || (value !== node && value?.type === "Literal" && isEmptyValue(value));
  }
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
  if (!isFunction(fn) || seen.has(fn) || seen.size > 8) return false;
  seen = new Set(seen).add(fn);
  const failing = (callee) => neverSucceeds(calledFunction(callee), seen);
  const rejects = (node) => {
    node = unwrap(node);
    if (node?.type === "CallExpression") {
      const callee = unwrap(node.callee);
      const method = callee.type === "MemberExpression" ? keyName(callee) : null;
      if (method && callee.object.name === "Promise") {
        const list = unwrap(node.arguments[0]);
        return method === "reject" || (method === "all" && list?.type === "ArrayExpression" && list.elements.some(rejects));
      }
      // work().then(...) fails when work() does, unless something catches it.
      if ((method === "then" && node.arguments.length < 2) || method === "finally") return rejects(callee.object);
      return failing(callee);
    }
    // new Promise((_, reject) => reject(...)). Any other use of resolve could succeed.
    if (node?.type !== "NewExpression" || node.callee.name !== "Promise" || !isFunction(node.arguments[0])) return false;
    const [ok, no] = node.arguments[0].params;
    if (no?.type !== "Identifier" || (ok && ok.type !== "Identifier")) return false;
    const used = new Set();
    (function walk(n) { if (n.type === "Identifier") used.add(n.name); for (const c of children(n)) walk(c); })(node.arguments[0].body);
    return used.has(no.name) && !used.has(ok.name);
  };
  // Evaluated for certain, so not inside a nested function or the optional side of a test.
  const mustFail = (node) => {
    if (!node || isFunction(node) || /^Class/.test(node.type)) return false;
    if (node.type === "AwaitExpression" && rejects(node.argument)) return true;
    if (node.type === "CallExpression") {
      const target = calledFunction(node.callee);
      if (isFunction(target) && !target.async && neverThrowsBack(target, seen)) return true;
      if (node.callee.name === "assert" && constant(node.arguments[0]) === false) return true;
      if (keyName(node.callee) === "exit" && node.callee.object?.name === "process" && constant(node.arguments[0])) return true;
      // x?.call(fail()) may never read its arguments.
      if (node.optional || node.callee.optional) return mustFail(node.callee);
    }
    // A default value is only read when the input leaves it out.
    if (node.type === "AssignmentPattern") return mustFail(node.left);
    if (node.type === "AssignmentExpression" && /^(?:\?\?|\|\||&&)=$/.test(node.operator)) return mustFail(node.left);
    if (node.type === "LogicalExpression") return mustFail(node.left);
    if (node.type === "ConditionalExpression") return mustFail(node.test) || (mustFail(node.consequent) && mustFail(node.alternate));
    return [...children(node)].some(mustFail);
  };
  const doesWork = (node) => {
    if (!node || isFunction(node)) return false;
    if (/^(?:AwaitExpression|YieldExpression|AssignmentExpression)$/.test(node.type)) return true;
    return [...children(node)].some(doesWork);
  };
  const some = (node, test) => Boolean(node) && !isFunction(node) && (test(node) || [...children(node)].some((c) => some(c, test)));
  const calls = (node) => some(node, (n) => /^(?:CallExpression|NewExpression|TaggedTemplateExpression)$/.test(n.type));
  // Looks inside callbacks and helpers of this file, since the save may be there.
  const handsOver = (node, helpers = new Set()) => {
    if (!node) return false;
    const inside = (fn) => isFunction(fn) && !helpers.has(fn) && handsOver(fn.body, helpers.add(fn));
    if (node.type === "NewExpression") {
      const made = resolve(node.callee);
      if (/^Class/.test(made?.type) && inside(made.body.body.find((m) => m.kind === "constructor")?.value)) return true;
    }
    if (node.type === "CallExpression") {
      const name = keyName(unwrap(node.callee)) ?? node.callee.name ?? "";
      const helper = calledFunction(node.callee);
      if (SAVES_RE.test(name) && !isFunction(helper)) return true;
      if (node.callee.object?.name === "console" && node.arguments.some(calls)) return true;
      if (node.arguments.some((arg) => arg.type === "Identifier" && inside(resolve(arg)))) return true;
      if (isFunction(helper)) {
        if (inside(helper)) return true;
      } else if (!ONLY_READS_RE.test(name)) return true;
    }
    return [...children(node)].some((c) => handsOver(c, helpers));
  };
  let failed = false;
  let worked = false;
  let acted = false;
  let handedOver = false;
  const note = (node) => { worked ||= doesWork(node); acted ||= doesWork(node) || calls(node); handedOver ||= handsOver(node); };
  // Each result says whether the next statement can run, and whether a success was returned.
  const returned = (value) => {
    if (value && (rejects(value) || mustFail(value))) { failed = true; return { next: false, ok: false }; }
    // "return;" after a call may be all a command has to do. "return null" after only
    // reading something is not.
    const nothing = !value || value.type === "UnaryExpression" || value.name === "undefined";
    if (value) note(value);
    if (isEmptyValue(value) && !(nothing ? acted : needsResult ? handedOver : worked)) return { next: false, ok: false, empty: true };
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
      case "IfStatement": if (constant(node.test) !== undefined) return run(constant(node.test) ? node.consequent : node.alternate); note(node.test); return mustFail(node.test) ? ((failed = true), { next: false, ok: false }) : both(run(node.consequent), run(node.alternate));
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
      case "DoWhileStatement": { const body = run(node.body); note(node.test); return { ...body, next: body.next || Boolean(body.leaves), leaves: false }; }
      case "WhileStatement": case "ForStatement": case "ForInStatement": case "ForOfStatement": {
        for (const part of [node.init, node.test, node.right]) if (part) note(part);
        worked ||= node.await === true;
        const body = run(node.body);
        const endless = node.type === "ForStatement" ? !node.test : node.type === "WhileStatement" && constant(node.test) === true;
        return { next: !endless || body.next || Boolean(body.leaves), ok: body.ok, empty: body.empty };
      }
      case "ExpressionStatement": case "VariableDeclaration":
        if (mustFail(node)) { failed = true; return { next: false, ok: false }; }
        note(node);
        return { next: true, ok: false };
      default: return { next: true, ok: false };
    }
  };
  const result = fn.body.type === "BlockStatement" ? run(fn.body) : returned(fn.body);
  // A command that reaches its end without calling anything returned nothing.
  if (result.next) return needsResult && !result.ok && !acted && fn.generator !== true;
  return !result.ok && (failed || (needsResult && Boolean(result.empty)));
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
        if (v.id.type === "ObjectPattern" && value?.type === "ObjectExpression") {
          for (const p of v.id.properties) {
            const fn = resolve(value.properties.find((q) => keyName(q) === keyName(p))?.value);
            if (p.value?.type === "Identifier" && isFunction(fn)) out.set(p.value.name, fn);
          }
        }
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
 * callers use, given only for a command, which has to return a result. A file with none of
 * them starts at run, default or mount, and otherwise every export has to be hopeless,
 * leaving out error helpers.
 */
export function entryNeverWorks(code, entries) {
  const all = exportsOf(code);
  const present = (names) => names.filter((name) => all.has(name));
  const used = present(entries ?? []);
  const named = used.length ? used : present(entries ? ["run", "default"] : ["run", "default", "mount"]);
  const others = named.length ? [] : [...all.values()].filter((fn) => !throwsItsArgument(fn));
  if (others.length && others.every((fn) => neverSucceeds(fn))) return true;
  if (named.length && named.every((name) => neverSucceeds(all.get(name), new Set(), Boolean(entries)))) return true;
  // A worker starts from its message handler.
  const handlers = [];
  for (const node of code.nodes) {
    if (node.type === "AssignmentExpression" && (node.left.name === "onmessage" || keyName(node.left) === "onmessage")) handlers.push(resolve(node.right));
    if (node.type === "CallExpression" && (node.callee.name === "addEventListener" || keyName(node.callee) === "addEventListener")
      && node.arguments[0]?.value === "message") handlers.push(resolve(node.arguments[1]));
  }
  return handlers.length > 0 && handlers.every((fn) => isFunction(fn) && neverSucceeds(fn));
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
    const pattern = node.type === "VariableDeclarator" ? node.id : node.type === "AssignmentPattern" ? node.left : null;
    if (pattern?.type === "ObjectPattern" && isGlobal(node.init ?? node.right)) {
      const taken = pattern.properties.find((p) => p.type === "Property" && keyName(p) === "location");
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
    // Asked whether it is a blob: address first, or only whether it is there.
    for (let child = use, up = use.parent; up && !isFunction(up); child = up, up = up.parent) {
      if (!/^(?:IfStatement|ConditionalExpression)$/.test(up.type)) continue;
      if (up.test === child && child === use) return false;
      if (up.test !== child && up.test.type === "BinaryExpression" && keyName(unwrap(up.test.left)) === "protocol") return false;
    }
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
  // A model, not a file inside one (for (const file of model.files)) or something imported.
  const isModel = (node) => {
    if (node?.type !== "Identifier") return true;
    const id = lookup(node, node.name)?.id;
    if (!id || /^Import/.test(id.parent.type)) return false;
    const loop = id.parent.parent?.parent;
    return !(loop?.type === "ForOfStatement" && loop.left === id.parent.parent && unwrap(loop.right).type === "MemberExpression");
  };
  const uses = (node, field, depth = 0) => {
    node = unwrap(node);
    if (!node || depth > 8) return false;
    if (node.type === "MemberExpression") return keyName(node) === field && isModel(unwrap(node.object));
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
    let source = resolve(node?.arguments?.[0]);
    if (source?.type === "CallExpression" && source.callee.object?.name === "Promise") source = unwrap(source.arguments[0]);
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
  // Object.freeze({ ... }) and step({ ... }) hold the entry in their first argument.
  const objectIn = (node) => {
    const value = resolve(node);
    return value?.type === "CallExpression" ? resolve(value.arguments[0]) : value;
  };
  let unknown = false;
  const fields = (object) => new Map(object.properties.flatMap((p) => {
    if (p.type === "Property") return [[String(keyName(p)), p.value]];
    const spread = objectIn(p.argument);
    if (spread?.type === "ObjectExpression") return [...fields(spread)];
    unknown = true;
    return [];
  }));
  const entry = nodes.filter((n) => n.type === "Property" && String(keyName(n)) === id).map((n) => objectIn(n.value))
    .find((v) => v?.type === "ObjectExpression" && ["accepts", "produces", "purpose", "next"].some((name) => fields(v).has(name)));
  if (!entry) return { found: false, hasNext: false };
  unknown = false;
  const own = fields(entry);
  if (!own.has("next") && unknown) return { found: true, hasNext: true };
  const next = resolve(own.get("next"));
  const isStep = (node) => {
    if (node?.type === "SpreadElement") {
      const list = resolve(node.argument);
      return list?.type === "ArrayExpression" ? list.elements.some(isStep) : true;
    }
    const step = resolve(node);
    const tool = step?.type === "ObjectExpression" ? resolve(step.properties.find((p) => p.type === "Property" && keyName(p) === "tool")?.value) : step;
    return !isEmptyValue(step) && tool?.value !== id;
  };
  return { found: true, hasNext: next?.type === "ArrayExpression" ? next.elements.some(isStep) : !isEmptyValue(next) && next?.value !== false };
}
