import { CHECKING, UNCHECKED } from "./check-text.js";
export { UNCHECKED };

// Load the code that tells a half-copied file from a whole one. A decoder can
// open part of a file without an error, so a file that needs this check and
// can't get it is refused. The error keeps the file, and Retry loads the check again.
// Tools ask for the check when they open, so a person seldom waits here. On a slow
// connection, allow the download time: say what is happening, and let Cancel end it.
export async function loadCheck(load, { signal, status } = {}, wait = 40000) {
  signal?.throwIfAborted();
  const timers = [], later = (run, ms) => timers.push(setTimeout(run, ms));
  let stop;
  try {
    return await Promise.race([
      // One failed request can be a passing drop. Try once more.
      (async () => load())().catch(() => new Promise(resolve => later(resolve, Math.min(1000, wait))).then(load)),
      new Promise((_, reject) => {
        stop = reject;
        later(reject, wait);
        signal?.addEventListener("abort", stop, { once: true });
        if (status) later(() => signal?.aborted || status(CHECKING), 300);
      }),
    ]);
  } catch {
    signal?.throwIfAborted();
    throw new Error(UNCHECKED);
  } finally {
    timers.forEach(clearTimeout);
    signal?.removeEventListener("abort", stop);
  }
}
