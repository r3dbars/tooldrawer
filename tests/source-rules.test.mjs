// The repo's linter: rules for every JS file and guide, in about three seconds.
// A failure names the file and says how to fix it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse } from "acorn";
import { analyze } from "eslint-scope";
import { ROOT, repoFiles, walk } from "../scripts/check-fast.mjs";

const { posix } = path;
const read = file => readFileSync(path.join(ROOT, file), "utf8");
const files = repoFiles(), exists = new Set(files);
const BUILT = /(^|\/)(html\.generated\.js$|video-runtime\/|edit-video-runtime\/)/;
const none = (hits, fix) => assert.deepEqual([...new Set(hits)], [], fix);

// The names a pattern declares: `{ a, b: [c], ...d }` gives a, c, d.
const declared = p => p?.type === "Identifier" ? [p] : [p?.value, p?.left, p?.argument, ...p?.properties ?? [], ...p?.elements ?? []].filter(Boolean).flatMap(declared);
const scopesOf = ast => analyze(ast, { ecmaVersion: 2026, sourceType: "module" });
const outside = ast => scopesOf(ast).globalScope.through.map(r => r.identifier);

const js = new Map(files.filter(f => /\.(js|mjs|cjs)$/.test(f) && !BUILT.test(f)).map(f => {
  const source = read(f);
  const comments = [];
  const m = { source, comments, ast: parse(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, ranges: true, onComment: comments }), from: [], sent: [] };
  const optional = new Set(), kept = new Set();
  // Names a lazy import takes: (await import(x)).a, const { a } = await import(x), import(x).then(m => m.a)
  const lazy = n => n?.type === "AwaitExpression" && n.argument.type === "ImportExpression" ? n.argument : null;
  const take = (node, names) => { node.takes = [...node.takes ?? [], ...names]; };
  const keys = p => p.properties.flatMap(q => q.key?.name ?? []);
  walk(m.ast, n => {
    if (n.source?.type === "Literal" && /^(Import|Export)/.test(n.type)) m.from.push(n);
    if (n.type === "UnaryExpression" && n.operator === "typeof") optional.add(n.argument);
    if (n.type === "MemberExpression" && n.property.name === "pathname" && n.object.callee?.name === "URL" && n.object.arguments[1]?.object?.type === "MetaProperty") m.urlPath = true;
    if (/^Export(Named|Default)Declaration$/.test(n.type)) kept.add(n.declaration);
    // `const { a, ...rest } = x` leaves `a` out on purpose.
    if (n.type === "ObjectPattern" && n.properties.some(q => q.type === "RestElement")) for (const id of declared(n)) kept.add(id);
    // Any fn.toString() counts, however the text is joined. Only a call with no arguments reads a function's source.
    if (n.type === "CallExpression" && !n.arguments.length && n.callee.property?.name === "toString" && n.callee.object.type === "Identifier") m.sent.push(n.callee.object.name);
    if (n.type === "MemberExpression" && !n.computed && lazy(n.object)) take(lazy(n.object), [n.property.name]);
    if (n.type === "VariableDeclarator" && n.id.type === "ObjectPattern" && lazy(n.init)) take(lazy(n.init), keys(n.id));
    if (n.type === "CallExpression" && n.callee.object?.type === "ImportExpression" && n.callee.property.name === "then") {
      const { params: [p] = [], body } = n.arguments[0];
      if (p?.type === "ObjectPattern") take(n.callee.object, keys(p));
      if (p?.type === "Identifier") walk(body, x => { if (x.type === "MemberExpression" && !x.computed && x.object.name === p.name) take(n.callee.object, [x.property.name]); });
    }
  });
  const { globalScope, scopes } = scopesOf(m.ast);
  m.free = globalScope.through.map(r => r.identifier).filter(id => !optional.has(id)).map(id => id.name);
  m.unused = scopes.filter(s => !/^(class|function-expression-name)$/.test(s.type)).flatMap(s => s.variables)
    .filter(v => v.defs.length && !v.name.startsWith("_") && !v.references.some(r => r.isRead()))
    .filter(v => v.defs.every(d => /^(Variable|ImportBinding|FunctionName|ClassName)$/.test(d.type) && !kept.has(d.name) && !kept.has(d.node) && !kept.has(d.parent)))
    .map(v => v.name);
  return [f, m];
}));

// ---- Names ----

