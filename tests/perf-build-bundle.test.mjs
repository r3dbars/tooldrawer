import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { runInNewContext, Script } from "node:vm";
import { fileURLToPath } from "node:url";
import { minifyCss, compactHtml } from "../scripts/build-html.mjs";
import { compactChat } from "../scripts/compact-chat.mjs";
import { injectAppRouteMeta } from "../src/worker/pages.js";
import { homepage } from "../src/worker/site.js";
import { websiteCatalog } from "../src/worker/site-tools.js";
import { renderToolsPage } from "../src/worker/tools-page.js";
import { directoryIds } from "../src/edition.js";
import { guides, pageData, renderGuide } from "../src/guides.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { compactChatNeeds, extractStudioNeeds } from "../scripts/drawer-tools-asset.mjs";
import { withBuildFiles } from "./build-output.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("minifyCss preserves calc spacing, custom properties, strings, data URIs and selector combinators", () => {
  const input = `
    /* Leading comment */
    :root {
      --safe-top: 0px;
      --gutter: clamp(16px, 4vw, 32px);
      --light: color-mix(in srgb, var(--wash) 65%, white);
    }
    .stage :is(h1, h2) {
      width: calc(100% - 2 * var(--gutter));
      margin: -0.025em 0.5rem 10.5px 0px;
      color: #ffffff;
      background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E") no-repeat center / contain;
    }
    .stage :focus-visible { outline: 2px solid #5421e2 !important; }
    .studio .output > .rail + .note ~ .item { content: "a : b { c; } /* keep */"; }
    @media screen and (max-width: 560px) {
      @container drawer (max-height: 260px) {
        .dr-sheet { padding: 0.5rem 1rem; }
      }
    }
    @supports not (field-sizing: content) {
      .fallback { display: block; }
    }
  `;
  const out = minifyCss(input);
  assert.ok(out.length < input.length);
  assert.ok(!out.includes("Leading comment"));
  assert.ok(out.includes("--safe-top:0px"), "preserves 0px in custom property");
  assert.ok(out.includes("calc(100% - 2 * var(--gutter))"), "preserves calc() operator spacing");
  assert.ok(out.includes("color-mix(in srgb,var(--wash) 65%,white)"), "preserves color-mix token spacing");
  assert.ok(out.includes(".stage :is(h1,h2){"), "preserves descendant space before :is()");
  assert.ok(out.includes(".stage :focus-visible{"), "preserves descendant space before :focus-visible");
  assert.ok(out.includes("margin:-.025em .5rem 10.5px 0px"), "strips leading zero without touching 10.5 or 0px");
  assert.ok(out.includes("color:#fff;"), "shortens #ffffff to #fff");
  assert.ok(out.includes('url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E")'), "preserves data URI verbatim");
  assert.ok(out.includes('content:"a : b { c; } /* keep */"'), "preserves quoted strings verbatim");
  assert.ok(out.includes("outline:2px solid #5421e2!important}"), "strips space before !important and trailing ;");
  assert.ok(out.includes(".studio .output>.rail+.note~.item{"), "compacts selector combinators");
  assert.ok(out.includes("@media screen and (max-width:560px){"), "preserves space between and and (");
  assert.ok(out.includes("@container drawer (max-height:260px){"), "preserves space between container name and (");
  assert.ok(out.includes("@supports not (field-sizing:content){"), "preserves space between not and (");
});

test("compactHtml strips inter-block indentation while preserving inline spacing and placeholders", () => {
  const input = `<!doctype html>
<html>
  <body>
    <div class="author">
      <svg></svg> ChatGPT <span>· Demo</span>
    </div>
    <!--TOOL_GUIDE-->
    <p>Hello <strong>world</strong> <span>now</span></p>
  </body>
</html>`;
  const out = compactHtml(input);
  assert.ok(out.length < input.length);
  assert.ok(out.includes("<svg></svg> ChatGPT <span>· Demo</span>"));
  assert.ok(out.includes("<!--TOOL_GUIDE-->"));
  assert.ok(out.includes("<strong>world</strong> <span>now</span>"));
});

