// Opening a tool without a connection: what is saved, when, and what a saved copy answers.
// The real browser, with a restart, is in tests/qa/offline-restart.spec.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import vm from "node:vm";
import * as gen from "../src/worker/html.generated.js";
import worker from "../src/worker/index.js";
import { videoRuntime } from "../src/worker/video-runtime.js";
import { CODE_PACKAGES, isOfflineCode } from "../src/tools/offline-code.js";
import { codeReport } from "../src/tools/code-report.js";
import { compactBucket, sampleBucket } from "../src/tools/model-storage.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
import { websiteCatalog } from "../src/worker/site-tools.js";
import { publicAssets, withBuildFiles } from "./build-output.mjs";

const SITE = "https://tooldrawer.app", root = new URL("../", import.meta.url);
const sha = data => createHash("sha256").update(data).digest("hex");
const code = withBuildFiles(gen).ASSETS["/sw.js"].data;

test("the saved libraries are the versions the tools import", () => {
  const used = new Set();
  for (const file of readdirSync(new URL("src/tools", root), { recursive: true })) {
    // Not the video tools' own copies, which are same-origin files, or RNNoise, which has a checked copy.
    if (!file.endsWith(".js") || file === "offline-code.js") continue;
    const source = readFileSync(new URL("src/tools/" + file, root), "utf8").replace(/^\s*\/\/.*$/gm, "");
    // An address, `npm/<name>` or `<name>/<file>`, or a runtime's own constant. Not a label in a report.
    const name = String.raw`((?:@[a-z]+\/)?[a-z][a-z-]*@\d+\.\d+\.\d+[\w.-]*)`;
    for (const form of ["npm\\/" + name, name + "\\/[\\w.]", 'RUNTIME = "' + name]) for (const [, found] of source.matchAll(new RegExp(form, "g"))) used.add(found);
  }
  used.delete("@shiguredo/rnnoise-wasm@2025.1.5");
  assert.deepEqual([...used].sort(), [...CODE_PACKAGES].sort(), "Bring CODE_PACKAGES in src/tools/offline-code.js up to date.");
});

test("only public code can be saved", () => {
  for (const yes of [
    "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js", "https://fastly.jsdelivr.net/npm/@huggingface/transformers@4.3.2",
    SITE + "/edit-video-runtime/worker.js?v=abc123", SITE + "/voice/32c7d09e86ad.bin", SITE + "/art/tools/voice.svg", SITE + "/favicon.png?v=7",
  ]) assert.ok(isOfflineCode(yes, SITE), yes);
  for (const no of [
    SITE + "/api/events", SITE + "/voice?text=hello", SITE + "/examples/jfk.wav", SITE + "/mcp", SITE + "/edit-video-runtime/worker.js",
    SITE + "/art/tools/voice.svg?text=hello", "https://cdn.jsdelivr.net/npm/other@1.0.0/x.js", "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.10/x.js",
    "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/x.js?a=1", "https://models.tooldrawer.app/v1/a.bin", "https://huggingface.co/x", "https://example.com/edit-video-runtime/worker.js?v=1", "blob:" + SITE + "/x", "",
  ]) assert.ok(!isOfflineCode(no, SITE), no);
});

test("a chat panel's workers report nothing", () => assert.equal(codeReport(), ""));

// Hashed scripts and fonts are files that never reach the Worker.
async function get(path) {
  const file = /^\/(?:static|fonts|[\w-]+-[\w]+\.js)/.test(path) && await publicAssets.fetch(new Request(SITE + path));
  return file?.ok ? file : worker.fetch(new Request(SITE + path, { headers: { accept: "text/html" } }), { ASSETS: publicAssets }, { waitUntil() {} });
}

