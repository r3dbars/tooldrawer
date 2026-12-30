// Regression tests for signed-in Claude and ChatGPT acceptance fixes:
// 1. Claude ui.domain hashes the exact registered MCP URL including query params.
// 2. copyResult() falls back to document.execCommand("copy") when async clipboard is blocked.
// 3. Clean Audio falls back to Web Audio PCM playback when host CSP blocks blob: media.
// 4. Background Remover passes Blobs (not blob: URLs) to workers.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const { default: worker } = await import("../src/worker/index.js");

const SITE = "https://tooldrawer.app";
const ctx = { waitUntil() {}, passThroughOnException() {} };

function sha32(url) {
  return createHash("sha256").update(url).digest("hex").slice(0, 32) + ".claudemcpcontent.com";
}

async function rpc(url, method, params = {}, headers = {}) {
  const res = await worker.fetch(new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), {}, ctx);
  assert.equal(res.status, 200);
  return res.json();
}

test("Claude ui.domain hashes the exact MCP URL including query parameters on /mcp and /mcp/claude", async () => {
  const bareUrl = SITE + "/mcp";
  const auditUrl = SITE + "/mcp?td_probe=audit&td_qa_run=abc123def4";
  const focusedBare = SITE + "/mcp/claude";
  const focusedAudit = SITE + "/mcp/claude?td_probe=audit&td_qa_run=abc123def4";
  const claudeHeaders = { "user-agent": "Claude-directory-QA" };

  const bareList = await rpc(bareUrl, "resources/list", {}, claudeHeaders);
  const auditList = await rpc(auditUrl, "resources/list", {}, claudeHeaders);
  assert.equal(bareList.result.resources[0]._meta.ui.domain, sha32(bareUrl));
  assert.equal(auditList.result.resources[0]._meta.ui.domain, sha32(auditUrl));
  assert.notEqual(bareList.result.resources[0]._meta.ui.domain, auditList.result.resources[0]._meta.ui.domain);

  const auditUri = auditList.result.resources[0].uri;
  const auditRead = await rpc(auditUrl, "resources/read", { uri: auditUri }, claudeHeaders);
  assert.equal(auditRead.result.contents[0]._meta.ui.domain, sha32(auditUrl));

  // Focused endpoint always uses Claude domain and also hashes query parameters.
  const focusedBareList = await rpc(focusedBare, "resources/list");
  const focusedAuditList = await rpc(focusedAudit, "resources/list");
  assert.equal(focusedBareList.result.resources[0]._meta.ui.domain, sha32(focusedBare));
  assert.equal(focusedAuditList.result.resources[0]._meta.ui.domain, sha32(focusedAudit));

  // OpenAI domain stays https://tooldrawer.app even when audit query params are present.
  const openaiAudit = await rpc(auditUrl, "resources/list", {}, { "user-agent": "openai-mcp/1.0" });
  assert.equal(openaiAudit.result.resources[0]._meta.ui.domain, SITE);
});

