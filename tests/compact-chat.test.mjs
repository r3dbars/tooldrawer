import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { minify } from "terser";
import {
  chatIdentifiers,
  CHAT_COMPACT_OPTIONS,
  CHAT_MEDIA_LABEL_SWAPS,
  compactChat,
  createChatPrunePlugin,
  expandManifest,
  extractModelLabelModule,
  packChatWebsiteModule,
  packManifestModule,
  packSearchPathsModule,
} from "../scripts/compact-chat.mjs";
import { SEARCH_PATHS, searchPageTool } from "../src/search-paths.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { websiteApps } from "../src/website.js";
import { FIND_MOMENTS_MODEL_LABELS } from "../src/tools/find-moments/assets.js";
import { IDENTIFY_SPEAKERS_MODEL_LABELS } from "../src/tools/identify-speakers/assets.js";
import { REMOVE_MUSIC_MODEL_LABELS } from "../src/tools/remove-music/assets.js";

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

test("extractModelLabelModule matches live media-tool label exports without origins.json", async () => {
  const live = {
    FIND_MOMENTS_MODEL_LABELS,
    IDENTIFY_SPEAKERS_MODEL_LABELS,
    REMOVE_MUSIC_MODEL_LABELS,
  };
  const vocabUrl = new URL("../src/telemetry/vocab.js", import.meta.url).href;
  for (const [, rel, exportName] of CHAT_MEDIA_LABEL_SWAPS) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const extracted = extractModelLabelModule(src, rel, exportName, vocabUrl);
    assert.ok(!extracted.includes("origins.json") && !extracted.includes("listOriginAssets"));
    const mod = await import("data:text/javascript," + encodeURIComponent(extracted));
    assert.deepEqual(mod[exportName], live[exportName], exportName);
  }
  assert.throws(() => extractModelLabelModule("export const OTHER = 1;", "demo.js", "MISSING", vocabUrl));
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
  for (const [spec] of CHAT_MEDIA_LABEL_SWAPS) {
    const hit = shared.resolve(spec, path.join(root, "src/tools/worker-load.js"));
    assert.ok(hit?.path.startsWith("media-labels:"), spec);
    assert.ok(shared.load(hit)?.contents.includes("modelLabels("));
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