// A stand-in browser: Cache Storage that survives a restart, a network to cut, and one service worker.
function device(network = path => get(path)) {
  const stores = new Map(), d = { online: true, asked: [], stores, network, limit: Infinity };
  const key = address => new URL(typeof address === "string" ? address : address.url, SITE).href;
  class Store extends Map {
    async match(a) { const e = this.get(key(a)); return e && new Response(e.bytes, { headers: e.headers }); }
    async put(a, r) {
      if (key(a) === d.fullAt) throw new DOMException("Full", "QuotaExceededError");
      this.set(key(a), { bytes: new Uint8Array(await r.arrayBuffer()), headers: [...r.headers] });
    }
    async delete(a) { return super.delete(key(a)); }
    async keys() { return [...super.keys()].map(url => ({ url })); }
  }
  const caches = {
    keys: async () => [...stores.keys()], has: async n => stores.has(n), delete: async n => stores.delete(n),
    open: async n => stores.get(n) ?? stores.set(n, new Store()).get(n),
    match: async (a, { cacheName }) => stores.get(cacheName)?.match(a),
  };
  d.open = caches.open;
  async function fetch(input) {
    const url = new URL(typeof input === "string" ? input : input.url, SITE);
    d.asked.push(url.href);
    if (!d.online || d.limit-- <= 0) throw new TypeError("Failed to fetch");
    return url.origin === SITE ? d.network(url.pathname + url.search) : new Response("library " + url.pathname);
  }
  d.start = (source = code, search = "?manual") => {
    const on = {}, waits = [];
    const self = { location: { origin: SITE, search }, addEventListener: (name, fn) => { on[name] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} }, registration: { active: d.active } };
    vm.runInNewContext(source, { self, caches, fetch, crypto, Response, Headers, Request, URL, TextDecoder, Uint8Array, Error, Object, Array, Promise, JSON, Date, Set, RegExp, setTimeout, clearTimeout });
    const fire = async (name, event) => { on[name]({ waitUntil: p => waits.push(p), ...event }); return Promise.all(waits.splice(0)); };
    return {
      install: async () => { await fire("install", {}); await fire("activate", {}); d.active = self; },
      send: (data, ports = []) => fire("message", { data, ports }),
      // undefined when the worker leaves the request to the browser.
      ask: (path, init = {}) => {
        let answer;
        const request = { url: new URL(path, SITE).href, method: "GET", mode: "cors", headers: new Headers(), ...init };
        on.fetch({ request, respondWith: p => { answer = p; } });
        return answer;
      },
    };
  };
  d.shells = () => [...stores].filter(([n, s]) => n.startsWith("td-offline-shell-") && s.has(SITE + "/td-offline-complete")).map(([n]) => n);
  return d;
}
const page = { mode: "navigate" };
// The same worker as another build would ship it.
const other = (script = gen.JS_VERSION) => code.replace(/id:"[0-9a-f]{12}"/, 'id:"ffffffffffff"').replace(`script:"/tools.js?v=${gen.JS_VERSION}"`, `script:"/tools.js?v=${script}"`);

