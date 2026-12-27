// Shared by the model scorecard and website latency benchmark. Renderer RSS
// includes native WASM allocations that a JavaScript heap measurement misses.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function rendererMiB(cdp, execute = run) {
  try {
    if (!cdp || process.platform === "win32") return null;
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pids = processInfo.filter(p => p.type === "renderer").map(p => p.id);
    if (!pids.length) return null;
    const { stdout } = await execute("ps", ["-o", "rss=", "-p", pids.join(",")], { timeout: 2000 });
    const values = stdout.trim().split(/\s+/).map(Number);
    // A renderer can exit between the two calls. A partial sum is misleading.
    if (values.length !== pids.length || !values.every(v => Number.isSafeInteger(v) && v > 0)) return null;
    return values.reduce((sum, v) => sum + v, 0) / 1024;
  } catch { return null; }
}

// One sample in flight at a time, including when the job finishes mid-poll.
export async function monitorRenderer(read, interval = 125) {
  let peakMiB = null, samples = 0, missed = 0;
  async function sample() {
    let mib;
    try { mib = await read(); } catch { mib = null; }
    if (!Number.isFinite(mib) || mib <= 0) {
      missed++;
      return null;
    }
    samples++;
    peakMiB = Math.max(peakMiB ?? 0, mib);
    return mib;
  }
  const baseMiB = await sample();
  let current;
  const timer = setInterval(() => {
    current ??= sample().finally(() => { current = null; });
  }, interval);
  async function finish() {
    clearInterval(timer);
    await current;
    const endMiB = await sample();
    if (baseMiB != null && samples === 1) peakMiB = null;
    return { baseMiB, endMiB, peakMiB,
      deltaMiB: baseMiB != null && samples > 1 ? peakMiB - baseMiB : null, samples, missed };
  }
  let result;
  return () => result ??= finish();
}
