// Intern repeated string constants and dot-access member names in the final
// inline script: `a.name` becomes `a[$k]` with `$k = "name"`, which reads and
// calls the same property with the same receiver. Built-ins every browser has,
// such as `document`, share one short constant the same way. Private
// fields and serialized worker functions keep their source text. No eval,
// external scripts or changes to the MCP wire vocabulary.
import path from "node:path";
import { parse } from "acorn";
import { deepStrictEqual } from "node:assert";
import { Script } from "node:vm";

export const CHAT_COMPACT_OPTIONS = Object.freeze({
  minSavings: 4, dataKeys: true, patternKeys: true, singleQuote: true, shortNames: true, builtIns: true,
});

// Built-in objects that exist in every browser before the script runs and are
// never replaced afterwards. Leave out anything a host may lack or a page may
// swap, such as `localStorage`, `fetch` and `setTimeout`.
const BUILT_INS = new Set(["document", "navigator", "performance", "Array", "Error", "Float32Array", "Math", "Number",
  "Object", "Promise", "String", "Uint8Array"]);

// Every name the script declares or assigns, so a local variable called
// `document` is never mistaken for the built-in.
function boundNames(ast) {
  const bound = new Set();
  const bind = node => {
    if (!node) return;
    if (node.type === "Identifier") bound.add(node.name);
    else if (node.type === "ObjectPattern") for (const p of node.properties) bind(p.type === "RestElement" ? p.argument : p.value);
    else if (node.type === "ArrayPattern") node.elements.forEach(bind);
    else if (node.type === "AssignmentPattern") bind(node.left);
    else if (node.type === "RestElement") bind(node.argument);
  };
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type !== "string") return;
    if (node.type === "VariableDeclarator") bind(node.id);
    else if (/Function|Class/.test(node.type)) { bind(node.id); node.params?.forEach(bind); }
    else if (node.type === "CatchClause") bind(node.param);
    else if (/^Import.*Specifier$/.test(node.type)) bind(node.local);
    else if (node.type === "AssignmentExpression" || /^For(?:In|Of)Statement$/.test(node.type)) bind(node.left);
    else if (node.type === "UpdateExpression") bind(node.argument);
    for (const key in node) walk(node[key]);
  })(ast);
  return bound;
}

