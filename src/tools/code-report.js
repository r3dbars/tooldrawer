// How a worker says which public code it loaded, for src/ui/offline.js. Apart from
// the list in offline-code.js, so a page does not load it before a worker starts.
import { CODE_CHANNEL } from "./offline-code.js";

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
