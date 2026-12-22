// While a tool is open, keep one idle model worker for it. The worker is
// prepared on open from weights this device already cached, never downloading
// any, and later jobs reuse it. Pressing Choose on a computer may download
// them (fetchModel in inference.js), so the job finds the model ready.
// Cancelled or failed jobs still destroy their worker, and closing the tool
// releases the idle one.
import { reportError } from "../ui/metrics.js";

const idle = new Map();
// Workers on their way, by key: the message each gets first, and a promise
// that settles once it is parked or could not start.
const starting = new Map();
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
  // An engine that runs its own library worker (OCR) watches that worker itself.
  if (worker.ready) return idle.set(key, worker);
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
  idle.set(key, worker);
}

// Drop an idle worker that can no longer serve a job, such as one whose
// preparation failed. A job that already claimed it handles it itself.
export function discard(key, worker) {
  if (idle.get(key) !== worker) return false;
  idle.set(key, null);
  worker.terminate();
  return true;
}

// watch(worker, discard), optional: called once the worker exists, before the
// prepare message, to listen for its preparation notes. tags label reports
// about this worker: an object, or a function read once the worker exists.
// again: start another when an earlier one failed or went with a cancelled job.
export function prepare(key, spawn, message, { watch, tags, again } = {}) {
  if (starting.has(key) || idle.get(key) || (idle.has(key) && !again)) return;
  idle.set(key, null);
  const start = { message };
  starting.set(key, start);
  // Closing the tool forgets this start, even if the tool opens again.
  const mine = () => starting.get(key) === start && starting.delete(key);
  start.done = Promise.resolve().then(spawn).then((worker) => {
    if (!mine() || idle.get(key) !== null) return worker.terminate();
    if (tags) tagsOf.set(worker, typeof tags === "function" ? tags() : tags);
    park(key, worker);
    try { watch?.(worker, () => discard(key, worker)); } catch {}
    worker.postMessage(start.message);
  }, (error) => {
    // A blocked worker leaves normal on-demand loading in place.
    try { reportError("worker", error, { ...(typeof tags === "function" ? tags() : tags), fallback: true }); } catch {}
    if (mine() && idle.get(key) === null) idle.delete(key);
  });
}

// Wait for a worker on its way, so a job can claim it.
export const arrival = (key) => starting.get(key)?.done;

// Send the idle worker another message, or change the first one of a worker on
// its way. False when there is neither.
export function ask(key, message) {
  const start = starting.get(key), worker = idle.get(key);
  if (start) start.message = message;
  else if (!worker || worker.ready) return false;
  else worker.postMessage(message);
  return true;
}

// Mark a tool open so its jobs can keep their engine for the next file, even
// when nothing was prepared. Releasing the tool closes it again.
export function hold(key) {
  if (!idle.has(key)) idle.set(key, null);
}

// Start an engine for an open tool that has none. An engine is an object with
// a `ready` promise and terminate() that works at any stage. It is parked
// while it loads, so a job can claim it and wait rather than load a second copy.
export function prepareEngine(key, start) {
  if (idle.get(key) !== null) return;
  const engine = start();
  if (!engine) return;
  park(key, engine);
  engine.ready.catch(() => {
    if (idle.get(key) === engine) idle.set(key, null);
  });
}

// Take the idle worker for a job, if there is one.
export function claim(key) {
  const worker = idle.get(key);
  if (!worker) return;
  idle.set(key, null);
  return worker;
}

// After a successful job, keep the worker if its tool is still open. A job that
// started before the prepared worker arrived has loaded the model and may hold
// per-input state, so it replaces an idle worker that has never run a job.
const used = new WeakSet();
export function keep(key, worker, tags) {
  const current = idle.get(key);
  if (current === undefined || (current && used.has(current))) return false;
  current?.terminate();
  used.add(worker);
  if (tags) tagsOf.set(worker, tags);
  park(key, worker);
  return true;
}

export function release(key) {
  starting.delete(key);
  idle.get(key)?.terminate();
  idle.delete(key);
}
