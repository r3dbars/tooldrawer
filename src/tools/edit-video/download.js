// Downloads one pinned model file and checks it against its hashes on the way in.
// assets.js and clarity.js save the result in Cache Storage.

const BLOCK = 4 * 1024 * 1024; // One hash in `parts` covers this much.
const STALLED_MS = 12000;

// Messages contain "download" and never a URL or file name (docs/model-delivery.md).
export const fault = (message, code, status) => Object.assign(Error(message), status ? { code, status } : { code });

// Waits before each new try while the connection is down, 17.5 s in all.
const WAITS = [500, 2000, 5000, 10000];
// Bytes that arrived but are wrong seldom improve, so they get one more try.
const DAMAGED = ["hash_mismatch", "size_mismatch"];

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

// The largest file is over 400 MB, so a new try continues after the last block
// that passed its check. Each new block earns the full set of tries again.
export async function download(url, file, signal, report) {
  const state = { bytes: new Uint8Array(file.bytes), checked: 0 };
  for (let failures = 0; ;) {
    const before = state.checked;
    try {
      await transfer(url, file, state, signal, report);
      return state.bytes;
    } catch (error) {
      signal?.throwIfAborted();
      failures = state.checked > before ? 1 : failures + 1;
      const tries = DAMAGED.includes(error.code) ? 1 : WAITS.length;
      if (failures > tries || error.status < 500) throw error;
      await pause(WAITS[failures - 1], signal);
    }
  }
}

async function transfer(url, file, state, signal, report) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  // Times network waits only. Hashing may take as long as it needs.
  let timer;
  const network = async work => {
    timer = setTimeout(() => controller.abort(fault("Model download timed out", "timeout")), STALLED_MS);
    try { return await work; } finally { clearTimeout(timer); }
  };
  try {
    const response = await network(fetch(url, {
      // Cache Storage keeps the checked copy. A second one would waste the disk.
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      ...(state.checked && { headers: { Range: `bytes=${state.checked}-` } }),
    }));
    if (!response.ok || !response.body) {
      throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
    }
    // A host that ignores Range sends the whole file again.
    if (response.status !== 206) state.checked = 0;
    const { bytes } = state, reader = response.body.getReader();
    let used = state.checked;
    for (;;) {
      const { done, value } = await network(reader.read());
      if (done) break;
      if (used + value.length > bytes.length) throw fault("Unexpected model download size", "size_mismatch");
      bytes.set(value, used);
      used += value.length;
      report(used / bytes.length);
      while (state.checked < used) {
        const end = Math.min(state.checked + BLOCK, bytes.length);
        if (used < end) break;
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.subarray(state.checked, end)));
        if (btoa(String.fromCharCode(...hash)) !== file.parts[state.checked / BLOCK]) {
          throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
        }
        state.checked = end;
      }
    }
    if (used !== bytes.length) throw fault("Incomplete model download", "truncated");
  } catch (error) {
    // A failure after the last block still needs a whole new request.
    if (state.checked === file.bytes) state.checked = 0;
    // Browsers differ in what a read reports after an abort. The reason is ours.
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(error); // Stops a body nobody will read.
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
