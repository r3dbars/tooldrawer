import test from "node:test";
import assert from "node:assert/strict";
import { Script } from "node:vm";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { websiteApps } from "../src/website.js";
import { pageData } from "../src/guides.js";
import { injectAppRouteMeta } from "../src/worker/pages.js";
import * as generated from "../src/worker/html.generated.js";
import { withBuildFiles } from "./build-output.mjs";
import worker from "../src/worker/index.js";
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_PARAM,
  CHUNK_RELOAD_WINDOW_MS,
  isChunkLoadError,
  buildReloadUrl,
  canAutoReload,
  tryChunkReload,
  clearChunkReloadGuard,
  manualChunkReload,
  renderChunkRecovery,
} from "../src/ui/chunk-recovery.js";

const { STANDALONE_HTML, UI_HTML, DIRECTORY_HTML } = withBuildFiles(generated);
const ORIGIN = "https://tooldrawer.app";
const LIVE_TOOLS = TOOLS_CATALOG.filter((t) => t.status === "live");

function makeFakeWin({ href = `${ORIGIN}/transcribe`, isTop = true, storage, throwStorage = false, throwHistory = false } = {}) {
  const state = {
    href,
    reloaded: 0,
    replaced: [],
    historyReplaced: [],
  };
  const loc = {
    get href() { return state.href; },
    get protocol() { return new URL(state.href).protocol; },
    get pathname() { return new URL(state.href).pathname; },
    get search() { return new URL(state.href).search; },
    get hash() { return new URL(state.href).hash; },
    replace(next) {
      state.replaced.push(next);
      state.href = next;
    },
    reload() {
      state.reloaded++;
    },
  };
  const win = {
    location: loc,
    history: {
      state: null,
      replaceState(_s, _t, next) {
        if (throwHistory) throw new DOMException("Blocked", "SecurityError");
        state.historyReplaced.push(next);
        state.href = new URL(next, state.href).href;
      },
    },
  };
  win.self = win;
  win.top = isTop ? win : {};
  if (throwStorage) {
    Object.defineProperty(win, "sessionStorage", {
      get() {
        throw new DOMException("Storage disabled", "SecurityError");
      },
    });
  } else if (storage !== undefined) {
    win.sessionStorage = storage;
  }
  return { win, state };
}

function makeMemoryStorage({ throwOnRead = false, throwOnWrite = false } = {}) {
  const map = new Map();
  return {
    map,
    getItem(k) {
      if (throwOnRead) throw new DOMException("Read blocked", "SecurityError");
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (throwOnWrite) throw new DOMException("Write blocked", "SecurityError");
      map.set(k, String(v));
    },
    removeItem(k) {
      if (throwOnWrite) throw new DOMException("Remove blocked", "SecurityError");
      map.delete(k);
    },
  };
}