// Single-block models repeat the same digest in hex and base64, and multi-block
// models pay four bytes of JSON array punctuation per 44-char SHA-256 digest.
// Pack uniform 44-char "=" padded part lists as one concatenated 43-char string
// and verify the expanded manifest against every field at build time.
export function expandManifest(manifest) {
  const hex = digest => Array.from(atob(digest), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const split = raw => typeof raw === "string" ? raw.match(/.{43}/g).map(p => p + "=") : raw;
  for (const { files } of Object.values(manifest)) {
    for (const [name, [bytes, rawParts, digest, gzip, compact]] of Object.entries(files)) {
      const parts = split(rawParts);
      files[name] = { bytes, parts, sha256: hex(digest || parts[0]) };
      if (gzip) files[name].gzip = gzip;
      if (compact) {
        const [size, pieces, sha256, decoded] = compact;
        files[name].compact = { bytes: size, parts: split(pieces), sha256: hex(sha256), decoded: hex(decoded) };
      }
    }
  }
  return manifest;
}

export function packManifestModule(subset) {
  const packed = structuredClone(subset);
  const b64 = sha256 => Buffer.from(sha256, "hex").toString("base64");
  const packParts = parts => Array.isArray(parts) && parts.length > 0 &&
    parts.every(p => typeof p === "string" && p.length === 44 && p.endsWith("="))
    ? parts.map(p => p.slice(0, -1)).join("")
    : parts;
  for (const { files } of Object.values(packed)) {
    for (const [name, { bytes, parts, sha256, gzip, compact }] of Object.entries(files)) {
      files[name] = [bytes, packParts(parts)];
      if (parts.length !== 1) files[name].push(b64(sha256));
      if (gzip) files[name][3] = gzip;
      if (compact) files[name][4] = [compact.bytes, packParts(compact.parts), b64(compact.sha256), b64(compact.decoded)];
    }
  }
  deepStrictEqual(expandManifest(structuredClone(packed)), subset);
  return `export default (${expandManifest})(${JSON.stringify(packed)})`;
}

// The app and chat need task routes, but only the Worker and guides render
// their link text. The website also uses the original sample landing rule.
export function packSearchPathsModule(searchPaths, exampleLanding) {
  const groups = Object.create(null);
  for (const [route, [id]] of Object.entries(searchPaths)) {
    if (!route.startsWith("/") || route.includes("|")) {
      throw Error(`compact-chat: unexpected search path ${route}`);
    }
    (groups[id] ??= []).push(route.slice(1));
  }
  const packed = Object.fromEntries(Object.entries(groups).map(([id, list]) => [id, list.join("|")]));
  return (
    `const M = Object.create(null);\n` +
    `for (const [id, paths] of Object.entries(${JSON.stringify(packed)}))\n` +
    `  for (const p of paths.split("|")) M["/" + p] = id;\n` +
    `export const searchPageTool = pathname => M[String(pathname || "").replace(/\\/+$/, "").toLowerCase()];\n` +
    (exampleLanding ? `export const exampleLanding = ${exampleLanding};\n` : "")
  );
}

// Chat only needs the key order of websiteApps (for startingTools). Reuse the
// live tool ids already bundled in DRAWERS as compact index runs so chat HTML
// does not repeat the full tool-id list a second time as the catalog grows.
export function packChatWebsiteModule(chatAppOrder, drawerIds, drawersImport) {
  const all = ["voice", "transcribe", ...drawerIds];
  const indexOf = new Map(all.map((id, i) => [id, i]));
  const runs = [];
  for (const id of chatAppOrder) {
    if (/^(?:0|[1-9]\d*)$/.test(id)) throw Error(`compact-chat: numeric tool id ${id} breaks key order`);
    const idx = indexOf.get(id);
    if (idx === undefined) {
      runs.push(id);
      continue;
    }
    const prev = runs[runs.length - 1];
    if (typeof prev === "number" && idx === prev + 1) runs[runs.length - 1] = [prev, idx];
    else if (Array.isArray(prev) && idx === prev[1] + 1) prev[1] = idx;
    else runs.push(idx);
  }
  const check = [];
  for (const item of runs) {
    if (typeof item === "number") check.push(all[item]);
    else if (Array.isArray(item)) for (let i = item[0]; i <= item[1]; i++) check.push(all[i]);
    else check.push(item);
  }
  deepStrictEqual(check, chatAppOrder);
  return (
    `import { DRAWERS } from ${JSON.stringify(drawersImport)};\n` +
    `const all = ["voice", "transcribe", ...DRAWERS.map(d => d.id)], apps = {};\n` +
    `for (const x of ${JSON.stringify(runs)}) {\n` +
    `  if (Array.isArray(x)) for (let i = x[0]; i <= x[1]; i++) apps[all[i]] = 1;\n` +
    `  else apps[typeof x === "number" ? all[x] : x] = 1;\n` +
    `}\n` +
    `export const websiteApps = apps;\n` +
    `export const websiteIntros = {};\n`
  );
}

// Prune website-only UI and metadata from chat resources.
export function createChatPrunePlugin({ root, chatAppOrder, drawerIds, searchPaths, sameEdition, focused, swapImport, swapped }) {
  const chatWebsiteCode = packChatWebsiteModule(chatAppOrder, drawerIds, path.join(root, "src/tools/drawers.js"));
  // No card opens on a task page, so exampleLanding() is always false there.
  const chatSearchPathsCode = packSearchPathsModule(searchPaths, "() => false");
  const editionPath = path.join(root, "src/edition.js");
  return {
    name: "chat-site-prune",
    setup(build) {
      swapImport(build, "src/ui/app.js", "./model-note.js", [], ["loadModel", "showModelNote", "refreshModelNote", "stopModelDownloads", "forgetOffline"]);
      swapImport(build, "src/tools/studio.js", "./model-storage.js", [], ["allowDownload", "downloadMB"]);
      // Only the website offers the trial voices (siteVoiceTool in voice.js).
      swapImport(build, "src/tools/engine.js", "./phonon.js", [], ["phononRuntime"]);
      build.onResolve({ filter: /^\.\.\/website\.js$/ }, ({ importer }) => {
        if (importer.replaceAll("\\", "/").endsWith("/src/tools/registry.js")) {
          swapped.add("chat website order");
          return { path: "chat-website", namespace: "chat-prune" };
        }
      });
      build.onResolve({ filter: /^\.\.\/search-paths\.js$/ }, ({ importer }) => {
        // Every importer shares this one table. A missed one would ship the full copy, link text and all.
        if (/\/src\/(?:ui|tools)\/[^/]+\.js$/.test(importer.replaceAll("\\", "/"))) {
          swapped.add("chat search paths");
          return { path: "chat-search-paths", namespace: "chat-prune" };
        }
      });
      if (sameEdition || !focused) {
        build.onResolve({ filter: /\/edition\.js$/ }, ({ path: spec, importer }) => {
          if (importer && path.resolve(path.dirname(importer), spec) === editionPath) {
            swapped.add("chat edition");
            return { path: "chat-edition", namespace: "chat-prune" };
          }
        });
      }
      build.onLoad({ filter: /.*/, namespace: "chat-prune" }, ({ path: id }) => {
        if (id === "chat-website") return { contents: chatWebsiteCode, loader: "js" };
        if (id === "chat-search-paths") return { contents: chatSearchPathsCode, loader: "js" };
        if (id === "chat-edition") {
          return {
            contents: `export const directoryIds = []; export const directoryBuild = ${sameEdition ? "!!globalThis.__TD_DIR__" : "false"}; export const inEdition = () => true;`,
            loader: "js",
          };
        }
      });
    },
  };
}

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
export function jsLiteral(value, singleQuote) {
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
  const builtIns = new Map();
  const bound = options.builtIns ? boundNames(ast) : undefined;
  const barePeriodSlots = new Set();
  // Slots where `id + '.'` binds cleanly without enclosing parentheses.
  const isBarePeriodSlot = (node, parent) => {
    if (!parent) return false;
    const pt = parent.type;
    return pt === "ArrayExpression" || pt === "ReturnStatement" || pt === "SequenceExpression" ||
      (pt === "Property" && parent.value === node) ||
      ((pt === "CallExpression" || pt === "NewExpression") && parent.callee !== node) ||
      (pt === "VariableDeclarator" && parent.init === node) ||
      (pt === "AssignmentExpression" && parent.right === node) ||
      (pt === "ConditionalExpression" && (parent.consequent === node || parent.alternate === node));
  };
  // These functions are serialized as standalone worker programs. They must
  // remain independent of the document's constant pool, even when Terser
  // inlines a single-use worker directly into `.toString()` or string coercion.
  const serialized = new Set();
  const serializedNodes = new Set();
  const isFnExpr = n => n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");
  const isToStringMember = n =>
    n && n.type === "MemberExpression" &&
    ((!n.computed && n.property?.type === "Identifier" && n.property.name === "toString") ||
     (n.computed && n.property?.type === "Literal" && n.property.value === "toString"));
  function markSerializedExpr(expr, allowIdent) {
    if (!expr) return;
    if (isFnExpr(expr)) serializedNodes.add(expr);
    else if (allowIdent && expr.type === "Identifier") serialized.add(expr.name);
    else if (expr.type === "ConditionalExpression") {
      markSerializedExpr(expr.consequent, allowIdent);
      markSerializedExpr(expr.alternate, allowIdent);
    } else if (expr.type === "LogicalExpression") {
      markSerializedExpr(expr.left, allowIdent);
      markSerializedExpr(expr.right, allowIdent);
    } else if (expr.type === "AssignmentExpression") {
      markSerializedExpr(expr.right, allowIdent);
    } else if (expr.type === "SequenceExpression" && expr.expressions.length) {
      markSerializedExpr(expr.expressions[expr.expressions.length - 1], allowIdent);
    }
  }
  function collectSerialized(node) {
    if (!node || typeof node.type !== "string") return;
    if (isToStringMember(node)) {
      markSerializedExpr(node.object, true);
    } else if (node.type === "TemplateLiteral") {
      for (let i = 0; i < node.expressions.length; i++) markSerializedExpr(node.expressions[i], false);
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      markSerializedExpr(node.left, false);
      markSerializedExpr(node.right, false);
    } else if (node.type === "CallExpression" && node.arguments.length) {
      if (node.callee.type === "Identifier" && node.callee.name === "String") {
        markSerializedExpr(node.arguments[0], false);
      } else if (node.callee.type === "MemberExpression" && !node.callee.computed &&
          (node.callee.property?.name === "call" || node.callee.property?.name === "apply") &&
          isToStringMember(node.callee.object)) {
        markSerializedExpr(node.arguments[0], true);
      }
    }
    for (const key in node) {
      const v = node[key];
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          const child = v[i];
          if (child && typeof child.type === "string") collectSerialized(child);
        }
      } else if (typeof v.type === "string") {
        collectSerialized(v);
      }
    }
  }
  collectSerialized(ast);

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
      // {document} also names a property, so it keeps its source text.
      if (bound && BUILT_INS.has(node.name) && !bound.has(node.name) && !parent.shorthand &&
          (parent.computed || (parent.key !== node && parent.property !== node))) {
        let spans = builtIns.get(node.name);
        if (!spans) builtIns.set(node.name, spans = []);
        spans.push(node.start, node.end);
      }
      return;
    }
    if (type === "FunctionDeclaration") {
      if (node.id) names.add(node.id.name);
      if (serialized.has(node.id?.name) || hasMarker(node.start, node.end)) return;
    } else if (type === "FunctionExpression" || type === "ArrowFunctionExpression") {
      if (node.id) names.add(node.id.name);
      if (serializedNodes.has(node)) return;
    } else if (type === "VariableDeclarator" && node.id?.type === "Identifier" &&
        serialized.has(node.id.name)) {
      names.add(node.id.name);
      markSerializedExpr(node.init, false);
      if (isFnExpr(node.init)) return;
    } else if (type === "AssignmentExpression" && node.left?.type === "Identifier" &&
        serialized.has(node.left.name)) {
      names.add(node.left.name);
      markSerializedExpr(node.right, false);
      if (isFnExpr(node.right)) return;
    } else if (type === "Property" &&
        ((options.dataKeys && parent.type === "ObjectExpression") ||
         (options.patternKeys && parent.type === "ObjectPattern")) &&
        node.kind === "init" && !node.method && !node.shorthand && !node.computed &&
        (node.key.type === "Identifier" || typeof node.key.value === "string")) {
      // In {name: binding}, only the key becomes computed. Keep shorthand
      // bindings, methods and the special prototype setter as written.
      const value = node.key.name ?? node.key.value;
      const keyLen = node.key.end - node.key.start;
      if (value !== "__proto__" && (keyLen > 4 || (options.shortNames && keyLen === 4))) {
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
          if (value.length >= 20 && value.endsWith(".") && isBarePeriodSlot(node, parent)) barePeriodSlots.add(node.start);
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

  // Count token-separator spaces and only pool profitable spans and candidates.
  const available = options.shortNames ? [...POOL_LETTERS].filter(id => !names.has(id)) : [];
  const ranked = [];
  const sourceLen = source.length;
  for (const [value, spans, name] of [...candidates, ...[...builtIns].map(([name, spans]) => [name, spans, name])]) {
    if (spans.length < 4) continue;
    const literal = name ?? jsLiteral(value, options.singleQuote);
    const spanGains = [];
    for (let i = 0; i < spans.length; i += 2) {
      const start = spans[i];
      const end = spans[i + 1];
      const isMember = members.has(start);
      const isPeriod = periods.has(start);
      const pad = isMember ? 2
        : (start > 0 && WORD_CHAR.test(source[start - 1]) ? 1 : 0) +
          (!isPeriod && end < sourceLen && WORD_CHAR.test(source[end]) ? 1 : 0);
      const periodCost = isPeriod ? (barePeriodSlots.has(start) ? 4 : 6) : 0;
      spanGains.push((end - start) - pad - periodCost);
    }
    const netFor = idLen => {
      let saved = 0, used = 0;
      for (let i = 0; i < spanGains.length; i++) {
        const delta = spanGains[i] - idLen;
        if (delta > 0) { saved += delta; used++; }
      }
      return used >= 2 ? saved - (literal.length + idLen + 2) : -Infinity;
    };
    const net2 = netFor(2);
    const net1 = available.length ? netFor(1) : -Infinity;
    if (net2 < minSavings && net1 < minSavings) continue;
    const gain1 = net1 >= minSavings ? net1 - (net2 >= minSavings ? net2 : 0) : -Infinity;
    ranked.push({ value, literal, spans, spanGains, net1, net2, gain1 });
  }
  if (!ranked.length) return source;
  if (options.shortNames && available.length) {
    // Assign single-letter IDs by marginal byte gain (including 4-char object
    // keys and 3-char member names that only save with 1-char IDs). Sort the
    // remaining 2-char constants by first position for better gzip locality.
    const singles = ranked
      .filter(item => item.gain1 > 0)
      .sort((a, b) => b.gain1 - a.gain1 || b.net1 - a.net1 || a.spans[0] - b.spans[0])
      .slice(0, available.length);
    const singleSet = new Set(singles);
    const rest = ranked
      .filter(item => !singleSet.has(item) && item.net2 >= minSavings)
      .sort((a, b) => a.spans[0] - b.spans[0]);
    ranked.length = 0;
    ranked.push(...singles, ...rest);
  } else {
    ranked.sort((a, b) => b.net2 - a.net2);
  }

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
    const single = available.length > 0 && item.gain1 > 0;
    const id = single ? available[0] : nextId();
    let saved = 0, usedCount = 0;
    for (let j = 0; j < item.spanGains.length; j++) {
      const delta = item.spanGains[j] - id.length;
      if (delta > 0) { saved += delta; usedCount++; }
    }
    const init = id + "=" + item.literal;
    if (usedCount < 2 || saved - (init.length + 1) < minSavings) continue;
    if (single) available.shift();
    chosen.push({ value: item.value, init });
    const spans = item.spans;
    for (let j = 0; j < item.spanGains.length; j++) {
      if (item.spanGains[j] - id.length <= 0) continue;
      edits.push({ start: spans[j * 2], end: spans[j * 2 + 1], id });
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
      if (periods.has(start)) {
        if (barePeriodSlots.has(start)) parts.push(id, "+'.'");
        else parts.push("(", id, "+'.')");
      } else {
        parts.push(id);
        if (end < sourceLen && WORD_CHAR.test(source[end])) parts.push(" ");
      }
    }
    offset = end;
  }
  parts.push(source.slice(offset));
  const out = parts.join("");
  if (sourceType === "module") parse(out, { ecmaVersion: "latest", sourceType });
  else new Script(out);
  return out;
}
