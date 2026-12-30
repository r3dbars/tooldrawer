// Shared offline QA harness for Identify Speakers integration, unsaved-edits,
// and telemetry tests. Drives the real studio.js, identify-speakers.js,
// controls.js, host-download.js, worker-load.js, and metrics.js over a
// lightweight DOM without touching network, model weights, or audio hardware.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DRAWERS } from "../../../src/tools/drawers.js";
import { Element } from "../../helpers.mjs";

export const fake = (globalThis.identifySpeakersFakes ??= {});

let hooksRegistered = false;
export function installIdentifySpeakersHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    resolve(spec, context, next) {
      if (
        /\/identify-speakers\.js$/.test(context.parentURL) &&
        spec === "./identify-speakers/player.js"
      ) {
        return {
          shortCircuit: true,
          format: "module",
          url:
            "data:text/javascript," +
            encodeURIComponent(`
              export const MAX_MEDIA_FILE_BYTES = 500 * 1024 * 1024;
              export const CHAT_CONTEXT_MAX_TURNS = 40;
              export const TRANSCRIPT_TYPES = new Set(["application/json", "text/vtt", "application/x-subrip", "text/plain"]);
              export const isTranscriptFile = (f) => /\\.(json|srt|vtt)$/i.test(f?.name || "");
              export const splitDroppedFiles = (files) => ({
                mediaFile: files.find((f) => !isTranscriptFile(f)) || null,
                transcriptFile: files.find((f) => isTranscriptFile(f)) || null,
              });
              export const formatDurationShort = (s) => Math.round(s) + "s";
              export const buildChatContextPayload = (...args) =>
                globalThis.identifySpeakersFakes.buildChatContextPayload
                  ? globalThis.identifySpeakersFakes.buildChatContextPayload(...args)
                  : { summary: "ok", structured: {} };
              export const installPcmFallbackPlayer = (...args) =>
                globalThis.identifySpeakersFakes.installPcmFallbackPlayer
                  ? globalThis.identifySpeakersFakes.installPcmFallbackPlayer(...args)
                  : false;
              export const decodeMediaTo16k = (...args) => globalThis.identifySpeakersFakes.decodeMediaTo16k(...args);
              export const runDiarizationInWorker = (...args) => globalThis.identifySpeakersFakes.runDiarizationInWorker(...args);
            `),
        };
      }
      // The real module reaches the Speech to Text engine, which starts a worker.
      if (spec === "../speech-engine.js") {
        return {
          shortCircuit: true,
          format: "module",
          url:
            "data:text/javascript," +
            encodeURIComponent(`export const speechEngine = async () => {
              const { createEngine } = globalThis.identifySpeakersFakes;
              if (!createEngine) throw new Error("Failed to fetch dynamically imported module");
              return { createEngine, modelError: () => "The model stopped. Try again." };
            };`),
        };
      }
      return next(spec, context);
    },
  });
}

installIdentifySpeakersHooks();

const { mountDrawer } = await import("../../../src/tools/studio.js");
const { setHostSave } = await import("../../../src/tools/controls.js");
const { installHostDownloads } = await import("../../../src/ui/host-download.js");
const { onDiagnostic } = await import("../../../src/ui/metrics.js");
const { workerLoad } = await import("../../../src/tools/worker-load.js");

export const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
};

export const until = async (check, label = "condition") => {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  assert.ok(check(), `timed out waiting for ${label}`);
};

