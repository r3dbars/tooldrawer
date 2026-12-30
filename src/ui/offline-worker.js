// The website's service worker, served as /sw.js. It keeps this site's pages and code
// so a tool that is ready on the device opens without a connection.
//
// The network always goes first, so an online visit behaves as it did without this.
// A saved copy answers only when the network does not, or no longer has the file.
//
// It handles three kinds of address and leaves every other request alone: tool pages,
// the files of one build, and the public libraries in ../tools/offline-code.js. Usage
// reports, models, examples and anything with a method other than GET never pass
// through here. Pages are saved by path alone, because the rest of an address can hold
// somebody's words.
//
// Each build has its own bucket. A new one counts only once every file is in it and
// matches its SHA-256, so an install that stops halfway leaves the last one working.
// The build before stays too, for tabs still open on it and for a release that is
// taken back. Libraries sit in one bucket for all builds, by versioned address.
import { isOfflineCode, RUNTIME } from "../tools/offline-code.js";
import { stillSaved } from "./offline.js";

// scripts/build-html.mjs fills this in: { id, build, libraries, runtime, script, pages, files }.
const BUILD = __OFFLINE_BUILD__;
const PAGE_LINKS = Object.keys(BUILD.files).filter(url => url.startsWith("/tools.css?v=") || url.startsWith("/static/fonts/"));
const PREFIX = "td-offline-", SHELLS = PREFIX + "shell-", SHELL = SHELLS + BUILD.id, CODE = PREFIX + "code-v1";
const DONE = "/td-offline-complete", HASH = "x-td-sha256";
// An old shell must not reopen a generator preview after its route closes.
const offlinePage = path => path !== "/generate-image" && /^\/[a-z0-9-]+$/.test(path);
const FILE = /^\/(?:(?:chunk|edit-video-local|media-tools-local)-[\w-]+\.js|tools\.(?:js|css)|guides\.js|static\/[0-9a-f]+\/guides\/[\w-]+\.json|static\/fonts\/[\w-]+-[0-9a-f]{12}\.woff2|fonts\/[\w-]+\.woff2)$/;
const origin = self.location.origin;

async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
}

// video-runtime.js serves today's bytes even for another build's URL. Only that
// route uses no-cache to signal a mismatch. Older workers may have saved one.
function staleRuntime(address, response) {
  if (!/\bno-(?:cache|store)\b/i.test(response.headers.get("cache-control") ?? "")) return false;
  const url = new URL(address, origin);
  return url.origin === origin && RUNTIME.test(url.pathname);
}

// Minification can leave a valid, imported module with no statements. Only
// accept zero bytes for a chunk whose build manifest pins that exact body.
function validBody(address, bytes, hash) {
  if (bytes.byteLength) return true;
  const url = new URL(address, origin);
  return url.origin === origin && !url.search && /^\/chunk-[\w-]+\.js$/.test(url.pathname) && BUILD.files[url.pathname] === hash;
}

// A saved file, checked against the hash it was saved with. A damaged one is deleted.
async function read(cache, address, wanted) {
  const hit = await cache.match(address, { ignoreVary: true });
  if (!hit) return;
  const bytes = await hit.arrayBuffer().catch(() => null), hash = hit.headers.get(HASH);
  if (bytes && hash && validBody(address, bytes, hash) && !staleRuntime(address, hit) &&
      (!wanted || wanted === hash) && await digest(bytes) === hash) return new Response(bytes, { headers: hit.headers });
  await cache.delete(address, { ignoreVary: true });
}

async function write(cache, address, bytes, from, hash) {
  const headers = new Headers(from);
  // The body is already unpacked, and one copy answers however it is asked for.
  for (const name of ["content-encoding", "content-length", "vary", "set-cookie"]) headers.delete(name);
  headers.set(HASH, hash);
  await cache.put(address, new Response(bytes, { headers }));
}

const missing = status => Object.assign(Error("HTTP " + status), { missing: status === 404 });

// Save one file. The browser's own copy is used first, so a file this visit already
// loaded is not downloaded again. A copy with the wrong bytes is asked for once more.
async function save(cache, address, wanted) {
  for (const mode of ["default", "reload"]) {
    const response = await fetch(address, { cache: mode, credentials: "omit" });
    if (response.status !== 200 || response.redirected) throw missing(response.status);
    if (staleRuntime(address, response)) throw Error("Video runtime is from another build");
    const bytes = await response.arrayBuffer(), hash = await digest(bytes);
    if (validBody(address, bytes, hash) && (!wanted || wanted === hash)) return write(cache, address, bytes, response.headers, hash);
  }
  throw Error("Wrong bytes for " + new URL(address, origin).pathname);
}

