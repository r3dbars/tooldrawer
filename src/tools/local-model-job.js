// Counts are local to a stage. Never infer completed work from a status
// string, a weighted UI fraction, activity, or a model's advertised size.
const count = n => Number.isSafeInteger(n) && n >= 0;
const workUnits = ["steps", "tiles", "frames", "chunks", "samples", "tokens", "pages", "files"];

function measured(stage, unit, completed, total) {
  if (!count(completed)) return { stage };
  if (total == null) return { stage, unit, completed };
  if (!count(total) || !total || completed > total) return { stage };
  return { stage, unit, completed, total };
}

// Accept the shared transfer envelope and structured worker progress. A
// packed reader counts restored bytes and can also measure network traffic.
// Keep those quantities separate even when the wire total isn't known.
export function localModelProgress(data) {
  if (!data || typeof data !== "object") return;
  const downloading = data.stage === "download" && data.downloading === true;
  const transfer = data.transfer ?? (downloading && data.unit == null ? data : null);
  if (transfer) {
    const { received, total, packed, unpacking, wireBytes, runtime, edit } = transfer;
    const event = measured(packed || unpacking ? "unpack" : "download", "bytes", received, total);
    if (count(wireBytes)) event.wireBytes = wireBytes;
    if (runtime === true) event.runtime = true;
    if (edit === true) event.edit = true;
    return event;
  }
  if (data.activity === true) return { activity: true };
  if (data.type !== "progress") return;
  const { stage, unit, completed, total } = data;
  // Media workers can use the same fetch stage for a cached read. Only a
  // transfer, explicit download flag or byte counter establishes a download.
  if (stage === "download" && (data.downloading === false || unit == null)) return { stage: "load" };
  if (["model_fetch", "session", "model_session"].includes(stage)) return { stage: "load" };
  if (["download", "unpack", "verify", "load", "run", "save"].includes(stage)) {
    const valid = stage === "download" || stage === "unpack" ? unit === "bytes"
      : unit === "bytes" || workUnits.includes(unit);
    return valid ? measured(stage, unit, completed, total) : { stage };
  }
}

// Bridge normalized events to the drawer's ctx.status. The caller supplies
// the stage labels. The drawer finishes the meter only after a real result.
export function modelJobStatus(ctx, labels) {
  return ({ stage, unit, completed, total, runtime }) => {
    if (!stage || !labels[stage]) return;
    if (total && unit === "bytes" && (stage === "download" || stage === "unpack")) {
      ctx.status(labels[stage], undefined, { received: completed, total, unpacking: stage === "unpack", runtime });
    } else {
      ctx.status(labels[stage], total && completed < total ? completed / total : undefined);
    }
  };
}

const cancelled = () => new DOMException("Cancelled", "AbortError");
const failed = () => Object.assign(new Error("The local worker stopped. Try again."), {
  stage: "worker", code: "worker_failed",
});

// One instance per consumer. spawn() must return a fresh dedicated Worker
// synchronously. A replacement cancels the previous run before posting.
// read() can adapt a tool's wire format, validate a result or throw its own
// typed error. Return { result }, a progress message, or nothing to ignore.
export function createLocalModelJob(spawn, read = data => data) {
  let active, disposed = false;
  const cancel = () => active?.();

  function run(request, { signal, onProgress, transfer = [] } = {}) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      if (disposed) throw cancelled();
      const id = request?.id;
      cancel();
      let worker;
      function release() {
        if (!worker) return;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        try { worker.terminate(); } catch {}
      }
      function finish(settle, value) {
        // A callback already queued before cancellation can still run.
        if (active !== abort) return;
        active = undefined;
        signal?.removeEventListener("abort", abort);
        release();
        settle(value);
      }
      function abort() {
        finish(reject, signal?.reason ?? cancelled());
      }
      active = abort;
      signal?.addEventListener("abort", abort, { once: true });
      try { worker = spawn(); }
      catch (error) { return finish(reject, error); }
      // The factory may have triggered cancellation or another run.
      if (active !== abort) return release();
      if (signal?.aborted) return abort();
      if (!worker) return finish(reject, failed());
      worker.onerror = worker.onmessageerror = event => {
        if (active !== abort) return;
        event.preventDefault?.();
        finish(reject, failed());
      };
      worker.onmessage = ({ data }) => {
        if (active !== abort || (id != null && data?.id != null && data.id !== id)) return;
        try {
          const message = read(data);
          if (!message || active !== abort) return;
          if (message.failure || message.error || message.type === "error") return finish(reject, failed());
          if (Object.hasOwn(message, "result")) return finish(resolve, message.result);
          if (message.type === "done") return finish(reject, failed());
          const event = localModelProgress(message);
          if (event) {
            try { onProgress?.(event); } catch { /* A display failure must not strand the worker. */ }
          }
        } catch (error) {
          finish(reject, error);
        }
      };
      try { worker.postMessage(request, transfer); }
      catch (error) { finish(reject, error); }
    });
  }

  return { run, cancel, dispose() { disposed = true; cancel(); } };
}
