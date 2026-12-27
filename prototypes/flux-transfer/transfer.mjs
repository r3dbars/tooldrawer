import { createHash } from "node:crypto";

// Offline scheduler experiment. read is bound to one authorized, pinned file.
// It owns response policy, bounded body reads, idle timeout and signal handling.
export class PartialWindow extends Error {}

export async function transfer({
  pin, read, write, signal, block = 4 * 1024 ** 2, lanes = 2, width = 8,
  missing = Array.from(pin.parts.keys()),
}) {
  signal?.throwIfAborted();
  if (![block, lanes, width, pin.bytes].every(n => Number.isSafeInteger(n) && n > 0) ||
      block > 4194304 || lanes > 4 || lanes * width > 16 ||
      pin.parts.length !== Math.ceil(pin.bytes / block))
    throw Error("Invalid transfer bounds");

  const jobs = [];
  let previous = -1;
  for (const i of missing) {
    if (!Number.isSafeInteger(i) || i <= previous || i >= pin.parts.length ||
        typeof pin.parts[i] !== "string") throw Error("Invalid part");
    const last = jobs.at(-1);
    if (last && last.end === i && i - last.first < width) last.end++;
    else jobs.push({ first: i, end: i + 1 });
    previous = i;
  }

  const stop = new AbortController();
  const abort = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const check = () => stop.signal.throwIfAborted();
  async function get(first, end) {
    check();
    const start = first * block, limit = Math.min(end * block, pin.bytes);
    const bytes = await read(start, limit, stop.signal);
    check();
    if (!(bytes instanceof Uint8Array) || bytes.length !== limit - start)
      throw Error("Invalid range size");
    return bytes;
  }

  async function load({ first, end }) {
    try {
      return await get(first, end);
    } catch (error) {
      check();
      if (!(error instanceof PartialWindow) || end === first + 1) throw error;
      // The failed window is discarded. Retry in two smaller ranges, once each.
      return null;
    }
  }

  function save(first, bytes) {
    for (let offset = 0; offset < bytes.length; offset += block) {
      check();
      const part = bytes.subarray(offset, offset + block);
      const index = first + offset / block;
      const hash = createHash("sha256").update(part).digest("base64");
      if (hash !== pin.parts[index]) throw Error("Part verification failed");
      if (write(index * block, part) !== part.length) throw Error("Short write");
      check();
    }
  }

  // Retain a slot until its ordered writes finish, even if newer reads win.
  const queue = [];
  let next = 0;
  function fill() {
    while (next < jobs.length && queue.length < lanes) {
      check();
      queue.push(load(jobs[next++]).catch(error => {
        stop.abort(error);
      }));
    }
  }
  try {
    fill();
    for (const { first, end } of jobs) {
      const window = await queue[0];
      check();
      if (window) save(first, window);
      else {
        const middle = first + Math.ceil((end - first) / 2);
        save(first, await get(first, middle));
        save(middle, await get(middle, end));
      }
      queue.shift();
      fill();
    }
  } catch (error) {
    stop.abort(error);
    await Promise.allSettled(queue);
    throw stop.signal.reason;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