async function savePage(cache, path) {
  const response = await fetch(path, { cache: "no-cache", credentials: "omit", headers: { accept: "text/html" } });
  if (response.status !== 200 || response.redirected) throw missing(response.status);
  const bytes = await response.arrayBuffer();
  // A font update can change both links without changing the script.
  const html = new TextDecoder().decode(bytes);
  if (!html.includes(`src="${BUILD.script}"`) || PAGE_LINKS.some(url => !html.includes(`href="${url}"`))) {
    throw Error("Page is from another build");
  }
  if (!html.includes('id="drawerList"') || !html.includes('id="tool-panels"') || !html.includes("</html>")) throw Error("Incomplete tool page");
  await write(cache, path, bytes, response.headers, await digest(bytes));
}

async function each(items, work) {
  const list = [...items];
  await Promise.all(Array.from({ length: 6 }, async () => { while (list.length) await work(list.shift()); }));
}

// Finished buckets, newest first.
async function shells() {
  const found = [];
  for (const name of await caches.keys()) {
    if (!name.startsWith(SHELLS)) continue;
    const mark = await (await caches.match(DONE, { cacheName: name }))?.json().catch(() => null);
    if (mark) found.push({ name, ...mark });
  }
  return found.sort((a, b) => b.at - a.at);
}

async function saveShell(cache, code) {
  const others = [], pages = new Set(BUILD.pages);
  for (const { name } of await shells()) if (name !== SHELL) others.push(await caches.open(name));
  // Task pages somebody opened, such as /lecture-notes, come along to the new build.
  for (const old of others) for (const { url } of await old.keys()) {
    const path = new URL(url).pathname;
    if (path !== DONE && offlinePage(path)) pages.add(path);
  }
  await each(Object.entries(BUILD.files), async ([address, hash]) => {
    if (await read(cache, address, hash)) return;
    for (const old of others) {
      const same = await read(old, address);
      if (same?.headers.get(HASH) === hash) return cache.put(address, same);
    }
    await save(cache, address, hash);
  });
  await each(pages, async path => {
    if (await read(cache, path)) return;
    await savePage(cache, path).catch(error => { if (!error.missing || BUILD.pages.includes(path)) throw error; });
  });
  // A video tool's worker changes with the build. Bring the ones in use up to date.
  const runtime = new Set();
  for (const { url } of await code.keys()) {
    const { origin: source, pathname } = new URL(url);
    // Skip retired files. A missing file still shipped by this build must stop the update.
    if (source !== origin || !RUNTIME.test(pathname) || !BUILD.runtime.includes(pathname.split("/").pop())) continue;
    runtime.add(pathname + "?v=" + (/worker\.js$/.test(pathname) ? BUILD.build : BUILD.libraries));
  }
  await each(runtime, async address => {
    if (!await read(code, address)) await save(code, address);
  });
  await cache.put(DONE, Response.json({ at: Date.now(), build: BUILD.build, libraries: BUILD.libraries }));
}

// Before installing, discard abandoned attempts but keep every working build
// and this attempt's progress. Retire older builds only after activation.
async function tidy(installing = false) {
  const others = (await shells()).filter(s => s.name !== SHELL);
  const kept = installing ? others : others.slice(0, 1);
  const names = new Set([SHELL, ...kept.map(s => s.name)]);
  for (const name of await caches.keys()) if (name.startsWith(SHELLS) && !names.has(name)) await caches.delete(name);
  const versions = new Set([BUILD, ...kept].flatMap(s => ["?v=" + s.build, "?v=" + s.libraries]));
  // Opening a bucket makes one, and Clear cache may just have deleted it.
  if (!await caches.has(CODE)) return;
  const code = await caches.open(CODE);
  for (const request of await code.keys()) {
    const url = new URL(request.url);
    const obsolete = url.origin === origin && RUNTIME.test(url.pathname) && !versions.has(url.search);
    if (obsolete || (!installing && !isOfflineCode(request.url, origin))) await code.delete(request);
  }
}

