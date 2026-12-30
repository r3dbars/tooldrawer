import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { Worker } from "node:worker_threads";
import { minify } from "terser";
import {
  chatIdentifiers,
  CHAT_COMPACT_OPTIONS,
  compactChat, jsLiteral,
  createChatPrunePlugin,
  expandManifest,
  packChatWebsiteModule,
  packManifestModule,
  packSearchPathsModule,
} from "../scripts/compact-chat.mjs";
import { SEARCH_PATHS, exampleLanding, searchPageTool } from "../src/search-paths.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { websiteApps } from "../src/website.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

test("chat shares built-ins without touching locals, properties, swappable functions or workers", () => {
  const source = `
    function worker(){ return Math.max(1, 2) + Math.min(3, 4) }
    function local(document){ return document.title }
    const input = {Math: 5, Promise, Object: {keys: 6}};
    const seen = [${"Math.max(1, 2), new Uint8Array(3).length, new Promise(() => {}) instanceof Promise,".repeat(12)}
      ${"typeof setTimeout, input.Math, input.Object.keys,".repeat(12)} input.Promise === Promise, local({title: "mine"})];
    JSON.stringify([seen, worker.toString()])
  `;
  const packed = compactChat(source, CHAT_COMPACT_OPTIONS);
  assert.ok(packed.length < source.length);
  assert.match(packed, /[\w$]+=Math\b/);
  assert.match(packed, /new [\w$]+\(3\)/);
  assert.ok(!/[\w$]+=(?:document|setTimeout)\b/.test(packed), "a local name and a function a page may swap stay as written");
  assert.ok(packed.includes("{return Math.max") || packed.includes("{ return Math.max"), "a worker keeps its own names");
  const result = runInNewContext(packed);
  assert.equal(result, runInNewContext(source));
  assert.equal(runInNewContext("(" + JSON.parse(result)[1] + ")()"), 5);
});

test("shared built-ins keep method receivers, subclasses and every kind of local name", () => {
  const source = `
    const page = globalThis.page, seen = [];
    class Failed extends Error { constructor(m) { super(m); this.kind = Object.prototype.toString.call(this) } }
    ${"seen.push(document.which(), document?.which(), document.self === document, String.raw`a\\b`, String(7), Number.isInteger(3));".repeat(8)}
    ${"seen.push(new Failed('x') instanceof Error, new Failed('x').kind, Object.keys({a: 1}).length, Array.from([1, 2], Number).length);".repeat(8)}
    { const Array = {from: () => "block"}; seen.push(Array.from()) }
    try { throw {now: () => "caught"} } catch (performance) { seen.push(performance.now()) }
    (({navigator}) => seen.push(navigator))({navigator: "param"});
    for (const Math of ["loop"]) seen.push(Math);
    JSON.stringify(seen)
  `;
  const run = code => {
    const document = { which() { return this === document } };
    document.self = document;
    return runInNewContext(code, { document });
  };
  const packed = compactChat(source, CHAT_COMPACT_OPTIONS);
  assert.match(packed, /[\w$]+=document\b/);
  assert.ok(!/[\w$]+=(?:Array|Math|navigator|performance)[,;]/.test(packed), "a name bound anywhere in the script is left alone");
  assert.equal(run(packed), run(source));
  assert.ok(JSON.parse(run(packed)).slice(0, 3).every(v => v === true));
});