test("compactChat prioritizes highest-savings strings, protects workers and escapes script tags", () => {
  const source = [
    '"use strict";',
    'const $0 = "collide";',
    'function standaloneWorker() { return "very-frequent-shared-token"; }',
    'const arrowWorker = () => "very-frequent-shared-token";',
    'function compactMarker() { const k = "tooldrawer-compact-v1"; return "very-frequent-shared-token" + k; }',
    'const rare = ["rare-long-string-one", "rare-long-string-one"];',
    'const freq = Array.from({length: 1}, () => [' +
      Array(8).fill('"very-frequent-shared-token"').join(",") + ']);',
    'const html = ["</script><!--tag-->", "</script><!--tag-->", "</script><!--tag-->"];',
    'const kept = ["ui/notifications/tool-result", "ui/notifications/tool-result", "__KOKORO_JS_PATH__", "__KOKORO_JS_PATH__"];',
    'JSON.stringify({ $0, w1: standaloneWorker.toString(), w2: arrowWorker.toString(), cm: compactMarker(), rare, freq, html, kept });',
  ].join("\n");

  const packed = compactChat(source);
  assert.ok(packed.length < source.length);
  assert.equal(runInNewContext(packed), runInNewContext(source));
  assert.ok(!packed.includes("</script>"), "escapes </script> in constant pool");
  assert.ok(!packed.includes("<!--"), "escapes <!-- in constant pool");
  assert.ok(packed.includes('"$1"'.replace("$1", "ui/notifications/tool-result")), "keeps ui/ strings literal");
  assert.ok(packed.includes('"__KOKORO_JS_PATH__"'), "keeps __KOKORO placeholders literal");
  // Highest-frequency string gets the very first non-colliding 2-char ID ($1 since $0 is taken).
  assert.ok(packed.includes('$1="very-frequent-shared-token"'), "assigns shortest ID to highest-savings string");
  // Serialized workers must still execute standalone without outer constant pool.
  const parsed = JSON.parse(runInNewContext(packed));
  assert.equal(runInNewContext("(" + parsed.w1 + ")()"), "very-frequent-shared-token");
  assert.equal(runInNewContext("(" + parsed.w2 + ")()"), "very-frequent-shared-token");
});