async function keep({ keep: list, page, model }) {
  // A late keep after Clear cache must not start a shell. Chrome can reuse
  // this worker without another install when a tab saves a model again.
  if (!await caches.match(DONE, { cacheName: SHELL }) && !await stillSaved(model)) return;
  // Keep both handles across slow fetches. Reopening by name could recreate
  // a bucket deleted while the network was busy.
  const [cache, code] = await Promise.all([caches.open(SHELL), caches.open(CODE)]);
  const restoring = !await cache.match(DONE);
  if (restoring && !await stillSaved(model)) return;
  await saveShell(cache, code);
  // Reusing the registration skips activate too. A tab opened while it was
  // unregistered still needs a controller before it can go offline.
  if (restoring) await self.clients.claim();
  if (typeof page === "string" && offlinePage(page)) await savePage(cache, page).catch(() => {});
  await each((Array.isArray(list) ? list : []).filter(address => typeof address === "string" && isOfflineCode(address, origin)).slice(0, 200), async address => {
    // Transformers.js keeps its own copy of the runtime and reads that one.
    if (await caches.match(address, { cacheName: "transformers-cache" })) return;
    if (!await read(code, address)) await save(code, address).catch(() => {});
  });
}

async function forget() {
  for (const name of await caches.keys()) if (name.startsWith(PREFIX)) await caches.delete(name);
}

async function saved(address) {
  // Prefer the controlling build only if it is complete.
  const complete = (await shells()).map(s => s.name);
  const names = complete.filter(name => name !== SHELL);
  if (complete.includes(SHELL)) names.unshift(SHELL);
  for (const name of [...names, CODE]) {
    if (!await caches.has(name)) continue;
    const hit = await read(await caches.open(name), address);
    if (hit) return hit;
  }
}

async function answerPage(event, path) {
  try { return await event.preloadResponse || await fetch(event.request); }
  catch (error) {
    const page = await saved(path).catch(() => null);
    if (page) return page;
    throw error;
  }
}

async function answerFile(request) {
  let response, failed;
  try { response = await fetch(request); } catch (error) { failed = error; }
  // After a release the site answers an older build's address with 404, or with
  // today's file marked no-store (no-cache for the video runtime).
  const noStore = response?.ok && /no-store/i.test(response.headers.get("cache-control") ?? "");
  const stale = response?.ok && staleRuntime(request.url, response);
  if (response?.ok && !noStore && !stale) return response;
  const copy = await saved(request.url).catch(() => null);
  if (copy) return copy;
  if (failed) throw failed;
  // A successful response here can still be a different release's executable.
  // Without the requested version, let the caller handle a missing file.
  const url = new URL(request.url);
  if (stale || (noStore && url.origin === origin && FILE.test(url.pathname) && url.searchParams.has("v"))) {
    return new Response(null, { status: 404 });
  }
  return response;
}

// One at a time, so a page's request never meets an install halfway.
let turn = Promise.resolve();
const inTurn = work => (turn = turn.catch(() => {}).then(work));

// register() exposes the installer only after the script downloads. A page
// that cleared its model or closed in the meantime cannot start a new copy.
let confirmInstall;
const requestedModel = new Promise(resolve => { confirmInstall = resolve; });

self.addEventListener("install", event => event.waitUntil(inTurn(async () => {
  if (!self.registration.active && self.location.search !== "?manual") {
    const timer = setTimeout(() => confirmInstall(null), 3000);
    const model = await requestedModel;
    clearTimeout(timer);
    if (!await stillSaved(model)) throw Error("Offline save cancelled");
  }
  await tidy(true);
  // A legacy tab can revive its registration after Clear cache. Automatic
  // updates may carry forward a complete shell, never a cleared or partial
  // one. A fresh registration can still explicitly install without a model.
  if (!self.registration.active || (await shells()).length) {
    const [cache, code] = await Promise.all([caches.open(SHELL), caches.open(CODE)]);
    await saveShell(cache, code);
  }
  await self.skipWaiting();
})));
self.addEventListener("activate", event => event.waitUntil((async () => {
  // Online, the page is asked for while this worker is still starting.
  await self.registration.navigationPreload?.enable().catch(() => {});
  await inTurn(tidy);
  await self.clients.claim();
})()));
self.addEventListener("message", event => {
  const { data, ports } = event;
  if (data?.installModel !== undefined) confirmInstall(data.installModel);
  if (data?.keep) event.waitUntil(inTurn(() => keep(data)).catch(() => {}));
  if (data?.forget) event.waitUntil(inTurn(forget).catch(() => {}).then(() => ports[0]?.postMessage(true)));
});
self.addEventListener("fetch", event => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== "GET" || request.headers.has("range")) return;
  if (request.mode === "navigate") {
    if (url.origin === origin && offlinePage(url.pathname)) event.respondWith(answerPage(event, url.pathname));
  } else if ((url.origin === origin && FILE.test(url.pathname)) || isOfflineCode(request.url, origin)) event.respondWith(answerFile(request));
});