test("registered audit connectors keep only the probe and valid run on browser handoffs", async () => {
  const call = async (endpoint, name, args = {}) => {
    const { result } = await rpc(endpoint, "tools/call", { name, arguments: args });
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  };
  const marks = "?td_probe=audit&td_qa_run=abc123def4";
  for (const path of ["/mcp", "/mcp/claude"]) {
    const bare = SITE + path;
    const audit = bare + marks + "&td_parts=1&other=ignored";
    const route = path === "/mcp" ? SITE : SITE + "/claude";
    const home = path === "/mcp" ? SITE + "/tools" : route + "/home";
    const ordinary = await call(bare, "transcribe_audio");
    assert.equal(ordinary.webUrl, route + "/transcribe");
    const tagged = await call(audit, "transcribe_audio");
    // A separate browser gets no connector headers. Keep the signed run's precedence.
    for (const endpoint of [bare, bare + "?td_probe=audit&td_qa_run=zyx987wvu6&other=ignored"]) {
      const { result } = await rpc(endpoint, "tools/call", { name: "transcribe_audio", arguments: {} }, {
        "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": "abc123def4",
      });
      assert.deepEqual(result.structuredContent, tagged);
    }
    assert.deepEqual(tagged, { ...ordinary, webUrl: ordinary.webUrl + marks });
    assert.equal((await call(audit, "open_tool", { tool_id: "transcribe" })).webUrl, tagged.webUrl);
    assert.equal((await call(audit, "open_tool", { tool_id: "home" })).webUrl, home + marks);
    assert.equal((await call(audit, "open_tool", { tool_id: "missing" })).drawerUrl,
      path === "/mcp" ? SITE + "/" + marks + "#drawer" : home + marks);
    for (const args of [{}, { query: "transcribe a recording" }]) {
      const { readyNow } = await call(audit, "find_tool", args);
      assert.ok(readyNow.length);
      for (const t of readyNow) assert.equal(t.webUrl, route + "/" + t.id + marks);
      for (const t of (await call(bare, "find_tool", args)).readyNow) assert.equal(t.webUrl, route + "/" + t.id);
    }
    const missing = await call(audit, "find_tool", { query: "unrecognizedxyz" });
    assert.ok(missing.note.includes(path === "/mcp" ? SITE + "/" + marks + "#drawer" : home + marks));
    const next = bare + "?td_probe=audit&td_qa_run=not-a-run";
    assert.equal((await call(next, "transcribe_audio")).webUrl, ordinary.webUrl + "?td_probe=audit");
    assert.deepEqual(await call(bare + "?td_qa_run=abc123def4", "transcribe_audio"), ordinary);
    assert.deepEqual(await call(bare, "transcribe_audio"), ordinary);
  }
  const endpoint = SITE + "/mcp" + marks;
  const text = "North pier & station";
  for (const name of ["read_aloud", "open_tool"]) {
    const args = { text, voice: "bm_george", ...(name === "open_tool" && { tool_id: "voice" }) };
    const result = await call(endpoint, name, args);
    const link = new URL(result.webUrl);
    assert.equal(link.search, "?voice=bm_george&" + marks.slice(1));
    assert.equal(new URLSearchParams(link.hash.slice(1)).get("text"), text);
    assert.equal(result.text, text);
    // The query counts toward the 2,048-character ceiling too.
    const nearLimit = { ...args, text: "é".repeat(331) };
    assert.ok(new URL((await call(SITE + "/mcp", name, nearLimit)).webUrl).hash);
    const marked = await call(endpoint, name, nearLimit);
    assert.equal(new URL(marked.webUrl).hash, "");
    assert.match(marked.note, /Paste the script again/);
    const long = await call(endpoint, name, { ...args, text: "A".repeat(1201) });
    assert.equal(new URL(long.webUrl).hash, "");
    assert.match(long.note, /Paste the script again/);
  }
});

test("cutout passes Blobs rather than blob: URLs to infer()", () => {
  const vision = readFileSync(new URL("../src/tools/local-vision.js", import.meta.url), "utf8");
  assert.doesNotMatch(vision, /infer\(ctx,\s*"cutout",\s*url\)/);
  assert.match(vision, /infer\(ctx,\s*"cutout",\s*input\)/);
});

