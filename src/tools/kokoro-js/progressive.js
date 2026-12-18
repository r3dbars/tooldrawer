// Workerless iPhone QA only. The compact file is one request. Its signed-off
// checkpoints cover the graph, decoder tables and all compressed weights.
import { decodeKokoroCompact } from "../kokoro-compact.js";
import { mirrorSpec, verifyModel } from "./fetch.js";
import { parseModel } from "./model.js";
import { withCode } from "./telemetry.js";
import { sha256, stride, parts } from "./early-pins.js";

export async function progressiveGraph(file, signal, progress, load, onVerified) {
  const spec = file.compact;
  if (spec.sha256 !== sha256 || Math.ceil(spec.bytes / stride) !== parts.length)
    throw Error("Missing compact checkpoints");
  const response = await fetch(mirrorSpec(spec).url, {
    signal, cache:"force-cache", credentials:"omit", referrerPolicy:"no-referrer",
  });
  if (!response.ok || !response.body) throw withCode(Error("Compact download failed"), "fetch_failed", response.status);
  const reader = response.body.getReader();
  let stopped = false;
  const cancel = () => {
    stopped = true;
    return reader.cancel().catch(() => {});
  };
  // The pinned Q8 header has odd length. Align the payload for zero-copy
  // Uint16 reads. A different layout must pass the decoder's alignment check.
  const raw = new Uint8Array(spec.bytes + 1).subarray(1);
  let received = 0;
  async function readTo(next) {
    while (received < next) {
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (stopped) throw Error("Stopped compact stream");
      if (done || received + value.length > raw.length)
        throw withCode(Error("Incomplete compact model"), done ? "truncated" : "size_mismatch");
      raw.set(value, received);
      received += value.length;
    }
  }
  async function checkPart(i, next) {
    await verifyModel(raw.subarray(i * stride, next), {options:{integrity:"sha256-" + parts[i]}});
    signal.throwIfAborted();
    if (next === raw.length && !(await reader.read()).done)
      throw withCode(Error("Extra compact bytes"), "size_mismatch");
    signal.throwIfAborted();
    if (stopped) throw Error("Stopped compact stream");
    progress({mb:next / raw.length * file.bytes / 1e6});
    if (next === raw.length) load.mark("fetch_done", {bytes_mb:received / 1e6, transfer:"stream"});
  }

  // While Web Crypto checks one immutable slice, read the next into
  // disjoint storage. Keep at most one slice ahead of verification.
  let tail = Promise.resolve(), reading = tail, previous = tail;
  const checkpoints = parts.map((_, i) => {
    const next = Math.min((i + 1) * stride, raw.length);
    reading = Promise.all([reading, previous]).then(() => readTo(next));
    previous = tail;
    tail = Promise.all([tail, reading]).then(() => checkPart(i, next));
    return tail;
  });
  // A later part can fail before the graph needs it. Stop the transfer
  // immediately and let the original rejection reach the waiting gate.
  tail.catch(() => reader.cancel().catch(() => {}));
  async function requireBytes(end) {
    if (end > raw.length) throw withCode(Error("Invalid compact offset"), "size_mismatch");
    await checkpoints[Math.ceil(end / stride) - 1];
    signal.throwIfAborted();
  }

  try {
    await requireBytes(8);
    await requireBytes(8 + new DataView(raw.buffer, raw.byteOffset).getUint32(4, true));
    const records = [], index = new Map();
    const bytes = await decodeKokoroCompact(raw, (offset, start, decode) => {
      if (start < (records.at(-1)?.start ?? 0) || start > raw.length) throw Error("Invalid weight order");
      index.set(offset, records.length);
      records.push({start, decode});
    });
    if (bytes.length !== file.bytes || !records.length) throw Error("Invalid model layout");
    const offsets = new Map();
    const graph = parseModel(bytes, false, offsets);
    for (const tensor of graph.initial.values()) {
      const record = records[index.get(offsets.get(tensor))];
      if (record) record.tensor = tensor;
    }
    if (records.some(record => !record.tensor)) throw Error("Unmapped weight");

    // Decode verified tensors in order as bytes arrive, even when the
    // graph is waiting for other assets. Hash the full model as soon as
    // the last write finishes, in parallel with the remaining computation.
    let decoded = Promise.resolve();
    const ready = records.map(({decode, tensor}, i) => {
      decoded = decoded.then(async () => {
        await requireBytes(records[i + 1]?.start ?? raw.length);
        if (stopped) throw Error("Stopped compact stream");
        decode();
        // Unaligned floats were copied by the parser instead of aliased.
        const {d} = tensor, rawStart = offsets.get(tensor);
        if (d.buffer !== bytes.buffer)
          new Uint8Array(d.buffer, d.byteOffset, d.byteLength).set(bytes.subarray(rawStart, rawStart + d.byteLength));
        if (i === records.length - 1) await verifyModel(bytes, mirrorSpec({sha256:spec.decoded}), load);
      });
      return decoded;
    });
    decoded.catch(cancel);

    // Stop only at nodes that require a later tensor than earlier nodes.
    let required = -1, blocked = 0;
    graph.weightGates = graph.nodes.map(node => {
      const end = Math.max(-1, ...node.inputs.map(key => index.get(offsets.get(graph.initial.get(key))) ?? -1));
      if (end <= required) return null;
      required = end;
      return async () => {
        const start = performance.now();
        await ready[end];
        signal.throwIfAborted();
        blocked += performance.now() - start;
        if (end === records.length - 1) {
          if (stopped) throw Error("Stopped compact stream");
          delete graph.weightGates;
          onVerified(bytes, blocked);
        }
      };
    });
    if (required !== records.length - 1) throw Error("Incomplete weight schedule");
    return {graph, cancel};
  } catch (error) {
    cancel();
    throw error;
  }
}
