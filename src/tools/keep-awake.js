/**
 * Keeps the screen on during a long job. A screen that locks puts the page to sleep and
 * the job with it. The browser lets go whenever the page is hidden, so this asks again
 * when it comes back. A refusal changes nothing: chat panels and low batteries refuse.
 * Call the result when the job ends. Any of `signals` ends it too.
 */
export function keepAwake(signals = [], { nav = globalThis.navigator, doc = globalThis.document } = {}) {
  const life = new AbortController();
  let lock = null;
  const drop = one => { one?.release().catch(() => {}); };
  const rest = () => {
    life.abort();
    drop(lock);
    lock = null;
  };
  const ask = async () => {
    if (life.signal.aborted || lock || doc?.visibilityState !== "visible") return;
    try {
      const got = await nav.wakeLock?.request("screen");
      // The job ended, or a second request was quicker.
      if (!got || life.signal.aborted || lock) return drop(got);
      lock = got;
      got.addEventListener("release", () => { if (lock === got) lock = null; });
    } catch { /* Not allowed here. */ }
  };
  if (signals.some(signal => signal.aborted)) return rest;
  for (const signal of signals) signal.addEventListener("abort", rest, { once: true, signal: life.signal });
  doc?.addEventListener("visibilitychange", ask, { signal: life.signal });
  ask();
  return rest;
}