export class DomElement extends Element {
  options = [];
  disabled = false;
  inert = false;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  paused = true;
  currentTime = 0;
  duration = 12;
  readyState = 4;
  error = null;
  constructor(tag) {
    super(tag);
    this.tagName = tag.toUpperCase();
    this.classList.contains = (name) => this.classes().includes(name);
  }
  get src() {
    return this.getAttribute("src") ?? "";
  }
  set src(value) {
    this.setAttribute("src", value);
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === globalThis.document?.body) return true;
      cur = cur.parent;
    }
    return false;
  }
  add(opt) {
    this.options.push(opt);
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.is?.(sel)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      node.parent?.nodes.splice(node.parent.nodes.indexOf(node), 1);
      if (node instanceof Element) node.parent = this;
      this.nodes.unshift(node);
    }
  }
  cloneNode() {
    const copy = new DomElement(this.tag);
    copy.className = this.className;
    copy.hidden = this.hidden;
    copy.type = this.type;
    copy.accept = this.accept;
    copy.multiple = this.multiple;
    return copy;
  }
  replaceWith(node) {
    if (!this.parent) return;
    const idx = this.parent.nodes.indexOf(this);
    if (idx >= 0) {
      node.parent = this.parent;
      this.parent.nodes.splice(idx, 1, node);
      this.parent = null;
    }
  }
  blur() {}
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  getBoundingClientRect() {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 100, height: 20 };
  }
  close(value) {
    if (!this.open) return;
    this.open = false;
    this.returnValue = value ?? "";
    this.dispatchEvent(new Event("close"));
  }
}

export class FakeOption {
  constructor(text, value) {
    this.textContent = text;
    this.value = value;
  }
}

export function createStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

export function sampleDiarization() {
  return {
    durationSec: 12,
    speakerCount: 2,
    transcriptAligned: false,
    speakers: [
      { id: "speaker_1", label: "Speaker 1", color: "#0072B2", speakingSec: 6, share: 0.5, turnCount: 2, sampleStartSec: 0.2, sampleEndSec: 3.0 },
      { id: "speaker_2", label: "Speaker 2", color: "#E69F00", speakingSec: 6, share: 0.5, turnCount: 2, sampleStartSec: 3.4, sampleEndSec: 6.2 },
    ],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0.2, end: 3.1, durationSec: 2.9, overlap: false },
      { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 3.4, end: 6.3, durationSec: 2.9, overlap: false },
      { id: "turn_3", speakerId: "speaker_1", speaker: "Speaker 1", start: 6.6, end: 9.2, durationSec: 2.6, overlap: false },
    ],
  };
}

export function audioClip(name = "private-interview-42.wav") {
  return new File([new Uint8Array(64)], name, { type: "audio/wav" });
}

/**
 * Create a realistic worker runner that drives the real workerLoad() lifecycle
 * (start, fetch_start, cache_miss/hit, fetch_done, session_created, ready,
 * first_infer, failed, cancelled) so telemetry tests exercise the exact
 * model_load + error + run_finished contract offline.
 */
export function createWorkerLoadDiarizer({
  cached = false,
  failAt = null,
  failError = null,
  hold = null,
  holdAt = "infer",
  result = sampleDiarization,
} = {}) {
  return async (_pcm, ctx) => {
    const load = workerLoad("identify-speakers", ctx.signal);
    try {
      ctx.signal.throwIfAborted();
      load.fetching(!cached);
      if (hold && holdAt === "fetch") {
        await hold(ctx.signal);
        ctx.signal.throwIfAborted();
      }
      if (failAt === "model_fetch") {
        const err = failError ?? Object.assign(new Error("Could not download the speaker model."), {
          code: "fetch_failed",
          stage: "model_fetch",
        });
        load.fail(err);
        throw err;
      }
      load.fetched();
      if (failAt === "model_session") {
        const err = failError ?? Object.assign(new Error("Session start failed"), {
          code: "session_failed",
          stage: "model_session",
        });
        load.fail(err);
        throw err;
      }
      load.ready();
      if (hold && holdAt !== "fetch") {
        await hold(ctx.signal);
        ctx.signal.throwIfAborted();
      }
      if (failAt === "model_infer") {
        const err = failError ?? Object.assign(new Error("ORT execution failed on private-file.wav"), {
          code: "inference_failed",
          stage: "model_infer",
        });
        // Real workerLoad.fail() returns false after ready() without marking reported.
        load.fail(err);
        throw err;
      }
      if (failAt === "worker_post_ready") {
        const err = failError ?? Object.assign(new Error("Worker crashed on /Users/secret/clip.wav"), {
          code: "worker_failed",
          stage: "worker",
        });
        load.fail(err);
        throw err;
      }
      load.firstInfer();
      return typeof result === "function" ? result() : result;
    } finally {
      load.close();
    }
  };
}