test("copyResult falls back to execCommand when async clipboard is blocked and throws only when both fail", async (t) => {
  const created = [];
  const origDoc = globalThis.document;
  const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let execResult = true;
  let copiedValue = null;

  globalThis.document = {
    activeElement: null,
    body: {
      append(el) { created.push(el); },
    },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        value: "",
        style: { setProperty() {} },
        attrs: {},
        removed: false,
        setAttribute(k, v) { this.attrs[k] = v; },
        focus() { document.activeElement = this; },
        select() { this.selected = true; },
        setSelectionRange(a, b) { this.range = [a, b]; },
        remove() { this.removed = true; if (document.activeElement === this) document.activeElement = null; },
      };
    },
    execCommand(cmd) {
      if (cmd === "copy" && execResult) {
        copiedValue = document.activeElement.value;
        return true;
      }
      return false;
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async () => { throw new DOMException("Permissions policy blocked", "NotAllowedError"); },
      },
    },
  });
  t.after(() => {
    globalThis.document = origDoc;
    if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
  });

  const { copyResult } = await import("../src/tools/controls.js");
  const { diagnosticLog } = await import("../src/ui/metrics.js");

  const mark1 = diagnosticLog().length;
  await copyResult("The kite is number 90.");
  assert.equal(copiedValue, "The kite is number 90.");
  assert.equal(created.at(-1).removed, true);
  const errs1 = diagnosticLog().slice(mark1).filter((e) => e.event === "error");
  assert.deepEqual(errs1, []);

  execResult = false;
  const mark2 = diagnosticLog().length;
  await assert.rejects(copyResult("Still blocked"), /Permissions policy blocked/);
  const errs2 = diagnosticLog().slice(mark2).filter((e) => e.event === "error");
  assert.equal(errs2.length, 1);

  execResult = true;
  // A modal opened while writeText was pending. The temporary field outside
  // it is inert, so Copy would act on the selection inside the dialog.
  const pending = Promise.withResolvers();
  navigator.clipboard.writeText = () => pending.promise;
  const attempt = copyResult("An earlier result");
  const field = { value: "Unrelated selection" };
  document.activeElement = field;
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { focus() {} });
  pending.reject(new DOMException("Permission refused", "NotAllowedError"));
  await assert.rejects(attempt, /Permission refused/);
  assert.equal(copiedValue, "The kite is number 90.");
  assert.equal(document.activeElement, field);
  assert.equal(created.at(-1).removed, true);
});

// Clean Audio Web Audio fallback test (isolated mock hooks for rnnoise).
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise-fallback" };
    if (specifier === "./verified-import.js") return { shortCircuit: true, url: "mock:verified-import-fb" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:verified-import-fb") {
      return { shortCircuit: true, format: "module", source: "export const deliveredImport = (model) => import(model.npm); export function forgetImport() {}" };
    }
    if (url === "mock:rnnoise-fallback") {
      return {
        shortCircuit: true,
        format: "module",
        source: `export const Rnnoise = { load: async () => ({ frameSize: 480, createDenoiseState: () => ({ processFrame(f) { for (let i = 0; i < f.length; i++) f[i] *= 0.6; return 1; }, destroy() {} }) }) };`,
      };
    }
    return nextLoad(url, context);
  },
});

