// A cold Text to Speech download that the network drops, on a physical iPhone in Safari.
//
//   QA_IPHONE_UDID=<paired id> node scripts/qa-iphone-retry.mjs > receipt.json
//
// The page is https://tooldrawer.app/voice. Before the first tap, a few lines are put in front
// of the inference worker's own source: in the first worker the page starts, every request for
// a model file goes to an address that refuses the connection, so WebKit's own fetch rejects
// with its own network error. Later workers download normally. Nothing in the engine is
// patched and no error is made up: the engine sees what WebKit threw.
//
// IPHONE_RETRY_CODE picks the code that runs in the page:
//   production  the page as released (default)
//   branch      this checkout's built site code (npm run build:ui first), loaded into the same
//               tooldrawer.app page: the released page shell, the checkout's tools.js inline,
//               and every built chunk from a blob URL through an import map. Model files,
//               workers and reports resolve against tooldrawer.app as they do in production.
//
// The receipt holds labels and numbers only: no device name or id, no text, no media. It
// records the error name and WebKit's message (a fixed system string), what the page showed
// (its own fixed advice), the codes in its reports, how many workers ran, which model files each
// one asked for, and the saved WAV's levels. scripts/proof/proofs/ios-retry-device.mjs judges it.
//
// Env: QA_IPHONE_UDID (required), QA_SAFARIDRIVER_URL or QA_SAFARIDRIVER_PORT (default 51965),
// IPHONE_RETRY_OUT=<dir> (keep the WAV there), IPHONE_RETRY_SECOND_TAP=1 (after a failure,
// wait, then tap again), QA_RUN (the audit run id, else a new one).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isMain, readArgs } from "./args.mjs";
import { currentQaRun } from "./loop/qa-run.mjs";
import { bindPhone, verifyBuild } from "./iphone-target.mjs";
import { ORIGIN, openSession, productionRelease, startDriver } from "./iphone-safari.mjs";
import { CAPTURE, VOICE_TEXT, auditMark, backend, takeSave, wavStats, words } from "./qa-iphone-six.mjs";

// An address that refuses connections. Measured on the phone (iOS 27.0.1): a refused port, an
// unknown host, a timeout and an unroutable address all reject with TypeError "Load failed".
export const UNREACHABLE = "https://127.0.0.1:59999/unreachable.bin";
const CHANNEL = "td-retry-probe";
const COLD = 8 * 60000;
// After the page shows a failure, how long to wait for a recovery nobody asked for.
const SETTLE_MS = 45000;

// Put in front of the inference worker's source. A worker the page arms (one message, sent
// before the engine's own) sends every model request to UNREACHABLE. Others download normally.
export const WORKER_PRELUDE = `{
  const send = self.fetch.bind(self), bc = new BroadcastChannel(${JSON.stringify(CHANNEL)});
  const id = Math.random().toString(36).slice(2, 8);
  let forced = false, release;
  const dropped = new Promise(r => { release = r; });
  self.addEventListener("message", e => {
    const probe = e.data && e.data.__retryProbe;
    if (probe !== "arm" && probe !== "drop") return;
    e.stopImmediatePropagation();
    if (probe === "arm") { forced = true; bc.postMessage({ w: id, type: "armed" }); }
    if (probe === "drop" || e.data.drop) release();
  });
  bc.postMessage({ w: id, type: "start" });
  const file = u => { try { const x = new URL(u); return (x.host === "huggingface.co" ? "hf:" : "mirror:") + x.pathname.split("/").pop(); } catch { return "other"; } };
  self.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? input?.href ?? String(input);
    if (!/^https:\\/\\/(models\\.tooldrawer\\.app|huggingface\\.co)\\//.test(url)) return send(input, init);
    const was = forced, h0 = performance.now();
    // An armed worker holds its model requests until the page drops the network.
    if (was) await dropped;
    const t0 = performance.now(), held = Math.round(t0 - h0);
    try {
      const res = await send(was ? ${JSON.stringify(UNREACHABLE)} : input, init);
      bc.postMessage({ w: id, type: "fetch", file: file(url), forced: was, held, status: res.status, ms: Math.round(performance.now() - t0) });
      return res;
    } catch (e) {
      bc.postMessage({ w: id, type: "fetch", file: file(url), forced: was, held, error: String(e && e.name), message: String(e && e.message).slice(0, 80), ms: Math.round(performance.now() - t0) });
      throw e;
    }
  };
}
`;