test("single-quoted chat constants survive inline HTML and JSON transport", () => {
  const pieces = ["'", '"', "\\", "\\\\", "\0", "\r\n", "\u2028", "\u2029", "\ud800", "🧰", "</ScRiPt>", "<!--"];
  const values = pieces.flatMap(a => pieces.flatMap(b => pieces.map(c => "repeat-this-string-" + a + b + c)));
  const source = "JSON.stringify(" + JSON.stringify([values, values, values]) + ")";
  const packed = compactChat(source, { singleQuote: true });
  assert.match(packed, /^const [\w$]+='repeat-this-string-/);
  assert.doesNotMatch(packed, /<\/script|<!--/i);
  assert.equal(runInNewContext(JSON.parse(JSON.stringify(packed))), runInNewContext(source));
});

test("chat pooling preserves quoted data keys, punctuated text and serialized workers", () => {
  const label = "Read a short note out loud";
  const source = [
    'function worker() { return {"read-a-note": "Read a short note out loud."}; }',
    'const items = [' + Array(6).fill('{"read-a-note":1, "__proto__":null}').join(",") + '];',
    'const {"read-a-note": n} = items[0];',
    'const obj = {n, readValue() { return this.n; }};',
    'const calls = [' + Array(8).fill('obj?.readValue(), null?.readValue()').join(",") + '];',
    'JSON.stringify([n, calls, Object.getPrototypeOf(items[0]), worker.toString(),',
    JSON.stringify(label) + ', ' + JSON.stringify(label + ".") + '.toUpperCase()]);',
  ].join("\n");
  const packed = compactChat(source, { dataKeys: true, singleQuote: true });
  assert.equal(runInNewContext(packed), runInNewContext(source));
  assert.match(packed, /obj\?\.\[[\w$]+\]\(\)/);
  assert.equal(packed.split(label).length - 1, 2, "one shared label plus the worker's own copy");
  assert.equal(packed.split("read-a-note").length - 1, 3, "one key plus worker and destructuring");
});

test("chat forwards generated drawer calls through their pinned loader and leaves custom handlers alone", async () => {
  const assets = new Map([["src/tools/demo.js", { b64: "demo-pin", ways: ["run"] }]]);
  const open = 'async (ctx, files) => (await import("./demo.js")).run(ctx, files)';
  const custom = 'async (ctx, files) => (await import("./demo.js")).run(ctx, files.slice(1))';
  const source = 'const needs = { demo: { open: ' + open + ', supported: true }, other: { open: ' + custom + ' } };';
  assert.equal(compactChatNeeds(source, new Map()), source);
  const packed = compactChatNeeds(source, assets);
  assert.ok(packed.includes(custom));
  const stub = 'const call = (hash, name) => async (...args) => [hash, name, ...args];';
  const module = packed.replace('"drawer-tools-loader"', JSON.stringify("data:text/javascript,export " + encodeURIComponent(stub)));
  const { needs } = await import("data:text/javascript," + encodeURIComponent(module + "\nexport { needs };"));
  const ctx = {}, files = ["example.txt"];
  assert.equal(needs.demo.supported, true);
  assert.deepEqual(await needs.demo.open(ctx, files), ["demo-pin", "run", ctx, files]);
});

test("compactChat handles string literal at offset 0 without undefined boundary bug", () => {
  const source = '["repeated-boundary-literal","repeated-boundary-literal","repeated-boundary-literal"].join(",")';
  const packed = compactChat(source);
  assert.equal(runInNewContext(packed), runInNewContext(source));
});

const generatedPath = path.join(root, "src/worker/html.generated.js");
test("generated bundle exports preserve all invariants, budgets, hashes and syntax", { skip: !fs.existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const module = await import("../src/worker/html.generated.js");
  const sha = (s, len) => crypto.createHash("sha256").update(s).digest("hex").slice(0, len);
  const required = [
    "APP_BUILD", "ENGINE_PATH", "DIRECTORY_HTML_JSON", "DIRECTORY_HASH", "CHUNK_PATHS",
    "GUIDE_VERSION", "STATIC_ASSETS",
    "JS_VERSION", "CSS_VERSION", "UI_HASH", "UI_HTML_JSON", "STANDALONE_HTML",
  ];
  for (const key of required) {
    assert.ok(Object.hasOwn(module, key), `missing export ${key}`);
  }
  // Chunks and versioned files ship as static assets, never inside the Worker.
  for (const key of ["CHUNKS", "TOOLS_JS", "TOOLS_CSS", "GUIDE_JS", "UI_HTML", "DIRECTORY_HTML"]) {
    assert.ok(!Object.hasOwn(module, key), `${key} should not be inlined in the Worker module`);
  }
  assert.equal(module.DESIGN.assets, undefined, "site assets should be static files");
  const gen = withBuildFiles(module);
  for (const [route, entry] of Object.entries(module.STATIC_ASSETS)) {
    assert.equal(entry.file, `/static/${entry.version}${route}`, route);
    assert.equal(entry.version, sha(gen.ASSETS[route].data, 12), route);
  }

  assert.equal(gen.UI_HASH, sha(gen.UI_HTML, 8));
  assert.equal(gen.DIRECTORY_HASH, sha(gen.DIRECTORY_HTML, 8));
  assert.equal(gen.CSS_VERSION, sha(gen.TOOLS_CSS, 12));
  const font = `/static/fonts/inter-${sha(fs.readFileSync(path.join(root, "public/fonts/inter.woff2")), 12)}.woff2`;
  assert.ok(gen.TOOLS_CSS.includes(`url(${font})`));
  assert.equal(gen.JS_VERSION, sha(gen.TOOLS_JS, 12));
  assert.equal(gen.GUIDE_VERSION, sha(gen.GUIDE_JS, 12));

  // Self-contained chat documents stay well under host budget with valid compressed CSS and inline JS.
  for (const [name, html] of [["UI_HTML", gen.UI_HTML], ["DIRECTORY_HTML", gen.DIRECTORY_HTML]]) {
    // The limit follows the rule at the top of size-budget.test.mjs.
    assert.ok(Buffer.byteLength(html) < 510_000,
      `${name} is ${Buffer.byteLength(html)} bytes, over the 510,000 byte budget. Load new code on demand first (docs/mcp-tools.md, "The panel size budget").`);
    assert.ok(!/<script\b[^>]*\ssrc\s*=/i.test(html), `${name} must not have external scripts`);
    const b64 = html.match(/atob\("([^"]+)"\)/)?.[1];
    assert.ok(b64, `${name} missing compressed CSS payload`);
    const cssText = gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
    assert.ok(cssText.includes(".studio") && cssText.includes(".transport"), `${name} decompressed CSS incomplete`);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.equal(scripts.length, 2, `${name} should have style loader + inline app script`);
    assert.ok(cssText.includes(`url(https://tooldrawer.app${font})`), `${name} must load the font from the site: a chat app has none`);
    assert.doesNotMatch(cssText, /url\("?\/(?:static\/)?fonts\//, `${name} asks the chat app for a font`);
    // embedded.js reads globalThis.toolDrawerStyles. A top-level const would not
    // be visible there, so the panel would report its unstyled 0 px height first.
    assert.match(scripts[0], /^globalThis\.toolDrawerStyles=/, `${name} style loader must publish its promise`);
    for (const s of scripts) new Script(s);
    // resources/read sends the document as a JSON string, where each `"` costs
    // an escape. The app script prefers single quotes (about 12,900 of them,
    // 750 double quotes left in HTML attributes).
    const quotes = ch => scripts[1].split(ch).length - 1;
    assert.ok(quotes('"') * 5 < quotes("'"), `${name} inline script should prefer single-quoted strings`);
  }

  // Focused directory build excludes non-directory Kokoro voice manifest while keeping all directoryIds.
  if (!directoryIds.includes("voice")) {
    assert.ok(!gen.DIRECTORY_HTML.includes("voices/af_heart.bin"), "DIRECTORY_HTML should omit unused Kokoro manifest entries");
    assert.ok(!gen.UI_HTML.includes("phonon-voices/resolve") && !gen.UI_HTML.includes("Fairy Godmother"), "UI_HTML should omit the trial voices, which only the website offers");
    assert.ok(!gen.DIRECTORY_HTML.includes("phonon.js") && !gen.DIRECTORY_HTML.includes("kitten.js"), "DIRECTORY_HTML should omit unused narration voices");
    assert.ok(gen.DIRECTORY_HTML.length < gen.UI_HTML.length - 50_000, "DIRECTORY_HTML should prune non-directory tools");
  }

  if (!directoryIds.includes("upscale")) {
    for (const marker of ["realesr-general-x4v3.onnx", "Unsupported model request."]) {
      assert.ok(gen.UI_HTML.includes(marker), "full chat includes the upscaler and its worker");
      assert.ok(!gen.DIRECTORY_HTML.includes(marker), "the directory omits the upscaler and its worker");
    }
  }

  // Worker chunks carry only their needed model entries.
  const ormbgEntry = JSON.parse(fs.readFileSync(path.join(root, "src/tools/model-files.json"), "utf8"))["ormbg-ONNX"].revision;
  const engineChunk = gen.CHUNKS[gen.ENGINE_PATH];
  assert.ok(engineChunk && engineChunk.includes("Kokoro-82M-v1.0-ONNX"));
  assert.ok(!engineChunk.includes(ormbgEntry), "voice-engine should not bundle OR-MBG manifest");
  const localKey = Object.keys(gen.CHUNKS).find(k => k.startsWith("/kokoro-local-"));
  assert.ok(localKey, "missing kokoro-local chunk");
  const localChunk = gen.CHUNKS[localKey];
  new Script(localChunk);
  assert.ok(localChunk.includes("voices/af_heart.bin") && localChunk.includes("onnx/model_quantized.onnx"));
  assert.ok(!localChunk.includes(ormbgEntry), "kokoro-local should not bundle OR-MBG manifest");
  assert.ok(!localChunk.includes("moonshine-tiny-ONNX"), "kokoro-local should not bundle Moonshine manifest");

  // Standalone HTML preserves all injectAppRouteMeta hooks.
  for (const route of ["/voice", "/transcribe"]) {
    const page = injectAppRouteMeta(gen.STANDALONE_HTML, route, "https://tooldrawer.app");
    assert.ok(page.includes('<body class="standalone">'));
    assert.ok(page.includes('<meta name="theme-color" content="#050506">'), "the browser's bar is as dark as the page");
    assert.ok(page.includes('id="tool-guide"'));
    // The font starts downloading with the page instead of after tools.css.
    const preload = page.indexOf(`<link rel="preload" as="font" href="${font}" type="font/woff2" crossorigin>`);
    assert.ok(preload > 0 && preload < page.indexOf("/tools.css"), "tool pages should preload Inter before tools.css");
    assert.ok(!page.includes("<!--TOOL_GUIDE-->"));
  }
});

test("tool pages preload the chunk each dynamic import names", async () => {
  const gen = withBuildFiles(await import("../src/worker/html.generated.js"));
  const sources = [gen.TOOLS_JS, ...Object.values(gen.CHUNKS)];
  const entry = name => Object.keys(gen.CHUNKS).find(path =>
    RegExp(`export\\{[^}]*\\bas ${name}\\b`).test(gen.CHUNKS[path]) && sources.some(code => code.includes(`import(".${path}")`)));
  for (const [route, name] of [["/voice", "siteVoiceTool"], ["/transcribe", "createTranscribeTool"], ["/clean-audio", "mountDrawer"], ["/cutout", "mountDrawer"], ["/upscale", "mountDrawer"]]) {
    const page = injectAppRouteMeta(gen.STANDALONE_HTML, route, "https://tooldrawer.app");
    // The tool's own code loads at full priority. The help code can wait.
    for (const link of [`href="${entry(name)}">`, `href="${entry("layoutGuide")}" fetchpriority="low">`])
      assert.ok(page.includes(`<link rel="modulepreload" ${link}`), `${route} should preload ${link}`);
  }
});

test("the homepage and tool list can warm the code tool pages need, and nothing else", async () => {
  const gen = await import("../src/worker/html.generated.js");
  const named = new Set();
  for (const { path } of websiteCatalog) {
    const page = injectAppRouteMeta(gen.STANDALONE_HTML, path, "https://tooldrawer.app");
    for (const [, url] of page.matchAll(/(?:rel="(?:modulepreload|stylesheet)" href|type="module" src)="([^"]+)"/g)) named.add(url);
  }
  for (const page of [homepage("https://tooldrawer.app"), renderToolsPage("https://tooldrawer.app")]) {
    const [, common, groups] = page.match(/common=(\[.*?\]),groups=(\{.*?\}),sent=/);
    const saved = new Set([...JSON.parse(common), ...Object.values(JSON.parse(groups)).flat()]);
    assert.deepEqual([...saved].sort(), [...named].sort());
    const rules = JSON.parse(page.match(/<script type="speculationrules">(.*?)<\/script>/)[1]);
    assert.deepEqual(rules.prefetch[0].where.href_matches, websiteCatalog.map(tool => tool.path));
  }
});

test("chat data key interning preserves literal semantics and standalone workers", () => {
  const source = [
    'const frequentProperty = 42;',
    'function worker() { return {frequentProperty: 5}; }',
    'const items = [' + Array(15).fill('{frequentProperty: 1}').join(",") + '];',
    'const obj = {__proto__: null, frequentProperty, get getterProperty(){return 1}, methodProperty(){return 2}};',
    'const { frequentProperty: value } = obj;',
    'JSON.stringify([value, Object.getPrototypeOf(obj), obj.getterProperty, obj.methodProperty(), items, worker.toString()]);',
  ].join("\n");
  const packed = compactChat(source, { dataKeys: true });
  assert.ok(packed.length < source.length);
  assert.equal(runInNewContext(packed), runInNewContext(source));
});

test("split guides, deduplicated chat HTML, and per-tool website chunks prevent catalog inflation", { skip: !fs.existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const mod = await import("../src/worker/html.generated.js");
  const gen = withBuildFiles(mod);

  // 1. Generated chat HTML deduplication: when directoryIds covers all live tools,
  // html.generated.js stores the shared HTML shell + JS body once.
  const allLiveIds = ["voice", "transcribe", ...DRAWERS.map(d => d.id)];
  const rawGen = fs.readFileSync(generatedPath, "utf8");
  if (allLiveIds.every(id => directoryIds.includes(id))) {
    assert.ok(rawGen.includes("const _CH = ") && rawGen.includes("const _CJ = "), "chat shell and JS should be shared");
    assert.ok(!rawGen.includes("const _CD = "), "full-edition directory build should not duplicate chat JS");
    assert.ok(gen.DIRECTORY_HTML.includes("globalThis.__TD_DIR__=1;"), "directory HTML should set focused flag");
    assert.ok(!gen.UI_HTML.includes("globalThis.__TD_DIR__=1;"), "full HTML should not set focused flag");
    assert.ok(Buffer.byteLength(rawGen) < 850_000, `deduplicated html.generated.js should stay well below 850 KB (got ${Buffer.byteLength(rawGen)})`);
  }

  // 2. Per-tool guide payloads: /guides.js is a slim client applier (< 2 KB)
  // and each tool has its own pre-rendered immutable JSON file under public/static/.
  assert.ok(Buffer.byteLength(gen.GUIDE_JS) < 2_000, `/guides.js is ${Buffer.byteLength(gen.GUIDE_JS)} B, should stay O(1) < 2 KB`);
  const guideBase = gen.GUIDE_JS.match(/\/static\/([0-9a-f]{12})\/guides\//)?.[1];
  assert.ok(guideBase, "/guides.js should reference versioned per-tool guide JSON directory");
  for (const id of Object.keys(guides)) {
    const file = path.join(root, "public/static", guideBase, "guides", `${id}.json`);
    assert.ok(fs.existsSync(file), `missing per-tool guide JSON for ${id}`);
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    const expected = pageData(id, "__TOOLDRAWER_ORIGIN__");
    assert.equal(payload.title, expected.title);
    assert.equal(payload.description, expected.description);
    assert.equal(payload.path, "/" + id);
    assert.equal(payload.html, renderGuide(id));
    assert.deepEqual(JSON.parse(payload.schema), expected.schema);
  }

  // 3. Initial website bundle isolation: /tools.js and shared chunks never pull
  // full DRAWERS taglines, websiteIntros, or directoryIds, and studio.js splits
  // per-tool needs into tiny chunks referenced by #td-tool-data.
  const initialCode = [gen.TOOLS_JS, ...(mod.SITE_TOOL_CHUNKS.shared || []).map(p => gen.CHUNKS[p])].join("\n");
  assert.ok(!initialCode.includes("Cut out the subject of a photo."), "initial site bundle must not carry websiteIntros");
  assert.ok(!initialCode.includes("Reduce background noise in a recording."), "initial site bundle must not carry DRAWERS taglines");
  assert.ok(!initialCode.includes("Remove Fillers & Pauses"), "initial site bundle must not carry websiteApps titles");
  const { entries } = extractStudioNeeds(root);
  assert.equal(Object.keys(mod.SITE_NEED_CHUNKS).length, entries.length, "one need chunk per drawer tool");
  for (const { id } of entries) {
    const chunkPath = mod.SITE_NEED_CHUNKS[id];
    assert.ok(chunkPath && gen.CHUNKS[chunkPath], `missing need chunk for ${id}`);
    assert.ok(Buffer.byteLength(gen.CHUNKS[chunkPath]) < 2_000, `need chunk for ${id} should stay tiny`);
    assert.ok(!initialCode.includes(chunkPath), `initial site bundle should not list lazy loader for ${id}`);
  }
  const cutoutPage = injectAppRouteMeta(gen.STANDALONE_HTML, "/cutout", "https://tooldrawer.app");
  const seedMatch = cutoutPage.match(/<script id="td-tool-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(seedMatch, "/cutout page should embed #td-tool-data seed");
  const seed = JSON.parse(seedMatch[1]);
  assert.equal(seed.id, "cutout");
  assert.equal(seed.needChunk, mod.SITE_NEED_CHUNKS.cutout);
  assert.ok(seed.total >= allLiveIds.length);
});
