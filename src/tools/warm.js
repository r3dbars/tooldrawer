// While a tool is open, keep one idle model worker for it. The worker is
// prepared on open from weights this device already cached, never downloading
// any, and later jobs reuse it. Cancelled or failed jobs still destroy their
// worker, and closing the tool releases the idle one.
import { reportError } from "../ui/metrics.js";

const idle = new Map();
// An ErrorEvent message can quote the script or a file, so only the fixed
// code is reported.
const crashed = (code) => {
  try { reportError("worker", { name: "ErrorEvent", code }); } catch {}
};

function park(key, worker) {
  // An engine that runs its own library worker (OCR) watches that worker itself.
  if (worker.ready) return idle.set(key, worker);
  worker.onmessage = null;
  worker.onerror = (event) => {
    event.preventDefault();
    crashed("worker_crashed");
    if (idle.get(key) === worker) idle.set(key, null);
    worker.terminate();
  };
  idle.set(key, worker);
}

export function prepare(key, spawn, message) {
  if (idle.has(key)) return;
  idle.set(key, null);
  Promise.resolve().then(spawn).then((worker) => {
    if (idle.get(key) !== null) return worker.terminate();
    park(key, worker);
    worker.postMessage(message);
  }, (error) => {
    // A blocked worker leaves normal on-demand loading in place.
    try { reportError("worker", error); } catch {}
    if (idle.get(key) === null) idle.delete(key);
  });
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
export function keep(key, worker) {
  const current = idle.get(key);
  if (current === undefined || (current && used.has(current))) return false;
  current?.terminate();
  used.add(worker);
  park(key, worker);
  return true;
}

export function release(key) {
  idle.get(key)?.terminate();
  idle.delete(key);
}
