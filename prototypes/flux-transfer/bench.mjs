import { isMain } from "../../scripts/args.mjs";
import { createHash } from "node:crypto";
import { transfer, PartialWindow } from "./transfer.mjs";

// 4 KiB of synthetic data stands for a 4 MiB block on the simulated link.
const block = 4096;
export function fixture(count = 128, tail = block) {
  const bytes = (count - 1) * block + tail;
  const source = Uint8Array.from({ length: bytes }, (_, i) => (i + Math.floor(i / block)) % 251);
  const parts = Array.from({ length: count }, (_, i) =>
    createHash("sha256").update(source.subarray(i * block, (i + 1) * block)).digest("base64"));
  return { source, pin: { bytes, parts }, block };
}

// One shared FIFO link. Request setup overlaps, payload serialization cannot.
// Advance one event per turn so all scheduler microtasks settle between events.
export async function simulate(lanes, width, scenario, latency = 100, rate = 128) {
  const data = fixture();
  const stop = new AbortController();
  let now = 0, available = 0, requests = 0, peak = 0, sent = 0, saved = 0, cancelled = 0;
  const events = [];
  function read(start, limit, signal) {
    const partial = scenario === "retry" && requests === 0;
    requests++;
    const size = (limit - start) / block * 4 * (partial ? 0.5 : 1);
    const begin = Math.max(available, now + latency);
    available = begin + size * 1000 / rate;
    return new Promise((resolve, reject) => {
      function abort() {
        events.splice(events.indexOf(event), 1);
        sent += Math.max(0, now - begin) * rate / 1000;
        cancelled++;
        reject(signal.reason);
      }
      const event = { request: true, time: available, run() {
        signal.removeEventListener("abort", abort);
        sent += size;
        if (partial) reject(new PartialWindow());
        else resolve(data.source.slice(start, limit));
      } };
      signal.addEventListener("abort", abort, { once: true });
      events.push(event);
      peak = Math.max(peak, events.filter(e => e.request).length);
    });
  }
  function write(at, bytes) {
    if (at !== saved) throw Error("Unexpected order");
    saved += bytes.length;
    return bytes.length;
  }
  const done = transfer({ ...data, read, write, lanes, width, signal: stop.signal })
    .catch(error => {
      if (error !== stop.signal.reason) throw error;
    });
  if (scenario === "abort") events.push({ time: 750, run: () => stop.abort() });
  while (events.length) {
    events.sort((a, b) => a.time - b.time);
    const event = events.shift();
    now = event.time;
    event.run();
    await new Promise(resolve => setImmediate(resolve));
  }
  await done;
  return { scenario, latency, rate, lanes, width, ms: now, requests, peak, cancelled,
    sentMiB: sent, savedMiB: saved / block * 4 };
}

if (isMain(import.meta)) {
  for (const scenario of ["clean", "retry", "abort", "slow"]) {
    for (const lanes of [1, 2, 4]) {
      const link = scenario === "slow" ? [20, 16] : [100, 128];
      console.log(JSON.stringify(await simulate(lanes, 16 / lanes, scenario, ...link)));
    }
  }
}
