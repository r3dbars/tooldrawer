import { codeReport } from "./code-report.js";

// Some chat panels allow blob workers but list our origin only in script-src.
// A static worker import can be blocked there. Wait for the first request,
// then import the module and give its handler that request. Speech submits
// one job, and Reframe waits for the init reply before sending any more.
// An import can fail before the worker starts. Send the same failure envelope
// as the job, with no URL or browser text. Later errors still reach onerror.
export function videoWorker(entry) {
  const starter = `addEventListener("message", event => {
    import(${JSON.stringify(entry)}).then(() => self.onmessage(event), () => {
      self.postMessage({ id: event.data.id, type: "error", failure: {
        message: "Could not load this tool.", stage: "worker", code: "worker_failed", importFailed: true
      } });
    })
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
