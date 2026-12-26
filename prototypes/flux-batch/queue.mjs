import { revision } from "./offline.mjs";

const grids = new Set(["512x512", "1024x1024", "1024x768", "768x1024", "1024x576", "576x1024"]);
const maxBytes = 6 * 1024 ** 2;
const capacity = 4;

function item(request, index) {
  const { prompt, width = 512, height = 512 } = request ?? {};
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1200 ||
      !Number.isInteger(width) || !Number.isInteger(height) || !grids.has(width + "x" + height))
    throw Error("Invalid image request at position " + (index + 1));
  // Batch-local position stays stable on retry, including repeated prompts.
  // Avoid writing prompt fingerprints into filenames or receipts.
  return { id: index + 1, prompt: prompt.trim(), width, height, attempt: 0, state: "queued" };
}

async function matches(blob, width, height, decode) {
  if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size > maxBytes || blob.size < 57)
    return false;
  try {
    // Check the declared size before allocating a bitmap. Require a complete
    // final chunk even when a decoder can recover a truncated image.
    const head = new DataView(await blob.slice(0, 24).arrayBuffer());
    const tail = new DataView(await blob.slice(-12).arrayBuffer());
    if (head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a ||
        head.getUint32(8) !== 13 || head.getUint32(12) !== 0x49484452 ||
        head.getUint32(16) !== width || head.getUint32(20) !== height ||
        tail.getUint32(0) !== 0 || tail.getUint32(4) !== 0x49454e44 || tail.getUint32(8) !== 0xae426082)
      return false;
    const bitmap = await decode(blob);
    const valid = bitmap.width === width && bitmap.height === height;
    bitmap.close?.();
    return valid;
  } catch {
    return false;
  }
}

// createWorker must return a dedicated local worker (see offlineWorkers).
// Each attempt owns its worker because FLUX replies don't carry a request ID.
export function imageQueue(requests, createWorker, {
  onChange = () => {}, decode = globalThis.createImageBitmap?.bind(globalThis),
} = {}) {
  if (!Array.isArray(requests) || !requests.length || requests.length > 100)
    throw Error("Queue 1 to 100 images");
  const rows = Array.from(requests, item);
  if (typeof createWorker !== "function" || typeof decode !== "function" || typeof onChange !== "function")
    throw Error("Provide a local worker, PNG decoder and change handler.");
  const pending = [...rows];
  const results = new Map();
  const batch = crypto.randomUUID();
  let active, blocked, disposed, inspected = false;

  function snapshot() {
    return {
      paused: blocked ?? (pending.length && results.size >= capacity ? "save_results" : null),
      items: rows.map(({ prompt, ...summary }) => summary),
    };
  }

  function update() {
    if (disposed) return;
    queueMicrotask(pump);
    onChange(snapshot());
  }

  function stop() {
    clearTimeout(active.idle);
    clearTimeout(active.limit);
    active.worker?.terminate();
    active = null;
  }

  function pump() {
    if (disposed || active || blocked || !pending.length || results.size >= capacity) return;
    const row = pending.shift();
    const { width, height, prompt } = row;
    const job = active = { row, inspecting: !inspected };
    row.attempt++;
    row.state = inspected ? "generating" : "checking";

    function finish(state, reason) {
      if (active !== job) return;
      stop();
      row.state = state;
      if (reason) row.reason = reason;
      if (reason === "stalled" || reason === "engine_error") inspected = false;
      if (reason === "needs_download" || reason === "transfer_blocked" || reason === "assets_unavailable") {
        inspected = false;
        blocked = reason;
      }
      update();
    }
    const stall = () => finish("failed", "stalled");
    function progress() {
      clearTimeout(job.idle);
      job.idle = setTimeout(stall, 120_000);
    }
    function generate() {
      job.inspecting = false;
      row.state = "generating";
      job.worker.postMessage({
        action: "generate", prompt, width, height, revision, retain: false, allowDownload: false,
      });
    }
    const fail = () => finish("failed", "engine_error");
    async function receive({ data }) {
      if (active !== job || job.finishing) return;
      if (data?.transfer) return finish("failed", "transfer_blocked");
      if (data?.error) return finish("failed", data.code === "needs_download" ? data.code : "engine_error");
      if (data?.revision !== undefined && data.revision !== revision)
        return finish("failed", "assets_unavailable");
      if (data?.activity === true) return progress();
      if (typeof data?.status === "string" && data.status && data.status.length <= 160) {
        if (job.lastStatus === data.status) return;
        job.lastStatus = data.status;
        return progress();
      } else if (job.inspecting) {
        if (data?.offline || data?.revision !== revision) return finish("failed", "assets_unavailable");
        if (data.ready !== true) return finish("failed", "needs_download");
        inspected = true;
        progress();
        generate();
      } else {
        job.finishing = true;
        if (data?.width !== width || data.height !== height || !await matches(data.blob, width, height, decode))
          return finish("failed", "invalid_png");
        if (active !== job) return;
        row.filename = `tooldrawer-${batch}-${String(row.id).padStart(3, "0")}-${width}x${height}.png`;
        results.set(row.id, data.blob);
        return finish("ready");
      }
      update();
    }
    job.limit = setTimeout(stall, 15 * 60_000);
    progress();
    try {
      job.worker = createWorker();
      job.worker.onerror = job.worker.onmessageerror = fail;
      job.worker.onmessage = event => receive(event).catch(fail);
      if (inspected) generate();
      else job.worker.postMessage({ action: "inspect", revision, allowDownload: false });
    } catch {
      return fail();
    }
    update();
  }

  function cancel(row) {
    if (active?.row === row) {
      // Only inspect retries a busy Web Lock during worker teardown.
      inspected = false;
      stop();
    } else if (row.state === "queued") pending.splice(pending.indexOf(row), 1);
    else return false;
    row.state = "cancelled";
    return true;
  }

  function retry(select) {
    if (disposed) return 0;
    const again = rows.filter(row => select(row) && ["failed", "cancelled"].includes(row.state));
    if (!again.length) return 0;
    for (const row of again) {
      delete row.reason;
      row.state = "queued";
    }
    if (blocked) pending.unshift(...again);
    else pending.push(...again);
    blocked = null;
    update();
    return again.length;
  }

  queueMicrotask(pump);
  return {
    snapshot,
    result: id => results.get(id),
    release(id) {
      if (!results.delete(id)) return false;
      rows[id - 1].state = "released";
      update();
      return true;
    },
    retry: id => retry(row => row.id === id) === 1,
    retryAll: () => retry(() => true),
    cancel(id) {
      const row = rows.find(r => r.id === id);
      if (!row || !cancel(row)) return false;
      update();
      return true;
    },
    cancelAll() {
      rows.forEach(cancel);
      blocked = null;
      update();
    },
    dispose() {
      disposed = true;
      rows.forEach(cancel);
      blocked = null;
      results.clear();
      for (const row of rows) {
        row.prompt = "";
        if (row.state === "ready") row.state = "released";
      }
    },
  };
}