test("one build's files are all listed, served and unchanged", async () => {
  const listed = Object.fromEntries([...code.matchAll(/"(\/[^"]+)":"([0-9a-f]{64})"/g)].map(m => [m[1], m[2]]));
  for (const [path, hash] of Object.entries(listed)) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(sha(Buffer.from(await response.arrayBuffer())), hash, path);
  }
  // Whatever a listed script imports is listed too, or a tool would stop halfway.
  for (const path of Object.keys(listed).filter(p => /\.js/.test(p) && !p.includes("guides"))) {
    const text = path.startsWith("/tools.js") ? withBuildFiles(gen).TOOLS_JS : withBuildFiles(gen).CHUNKS[path];
    for (const [, name] of text.matchAll(/["'`]\.?(\/(?:chunk|edit-video-local|media-tools-local)-[\w-]+\.js)["'`]/g)) assert.ok(listed[name], `${path} imports ${name}`);
  }
  for (const { path } of websiteCatalog) assert.ok(code.includes(JSON.stringify(path)), path);
});

test("after an install every tool page and script opens with the network cut", async () => {
  const d = device();
  await d.start().install();
  d.online = false;
  const sw = d.start(); // The browser closed and opened again.
  for (const { path } of websiteCatalog) {
    const response = await sw.ask(path + "?td_probe=audit#text=private", page);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.ok((await response.text()).includes("/tools.js?v=" + gen.JS_VERSION));
  }
  assert.equal(await (await sw.ask("/tools.js?v=" + gen.JS_VERSION)).text(), withBuildFiles(gen).TOOLS_JS);
  await assert.rejects(sw.ask("/privacy", page), /Failed to fetch/);
});

test("a restarted tool loads the exact preloaded font offline", async () => {
  const d = device();
  await d.start().install();
  d.online = false;
  const sw = d.start();
  const html = await (await sw.ask("/voice", page)).text();
  const font = html.match(/as="font" href="([^"]+)"/)[1];
  const bytes = readFileSync(new URL("public/fonts/inter.woff2", root));
  assert.equal(font, `/static/fonts/inter-${sha(bytes).slice(0, 12)}.woff2`);
  assert.deepEqual(d.asked.filter(url => url.endsWith(".woff2")), [SITE + font]);
  const sheet = html.match(/rel="stylesheet" href="([^"]+)"/)[1];
  assert.equal(sheet, "/tools.css?v=" + gen.CSS_VERSION);
  const css = await (await sw.ask(sheet)).text();
  assert.ok(css.includes(`url(${font})`));
  assert.deepEqual(Buffer.from(await (await sw.ask(font)).arrayBuffer()), bytes);
  assert.equal(sw.ask("https://example.com" + font), undefined);
  d.stores.get(d.shells()[0]).get(SITE + font).bytes[0] ^= 1;
  await assert.rejects(sw.ask(font), /Failed to fetch/);
});

test("reports, files, models and other methods are never touched", async () => {
  const d = device(), sw = d.start();
  await sw.install();
  for (const [path, init] of [["/api/events", { method: "POST" }], ["/api/events", {}], ["/api/status", {}], ["/mcp", { method: "POST" }], ["/examples/jfk.wav", {}],
    ["/voice", { method: "POST", mode: "navigate" }], ["/", page], ["https://models.tooldrawer.app/v1/a.bin", {}], ["https://huggingface.co/a", {}], ["/art/tools/voice.svg", { headers: new Headers({ range: "bytes=0-1" }) }]])
    assert.equal(sw.ask(path, init), undefined, path);
});

test("a previous preview cannot reopen the generator or its icons from an offline cache", async () => {
  const preview = "/generate-image", icons = ["/art/tools/generate-image.svg", "/art/flat/generate-image.svg"];
  const d = device(path => path === preview
    ? new Response(`<script src="/tools.js?v=${gen.JS_VERSION}"></script>`)
    : icons.includes(path) ? new Response("<svg/>") : get(path));
  const sw = d.start();
  await sw.install();
  d.asked.length = 0;
  await sw.send({ page: preview, keep: icons.map(path => SITE + path) });
  assert.deepEqual(d.asked, []);
  // Simulate entries left by an earlier build, including a valid page hash.
  const shell = d.stores.get(d.shells()[0]);
  const old = text => new Response(text, { headers: { "x-td-sha256": sha(text) } });
  await shell.put(preview, old("old preview"));
  for (const path of icons) await (await d.open("td-offline-code-v1")).put(path, old("old icon"));
  const next = d.start(other());
  await next.install();
  assert.ok(!d.asked.includes(SITE + preview));
  d.online = false;
  assert.equal(next.ask(preview + "?td_probe=audit", page), undefined);
  for (const path of [...icons, "/flux/engine.js", "/flux/q4/engine.js"]) assert.equal(next.ask(path), undefined, path);
});

test("online, the network answers and the saved copy waits", async () => {
  const d = device(), sw = d.start();
  await sw.install();
  d.network = async () => new Response("today");
  assert.equal(await (await sw.ask("/voice", page)).text(), "today");
  assert.equal(await (await sw.ask("/tools.js?v=" + gen.JS_VERSION)).text(), "today");
  // A file a release removed or replaced comes from the saved copy.
  for (const answer of [() => new Response("gone", { status: 404 }), () => new Response("newer", { headers: { "cache-control": "no-store" } })]) {
    d.network = answer;
    assert.equal(await (await sw.ask("/tools.js?v=" + gen.JS_VERSION)).text(), withBuildFiles(gen).TOOLS_JS);
  }
  d.network = async () => new Response("down", { status: 503 });
  assert.equal((await sw.ask("/voice", page)).status, 503);
});

test("an install that stops halfway counts for nothing, and the next one goes on from there", async () => {
  const d = device();
  d.limit = 20;
  await assert.rejects(d.start().install());
  assert.deepEqual(d.shells(), []);
  const had = [...d.stores.values()].flatMap(store => [...store].map(([url]) => url));
  assert.ok(had.length > 0);
  d.limit = Infinity;
  d.asked.length = 0;
  await d.start().install();
  assert.equal(d.shells().length, 1);
  assert.deepEqual(d.asked.filter(url => had.includes(url)), []);
});

test("only a chunk pinned as empty can be saved and reopened with zero bytes", async () => {
  const path = "/chunk-empty.js";
  const build = hash => code.replace(/"\/chunk-[\w-]+\.js":"[0-9a-f]{64}"/, '"' + path + '":"' + hash + '",$&');
  const network = url => url === path ? new Response("") : get(url);
  const d = device(network), empty = build(sha(""));
  assert.notEqual(empty, code);
  await d.start(empty).install();
  d.online = false;
  const response = await d.start(empty).ask(path);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");

  const truncated = device(network);
  await assert.rejects(truncated.start(build(sha("export{}"))).install(), /Wrong bytes for \/chunk-empty\.js/);
  assert.deepEqual(truncated.shells(), []);
});

test("a file with other bytes is never saved", async () => {
  const wrong = device(path => path.startsWith("/tools.css") ? new Response("other") : get(path));
  await assert.rejects(wrong.start().install(), /Wrong bytes for \/tools\.css/);
  assert.deepEqual(wrong.shells(), []);
});

test("install and refresh reject a page with a different script, stylesheet or font", async () => {
  const html = await (await get("/voice")).text();
  for (const url of ["/tools.js?v=" + gen.JS_VERSION, "/tools.css?v=" + gen.CSS_VERSION, gen.DESIGN.font]) {
    const changed = html.replace(url, url.replace(/[0-9a-f]{12}/, "000000000000"));
    assert.notEqual(changed, html, url);
    const mixed = path => path === "/voice" ? new Response(changed) : get(path);
    const d = device(mixed);
    await assert.rejects(d.start().install(), /another build/, url);
    assert.deepEqual(d.shells(), []);

    d.network = get;
    const sw = d.start();
    await sw.install();
    d.network = mixed;
    await sw.send({ keep: [], page: "/voice" });
    d.online = false;
    assert.equal(sha(await (await d.start().ask("/voice", page)).text()), sha(html), url);
  }
});

test("a damaged saved file is not used, and the next visit repairs it", async () => {
  const d = device(), sw = d.start(), address = SITE + "/tools.js?v=" + gen.JS_VERSION;
  await sw.install();
  const shell = d.stores.get(d.shells()[0]);
  shell.get(address).bytes[100] ^= 1;
  d.online = false;
  await assert.rejects(sw.ask(address), /Failed to fetch/);
  d.online = true;
  await sw.send({ keep: [], page: "/voice" });
  d.online = false;
  assert.equal(await (await sw.ask(address)).text(), withBuildFiles(gen).TOOLS_JS);
});

test("an update replaces the build, a broken one leaves it, and the one before stays for a rollback", async () => {
  const d = device(), first = d.start();
  await first.install();
  await first.send({ keep: [SITE + "/edit-video-runtime/worker.js?v=" + gen.APP_BUILD], page: "/lecture-notes" });
  const [old] = d.shells();
  d.limit = 4;
  await assert.rejects(d.start(other()).install());
  assert.deepEqual(d.shells(), [old]);
  d.limit = Infinity;
  d.asked.length = 0;
  await d.start(other()).install();
  assert.deepEqual(d.shells().sort(), [old, "td-offline-shell-ffffffffffff"].sort());
  assert.ok(!d.asked.some(url => url.includes("chunk-")), "downloaded a file that did not change");
  // The task page somebody used comes along.
  assert.ok(d.stores.get("td-offline-shell-ffffffffffff").has(SITE + "/lecture-notes"));
  await d.start(code.replace(/id:"[0-9a-f]{12}"/, 'id:"eeeeeeeeeeee"')).install();
  assert.deepEqual(d.shells().sort(), ["td-offline-shell-eeeeeeeeeeee", "td-offline-shell-ffffffffffff"]);
  await d.start(other()).install();
  d.online = false;
  assert.equal((await d.start(other()).ask("/lecture-notes", page)).status, 200);
});

test("a shell that lost its completion marker cannot shadow the last complete page", async () => {
  const d = device();
  await d.start().install();
  const sw = d.start(other());
  const partial = (await (await get("/voice")).text()) + "partial";
  d.network = path => path === "/voice" ? new Response(partial) : get(path);
  await sw.install();
  await d.stores.get("td-offline-shell-ffffffffffff").delete("/td-offline-complete");
  d.online = false;
  assert.equal(sha(await (await sw.ask("/voice", page)).text()), sha(await (await get("/voice")).text()));
});

test("failed releases leave only one resumable shell alongside the complete builds", async () => {
  const d = device();
  await d.start().install();
  await d.start(other()).install();
  const complete = d.shells();
  d.network = path => path === "/voice" ? new Response("unavailable", { status: 503 }) : get(path);
  for (const id of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"]) {
    await assert.rejects(d.start(code.replace(/id:"[0-9a-f]{12}"/, `id:"${id}"`)).install(), /503/);
    assert.deepEqual(d.shells(), complete);
    assert.deepEqual([...d.stores.keys()].filter(n => n.startsWith("td-offline-shell-")), [...complete, "td-offline-shell-" + id]);
  }
});

// Simulate the deployed route, including its check of pinned runtime URLs.
const runtimeSite = build => path => path.startsWith("/edit-video-runtime/")
  ? videoRuntime(new URL(path, SITE), new Request(SITE + path), build, gen.VIDEO_LIBRARIES, () => new Response("worker " + build))
  : get(path);
const moments = build => SITE + "/edit-video-runtime/moments-worker.js?v=" + build;

test("an incomplete page or missing video worker leaves the last offline build usable", async () => {
  const old = gen.APP_BUILD, next = "aaaaaaaaaaaa";
  const d = device(runtimeSite(old)), first = d.start();
  await first.install();
  await first.send({ keep: [moments(old)] });
  const complete = d.shells();
  const upgrade = other().replace(`build:"${old}"`, `build:"${next}"`);
  const html = await (await get("/voice")).text();
  assert.ok(html.includes("</html>"));
  d.network = path => path === "/voice" ? new Response(html.split("</html>")[0]) : runtimeSite(next)(path);
  await assert.rejects(d.start(upgrade).install(), /Incomplete tool page/);
  assert.deepEqual(d.shells(), complete);
  d.network = path => path === "/voice" ? new Response(html.replace('id="drawerList"', "")) : runtimeSite(next)(path);
  await assert.rejects(d.start(upgrade).install(), /Incomplete tool page/);
  assert.deepEqual(d.shells(), complete);
  d.network = path => SITE + path === moments(next) ? new Response("") : runtimeSite(next)(path);
  await assert.rejects(d.start(upgrade).install(), /Wrong bytes/);
  assert.deepEqual(d.shells(), complete);
  d.network = path => SITE + path === moments(next) ? new Response("missing", { status: 404 }) : runtimeSite(next)(path);
  await assert.rejects(d.start(upgrade).install(), /HTTP 404/);
  assert.deepEqual(d.shells(), complete);
  d.online = false;
  assert.equal(await (await first.ask(moments(old))).text(), "worker " + old);
  assert.equal(await (await first.ask("/voice", page)).text(), html);
});

test("two open tabs keep their own script and video worker through upgrade and rollback", async () => {
  const old = gen.APP_BUILD, next = "aaaaaaaaaaaa", js = withBuildFiles(gen).TOOLS_JS;
  const script = "/tools.js?v=" + gen.JS_VERSION, updated = js + "\n// second build";
  const newScript = "/tools.js?v=" + sha(updated).slice(0, 12);
  const upgrade = other().replace(`build:"${old}"`, `build:"${next}"`).replaceAll(script, newScript).replace(sha(js), sha(updated));
  const d = device(runtimeSite(old)), first = d.start();
  await first.install();
  await first.send({ keep: [moments(old)] });
  d.network = async path => {
    if (path === newScript) return new Response(updated);
    if (path === script) return new Response(updated, { headers: { "cache-control": "no-store" } });
    const response = await runtimeSite(next)(path);
    return response.headers.get("content-type")?.includes("text/html")
      ? new Response((await response.text()).replaceAll(script, newScript)) : response;
  };
  for (const [source, active] of [[upgrade, newScript], [code, script]]) {
    if (source === code) d.network = runtimeSite(old);
    const controller = d.start(source);
    await controller.install();
    for (const online of [true, false]) {
      d.online = online;
      for (const [entry, body, build] of [[script, js, old], [newScript, updated, next]]) {
        assert.equal(sha(await (await controller.ask(entry)).text()), sha(body));
        assert.equal(await (await controller.ask(moments(build))).text(), "worker " + build);
      }
      assert.ok((await (await controller.ask("/find-moments", page)).text()).includes(`src="${active}"`));
    }
    d.online = true;
  }
});

test("a tab missing its exact script, worker or library cannot run another release's bytes", async () => {
  const d = device(runtimeSite(gen.APP_BUILD)), sw = d.start();
  await sw.install();
  const paths = ["/tools.js?v=aaaaaaaaaaaa", moments("aaaaaaaaaaaa"), "/edit-video-runtime/ort.wasm.min.mjs?v=bbbbbbbbbbbb"];
  const replies = await Promise.all(paths.map(path => sw.ask(path)));
  assert.deepEqual(replies.map(r => r.ok), [false, false, false]);
  for (const reply of replies) assert.equal(await reply.text(), "");
  // A previous deployment could still answer stale video URLs with 200 and its own bytes.
  d.network = () => new Response("other build", { headers: { "cache-control": "public, no-cache" } });
  for (const path of paths.slice(1)) assert.equal((await sw.ask(path)).status, 404);
});

test("Clear cache wins over a second tab's queued save and a restarted controller", async () => {
  const d = device(runtimeSite(gen.APP_BUILD)), sw = d.start();
  await sw.install();
  const request = { keep: [moments(gen.APP_BUILD)], page: "/find-moments" };
  d.asked.length = 0;
  await Promise.all([sw.send({ forget: true }), sw.send(request)]);
  await d.start().send(request);
  assert.deepEqual([...d.stores.keys()], []);
  assert.equal(d.asked.length, 0);
  // A fresh installation can save again.
  d.active = null;
  const fresh = d.start();
  await fresh.install();
  await fresh.send(request);
  d.online = false;
  assert.equal(await (await fresh.ask(request.keep[0])).text(), "worker " + gen.APP_BUILD);
});

test("an automatic first install checks the model again after the worker script arrives", async () => {
  const d = device(), model = { bucket: compactBucket, urls: [webUpscaler.url] };
  for (const search of ["", "?auto"]) for (const installModel of [null, model]) {
    // With and without a broadcast, the page may still have its old keys.
    const sw = d.start(code, search);
    const installing = sw.install();
    await sw.send({ installModel });
    await assert.rejects(installing, /Offline save cancelled/);
    assert.equal(d.asked.length, 0);
    assert.deepEqual([...d.stores.keys()], []);
  }
  await (await d.open(compactBucket)).put(webUpscaler.url, new Response("saved again"));
  const fresh = d.start(code, "?auto");
  await fresh.send({ installModel: model });
  await fresh.install();
  assert.equal(d.shells().length, 1);
});

test("a legacy tab reviving a cleared registration cannot start an offline copy on update", async () => {
  const d = device(), old = d.start();
  await old.install();
  await old.send({ forget: true });
  // A legacy worker tried to save old chunks and failed midway.
  await (await d.open("td-offline-shell-partial")).put("/tools.js", new Response("partial"));
  const next = d.start(other());
  d.asked.length = 0;
  await next.install();
  await next.send({ keep: [], page: "/find-moments" });
  assert.deepEqual([...d.stores.keys()], []);
  assert.equal(d.asked.length, 0);
  d.online = false;
  await assert.rejects(next.ask("/find-moments", page), /Failed to fetch/);
});

test("a reused registration needs every saved model key, even after an empty cache reappears", async () => {
  const d = device(runtimeSite(gen.APP_BUILD)), sw = d.start(), url = moments(gen.APP_BUILD);
  await sw.install();
  await sw.send({ forget: true });
  const model = { bucket: compactBucket, urls: [webUpscaler.url, SITE + "/second-file"] };
  const request = { keep: [url], model };
  await (await d.open(sampleBucket)).put("/example", new Response("sample"));
  const empty = await d.open(compactBucket);
  d.asked.length = 0;
  await sw.send(request);
  await sw.send({ keep: [url] }); // Stale message from an older tab.
  await empty.put("/unrelated", new Response("runtime"));
  await sw.send(request);
  await empty.put(webUpscaler.url, new Response("synthetic"));
  await sw.send(request);
  assert.deepEqual([...d.stores.keys()], [sampleBucket, compactBucket]);
  assert.equal(d.asked.length, 0);
  await empty.put(model.urls[1], new Response("synthetic"));
  await sw.send(request);
  d.online = false;
  assert.equal((await sw.ask("/find-moments", page)).status, 200);
  assert.equal(await (await sw.ask(url)).text(), "worker " + gen.APP_BUILD);
});

test("an older controller finishing a save after Clear cache cannot reopen the code bucket", async () => {
  const d = device(), first = d.start(), second = d.start(other());
  await first.install();
  await second.install();
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  d.network = async path => {
    if (path === "/lecture-notes") {
      started.resolve();
      await resume.promise;
    }
    return get(path);
  };
  const saving = first.send({ keep: [SITE + "/favicon.png?v=7"], page: "/lecture-notes" });
  await started.promise;
  await second.send({ forget: true });
  resume.resolve();
  await saving;
  assert.deepEqual([...d.stores.keys()], []);
});

test("a full cache during an upgrade leaves the working build offline until retry succeeds", async () => {
  const next = "aaaaaaaaaaaa", update = other().replace(`build:"${gen.APP_BUILD}"`, `build:"${next}"`);
  const path = "/find-moments", script = "/tools.js?v=" + gen.JS_VERSION;
  const original = await (await get(path)).text(), upgraded = original + "<!-- second build -->";
  const d = device(runtimeSite(gen.APP_BUILD)), first = d.start();
  await first.install();
  await first.send({ keep: [moments(gen.APP_BUILD)] });
  await (await d.open(compactBucket)).put(webUpscaler.url, new Response("saved weights"));
  const weights = async () => (await (await d.open(compactBucket)).match(webUpscaler.url))?.text();
  const complete = d.shells();
  d.network = address => address === path ? new Response(upgraded) : runtimeSite(next)(address);
  for (const address of [SITE + script, SITE + path, moments(next), SITE + "/td-offline-complete"]) {
    d.fullAt = address;
    await assert.rejects(d.start(update).install(), { name: "QuotaExceededError" }, address);
    assert.deepEqual(d.shells(), complete);
    d.online = false;
    const old = d.start();
    assert.equal(await weights(), "saved weights");
    assert.equal(await (await old.ask(path, page)).text(), original);
    assert.equal(await (await old.ask(script)).text(), withBuildFiles(gen).TOOLS_JS);
    assert.equal(await (await old.ask(moments(gen.APP_BUILD))).text(), "worker " + gen.APP_BUILD);
    d.online = true;
  }
  d.fullAt = undefined;
  d.asked.length = 0;
  await d.start(update).install();
  assert.deepEqual(d.asked, [], "only the completion marker was missing");
  d.online = false;
  const current = d.start(update);
  assert.equal(await weights(), "saved weights");
  assert.equal(await (await current.ask(path, page)).text(), upgraded);
  assert.equal(await (await current.ask(moments(next))).text(), "worker " + next);
  assert.equal(await (await current.ask(moments(gen.APP_BUILD))).text(), "worker " + gen.APP_BUILD);
});

test("a tab asking for its saved video worker after a deploy gets the exact version", async () => {
  const d = device(runtimeSite(gen.APP_BUILD)), sw = d.start(), url = moments(gen.APP_BUILD);
  await sw.install();
  await sw.send({ keep: [url] });
  d.network = runtimeSite("aaaaaaaaaaaa");
  assert.equal(await (await sw.ask(url)).text(), "worker " + gen.APP_BUILD);
});

test("a release change during a save cannot store another build's video worker under an old URL", async () => {
  const d = device(runtimeSite("aaaaaaaaaaaa")), sw = d.start(), url = moments(gen.APP_BUILD);
  await sw.install();
  await sw.send({ keep: [url] });
  assert.equal(d.stores.get("td-offline-code-v1").has(url), false);
  d.network = runtimeSite(gen.APP_BUILD);
  await sw.send({ keep: [url] });
  d.online = false;
  assert.equal(await (await sw.ask(url)).text(), "worker " + gen.APP_BUILD);
});

async function failedVideoUpdate(reply, expected) {
  const site = runtimeSite(gen.APP_BUILD), d = device(site), first = d.start(), url = moments(gen.APP_BUILD);
  const path = "/find-moments", html = await (await get(path)).text();
  await first.install();
  await first.send({ keep: [url] });
  const complete = d.shells(), saved = d.stores.get("td-offline-code-v1");
  // A version that reached the shared code cache before an earlier install stopped.
  await saved.put(moments("bbbbbbbbbbbb"), await saved.match(url));
  const next = "aaaaaaaaaaaa", update = d.start(other().replace(`build:"${gen.APP_BUILD}"`, `build:"${next}"`));
  d.network = request => SITE + request === moments(next) ? reply(request) : site(request);
  await assert.rejects(update.install(), expected);
  assert.ok(d.asked.includes(moments(next)));
  assert.deepEqual(d.shells(), complete);
  assert.deepEqual((await saved.keys()).map(r => r.url), [url]);
  d.online = false;
  assert.equal(await (await first.ask(url)).text(), "worker " + gen.APP_BUILD);
  const restarted = d.start();
  assert.equal(await (await restarted.ask(path, page)).text(), html);
  assert.equal(await (await restarted.ask("/tools.js?v=" + gen.JS_VERSION)).text(), withBuildFiles(gen).TOOLS_JS);
  assert.equal(await (await restarted.ask(url)).text(), "worker " + gen.APP_BUILD);
}

test("a mixed video update returning 404 cannot replace the working shell, even after earlier failed installs", async () => {
  await failedVideoUpdate(runtimeSite(gen.APP_BUILD), { message: "HTTP 404", missing: true });
});

test("a mixed video update returning legacy no-cache bytes cannot replace the working shell", async () => {
  const legacy = () => new Response("worker " + gen.APP_BUILD, { headers: { "cache-control": "public, no-cache" } });
  await failedVideoUpdate(legacy, { message: "Video runtime is from another build" });
});

test("a video tool's worker follows the build", async () => {
  const d = device(path => path.startsWith("/edit-video-runtime/") ? new Response("worker " + path) : get(path)), sw = d.start();
  await sw.install();
  const at = build => SITE + "/edit-video-runtime/reframe-worker.js?v=" + build, next = "abcdefabcdef";
  await sw.send({ keep: [at(gen.APP_BUILD), SITE + "/edit-video-runtime/ort.wasm.min.mjs?v=" + gen.VIDEO_LIBRARIES], page: "/reframe-video" });
  await d.start(other().replace(`build:"${gen.APP_BUILD}"`, `build:"${next}"`)).install();
  const saved = d.stores.get("td-offline-code-v1");
  assert.ok(saved.has(at(next)) && saved.has(at(gen.APP_BUILD)), "both builds open");
  assert.equal(saved.size, 3);
});

test("a page can only add known public code and a page path", async () => {
  const d = device(), sw = d.start(), library = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js";
  await sw.install();
  await sw.send({ keep: [library, SITE + "/api/events", "https://example.com/a.js", 4, null], page: "/voice?text=private" });
  assert.deepEqual([...d.stores.get("td-offline-code-v1")].map(([url]) => url), [library]);
  await sw.send({ keep: "no", page: "/privacy" }); // Not a tool page.
  for (const [, store] of d.stores) for (const [url] of store) assert.ok(!/privacy|private|text=/.test(url), url);
  d.online = false;
  assert.match(await (await d.start().ask(library)).text(), /^library/);
});

test("Clear cache removes everything it saved", async () => {
  const d = device(), sw = d.start(), said = [];
  await sw.install();
  await sw.send({ forget: true }, [{ postMessage: m => said.push(m) }]);
  assert.deepEqual([...d.stores.keys()], []);
  assert.deepEqual(said, [true]);
});

// The page's side, in a stand-in browser. `ready` never settles, as after an install that failed.
test("Clear cache does not wait for a worker that cannot install, and waits for one that can still save", async t => {
  const { keepOffline, forgetOffline } = await import("../src/ui/offline.js?clear"), log = [];
  const buckets = new Set([compactBucket, "td-offline-shell-half", "somebody-else"]);
  let registration;
  const window = new EventTarget();
  window.self = window.top = window;
  const stand = {
    window, isSecureContext: true, location: { pathname: "/voice", origin: SITE },
    caches: {
      keys: async () => [...buckets], delete: async name => { log.push("delete"); return buckets.delete(name); },
      match: async (url, { cacheName }) => buckets.has(cacheName) && url === webUpscaler.url && new Response("saved"),
    },
    navigator: { onLine: true, serviceWorker: Object.assign(new EventTarget(), {
      ready: new Promise(() => {}), register: async () => { log.push("register"); return registration; }, getRegistration: async () => registration,
    }) },
  };
  const before = Object.keys(stand).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const name in stand) Object.defineProperty(globalThis, name, { configurable: true, value: stand[name] });
  t.after(() => { for (const [name, own] of before) own ? Object.defineProperty(globalThis, name, own) : delete globalThis[name]; });

  keepOffline({ bucket: compactBucket, urls: [webUpscaler.url] });
  for (let i = 0; i < 60 && !log.includes("register"); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(log.includes("register"));
  buckets.delete(compactBucket); // The app clears models before asking the worker to forget.
  const began = performance.now();
  await forgetOffline();
  assert.ok(performance.now() - began < 1000, "it finished at once");
  assert.deepEqual([...buckets], ["somebody-else"]);

  for (const [state, end] of [["installing", "redundant"], ["installing", "activated"], ["waiting", "activated"]]) {
    const coming = Object.assign(new EventTarget(), { state });
    buckets.add("td-offline-shell-half");
    log.length = 0;
    registration = { [state]: coming, unregister: async () => log.push("unregister") };
    const clearing = forgetOffline();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(log, [], "nothing is deleted while it can still save");
    // Its last file lands just before it settles.
    buckets.add("td-offline-code-v1");
    coming.state = end;
    coming.dispatchEvent(new Event("statechange"));
    await clearing;
    assert.deepEqual(log, ["unregister", "delete", "delete"]);
    assert.deepEqual([...buckets], ["somebody-else"]);
  }

  buckets.add("td-offline-shell-old");
  registration = {
    active: { postMessage() { throw new DOMException("Replaced", "InvalidStateError"); } },
    unregister: t.mock.fn(),
  };
  await forgetOffline();
  assert.equal(registration.unregister.mock.callCount(), 1);
  assert.deepEqual([...buckets], ["somebody-else"]);
});
