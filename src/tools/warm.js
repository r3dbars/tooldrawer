// While a tool is open, keep one idle model worker for it. The worker is
// prepared on open from weights this device already cached, never downloading
// any, and later jobs reuse it. Cancelled or failed jobs still destroy their
// worker, and closing the tool releases the idle one.
import { reportError } from "../ui/metrics.js";

// A prepared model can take as much memory as one that has run a job.
// Give either back after five minutes without a file.
const REST = 5 * 60_000;
const idle = new Map();
// The fixed labels a worker's own reports carry ({tool, model_id, backend}),
// set by whoever spawned or kept it.
const tagsOf = new WeakMap();
// An ErrorEvent message can quote the script or a file, so only the fixed
// code is reported. A parked worker crashing costs the person nothing: the
// next job starts a fresh one, so the report is marked as a recovery.
const crashed = (code, worker) => {
  try { reportError("worker", { name: "ErrorEvent", code }, { ...tagsOf.get(worker), fallback: true }); } catch {}
};

function park(key, worker) {
  // A parked worker posts nothing a job waits for. Its preparation notes
  // ({prepare: true}) and cache notes reach listeners that whoever spawned it
  // added (watch in prepare(), watchWorker in inference.js), which outlive this.
  worker.onmessage = null;
  worker.onerror = (event) => {
    event.preventDefault();
    crashed("worker_crashed", worker);
    if (!discard(key, worker)) worker.terminate();
  };
  // A message that cannot be read is a broken worker too.
  worker.onmessageerror = () => {
    crashed("worker_failed", worker);
    if (!discard(key, worker)) worker.terminate();
  };
  const timer = setTimeout(discard, REST, key, worker);
  timer.unref?.(); // In Node, waiting for this must not keep a test running.
  idle.set(key, { worker, timer });
}

// Drop an idle worker that can no longer serve a job, such as one whose
// preparation failed. A job that already claimed it handles it itself.
export function discard(key, worker) {
  if (!worker || idle.get(key)?.worker !== worker) return false;
  claim(key).terminate();
  return true;
}

// watch(worker, discard), optional: called once the worker exists, before the
// prepare message, to listen for its preparation notes. tags label reports
// about this worker.
export function prepare(key, spawn, message, { watch, tags } = {}) {
  if (idle.has(key)) return;
  idle.set(key, null);
  Promise.resolve().then(spawn).then((worker) => {
    if (idle.get(key) !== null) return worker.terminate();
    if (tags) tagsOf.set(worker, tags);
    park(key, worker);
    try { watch?.(worker, () => discard(key, worker)); } catch {}
    worker.postMessage(message);
  }, (error) => {
    // A blocked worker leaves normal on-demand loading in place.
    try { reportError("worker", error, { ...tags, fallback: true }); } catch {}
    if (idle.get(key) === null) idle.delete(key);
  });
}

// Mark a tool open so its jobs can keep their engine for the next file, even
// when nothing was prepared. Releasing the tool closes it again.
export function hold(key) {
  if (!idle.has(key)) idle.set(key, null);
}

// Take the idle worker for a job, if there is one.
export function claim(key) {
  const entry = idle.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  idle.set(key, null);
  return entry.worker;
}

// After a successful job, keep the worker if its tool is still open. A job that
// started before the prepared worker arrived has loaded the model and may hold
// per-input state, so it replaces an idle worker that has never run a job.
const used = new WeakSet();
export function keep(key, worker, tags) {
  const current = idle.get(key);
  if (current === undefined || (current && used.has(current.worker))) return false;
  claim(key)?.terminate();
  used.add(worker);
  if (tags) tagsOf.set(worker, tags);
  park(key, worker);
  return true;
}

export function release(key) {
  claim(key)?.terminate();
  idle.delete(key);
}

// Drop every parked worker. pagehide and a hidden tab call this so iOS Safari
// does not keep a prepared model in a tab that is about to be killed.
export function releaseAll() {
  for (const key of [...idle.keys()]) release(key);
}