test("Clean Audio falls back to Web Audio PCM playback when CSP blocks blob: media without reporting unsupported_format", async (t) => {
  class FakeNode {
    constructor(tag) {
      Object.assign(this, {
        tagName: tag.toUpperCase(), children: [], parentNode: null, style: { setProperty() {} }, dataset: {},
        attributes: {}, textContent: "", paused: true, ended: false, currentTime: 0,
        duration: NaN, playbackRate: 1, readyState: 0, error: null, isConnected: true, listeners: {},
      });
      this.classList = { add() {}, remove() {} };
    }
    get firstChild() { return this.children[0] ?? null; }
    get childElementCount() { return this.children.length; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    removeAttribute(k) { delete this.attributes[k]; if (k === "src") this._src = ""; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    dispatchEvent(event) {
      let stopped = false;
      event.stopImmediatePropagation = () => { stopped = true; };
      for (const fn of [...(this.listeners[event.type] || [])]) {
        if (stopped) break;
        fn(event);
      }
      return true;
    }
    append(...nodes) {
      for (const node of nodes) {
        node.remove?.();
        node.parentNode = this;
        this.children.push(node);
      }
    }
    insertBefore(node, ref) {
      node.remove?.();
      node.parentNode = this;
      const i = this.children.indexOf(ref);
      if (i < 0) this.children.push(node);
      else this.children.splice(i, 0, node);
    }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    pause() { this.paused = true; }
    play() { return Promise.reject(new DOMException("Blocked", "NotSupportedError")); }
    load() {}
  }

  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origAudioCtx = globalThis.AudioContext;
  const origOffline = globalThis.OfflineAudioContext;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  const contexts = [];
  class FakeAudioContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.destination = { kind: "dest" };
      this.sources = [];
      this.gains = [];
      this.buffers = [];
      contexts.push(this);
    }
    resume() { this.state = "running"; return Promise.resolve(); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
    createChannelSplitter() { return { connect() {} }; }
    createGain() {
      const g = {
        gain: {
          value: 0,
          calls: [],
          setValueAtTime(v, t) { this.value = v; this.calls.push(["set", v, t]); },
          setTargetAtTime(v, t) { this.value = v; this.calls.push(["target", v, t]); },
        },
        connect() {},
      };
      this.gains.push(g);
      return g;
    }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        copyToChannel(src, ch) { data[ch].set(src); },
        data,
      };
      this.buffers.push(buf);
      return buf;
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 1 },
        startedAt: null,
        stopped: false,
        onended: null,
        connect() {},
        disconnect() {},
        start(when, offset) { this.startedAt = { when, offset }; },
        stop() { this.stopped = true; },
      };
      this.sources.push(src);
      return src;
    }
  }

  globalThis.document = {
    createElement: (tag) => {
      const n = new FakeNode(tag);
      if (tag === "audio") {
        Object.defineProperty(n, "src", {
          get() { return this._src || ""; },
          set(v) { this._src = v; this.attributes.src = v; },
          configurable: true,
        });
      }
      return n;
    },
    createElementNS: (_, tag) => new FakeNode(tag),
    querySelector: () => null,
    getElementById: () => null,
    body: new FakeNode("body"),
  };
  globalThis.window = globalThis;
  globalThis.AudioContext = FakeAudioContext;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};

  const pcm = new Float32Array(48000 * 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.25 * Math.sin(i / 20);
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm });
    }
  };

  t.after(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.AudioContext = origAudioCtx;
    globalThis.OfflineAudioContext = origOffline;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
  });

  const { soundTool } = await import("../src/tools/sound.js");
  const { diagnosticLog } = await import("../src/ui/metrics.js");

  const cleanups = [];
  let shown = [];
  const controller = new AbortController();
  const mark = diagnosticLog().length;
  await soundTool({
    tool: { id: "clean-audio" },
    signal: controller.signal,
    status() {},
    measure() {},
    url: () => "blob:clean-test",
    show: (...nodes) => (shown = nodes),
    openLocal() {},
    cleanup: (fn) => cleanups.push(fn),
  }, new File([new Uint8Array(8)], "sample.wav"));

  const [compare, deck] = shown;
  const player = deck.children.find((c) => c.tagName === "AUDIO");
  assert.ok(player, "audio element mounted in deck");

  // Simulate ChatGPT CSP blocking blob: media with MEDIA_ERR_SRC_NOT_SUPPORTED (code 4).
  player.error = { code: 4, message: "MEDIA_ELEMENT_ERROR: Format error" };
  player.dispatchEvent(new Event("error"));

  // No unsupported_format playback error logged, AudioContext stays lazy, duration is populated.
  const playbackErrors = diagnosticLog().slice(mark).filter((e) => e.event === "error" && e.action === "playback");
  assert.deepEqual(playbackErrors, []);
  assert.equal(contexts.length, 0);
  assert.equal(player.duration, 2);
  assert.equal(player.dataset.stream, "1");

  // Play starts Web Audio directly from the 48 kHz samples.
  await player.play();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sources.length, 1);
  assert.equal(player.paused, false);
  assert.equal(contexts[0].gains[0].gain.value, 1);
  assert.equal(contexts[0].gains[1].gain.value, 0);

  // Switch to Original mid-playback: smoothly flips gains without restarting source.
  const [beforeBtn, afterBtn] = compare.children;
  beforeBtn.onclick();
  assert.equal(contexts[0].gains[0].gain.value, 0);
  assert.equal(contexts[0].gains[1].gain.value, 1);
  assert.equal(contexts[0].sources.length, 1);

  // Switch back to Cleaned.
  afterBtn.onclick();
  assert.equal(contexts[0].gains[0].gain.value, 1);
  assert.equal(contexts[0].gains[1].gain.value, 0);

  // Seek updates offset and restarts node at new position.
  player.currentTime = 1.25;
  assert.equal(contexts[0].sources.length, 2);
  assert.equal(contexts[0].sources[1].startedAt.offset, 1.25);

  // Pause and cleanup close AudioContext cleanly.
  player.pause();
  assert.equal(player.paused, true);
  for (const fn of cleanups) fn();
  assert.equal(contexts[0].state, "closed");
});