export async function openHarness(
  t,
  {
    toolId = "identify-speakers",
    standalone = true,
    connected = false,
    onSendToHost = async () => true,
    clipboard = null,
    navigatorExtra = null,
    useMockTimers = true,
  } = {},
) {
  if (useMockTimers) t.mock.timers.enable({ apis: ["setTimeout"] });
  // Dispose while the fake page can still cancel video frames.
  let drawer;
  t.after(() => drawer?.dispose());
  const set = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  };

  const body = new DomElement("body");
  const container = new DomElement("main");
  container.dataset.panel = toolId;
  const saveNotice = new DomElement("div");
  saveNotice.setAttribute("id", "saveNotice");
  body.append(container, saveNotice);

  let clickHook = null;
  let objectUrlHook = null;
  const downloads = [];
  const copied = [];

  const page = new EventTarget();
  set("addEventListener", page.addEventListener.bind(page));
  set("Option", FakeOption);
  set("document", {
    body,
    activeElement: null,
    visibilityState: "visible",
    referrer: "",
    hasFocus: () => false,
    addEventListener() {},
    removeEventListener() {},
    execCommand: () => false,
    createElementNS: (_ns, tag) => new DomElement(tag),
    createElement: (tag) => {
      const node = new DomElement(tag);
      if (tag === "a") {
        const origClick = node.click.bind(node);
        node.click = () => {
          if (clickHook) clickHook(node);
          downloads.push({ download: node.download, href: node.href });
          origClick();
        };
      }
      return node;
    },
    getElementById: (id) => (id === "saveNotice" ? saveNotice : null),
    querySelector: (selector) => {
      if (selector === "main:not([hidden])") return container.hidden ? null : container;
      if (selector === "main:not([hidden]) > .studio:not([hidden])") {
        const studio = container.querySelector(".studio");
        return !container.hidden && studio && !studio.hidden ? studio : null;
      }
      if (selector === "dialog[open]") return body.querySelectorAll("dialog").find((d) => d.open) ?? null;
      return null;
    },
    querySelectorAll: (selector) => {
      if (selector === "dialog[open]") return body.querySelectorAll("dialog").filter((d) => d.open);
      return [];
    },
  });
  set("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36",
    platform: "MacIntel",
    maxTouchPoints: 0,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    onLine: true,
    clipboard: clipboard ?? {
      writeText: async (text) => { copied.push(text); },
    },
    ...navigatorExtra,
  });
  set("matchMedia", () => ({ matches: false }));
  set("requestAnimationFrame", () => 0);
  set("cancelAnimationFrame", () => {});
  t.mock.method(URL, "createObjectURL", (blob) => {
    if (objectUrlHook) return objectUrlHook(blob);
    return `blob:mock-${downloads.length + 1}`;
  });
  t.mock.method(URL, "revokeObjectURL", () => {});

  const entries = [];
  const stopDiag = onDiagnostic((e) => entries.push(e));
  t.after(() => {
    stopDiag();
    setHostSave(undefined);
    delete fake.buildChatContextPayload;
    delete fake.installPcmFallbackPlayer;
    delete fake.createEngine;
  });

  Object.assign(fake, {
    decodeMediaTo16k: async () => new Float32Array(16000),
    runDiarizationInWorker: async () => sampleDiarization(),
    installPcmFallbackPlayer: () => false,
    buildChatContextPayload: undefined,
  });

  drawer = mountDrawer(
    DRAWERS.find((tool) => tool.id === toolId),
    {
      container,
      isStandalone: () => standalone,
      isConnected: () => connected,
      onSendToHost,
      onStatus() {},
      browserLink: () => new DomElement("a"),
    },
  );

  const findBtn = (label, root = container) =>
    root.querySelectorAll("button").find((b) => b.textContent === label || b.attributes["aria-label"] === label);
  const dialogs = () => body.querySelectorAll("dialog");
  const openDialog = () => dialogs().find((d) => d.open) ?? null;
  const dialogBtn = (label, dlg = openDialog()) => {
    assert.ok(dlg, `expected open dialog for button "${label}"`);
    const btn = dlg.querySelectorAll("button").find((b) => b.textContent === label);
    assert.ok(btn, `missing dialog button "${label}" in [${dlg.querySelectorAll("button").map((b) => b.textContent).join(", ")}]`);
    return btn;
  };
  const unsavedDialog = () =>
    dialogs().find((d) => d.open && d.attributes["aria-label"] === "Unsaved edits") ?? null;
  const hostSaveDialog = () =>
    dialogs().find((d) => d.open && d.attributes["aria-label"] === "Save file") ?? null;

  const load = async (name = "private-interview-42.wav", extraFiles = []) => {
    drawer.acceptFiles([audioClip(name), ...extraFiles]);
    await until(() => container.querySelector(".is-root") && !container.querySelector(".output").inert, "speakers view");
  };

  const renameFirst = (nextName) => {
    const input = container.querySelector(".is-chip-name");
    assert.ok(input, "expected speaker name input");
    input.value = nextName;
    input.dispatchEvent(new Event("blur"));
  };

  const mergeSecondIntoFirst = () => {
    const merges = container.querySelectorAll(".is-chip-merge");
    assert.ok(merges.length >= 2, "expected merge selectors");
    merges[1].value = "speaker_1";
    merges[1].onchange();
  };

  const reassignFirstTurn = (targetSpeakerId = "speaker_2") => {
    const badge = container.querySelector(".is-turn-badge");
    assert.ok(badge, "expected turn badge");
    badge.value = targetSpeakerId;
    badge.onchange();
  };

  const assertProtected = (contextMsg) => {
    findBtn("Start over").click();
    const guard = unsavedDialog();
    assert.ok(guard, `expected unsaved edits guard dialog (${contextMsg})`);
    assert.match(guard.textContent, /^Start over and lose your edits\?/);
    assert.equal(guard.querySelector("button").textContent, "Keep editing", "safe answer must come first");
    dialogBtn("Keep editing", guard).click();
    assert.equal(unsavedDialog(), null);
    assert.ok(container.querySelector(".is-root"), `edits must remain mounted (${contextMsg})`);
  };

  const assertNotProtected = (contextMsg) => {
    findBtn("Start over").click();
    assert.equal(unsavedDialog(), null, `should not prompt when clean (${contextMsg})`);
    assert.equal(container.querySelector(".is-root"), null, `Start over should clear view (${contextMsg})`);
  };

  return {
    body,
    container,
    saveNotice,
    drawer,
    downloads,
    copied,
    entries,
    findBtn,
    dialogs,
    openDialog,
    dialogBtn,
    unsavedDialog,
    hostSaveDialog,
    load,
    renameFirst,
    mergeSecondIntoFirst,
    reassignFirstTurn,
    assertProtected,
    assertNotProtected,
    leaving: () => {
      const event = new Event("beforeunload", { cancelable: true });
      page.dispatchEvent(event);
      return event.defaultPrevented;
    },
    setClickHook: (fn) => (clickHook = fn),
    setObjectUrlHook: (fn) => (objectUrlHook = fn),
    inlineNote: () => container.querySelector(".is-inline-note"),
    notice: () => container.querySelector(".readout .note"),
  };
}

export function installHost(t, { canDownload = true, handler } = {}) {
  const calls = [];
  installHostDownloads({
    getHostCapabilities: () => ({ downloadFile: canDownload ? {} : undefined }),
    openLink: async () => ({}),
    downloadFile: (params, options) =>
      new Promise((resolve, reject) => {
        const call = { params, options, resolve, reject };
        calls.push(call);
        handler?.(call);
      }),
  });
  t.after(() => setHostSave(undefined));
  return { calls };
}