const BROWSER = new Set(`Audio AudioBuffer AudioBufferSourceNode AudioContext AudioScheduledSourceNode BaseAudioContext Bun Cache CacheStorage
  CanvasRenderingContext2D ClipboardEvent CompositionEvent DOMMatrix DOMParser DOMPoint DataTransfer DragEvent ErrorEvent FileReader FontFace GPUAdapter
  HTMLCanvasElement HTMLImageElement HTMLMediaElement Image ImageData InputEvent IntersectionObserver KeyboardEvent MediaRecorder MutationObserver
  NetworkInformation NodeFilter OfflineAudioContext OffscreenCanvas OffscreenCanvasRenderingContext2D Option PageTransitionEvent Path2D PointerEvent
  ResizeObserver SpeechSynthesisUtterance VTTCue VideoDecoder VideoEncoder VideoFrame EncodedVideoChunk ImageDecoder Worker WorkerGlobalScope addEventListener caches cancelAnimationFrame createImageBitmap
  crossOriginIsolated devicePixelRatio dispatchEvent document getComputedStyle getSelection history indexedDB innerHeight innerWidth localStorage
  location matchMedia parent postMessage removeEventListener requestAnimationFrame screen scrollTo scrollX scrollY self sessionStorage speechSynthesis top
  visualViewport window`.split(/\s+/));
const known = name => name in globalThis || BROWSER.has(name);
// src/ runs in a browser, a worker or the Cloudflare Worker, which do not have these.
const NODE = new Set("Buffer __dirname __filename clearImmediate global module process require setImmediate".split(" "));