// Installed in the page before any of the page's own scripts run: the prelude, the arm message
// for the first inference worker, a log of the workers' requests, and the label fields of every
// report the page sends.
export const PAGE_HOOK = `(() => {
  if (window.__retry) return;
  const rt = window.__retry = { workers: [], fetches: [], events: [], blobs: 0, constructed: [], armed: 0, page_model_fetches: 0 };
  const W = window.Worker;
  // "open": the first load fails at once. "tap": it waits for rt.drop(), called right after the tap.
  const when = window.__retryWhen === "tap" ? "tap" : "open";
  let armedWorker = null;
  rt.drop = () => { rt.dropped_at = Math.round(performance.now()); if (armedWorker) armedWorker.postMessage({ __retryProbe: "drop" }); return !!armedWorker; };
  window.Worker = class extends W {
    constructor(url, opts) {
      super(url, opts);
      const inference = !!opts && opts.name === "ToolDrawer inference";
      rt.constructed.push({ scheme: String(url).split(":")[0], inference, at: Math.round(performance.now()) });
      // Only the first inference worker of the visit is armed.
      if (inference && !rt.armed++) { armedWorker = this; this.postMessage({ __retryProbe: "arm", drop: when === "open" }); }
    }
  };
  const bc = new BroadcastChannel(${JSON.stringify(CHANNEL)});
  bc.onmessage = ({ data }) => {
    if (data.type === "start") rt.workers.push({ w: data.w, forced: false });
    else if (data.type === "armed") { const w = rt.workers.find(x => x.w === data.w); if (w) w.forced = true; else rt.workers.push({ w: data.w, forced: true }); }
    else rt.fetches.push(data);
  };
  const B = window.__retryBlob = window.Blob, prelude = ${JSON.stringify(WORKER_PRELUDE)};
  window.Blob = class extends B {
    constructor(parts = [], opts) {
      if (opts && opts.type === "text/javascript" && typeof parts[0] === "string" && parts[0].includes("onlyCachedModels")) {
        parts = [prelude, ...parts];
        rt.blobs++;
      }
      super(parts, opts);
    }
  };
  const KEEP = ["event", "action", "err_code", "err_name", "attempt", "fallback", "fallback_reason", "asset", "backend",
    "model_id", "mirror_fallback", "outcome", "status", "online"];
  const send = window.fetch;
  window.fetch = function (url, options) {
    const href = typeof url === "string" ? url : url && (url.url || url.href) || "";
    if (/^https:\\/\\/(models\\.tooldrawer\\.app|huggingface\\.co)\\//.test(href)) rt.page_model_fetches++;
    if (url === "/api/events") try {
      for (const e of JSON.parse(options.body)) rt.events.push({ ...Object.fromEntries(KEEP.filter(k => e[k] !== undefined).map(k => [k, e[k]])), after_tap: rt.tap_at != null });
    } catch {}
    return send.apply(this, arguments);
  };
})()`;

// ---- Loading this checkout's built site code into the released page.