test("the chat page carries no task page link text", async () => {
  const html = JSON.parse((await import("../src/worker/html.generated.js")).UI_HTML_JSON);
  for (const [route, [, title]] of Object.entries(SEARCH_PATHS)) {
    // A title that is also a plain phrase in the interface proves nothing.
    if (title.split(" ").length > 5) assert.ok(!html.includes(title), route);
  }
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

test("short-name pooling captures 4-char object keys, 3-char members and skips non-saving 2-char key edits", () => {
  const source = [
    'const m = new Map([["x", 1]]);',
    'const a = [' + Array(30).fill('{tool:1,"cut":2}').join(",") + '];',
    'const b = [' + Array(30).fill('m.get("x")').join(",") + '];',
    'const c = [' + Array(8).fill('{kind:3, x: m.kind}').join(",") + '];',
    'JSON.stringify([a.length, a[0], b.length, b[0], c.length]);',
  ].join("\n");
  const packed = compactChat(source, CHAT_COMPACT_OPTIONS);
  assert.ok(packed.length < source.length);
  assert.match(packed, /\b[I-Z]='tool'/);
  assert.match(packed, /\b[I-Z]='get'/);
  assert.match(packed, /\{\[[I-Z]\]:1,/);
  assert.match(packed, /m\[[I-Z]\]\("x"\)/);
  assert.equal(runInNewContext(packed), runInNewContext(source));

  // When all single-letter pool names are occupied, a 4-char unquoted key must
  // not be rewritten to a 2-char computed key (which would save 0 bytes).
  const taken = [..."IJKLMNOPQRSTUVWXYZ"].map(ch => `const ${ch}=0;`).join("");
  const noSingles = taken + 'const r=[' + Array(20).fill('{tool:1,v:o.tool}').join(",") + '];JSON.stringify([r.length,r[0]]);';
  const packed2 = compactChat(noSingles, CHAT_COMPACT_OPTIONS);
  assert.ok(packed2.includes("{tool:1,"), "unquoted 4-char key stays unquoted without a 1-char id");
  assert.match(packed2, /o\[\$\w+\]/, "5-char .tool member still pools with a 2-char id");
  assert.equal(runInNewContext(packed2, { o: { tool: 9 } }), runInNewContext(noSingles, { o: { tool: 9 } }));
});

test("period-terminated sentences drop parens only in safe expression slots", () => {
  const s = "Process a local sample cleanly on device";
  const source = [
    `const arr = [${JSON.stringify(s)}, ${JSON.stringify(s + ".")}];`,
    `const obj = { a: ${JSON.stringify(s + " one")}, b: ${JSON.stringify(s + " one.")} };`,
    `const fn = x => x;`,
    `const call = [fn(${JSON.stringify(s + " two")}), fn(${JSON.stringify(s + " two.")})];`,
    `const up = [${JSON.stringify(s + " three")}, ${JSON.stringify(s + " three.")}.toUpperCase()];`,
    `const bin = [${JSON.stringify(s + " four")}, ${JSON.stringify(s + " four.")} + "!"];`,
    `function ret(flag) { return flag ? ${JSON.stringify(s + " five")} : ${JSON.stringify(s + " five.")}; }`,
    `JSON.stringify([arr, obj, call, up, bin, ret(true), ret(false)]);`,
  ].join("\n");
  const packed = compactChat(source, CHAT_COMPACT_OPTIONS);
  assert.ok(packed.length < source.length);
  assert.match(packed, /\[[\w$]+, [\w$]+\+'\.'\]/, "array element drops outer parens");
  assert.match(packed, /\([\w$]+\+'\.'\)\.toUpperCase\(\)/, "member receiver keeps outer parens");
  assert.match(packed, /\([\w$]+\+'\.'\) \+ "!"/, "binary operand keeps outer parens");
  assert.equal(runInNewContext(packed), runInNewContext(source));
});

test("packManifestModule concatenates 44-char SHA-256 parts and roundtrips model-files.json", () => {
  const modelFiles = JSON.parse(fs.readFileSync(path.join(root, "src/tools/model-files.json"), "utf8"));
  const code = packManifestModule(modelFiles);
  assert.match(code, /^export default \(/);
  const kokoroParts = modelFiles["Kokoro-82M-v1.0-ONNX"].files["onnx/model.onnx"].parts;
  assert.ok(code.includes(kokoroParts.map(p => p.slice(0, -1)).join("")),
    "uniform 44-char parts are concatenated into one 43-char-stride string");
  const expanded = structuredClone(runInNewContext(code.replace(/^export default /, ""), { atob }));
  assert.deepEqual(expanded, modelFiles);

  // Non-44-char part lists keep array form as a safe fallback.
  const odd = {
    demo: { files: { "a.bin": { bytes: 1, parts: ["AAAA", "BBBB"], sha256: "00".repeat(32) } } },
  };
  const oddCode = packManifestModule(odd);
  const oddExpanded = structuredClone(runInNewContext(oddCode.replace(/^export default /, ""), { atob }));
  assert.deepEqual(oddExpanded, odd);
  assert.equal(typeof expandManifest, "function");
});

test("packSearchPathsModule preserves searchPageTool for all routes and edge cases without link text", async () => {
  const code = packSearchPathsModule(SEARCH_PATHS);
  assert.ok(!code.includes("Free text to speech with WAV download"), "link text is omitted from chat bundle");
  const { searchPageTool: packed } = await import("data:text/javascript," + encodeURIComponent(code));
  const probes = [
    ...Object.keys(SEARCH_PATHS),
    ...Object.keys(SEARCH_PATHS).map(r => r.toUpperCase() + "/"),
    "", "/", "/unknown", "free-text-to-speech", "__proto__", "constructor", "toString", null, undefined,
  ];
  for (const route of probes) {
    assert.equal(packed(route), searchPageTool(route), `mismatch for ${String(route)}`);
  }
});

test("packed website routes preserve sample selection without shipping guide link text", async () => {
  const code = packSearchPathsModule(SEARCH_PATHS, exampleLanding);
  const source = "const __SITE_BUILD__ = true;\n" + code;
  const packed = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  for (const [path, [id, title]] of Object.entries(SEARCH_PATHS)) {
    assert.ok(!code.includes(title), path);
    assert.equal(packed.searchPageTool(path), id);
    assert.equal(packed.exampleLanding({ pathname: path.toUpperCase() + "/" }), true, path);
  }
  assert.equal(packed.exampleLanding({ pathname: "/voice" }), false);
  assert.equal(packed.exampleLanding({ pathname: "/voice", hash: "#example" }), true);
  assert.equal(packed.exampleLanding(null), false);
});

test("packChatWebsiteModule preserves websiteApps key order with compact index runs", async () => {
  const order11 = Object.keys(websiteApps);
  const drawerIds11 = DRAWERS.map(d => d.id);
  const extra89 = Array.from({ length: 89 }, (_, i) => `synth-tool-${String(i).padStart(2, "0")}`);
  const drawerIds100 = [...drawerIds11.slice(0, -1), ...extra89, drawerIds11.at(-1)];
  const order100 = [...order11, ...extra89, "extra-unlisted-tool"];

  const drawersStub = "data:text/javascript," + encodeURIComponent(
    `export const DRAWERS = ${JSON.stringify(drawerIds100.map(id => ({ id })))};`
  );
  const compactSize = packChatWebsiteModule(order100, drawerIds100, "./drawers.js").length;
  assert.ok(compactSize < JSON.stringify(order100).length / 4, "run encoding stays O(1) vs repeating 100 tool ids");
  const code = packChatWebsiteModule(order100, drawerIds100, drawersStub);
  const mod = await import("data:text/javascript," + encodeURIComponent(code));
  assert.deepEqual(Object.keys(mod.websiteApps), order100);
  assert.deepEqual(mod.websiteIntros, {});
});

test("createChatPrunePlugin resolves chat swaps and keeps focused edition filtering intact", () => {
  function runPlugin({ sameEdition, focused }) {
    const resolves = [];
    const loads = [];
    const swapped = new Set();
    const plugin = createChatPrunePlugin({
      root,
      chatAppOrder: Object.keys(websiteApps),
      drawerIds: DRAWERS.map(d => d.id),
      searchPaths: SEARCH_PATHS,
      sameEdition,
      focused,
      swapImport() {},
      swapped,
    });
    plugin.setup({
      onResolve(opts, cb) { resolves.push([opts, cb]); },
      onLoad(opts, cb) { loads.push([opts, cb]); },
    });
    const resolve = (spec, importer) => {
      for (const [{ filter }, cb] of resolves) {
        if (filter.test(spec)) {
          const hit = cb({ path: spec, importer });
          if (hit) return hit;
        }
      }
      return undefined;
    };
    const load = (resolved) => {
      for (const [{ filter, namespace }, cb] of loads) {
        if ((!namespace || namespace === resolved.namespace) && filter.test(resolved.path)) {
          return cb(resolved);
        }
      }
      return undefined;
    };
    return { resolve, load, swapped };
  }

  const shared = runPlugin({ sameEdition: true, focused: false });
  assert.equal(shared.resolve("../website.js", path.join(root, "src/tools/registry.js"))?.path, "chat-website");
  assert.equal(shared.resolve("../search-paths.js", path.join(root, "src/ui/boot.js"))?.path, "chat-search-paths");
  // One importer left on the real module would ship every task page's link text.
  const importers = ["ui", "tools"].flatMap(dir => fs.readdirSync(path.join(root, "src", dir)).map(name => `src/${dir}/${name}`))
    .filter(name => name.endsWith(".js") && fs.readFileSync(path.join(root, name), "utf8").includes('"../search-paths.js"'));
  assert.ok(importers.length > 1);
  for (const importer of importers) {
    assert.equal(shared.resolve("../search-paths.js", path.join(root, importer))?.path, "chat-search-paths", importer);
  }
  const sharedEd = shared.resolve("../edition.js", path.join(root, "src/tools/registry.js"));
  assert.equal(sharedEd?.path, "chat-edition");
  assert.ok(shared.load(sharedEd)?.contents.includes("!!globalThis.__TD_DIR__"));

  const focusedSplit = runPlugin({ sameEdition: false, focused: true });
  assert.equal(focusedSplit.resolve("../edition.js", path.join(root, "src/tools/registry.js")), undefined,
    "focused split build keeps real edition.js filtering");

  const fullSplit = runPlugin({ sameEdition: false, focused: false });
  const fullEd = fullSplit.resolve("../edition.js", path.join(root, "src/tools/registry.js"));
  assert.equal(fullEd?.path, "chat-edition");
  assert.ok(fullSplit.load(fullEd)?.contents.includes("directoryBuild = false"));
});

test("production Terser inlined expression/arrow .toString receivers keep short keys standalone in serial and worker paths", async () => {
  const source = `(() => {
    function singleUseFn() { return { tool: 1, name: "a" }; }
    const singleUseArrow = () => ({ tool: 2, name: "b" });
    function markedWorker() { const bucket = "tooldrawer-compact-v1"; return { tool: 15, bucket }; }
    const flag = globalThis.__FLAG__;
    let assigned;
    assigned = function () { return { tool: 9 }; };
    const m = new Map([["x", 7]]);
    const rows = [${Array(30).fill('{ tool: 1, name: "z", v: m.get("x") }').join(",")}];
    globalThis.__OUT__ = JSON.stringify([
      rows,
      singleUseFn.toString(),
      singleUseArrow.toString(),
      (function () { return { tool: 3, v: new Map([["x", 3]]).get("x") }; }).toString(),
      (() => ({ tool: 4 })).toString(),
      (() => ({ tool: 5 }))?.toString(),
      (function () { return { tool: 6 }; })["toString"](),
      (flag ? function () { return { tool: 7 }; } : () => ({ tool: 8 })).toString(),
      assigned.toString(),
      String(() => ({ tool: 10 })),
      \`\${() => ({ tool: 11 })}\`,
      Function.prototype.toString.call(() => ({ tool: 12 })),
      "" + (() => ({ tool: 13 })),
      (function () { return { tool: 14 }; }) + "",
      String(markedWorker),
    ]);
  })();`;
  const terserOpts = {
    ecma: 2022,
    toplevel: true,
    compress: { passes: 2 },
    format: { quote_style: 1 },
    mangle: { nth_identifier: chatIdentifiers },
  };

  // 1. Serial path (mirrors uiChatCode / single-core dirChat in scripts/build-html.mjs)
  const serialMin = (await minify(source, terserOpts)).code;
  // Confirm Terser actually inlined singleUseFn / singleUseArrow into direct .toString() receivers.
  assert.match(serialMin, /function\(\)\{return\{tool:1,name:'a'\}\}\.toString\(\)/);
  assert.match(serialMin, /\(\(\)=>\(\{tool:2,name:'b'\}\)\)\.toString\(\)/);
  const serialPacked = compactChat(serialMin, CHAT_COMPACT_OPTIONS);

  // 2. Worker-thread path (mirrors workerScript in scripts/build-html.mjs)
  const compactChatUrl = pathToFileURL(path.join(root, "scripts/compact-chat.mjs")).href;
  const workerPacked = await new Promise((resolve, reject) => {
    const worker = new Worker(`
      import { parentPort } from "node:worker_threads";
      import { minify } from "terser";
      import { compactChat, chatIdentifiers, CHAT_COMPACT_OPTIONS } from ${JSON.stringify(compactChatUrl)};
      parentPort.on("message", async ({ code }) => {
        try {
          const min = (await minify(code, {
            ecma: 2022, toplevel: true, compress: { passes: 2 }, format: { quote_style: 1 },
            mangle: { nth_identifier: chatIdentifiers },
          })).code;
          parentPort.postMessage({ ok: true, code: compactChat(min, CHAT_COMPACT_OPTIONS) });
        } catch (err) {
          parentPort.postMessage({ ok: false, message: err?.stack || String(err) });
        }
      });
    `, { eval: true });
    worker.once("message", msg => {
      worker.terminate();
      if (!msg?.ok) reject(new Error(msg?.message || "worker failed"));
      else resolve(msg.code);
    });
    worker.once("error", err => { worker.terminate(); reject(err); });
    worker.postMessage({ code: source });
  });

  assert.equal(workerPacked, serialPacked, "worker and serial chat minification produce identical output");

  // Outer pool still pools short keys in the 30 rows, while every serialized function runs in a fresh VM.
  assert.match(serialPacked, /\b[I-Z]='tool'/);
  assert.match(serialPacked, /\{\[[I-Z]\]:1,/);
  for (const flag of [true, false]) {
    const expCtx = { globalThis: { __FLAG__: flag } };
    const actCtx = { globalThis: { __FLAG__: flag } };
    runInNewContext(source, expCtx);
    runInNewContext(serialPacked, actCtx);
    const expected = JSON.parse(expCtx.globalThis.__OUT__);
    const actual = JSON.parse(actCtx.globalThis.__OUT__);
    assert.deepEqual(actual[0], expected[0]);
    for (let i = 1; i < actual.length; i++) {
      assert.deepEqual(
        structuredClone(runInNewContext("(" + actual[i] + ")()")),
        structuredClone(runInNewContext("(" + expected[i] + ")()")),
        `fresh VM execution mismatch at serialized worker #${i} (flag=${flag}): ${actual[i]}`,
      );
    }
  }
});
test("single-quoted pool literals keep every value and avoid JSON escapes", () => {
  const values = ['say "hi"', "it's", 'back\\slash "and" \'both\'', "</script><!--", "line\nbreak\u2028", "plain value"];
  for (const value of values) {
    const lit = jsLiteral(value, true);
    assert.equal(runInNewContext(lit), value);
    assert.equal(lit.split('"').length, value.split('"').length, `${lit} adds no double quote`);
    assert.ok(!lit.includes('\\"'), `${lit} has no escaped double quote`);
    assert.ok(!/<\/|<!--/.test(lit), `${lit} cannot close the inline script`);
  }
  const src = "JSON.stringify([" + values.map(v => JSON.stringify(v) + "," + JSON.stringify(v) + "," + JSON.stringify(v)).join(",") + "])";
  const out = compactChat(src, { singleQuote: true });
  assert.equal(runInNewContext(out), runInNewContext(src));
  assert.ok(out.split('"').length < src.split('"').length / 4, "the pool uses single quotes");
  assert.ok(JSON.stringify(out).length < JSON.stringify(compactChat(src)).length, "smaller as a JSON string");
});