test("every name is defined", () => {
  // A build sets flags such as __EMBED__, and browser tests set names on window that their page code reads.
  const flags = new Set([...js].filter(([f]) => f.startsWith("scripts/")).flatMap(([, m]) => [...m.source.matchAll(/\b(__[A-Z_]+__)"?\s*:/g)].map(x => x[1])));
  const onWindow = new Set([...js].filter(([f]) => f.startsWith("tests/")).flatMap(([, m]) => [...m.source.matchAll(/\bwindow\.([\w$]+)\s*(?:\|\||\?\?)?=[^=]/g)].map(x => x[1])));
  none([...js].flatMap(([f, m]) => m.free.filter(x => (!known(x) || f.startsWith("src/") && NODE.has(x)) && !flags.has(x) && !(f.startsWith("tests/") && onWindow.has(x))).map(x => `${f} ${x}`)),
    "Nothing defines these names where the file runs, so the line throws. Import the name or delete the code. A new browser global goes in BROWSER in this file.");
});

test("no name is left unused", () => {
  none([...js].flatMap(([f, m]) => m.unused.map(x => `${f} ${x}`)), "Delete these names, or start one with _ when it must stay.");
});

// ---- Imports ----

// The bench page imports "/name.js": scripts/bench/run.mjs serves it from these folders.
const SERVED = ["scripts/bench/", "src/tools/", "src/"];
function target(from, spec) {
  spec = spec.replace(/\?.*/, ""); // tests load a fresh copy with ?name
  if (spec.startsWith(".")) return posix.join(posix.dirname(from), spec);
  if (spec.startsWith("/") && from.startsWith("scripts/bench/")) return SERVED.map(d => d + spec.slice(1)).find(f => exists.has(f)) ?? SERVED[1] + spec.slice(1);
}
for (const [f, m] of js) m.imports = m.from.map(node => ({ node, spec: node.source.value, file: target(f, node.source.value) })).filter(i => i.file);

const exported = new Map();
function exportsOf(f) { // null when it cannot be known
  if (exported.has(f) || !js.has(f)) return exported.get(f) ?? null;
  const names = new Set();
  exported.set(f, names);
  for (const n of js.get(f).ast.body) {
    if (n.type === "ExportDefaultDeclaration") names.add("default");
    if (n.type === "ExportAllDeclaration") for (const x of n.exported ? [n.exported.name] : exportsOf(target(f, n.source.value)) ?? []) names.add(x);
    if (n.type !== "ExportNamedDeclaration") continue;
    for (const s of n.specifiers) names.add(s.exported.name ?? s.exported.value);
    for (const id of n.declaration?.id ? [n.declaration.id] : (n.declaration?.declarations ?? []).flatMap(d => declared(d.id))) names.add(id.name);
  }
  return names;
}

test("every import points at a file that exports the name", () => {
  const hits = [];
  for (const [f, m] of js) for (const { node, spec, file } of m.imports) {
    if (!exists.has(file)) { if (!BUILT.test(file)) hits.push(`${f} ${spec}`); continue; }
    const names = exportsOf(file);
    const wanted = [...node.takes ?? [], ...(node.specifiers ?? []).map(s => ({ ImportDefaultSpecifier: "default", ImportSpecifier: s.imported?.name ?? s.imported?.value, ExportSpecifier: s.local?.name })[s.type])];
    // A test may add an export of its own through a loader hook.
    if (names) for (const want of wanted) if (want && !names.has(want) && !m.source.includes(`export async function ${want}(`)) hits.push(`${f} ${want} from ${spec}`);
  }
  none(hits, "The file is gone or does not export that name. Fix the path, or delete the code that needed it.");
});

// Older imports across a layer, each with its reason. Do not add to them.
const CROSSINGS = new Set([
  "src/tools/intent.js -> src/worker/catalog.js", // the page searches the same tool list as the Worker
  "src/telemetry/capabilities.js -> src/ui/metrics.js", // runs only in a page
]);

test("each layer imports only what sits below it", () => {
  const rules = [["src/", ["scripts/", "tests/"]], ["src/tools/", ["src/worker/"]], ["src/ui/", ["src/worker/"]], ["src/worker/", ["src/ui/"]], ["src/telemetry/", ["src/ui/", "src/worker/"]],
    ["packages/tooldrawer/src/", ["src/", "scripts/", "tests/"]], ["packages/tooldrawer/bin/", ["src/", "scripts/", "tests/"]]];
  none([...js].flatMap(([f, m]) => m.imports.filter(i => rules.some(([from, bans]) => f.startsWith(from) && bans.some(b => i.file.startsWith(b)))).map(i => `${f} -> ${i.file}`)).filter(x => !CROSSINGS.has(x)),
    "The Worker, the page and the tools ship separately, and the npm package cannot see the rest of the repo. Move the shared code down, or copy it into the package with scripts/sync-cli-shared.mjs.");
});

// ---- Paths ----

test("a script asks isMain() whether it was started, and reads its own path safely", () => {
  none([...js].flatMap(([f, m]) => [
    ...f !== "scripts/args.mjs" && /import\.meta\.main|argv\[1\].*import\.meta\.url|import\.meta\.url.*argv\[1\]/.test(m.source) ? [`${f}: use isMain(import.meta) from scripts/args.mjs`] : [],
    ...m.urlPath ? [`${f}: use fileURLToPath(new URL(…)), because .pathname breaks on a space and on Windows`] : [],
  ]), "Other ways to ask do nothing, and exit 0, when the path goes through a symlink such as /tmp or on an older Node.");
});

// ---- Functions sent to a worker ----

// Where a name declared at the top of a file, or imported there, is a function.
function functionNamed(f, name) {
  for (const item of js.get(f)?.ast.body ?? []) {
    const s = item.type === "ImportDeclaration" && item.specifiers.find(s => s.local.name === name);
    if (s) return functionNamed(target(f, item.source.value), s.imported?.name ?? "default");
    const node = item.declaration ?? item;
    if (node.type === "FunctionDeclaration" && node.id?.name === name) return [f, node];
    const v = node.type === "VariableDeclaration" && node.declarations.find(d => d.id.name === name);
    if (v && /^(Arrow)?FunctionExpression$/.test(v.init?.type)) return [f, v.init];
  }
}
// The two speech runtimes reach engineScript() as an argument.
const SENT = [["src/tools/kitten.js", "kittenRuntime"], ["src/tools/phonon.js", "phononRuntime"],
  ...[...js].filter(([f]) => /^(src|scripts)\//.test(f)).flatMap(([f, m]) => m.sent.map(name => [f, name]))]
  .flatMap(([from, name]) => { const found = functionNamed(from, name); return found ? [[...found, name]] : []; });
// What only a page has. Scripts also send functions to pages, so this holds for the app and the image previews' workers.
const PAGE_ONLY = new Set(`Audio AudioContext DOMParser HTMLCanvasElement HTMLImageElement Image IntersectionObserver MutationObserver OfflineAudioContext ResizeObserver
  document getComputedStyle getSelection history localStorage matchMedia parent requestAnimationFrame screen sessionStorage speechSynthesis top visualViewport window`.split(/\s+/));
const RUNS_IN_WORKER = /^(src\/|scripts\/flux-(compact-worker|delivery|packed-worker)\.mjs$)/;
const freeIn = node => outside({ type: "Program", range: node.range, body: [node.type === "FunctionDeclaration" ? node : { type: "ExpressionStatement", expression: node, range: node.range }] });

test("a function sent to a worker uses nothing outside itself", () => {
  for (const name of ["kittenRuntime", "phononRuntime", "installDelivery", "inference", "createRuntime"]) assert.ok(SENT.some(s => s[2] === name), name + " is no longer checked");
  // An imported name whose function cannot be read cannot be checked either.
  none([...js].filter(([f]) => f.startsWith("src/")).flatMap(([f, m]) => m.sent.filter(name => m.ast.body.some(n => n.type === "ImportDeclaration" && n.specifiers.some(s => s.local.name === name)) && !functionNamed(f, name)).map(name => `${f} ${name}`)),
    "Cannot find this function's source. Export it by name from the file that declares it.");
  none(SENT.flatMap(([f, node, name]) => freeIn(node).filter(id => !known(id.name) || RUNS_IN_WORKER.test(f) && PAGE_ONLY.has(id.name)).map(id => `${f} ${name} uses ${id.name}`)),
  "The worker gets only this function's text, and a worker has no page, so these names do not exist there. Move them inside the function or pass them in.");
});

test("a function sent to a worker does not load a file by a relative path", () => {
  const hits = [];
  for (const [f, node, name] of SENT) walk(node, n => {
    if (n.type === "MetaProperty" && n.meta.name === "import") hits.push(`${f} ${name} uses import.meta`);
    if (n.type === "ImportExpression" && n.source.type === "Literal" && /^\.{0,2}\//.test(n.source.value)) hits.push(`${f} ${name} imports ${n.source.value}`);
  });
  none(hits, "A worker made from text has a blob: address, so it cannot find files beside the source. Pass the function or a full address in.");
});

// ---- Module workers ----

test("a tool's worker file brings in no panel code", () => {
  const workers = [...js.keys()].filter(f => /^src\/tools\/[^/]+\/worker\.js$/.test(f));
  assert.ok(workers.length >= 5);
  const hits = [];
  for (const worker of workers) {
    const seen = new Set([worker]);
    for (const f of seen) {
      if (/^src\/ui\/|^src\/tools\/(studio|controls|registry[\w-]*|inference|engine)\.js$/.test(f)) hits.push(`${worker} reaches ${f}`);
      for (const i of js.get(f)?.imports ?? []) seen.add(i.file);
    }
  }
  none(hits, "The panel is a second copy in the worker's download and throws where it touches the page. Keep the shared code in core.js.");
});

// ---- Files and guides ----

// A guide without its code blocks, split the way GitHub splits them.
const prose = text => {
  let fence;
  return text.split("\n").filter(line => {
    const [, mark, info] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) { if (mark?.startsWith(fence) && !info.trim()) fence = undefined; return false; }
    if (mark && !info.includes("`")) { fence = mark; return false; }
    return true;
  }).join("\n");
};
const slug = heading => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const headingIds = f => { // GitHub's ids: "## Fast check" is #fast-check, and a repeat gets -1
  const text = prose(read(f)), seen = new Map();
  const ids = new Set([...text.matchAll(/<a (?:id|name)="([^"]+)"/g)].map(m => m[1]));
  for (const [, h] of text.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    const id = slug(h);
    ids.add(seen.has(id) ? `${id}-${seen.get(id)}` : id);
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  return ids;
};

const guides = files.filter(f => f.endsWith(".md") && !f.startsWith("public/"));
const there = f => exists.has(f) || BUILT.test(f) || files.some(x => x.startsWith(f.replace(/\/$/, "") + "/"));

test("guides name files, headings and npm scripts that exist", () => {
  const scripts = new Set(["package.json", "packages/tooldrawer/package.json"].flatMap(f => Object.keys(JSON.parse(read(f)).scripts)));
  const hits = [];
  for (const f of guides) {
    const text = read(f);
    for (const [, link, id] of prose(text).matchAll(/\]\(([^)\s:#]*)(?:#([^)\s]+))?\)/g)) {
      const to = link ? posix.join(posix.dirname(f), decodeURI(link)) : f;
      if (link.startsWith("/")) continue;
      if (!there(to)) hits.push(`${f} ${link}`);
      else if (id && to.endsWith(".md") && !headingIds(to).has(id)) hits.push(`${f} ${link}#${id}`);
    }
    for (const [, name] of text.matchAll(/npm run ([a-z][\w:.-]*[\w])/g)) if (!scripts.has(name)) hits.push(`${f} npm run ${name}`);
    for (const [, file] of text.matchAll(/`((?:src|scripts|tests|docs|packages|plugin)\/[\w./-]+\.\w+)`/g)) if (!there(file) && !there("packages/tooldrawer/" + file)) hits.push(`${f} ${file}`);
  }
  none(hits, "Update the guide in the same change.");
});

test("a guide that says where a name is points at the right file", () => {
  // "`CSP_CONFIG` in [src/worker/mcp.js](../src/worker/mcp.js)", and the same without a link.
  const claim = /((?:`[^`\n]+`(?:, and |, or |, | and | or )?)+) (?:is |are |lives? )?in \[?`?([\w./-]+\.(?:m?js|json|toml|css|html|yml))\b`?\]?(?:\(([^)#\s]+)[^)]*\))?/g;
  none(guides.flatMap(f => [...read(f).matchAll(claim)].flatMap(([, names, shown, link]) => {
    const at = link ? [posix.join(posix.dirname(f), link)] : files.filter(x => x === shown || x.endsWith("/" + shown));
    const text = at.filter(x => exists.has(x)).map(read).join("\n");
    return [...names.matchAll(/`\.?([A-Za-z_$][\w$-]*)(?:\([^`]*\))?`/g)].filter(([, name]) => text && !text.includes(name)).map(([, name]) => `${f}: ${name} is not in ${shown}`);
  })), "The code moved. Name the file it is in now.");
});

test("a comment that names a guide names one that exists, with its heading", () => {
  // docs/agent-loop.md, docs/agent-loop.md#noise and docs/agent-loop.md, "Noise"
  const pointer = /(?<![\w/.-])((?:docs|scripts|src|tests|packages|plugin)\/[\w./-]*\.md)(?:#([\w-]+)|,? \(?"([^"]+)")?/g;
  none([...js].flatMap(([f, m]) => [...m.comments.map(c => c.value).join(" ").replace(/\s+(?:\* )?/g, " ").matchAll(pointer)]
    .filter(([, guide, id, heading]) => !there(guide) || (id || heading) && !headingIds(guide).has(id ?? slug(heading)))
    .map(([, guide, id, heading]) => `${f}: ${guide} ${id ?? heading ?? ""}`)), "Point at where it is now.");
});

// Longer than an agent can read at once, from before this rule. Split one and take its name out.
const LONG = new Set(["packages/tooldrawer/src/cli.mjs", "scripts/verify-local-package.mjs", "src/search-pages.js", "src/tools/kokoro-js/graph.js",
  "src/tools/kokoro-js/kernels.js", "src/tools/transcribe.js", "src/tools/voice.js", "src/ui/metrics.js", "src/worker/mcp.js",
  "src/worker/observability.js", "tests/qa/embedded.spec.mjs", "tests/reframe-video-agent.test.mjs",
  "tests/reframe-video-assets.test.mjs", "tests/reframe-video-compositor.test.mjs", "tests/reframe-video-timeline.test.mjs", "tests/reframe-video-vision.test.mjs"]);

test("no new file is longer than an agent can read at once", () => {
  const long = new Set([...js].filter(([, m]) => m.source.split("\n").length > 1001).map(([f]) => f));
  none([...long].filter(f => !LONG.has(f)), "Over 1,000 lines. Put the new part in a file of its own.");
  none([...LONG].filter(f => !long.has(f)), "Short now. Take it out of LONG.");
});

test("no model weights, recordings or big files", () => {
  none(files.filter(f => /\.(onnx|ort|safetensors|gguf|ggml|bin|tdk|pt|pth|tflite|np[yz])$/i.test(f) || statSync(path.join(ROOT, f)).size > 2_000_000
    || /\.(wav|mp3|m4a|flac|ogg|opus|aac|webm|mp4|mov)$/i.test(f) && !/^public\/|^src\/home\/chapters\/[^/]+\/assets\/|^tests\/fixtures\/camera-clip\.mov$/.test(f)),
    "Model files, captures and recordings stay out of Git (AGENTS.md, Models). Pin them with npm run add-model.");
});

test("no real email addresses", () => {
  const ours = /(^|\.)(example\.(com|org|net|test)|tooldrawer\.app|sentry\.io|exact\.version)$|^anthropic\.com$/i;
  const text = files.filter(f => /\.(js|mjs|json|jsonl|md|html|css|txt|csv|srt|vtt|toml|ya?ml)$/.test(f) && !/package-lock\.json$|^public\/licenses\//.test(f));
  none(text.flatMap(f => [...read(f).matchAll(/[\w.%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi)].filter(m => !ours.test(m[1])).map(m => `${f} has an address at ${m[1]}`)),
    "Use a fictional name at example.com (AGENTS.md, Privacy and repo hygiene).");
});

// Boolean `{ skip: !ready }` prints "no reason given" and hides a regression. Other agents own jobs.test.mjs.
const SKIP_ALLOW = new Set(["packages/tooldrawer/test/jobs.test.mjs"]);
const isSkipTestFile = f => /^(tests\/(?!fixtures\/|qa\/).*\.test\.mjs|packages\/tooldrawer\/test\/.*\.test\.mjs)$/.test(f);

test("every skipped test names a reason", () => {
  none([...SKIP_ALLOW].filter(f => !exists.has(f)), "Skip-reason allowlist names a file that is not in the repo.");
  const skipProp = obj => {
    for (const p of obj.properties) {
      if (p.type === "Property" && !p.computed && (p.key.name === "skip" || p.key.value === "skip")) return p.value;
    }
  };
  const skipExprOk = (node, bindings, seen = new Set()) => {
    if (!node) return false;
    if (node.type === "Literal") return typeof node.value === "string" ? node.value.length > 0 : node.value === false;
    if (node.type === "TemplateLiteral" || node.type === "MemberExpression" || node.type === "ChainExpression") return true;
    if (node.type === "Identifier") {
      if (seen.has(node.name)) return true;
      seen.add(node.name);
      const init = bindings.get(node.name);
      if (!init) return true;
      if (init.type === "ObjectExpression") {
        const skip = skipProp(init);
        return !skip || skipExprOk(skip, bindings, seen);
      }
      if (init.type === "AwaitExpression" || init.type === "CallExpression") return true;
      return skipExprOk(init, bindings, seen);
    }
    if (node.type === "LogicalExpression" && node.operator === "&&") {
      return skipExprOk(node.left, bindings, seen) || skipExprOk(node.right, bindings, seen);
    }
    if (node.type === "LogicalExpression" && node.operator === "||") {
      return skipExprOk(node.left, bindings, seen) && skipExprOk(node.right, bindings, seen);
    }
    if (node.type === "ConditionalExpression") {
      return skipExprOk(node.consequent, bindings, seen) && skipExprOk(node.alternate, bindings, seen);
    }
    if (node.type === "BinaryExpression" && node.operator === "+") {
      return skipExprOk(node.left, bindings, seen) || skipExprOk(node.right, bindings, seen);
    }
    if (node.type === "CallExpression") {
      const name = node.callee.type === "Identifier" ? node.callee.name
        : node.callee.type === "MemberExpression" && !node.callee.computed ? node.callee.property.name : "";
      return name === "skipUnless" && node.arguments[1] ? skipExprOk(node.arguments[1], bindings, seen) : false;
    }
    return false;
  };
  const hits = [];
  for (const [f, m] of js) {
    if (!isSkipTestFile(f) || SKIP_ALLOW.has(f)) continue;
    const bindings = new Map();
    walk(m.ast, n => {
      if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.init) bindings.set(n.id.name, n.init);
    });
    const line = n => m.source.slice(0, n.range[0]).split("\n").length;
    walk(m.ast, n => {
      if (n.type !== "CallExpression") return;
      const { callee } = n;
      const testCall = callee.type === "Identifier" && /^(test|it|describe)$/.test(callee.name)
        || callee.type === "MemberExpression" && !callee.computed && callee.property.name === "test";
      if (testCall && n.arguments[1]) {
        let options = n.arguments[1];
        if (options.type === "Identifier") {
          const init = bindings.get(options.name);
          if (init?.type === "ObjectExpression") options = init;
          else return;
        }
        if (options.type !== "ObjectExpression") return;
        const skip = skipProp(options);
        if (skip && !skipExprOk(skip, bindings)) hits.push(`${f}:${line(skip)} skip has no reason`);
      }
      if (callee.type === "MemberExpression" && !callee.computed && callee.property.name === "skip"
        && callee.object.type === "Identifier" && /^(t|test|it)$/.test(callee.object.name)) {
        if (!n.arguments.length || !skipExprOk(n.arguments[0], bindings)) hits.push(`${f}:${line(n)} t.skip() has no reason`);
      }
    });
  }
  none(hits, 'A skipped test with no reason prints "no reason given" and hides a regression. Use { skip: !ready && "needs X; how to get X" } or t.skip("needs X").');
});