// The built site code (npm run build:ui). src/worker/html.generated.js names the files; the code
// itself is in public/, where the Worker serves it from as static assets: tools.js and tools.css
// under public/static/<version>/ (STATIC_ASSETS), and every hashed chunk at public/<name>
// (CHUNK_PATHS). Every chunk is loaded, not only the voice page's, so a dynamic import the page
// makes later still gets the build's code.
export async function branchBuild(root) {
  const generated = join(root, "src/worker/html.generated.js");
  if (!existsSync(generated)) throw Error("no " + generated + ": run npm run build:ui first");
  const g = await import(pathToFileURL(generated).href + "?t=" + Date.now());
  const need = name => {
    if (g[name] == null) throw Error("src/worker/html.generated.js has no " + name + " export: the build layout changed, update branchBuild in scripts/qa-iphone-retry.mjs");
    return g[name];
  };
  const read = (path, what) => {
    const file = join(root, "public", path);
    if (!existsSync(file)) throw Error("the build names " + what + " " + path + " but public" + path + " is missing: run npm run build:ui");
    return readFileSync(file, "utf8");
  };
  const asset = route => {
    const a = need("STATIC_ASSETS")[route];
    if (!a?.file) throw Error("STATIC_ASSETS in src/worker/html.generated.js has no " + route);
    return read(a.file, route);
  };
  const paths = need("CHUNK_PATHS"), jsVersion = need("JS_VERSION"), tools = need("SITE_TOOL_CHUNKS");
  if (!Array.isArray(paths) || !paths.length) throw Error("CHUNK_PATHS in src/worker/html.generated.js is empty");
  // The chunks the voice page imports must be among them.
  for (const path of [...(tools.shared || []), ...(tools.voice || [])])
    if (!paths.includes(path)) throw Error("the voice page imports " + path + ", which CHUNK_PATHS does not list");
  if (!tools.voice?.length) throw Error("SITE_TOOL_CHUNKS in src/worker/html.generated.js lists no voice chunks");
  // A blob module has no base for "./chunk-x.js". Make each such name absolute, so it resolves
  // to a tooldrawer.app address the import map points back at the build's blob.
  const abs = src => src.replace(/(["'`])\.\/((?:chunk|panel|standalone|voice-engine|kokoro-local|moonshine-local)[\w.-]*\.js)\1/g,
    (_, q, name) => q + ORIGIN + "/" + name + q);
  const chunks = Object.fromEntries(paths.map(path => [path, abs(read(path, "chunk"))]));
  const js = asset("/tools.js");
  if (!js.includes("./chunk-")) throw Error("public" + need("STATIC_ASSETS")["/tools.js"].file + " imports no chunks: not the site entry");
  return { js, jsVersion, css: asset("/tools.css"), appBuild: need("APP_BUILD"), chunks };
}

// Open /voice with the hooks in place before any page script runs: start from a script-free
// tooldrawer.app document, install the hooks, then write the released /voice page into it. With a
// build, the page's tools.js is replaced by the build's, inline, and every chunk name resolves
// to a blob of the build through an import map; without one, the released tools.js loads as is.
export async function openVoice(s, qaRun, build, when) {
  await s.navigate((s.target?.origin ?? ORIGIN) + "/robots.txt?td_probe=audit&td_qa_run=" + qaRun);
  await s.js("return " + CAPTURE(qaRun));
  await s.js("window.__retryWhen = arguments[0]", [when]);
  await s.js("return " + PAGE_HOOK);
  const page = "/voice?td_probe=audit&td_qa_run=" + qaRun;
  const shell = await s.jsAsync(`fetch(arguments[0], { credentials: "same-origin", redirect: "error" }).then(r => r.text()).then(done, e => done("error: " + e))`, [page]);
  const script = /<script type="module" src="\/tools\.js\?v=([^"]+)"[^>]*><\/script>/;
  if (!script.test(shell)) throw Error("the released /voice page has no tools.js script");
  const out = { released_js: shell.match(script)[1], branch_js: build?.jsVersion ?? null };
  if (s.target && (build || out.released_js !== s.target.js)) throw Error("Unexpected candidate voice script");
  let html = shell;
  if (build) {
    await s.js("window.__src = {}");
    const SLICE = 400000;
    for (const [path, src] of Object.entries(build.chunks)) {
      for (let at = 0; at < src.length; at += SLICE)
        await s.js("window.__src[arguments[0]] = (window.__src[arguments[0]] || '') + arguments[1]", [path, src.slice(at, at + SLICE)]);
    }
    const sent = await s.js("return Object.values(window.__src).reduce((n, v) => n + v.length, 0)");
    const expected = Object.values(build.chunks).reduce((n, v) => n + v.length, 0);
    if (sent !== expected) throw Error("copied " + sent + " of " + expected + " chunk characters");
    // The inline module's base is the page, so its own "./chunk-*.js" imports resolve to
    // tooldrawer.app names, which the map points at the build's blobs, also where a released
    // chunk has the same name.
    const marker = "window.__tdBranch=" + JSON.stringify(build.jsVersion) + ";";
    html = shell
      .replace(/<link rel="modulepreload"[^>]*>/g, "")
      .replace(/<link rel="stylesheet" href="\/tools\.css\?v=[^"]+"[^>]*>/, () => "<style>" + build.css.replace(/<\/style/gi, "<\\/style") + "</style>")
      .replace(script, () => '<script type="importmap">__IMPORT_MAP__</script><script type="module">' +
        build.js.replace(/<\/script/gi, "<\\/script") + "\n" + marker + "</script>");
  }
  await s.js(`const html = arguments[0], page = arguments[1], imports = {};
    for (const [path, src] of Object.entries(window.__src || {})) imports[location.origin + path] = URL.createObjectURL(new window.__retryBlob([src], { type: "text/javascript" }));
    window.__src = null;
    history.replaceState(null, "", page);
    document.open();
    document.write(html.replace("__IMPORT_MAP__", () => JSON.stringify({ imports })));
    document.close();`, [html, page]);
  out.hooks_kept = await s.js("return !!window.__retry && !!window.__six");
  if (!out.hooks_kept) throw Error("the hooks did not survive writing the page");
  return out;
}