function makeFakeDoc() {
  function node(tag) {
    const listeners = {};
    const el = {
      tag,
      className: "",
      textContent: "",
      type: "",
      attributes: {},
      children: [],
      parent: null,
      setAttribute(k, v) { this.attributes[k] = v; },
      getAttribute(k) { return this.attributes[k]; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      click() { for (const fn of listeners.click || []) fn(); },
      append(...nodes) {
        for (const n of nodes) {
          n.parent = el;
          el.children.push(n);
        }
      },
      prepend(...nodes) {
        for (let i = nodes.length - 1; i >= 0; i--) {
          nodes[i].parent = el;
          el.children.unshift(nodes[i]);
        }
      },
      remove() {
        if (!el.parent) return;
        const idx = el.parent.children.indexOf(el);
        if (idx !== -1) el.parent.children.splice(idx, 1);
        el.parent = null;
      },
      querySelectorAll(sel) {
        const cls = sel.startsWith(".") ? sel.slice(1) : sel;
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (c.className.split(/\s+/).includes(cls)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  }
  return { createElement: node };
}

test("SSR standalone routes render each tool's real title, heading, and switcher label (never default Text to Speech on non-voice routes)", async () => {
  assert.equal(LIVE_TOOLS.length, 5);
  for (const tool of LIVE_TOOLS) {
    const expectedName = websiteApps[tool.id] || tool.name;
    const expectedTitle = pageData(tool.id, ORIGIN).title;
    const res = await worker.fetch(new Request(`${ORIGIN}${tool.path}`), {});
    assert.equal(res.status, 200, tool.path);
    const html = await res.text();

    const escTitle = expectedTitle.replaceAll("\u2014", " - ").replaceAll("&", "&amp;");
    const escName = expectedName.replaceAll("\u2014", " - ").replaceAll("&", "&amp;");

    assert.ok(html.includes(`<title>${escTitle}</title>`), `${tool.path} title`);
    assert.ok(html.includes(`<h1>${escName}</h1>`), `${tool.path} h1`);
    assert.ok(
      html.includes(`<span class="sw-name" id="toolSwitchName">${escName}</span>`),
      `${tool.path} toolSwitchName`
    );
    assert.ok(
      html.includes(`aria-label="Switch tool. ${escName} is open."`),
      `${tool.path} toolSwitch aria-label`
    );
    if (tool.id !== "voice") {
      assert.doesNotMatch(
        html,
        /<span class="sw-name" id="toolSwitchName">Text to Speech<\/span>/,
        `${tool.path} must not default toolSwitchName to Text to Speech`
      );
      assert.doesNotMatch(
        html,
        /aria-label="Switch tool\. Text to Speech is open\."/,
        `${tool.path} must not default toolSwitch aria-label to Text to Speech`
      );
    }
  }
});

test("injectAppRouteMeta slow path also replaces switcher labels accurately", () => {
  const conflictTpl =
    `<body><title>X</title><meta name="description" content="Y">` +
    `<div class="intro" id="intro" hidden><h1></h1><p></p></div>` +
    `<button id="toolSwitch" aria-label="Switch tool. Text to Speech is open."><span class="sw-name" id="toolSwitchName">Text to Speech</span></button>` +
    `<!--TOOL_GUIDE--></body>`;
  const out = injectAppRouteMeta(conflictTpl, "/transcribe", ORIGIN);
  assert.ok(out.includes("<h1>Speech to Text</h1>"));
  assert.ok(out.includes('aria-label="Switch tool. Speech to Text is open."'));
  assert.ok(out.includes('<span class="sw-name" id="toolSwitchName">Speech to Text</span>'));
  assert.doesNotMatch(out, /Text to Speech/);
});

test("embedded chat HTML and homepage stay clean and standalone HTML has a valid inline boot-fail guard", async () => {
  // Embedded chat cards keep default switcher markup and have no external scripts or __tdBootFail.
  for (const [name, html] of [["UI_HTML", UI_HTML], ["DIRECTORY_HTML", DIRECTORY_HTML]]) {
    assert.ok(html.includes('<span class="sw-name" id="toolSwitchName">Text to Speech</span>'), name);
    assert.ok(!html.includes("__tdBootFail"), `${name} should not include standalone boot-fail script`);
  }

  // Homepage still returns 200 without broken placeholders.
  const homeRes = await worker.fetch(new Request(`${ORIGIN}/`), {});
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.ok(homeHtml.includes("ToolDrawer"));
  assert.ok(!homeHtml.includes("__tdBootFail"));

  // Standalone HTML contains valid JS for __tdBootFail and hooks it to tools.js onerror.
  const match = STANDALONE_HTML.match(/<script>(window\.__tdBootFail=[\s\S]*?)<\/script><script type="module" src="\/tools\.js\?v=[^"]+" onerror="__tdBootFail\(\)"><\/script>/);
  assert.ok(match, "STANDALONE_HTML missing __tdBootFail script and onerror hook");
  new Script(match[1]);
});

test("isChunkLoadError identifies browser dynamic import failures and ignores other errors", () => {
  for (const msg of [
    "Failed to fetch dynamically imported module: https://tooldrawer.app/chunk-abc.js",
    "Importing a module script failed.",
    "error loading dynamically imported module: https://tooldrawer.app/chunk-abc.js",
    "Failed to load module script",
  ]) {
    assert.equal(isChunkLoadError(new TypeError(msg)), true, msg);
  }
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isChunkLoadError(new DOMException("Blocked", "SecurityError")), false);
  assert.equal(isChunkLoadError(null), false);
});

test("tryChunkReload triggers a single guarded reload and prevents reload loops", () => {
  const err = new TypeError("Importing a module script failed.");
  const storage = makeMemoryStorage();
  const { win, state } = makeFakeWin({ href: `${ORIGIN}/transcribe#section`, storage });
  const nav = { onLine: true };

  // First failure triggers one guarded reload and writes timestamp.
  const first = tryChunkReload(err, { embedded: false, win, nav, now: 100_000 });
  assert.equal(first, true);
  assert.equal(state.replaced.length, 1);
  assert.equal(state.href, `${ORIGIN}/transcribe?${CHUNK_RELOAD_PARAM}=1#section`);
  assert.equal(storage.getItem(CHUNK_RELOAD_KEY), "100000");

  // Second failure on reloaded URL is blocked by both query guard and storage guard.
  const second = tryChunkReload(err, { embedded: false, win, nav, now: 101_000 });
  assert.equal(second, false);
  assert.equal(state.replaced.length, 1);

  // Even if query param is removed, recent sessionStorage guard still blocks within window.
  state.href = `${ORIGIN}/transcribe`;
  const third = tryChunkReload(err, { embedded: false, win, nav, now: 100_000 + CHUNK_RELOAD_WINDOW_MS - 1 });
  assert.equal(third, false);

  // Once window expires, a new deploy failure can recover again.
  const fourth = tryChunkReload(err, { embedded: false, win, nav, now: 100_000 + CHUNK_RELOAD_WINDOW_MS });
  assert.equal(fourth, true);
  assert.equal(state.replaced.length, 2);
});

test("tryChunkReload handles throwing/restricted sessionStorage without looping", () => {
  const err = new TypeError("Importing a module script failed.");
  const nav = { onLine: true };

  // sessionStorage getter throws SecurityError.
  const { win, state } = makeFakeWin({ href: `${ORIGIN}/cutout?foo=bar`, throwStorage: true });
  assert.equal(tryChunkReload(err, { embedded: false, win, nav, now: 200_000 }), true);
  assert.equal(state.href, `${ORIGIN}/cutout?foo=bar&${CHUNK_RELOAD_PARAM}=1`);
  // Second attempt sees td_reload=1 and does NOT loop.
  assert.equal(tryChunkReload(err, { embedded: false, win, nav, now: 200_500 }), false);
  assert.equal(state.replaced.length, 1);

  // sessionStorage methods throw on read and write.
  const badStorage = makeMemoryStorage({ throwOnRead: true, throwOnWrite: true });
  const case2 = makeFakeWin({ href: `${ORIGIN}/upscale`, storage: badStorage });
  assert.equal(tryChunkReload(err, { embedded: false, win: case2.win, nav, now: 200_000 }), true);
  assert.equal(case2.state.href, `${ORIGIN}/upscale?${CHUNK_RELOAD_PARAM}=1`);
  assert.equal(tryChunkReload(err, { embedded: false, win: case2.win, nav, now: 200_500 }), false);
});

test("tryChunkReload never reloads or touches storage in embedded, framed, offline, or non-HTTP contexts", () => {
  const err = new TypeError("Importing a module script failed.");
  let storageTouched = false;
  const spyStorage = {
    getItem() { storageTouched = true; return null; },
    setItem() { storageTouched = true; },
    removeItem() { storageTouched = true; },
  };

  // Embedded card: never reloads and never touches sessionStorage.
  const emb = makeFakeWin({ href: `${ORIGIN}/transcribe`, storage: spyStorage });
  assert.equal(tryChunkReload(err, { embedded: true, win: emb.win, nav: { onLine: true } }), false);
  assert.equal(storageTouched, false);
  clearChunkReloadGuard({ embedded: true, win: emb.win });
  assert.equal(storageTouched, false);

  // Framed (self !== top): never auto-reloads.
  const framed = makeFakeWin({ href: `${ORIGIN}/transcribe`, isTop: false, storage: spyStorage });
  assert.equal(tryChunkReload(err, { embedded: false, win: framed.win, nav: { onLine: true } }), false);

  // Offline: never auto-reloads.
  const offline = makeFakeWin({ href: `${ORIGIN}/transcribe`, storage: spyStorage });
  assert.equal(tryChunkReload(err, { embedded: false, win: offline.win, nav: { onLine: false } }), false);

  // Non-HTTP protocol (about:srcdoc / file:).
  assert.equal(canAutoReload({ embedded: false, href: "about:srcdoc", protocol: "about:", isTop: true, online: true }), false);

  // Non-chunk error: never auto-reloads.
  assert.equal(tryChunkReload(new Error("Unrelated bug"), { embedded: false, win: offline.win, nav: { onLine: true } }), false);
});

test("clearChunkReloadGuard leaves normal loads untouched and cleans td_reload after recovery", () => {
  const storage = makeMemoryStorage();
  const normal = makeFakeWin({ href: `${ORIGIN}/transcribe?a=1`, storage });
  clearChunkReloadGuard({ embedded: false, win: normal.win });
  assert.equal(normal.state.historyReplaced.length, 0);
  assert.equal(storage.map.size, 0);

  storage.setItem(CHUNK_RELOAD_KEY, "12345");
  const recovered = makeFakeWin({ href: `${ORIGIN}/transcribe?a=1&${CHUNK_RELOAD_PARAM}=1#top`, storage });
  clearChunkReloadGuard({ embedded: false, win: recovered.win });
  assert.deepEqual(recovered.state.historyReplaced, ["/transcribe?a=1#top"]);
  assert.equal(recovered.state.href, `${ORIGIN}/transcribe?a=1#top`);
  assert.equal(storage.getItem(CHUNK_RELOAD_KEY), null);
});

test("manualChunkReload clears guard, strips td_reload, and supports switching target pathname", () => {
  const storage = makeMemoryStorage();
  storage.setItem(CHUNK_RELOAD_KEY, "12345");

  const { win, state } = makeFakeWin({ href: `${ORIGIN}/transcribe?${CHUNK_RELOAD_PARAM}=1`, storage });
  manualChunkReload({ win });
  assert.equal(storage.getItem(CHUNK_RELOAD_KEY), null);
  assert.equal(state.href, `${ORIGIN}/transcribe`);
  assert.equal(state.replaced.length, 1);

  // Clean URL reloads directly.
  manualChunkReload({ win });
  assert.equal(state.reloaded, 1);

  // Switching to a different tool path navigates cleanly to that path.
  assert.equal(buildReloadUrl(`${ORIGIN}/voice#draft`, { addGuard: false, pathname: "/transcribe" }), `${ORIGIN}/transcribe`);
  manualChunkReload({ pathname: "/cutout", win });
  assert.equal(state.href, `${ORIGIN}/cutout`);
});

test("renderChunkRecovery builds accessible recovery UI, deduplicates alerts, and wires actions", () => {
  const doc = makeFakeDoc();
  const container = doc.createElement("div");
  const { win, state } = makeFakeWin({ href: `${ORIGIN}/transcribe?${CHUNK_RELOAD_PARAM}=1` });

  // Standalone boot failure UI.
  const box = renderChunkRecovery(container, { toolLabel: "Speech to Text", win, doc });
  assert.equal(box.getAttribute("role"), "alert");
  assert.match(box.className, /\btd-recovery\b/);
  assert.equal(box.children[0].textContent, "Couldn\u2019t load Speech to Text");
  assert.equal(box.children[2].textContent, "Reload");
  box.children[2].click();
  assert.equal(state.href, `${ORIGIN}/transcribe`);

  // Deduplicates instead of stacking.
  renderChunkRecovery(container, { toolLabel: "Speech to Text", offline: true, win, doc });
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].children[0].textContent, "You\u2019re offline");

  // Switching mode offers Reload + Stay here, and prepends above existing panel.
  const existingPanel = doc.createElement("main");
  container.append(existingPanel);
  let dismissed = false;
  const banner = renderChunkRecovery(container, {
    toolLabel: "Background Remover",
    switching: true,
    targetPath: "/cutout",
    onDismiss: () => { dismissed = true; banner.remove(); },
    prepend: true,
    win,
    doc,
  });
  assert.equal(container.children[0], banner);
  assert.equal(container.children[1], existingPanel);
  assert.equal(banner.children[3].textContent, "Stay here");
  banner.children[3].click();
  assert.equal(dismissed, true);
  assert.equal(container.children.length, 1);

  // Embedded non-HTTP host offers Try again calling onRetry.
  let retried = 0;
  const embBox = renderChunkRecovery(container, {
    toolLabel: "Speech to Text",
    embedded: true,
    canReload: false,
    onRetry: () => { retried++; },
    win,
    doc,
  });
  assert.equal(embBox.children[2].textContent, "Try again");
  embBox.children[2].click();
  assert.equal(retried, 1);
});
