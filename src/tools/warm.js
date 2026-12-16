// While a tool is open, keep one idle model worker for it. The worker is
// prepared on open from weights this device already cached, never downloading
// any, and later jobs reuse it. Cancelled or failed jobs still destroy their
// worker, and closing the tool releases the idle one.
const idle = new Map();

function park(key, worker) {
  worker.onmessage = null;
  worker.onerror = (event) => {
    event.preventDefault();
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
  }, () => {
    if (idle.get(key) === null) idle.delete(key);
  });
}

// Take the idle worker for a job, if there is one.
export function claim(key) {
  const worker = idle.get(key);
  if (!worker) return;
  idle.set(key, null);
  return worker;
}

// After a successful job, keep the worker if its tool is still open.
export function keep(key, worker) {
  if (idle.get(key) !== null) return false;
  park(key, worker);
  return true;
}

export function release(key) {
  idle.get(key)?.terminate();
  idle.delete(key);
}