// ---- The run.

export async function runRetry(env = process.env, opts = {}) {
  const target = opts.target;
  const code = target ? "candidate" : env.IPHONE_RETRY_CODE || "production";
  const when = env.IPHONE_RETRY_WHEN || "tap";
  if (!["tap", "open"].includes(when)) throw Error("IPHONE_RETRY_WHEN is tap or open");
  if (!target && !["production", "branch"].includes(code)) throw Error("IPHONE_RETRY_CODE is production or branch");
  const build = code === "branch" ? await branchBuild(opts.root || process.cwd()) : null;
  const outDir = env.IPHONE_RETRY_OUT;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const qaRun = currentQaRun(env);
  const receipt = { v: 1, origin: target?.origin ?? ORIGIN, ...(target ? { private_candidate: target } : {}), code, when, qa_run: qaRun, unreachable: new URL(UNREACHABLE).host, release_before: target ? await verifyBuild(target, qaRun) : await productionRelease() };
  const driver = env.QA_SAFARIDRIVER_URL ? { url: env.QA_SAFARIDRIVER_URL, stop() {} }
    : await startDriver(Number(env.QA_SAFARIDRIVER_PORT) || 51965);
  let s;
  try {
    s = await openSession(driver.url, env.QA_IPHONE_UDID);
    bindPhone(s, target, qaRun);
    const caps = s.capabilities;
    receipt.device = { physical: caps["safari:useSimulator"] === false && String(caps.platformName).toLowerCase() === "ios",
      kind: caps["safari:deviceType"] || null, ios: caps["safari:platformVersion"] || null, safari: caps.browserVersion || null };
    receipt.audit = await auditMark(s, qaRun);
    // A cold start: no model in Cache Storage.
    receipt.cache = await s.jsAsync(`(async () => {
        const names = await caches.keys();
        for (const n of names) await caches.delete(n);
        return { deleted: names.length, left: (await caches.keys()).length };
      })().then(done, e => done({ error: String(e) }))`);
    receipt.injected = await openVoice(s, qaRun, build, when);
    await s.until(`document.readyState === "complete" && document.querySelector('main[data-panel="voice"]:not([hidden])')`, 60000);
    await s.until('document.querySelector("#v-editBtn") && document.querySelector("#v-wavBtn")', 30000);
    await s.verifyPage?.("voice");
    receipt.page = await s.js(`return { branch_marker: window.__tdBranch || null,
      production_code_requests: performance.getEntriesByType("resource").filter(e => /^https:\\/\\/tooldrawer\\.app\\/(tools|chunk-[\\w-]+|panel-[\\w-]+)\\.js/.test(e.name))
        .map(e => e.initiatorType + " " + e.name.split("/").pop().split("?")[0]),
      workers_before_tap: window.__retry.workers.length, blobs_before_tap: window.__retry.blobs }`);
    await s.js(`const edit = document.querySelector("#v-editBtn"), editor = document.querySelector("#v-editor");
      edit.click(); editor.value = arguments[0]; editor.dispatchEvent(new Event("input", { bubbles: true })); edit.click();`, [VOICE_TEXT]);

    // One tap on Save WAV. Then wait for a saved file or a shown failure.
    const t = performance.now();
    await s.click("#v-wavBtn");
    receipt.dropped = await s.js("window.__retry.tap_at = Math.round(performance.now()); return window.__retry.drop()");
    receipt.taps = 1;
    const settled = `window.__six.saves.length > 0 || (document.querySelector("#v-err") && !document.querySelector("#v-err").hidden)`;
    await s.until(settled, COLD, 500);
    const outcome = async () => s.js(`const err = document.querySelector("#v-err");
      return { saved: window.__six.saves.length, error_shown: !!err && !err.hidden, error_text: err && !err.hidden ? err.textContent.trim().slice(0, 200) : null }`);
    let first = await outcome();
    receipt.first = { ...first, ms: Math.round(performance.now() - t) };
    if (!first.saved) {
      // The page showed a failure. Does the voice come back without another tap?
      await s.until("window.__six.saves.length > 0", SETTLE_MS, 1000).catch(() => {});
      receipt.first.recovered_without_tap = (await outcome()).saved > 0;
      if (!receipt.first.recovered_without_tap && env.IPHONE_RETRY_SECOND_TAP === "1") {
        const before = await s.js("return window.__retry.workers.length");
        await s.click("#v-wavBtn");
        receipt.taps = 2;
        await s.until(`window.__six.saves.length > 0 || (window.__retry.workers.length > ${before} && !document.querySelector("#v-err").hidden)`, COLD, 1000).catch(() => {});
      }
    }
    const final = await outcome();
    receipt.final = final;
    if (final.saved) {
      const file = await takeSave(s, 0, 60000);
      receipt.wav = wavStats(file.bytes);
      receipt.words = words(VOICE_TEXT).length;
      if (outDir) writeFileSync(receipt.file = join(outDir, "voice-retry.wav"), file.bytes);
      receipt.ms_to_wav = Math.round(performance.now() - t);
    }
    receipt.backend = await backend(s);
    // Reports leave in batches. Give the last one a moment.
    await s.until(`window.__retry.events.some(e => e.event === "error" && e.action === "model_fetch")`, 30000, 1000).catch(() => {});
    const rt = await s.js("return JSON.parse(JSON.stringify(window.__retry))");
    receipt.workers = rt.workers.map(({ forced }) => ({ forced }));
    receipt.tap_at = rt.tap_at;
    receipt.dropped_at = rt.dropped_at;
    receipt.constructed = rt.constructed;
    receipt.prelude_blobs = rt.blobs;
    receipt.page_model_fetches = rt.page_model_fetches || 0;
    receipt.fetches = rt.fetches.map(f => ({ worker: rt.workers.findIndex(w => w.w === f.w), file: f.file, forced: f.forced,
      held: f.held, status: f.status ?? null, error: f.error ?? null, message: f.message ?? null, ms: f.ms }));
    receipt.events = rt.events.filter(e => e.event === "error" || e.event === "model_load" || /^voice/.test(e.event));
    await s.verifyPage?.("voice");
    receipt.reports = await s.js("return window.__six.reports");
  } finally {
    await s?.close();
    driver.stop();
  }
  receipt.release_after = target ? await verifyBuild(target, qaRun) : await productionRelease();
  return receipt;
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  runRetry().then(r => console.log(JSON.stringify(r, null, 2)), e => {
    console.error(String(e?.message || e).split("\n")[0]);
    process.exitCode = 1;
  });
}
