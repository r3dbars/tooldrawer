// Which public code a tool needs to start again without a connection, and how a
// worker says what it loaded. The website keeps those files (src/ui/offline.js and
// src/ui/offline-worker.js). Chat panels keep nothing.
//
// Only code is listed here. Models have their own checked copies in Cache Storage,
// and a person's files, words and results never have an address on this list.
export const CODE_CHANNEL = "td-offline-code";

// The exact library versions the tools import. Raising one in src/tools means
// changing it here too: tests/offline.test.mjs compares them. A version that leaves
// this list is deleted from the device with the next update.
export const CODE_PACKAGES = [
  "kokoro-js@1.2.1", "@huggingface/transformers@3.5.1", "@huggingface/transformers@4.3.2",
  "onnxruntime-web@1.22.0", "onnxruntime-web@1.23.2", "onnxruntime-web@1.31.0-dev.20260914-8d85527a0",
  "phonemizer@1.2.1", "phonon-tts@0.10.0", "cmu-pronouncing-dictionary@3.0.0",
];
const HOSTS = ["https://cdn.jsdelivr.net", "https://fastly.jsdelivr.net"];
export const RUNTIME = /^\/edit-video-runtime\/[\w.-]+\.(?:js|mjs|wasm)$/;

export function isOfflineCode(address, origin) {
  let url;
  try { url = new URL(address); } catch { return false; }
  if (HOSTS.includes(url.origin)) {
    return !url.search && CODE_PACKAGES.some(name => url.pathname === "/npm/" + name || url.pathname.startsWith("/npm/" + name + "/"));
  }
  if (/^\/voice\/[0-9a-f]+\.bin$/.test(url.pathname)) return !url.search && (url.origin === origin || url.origin === "https://tooldrawer.app");
  if (url.origin !== origin) return false;
  if (RUNTIME.test(url.pathname)) return /^\?v=[0-9a-f]+$/.test(url.search);
  // A cached preview icon would otherwise replace the 404 when the beta ends.
  if (/^\/art\/(?:tools|flat)\/generate-image\.svg$/.test(url.pathname)) return false;
  return /^(?:\?v=\d+)?$/.test(url.search) && /^\/(?:art\/[\w./-]+\.(?:svg|png|webp)|favicon\.(?:png|svg|ico))$/.test(url.pathname);
}

// Runs in the page's workers, from its source: no imports or outside names. The page
// cannot see what a worker fetched, so the worker names the code files. Everything
// else it loads, such as a blob: address, stays here.
export function reportCode(channel) {
  try {
    const out = new BroadcastChannel(channel);
    new PerformanceObserver(list => {
      const names = list.getEntries().map(e => e.name).filter(name => /^https?:.*(?:\/npm\/|\/edit-video-runtime\/|\/voice\/)/.test(name));
      if (names.length) out.postMessage(names);
    }).observe({ type: "resource", buffered: true });
  } catch { /* Without this the tool works, but may need a connection after a restart. */ }
}

// Put this before a worker's own program.
export const codeReport = () => typeof __SITE_BUILD__ === "undefined" ? "" : `(${reportCode.toString()})(${JSON.stringify(CODE_CHANNEL)});\n`;
