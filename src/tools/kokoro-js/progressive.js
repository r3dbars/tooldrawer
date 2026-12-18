// Workerless iPhone QA only. The compact file is one request. Its signed-off
// manifest pins each 4 MiB chunk, including the graph and the decoder tables.
import { decodeKokoroCompact } from "../kokoro-compact.js";
import { mirrorSpec, verifyModel } from "./fetch.js";
import { parseModel } from "./model.js";
import { withCode } from "./telemetry.js";

const chunk = 4 * 1024 * 1024;

export async function progressiveGraph(file, signal, progress, load, onVerified) {
  const spec = file.compact;
  const response = await fetch(mirrorSpec(spec).url, {
    signal, cache:"force-cache", credentials:"omit", referrerPolicy:"no-referrer",
  });
  if (!response.ok || !response.body) throw withCode(Error("Compact download failed"), "fetch_failed", response.status);
  const reader = response.body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  // The pinned Q8 header has odd length. Align the payload for zero-copy
  // Uint16 reads. A different layout must pass the decoder's alignment check.
  const raw = new Uint8Array(spec.bytes + 1).subarray(1);
  let received = 0, checked = 0, reported = 0;
  async function requireBytes(end) {
    if (end > raw.length) throw withCode(Error("Invalid compact offset"), "size_mismatch");
    signal.throwIfAborted();
    while (checked < end) {
      const next = Math.min(checked + chunk, raw.length);
      while (received < next) {
        const {done, value} = await reader.read();
        signal.throwIfAborted();
        if (done || received + value.length > raw.length)
          throw withCode(Error("Incomplete compact model"), done ? "truncated" : "size_mismatch");
        raw.set(value, received);
        received += value.length;
        if (received - reported >= 500000) {
          reported = received;
          progress({mb:received / raw.length * file.bytes / 1e6});
        }
      }
      await verifyModel(raw.subarray(checked, next), {options:{integrity:"sha256-" + spec.parts[checked / chunk]}});
      checked = next;
      if (checked === raw.length) {
        if (!(await reader.read()).done) throw withCode(Error("Extra compact bytes"), "size_mismatch");
        load.mark("fetch_done", {bytes_mb:received / 1e6, transfer:"stream"});
      }
    }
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

    // Only stop at nodes that need more of the file than any earlier node.
    let required = -1, cursor = 0, blocked = 0;
    graph.weightGates = graph.nodes.map(node => {
      const end = Math.max(-1, ...node.inputs.map(key => index.get(offsets.get(graph.initial.get(key))) ?? -1));
      if (end <= required) return null;
      required = end;
      return async () => {
        const start = performance.now();
        await requireBytes(records[end + 1]?.start ?? raw.length);
        while (cursor <= end) {
          const {decode, tensor} = records[cursor++];
          const {d} = tensor, rawStart = offsets.get(tensor);
          decode();
          // The parser copies unaligned float tensors instead of aliasing.
          if (d.buffer !== bytes.buffer)
            new Uint8Array(d.buffer, d.byteOffset, d.byteLength).set(bytes.subarray(rawStart, rawStart + d.byteLength));
        }
        if (cursor === records.length) {
          await verifyModel(bytes, mirrorSpec({sha256:spec.decoded}), load);
          signal.throwIfAborted();
          delete graph.weightGates;
          onVerified(bytes, blocked + performance.now() - start);
        }
        blocked += performance.now() - start;
      };
    });
    if (required !== records.length - 1) throw Error("Incomplete weight schedule");
    return {graph, cancel};
  } catch (error) {
    cancel();
    throw error;
  }
}
