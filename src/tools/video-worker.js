import { codeReport } from "./offline-code.js";

// Some chat panels allow blob workers but list our origin only in script-src.
// A static worker import can be blocked there. Wait for the first request,
// then import the module and give its handler that request. Speech submits
// one job, and Reframe waits for the init reply before sending any more.
// Raise load failures through worker.onerror so callers can retry or cancel.
export function videoWorker(entry) {
  const starter = `addEventListener("message", event => {
    import(${JSON.stringify(entry)}).then(() => self.onmessage(event))
      .catch(error => setTimeout(() => { throw error; }));
  }, { once: true });`;
  const url = URL.createObjectURL(new Blob([codeReport(), starter], { type: "text/javascript" }));
  try {
    return new Worker(url, { type: "module", name: "ToolDrawer video analysis" });
  } catch (cause) {
    throw Object.assign(new Error("Could not start video analysis. Try again.", { cause }), {
      stage: "worker", code: "worker_failed",
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
