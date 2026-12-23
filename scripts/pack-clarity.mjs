#!/usr/bin/env node
// Write src/tools/edit-video/clarity-graph.json: everything in the hesitation
// model's ONNX file except its weights, plus where each weight sits in the
// publisher's weight.bin. clarity.js rebuilds the ONNX file from the two.
//
//   node scripts/pack-clarity.mjs <clarity.onnx> <weight.bin>
//
// Both inputs stay out of Git. weight.bin is pinned in clarity-origin.json
// (scripts/add-model.mjs writes that). The ONNX file is the Core ML program
// translated one operation at a time, with its 16-bit weights widened to 32.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { isMain } from "./args.mjs";
import origin from "../src/tools/edit-video/clarity-origin.json" with { type: "json" };
import { rebuildClarity, widen } from "../src/tools/edit-video/clarity.js";

const OUT = fileURLToPath(new URL("../src/tools/edit-video/clarity-graph.json", import.meta.url));
// Shapes, axes and scalar constants stay in the graph. Anything larger that is
// missing from weight.bin would be a weight, and weights never go in Git.
const LARGEST_CONSTANT = 64;

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// The fields of one protobuf message, as [number, value or bytes range].
function* fields(data, pos, end) {
  const varint = () => {
    let value = 0, scale = 1, byte;
    do {
      byte = data[pos++];
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte & 128);
    return value;
  };
  while (pos < end) {
    const tag = varint(), wire = tag & 7, id = Math.floor(tag / 8);
    if (wire === 0) yield { id, value: varint() };
    else if (wire === 2) {
      const size = varint();
      yield { id, start: pos, end: pos += size };
    } else if (wire === 5) yield { id, start: pos, end: pos += 4 };
    else if (wire === 1) yield { id, start: pos, end: pos += 8 };
    else throw Error("Unexpected protobuf field in the ONNX file");
  }
  assert.equal(pos, end);
}

// ModelProto.graph is field 7 and GraphProto.initializer is field 5. In a
// TensorProto, dims is 1, data_type is 2 and raw_data is 9.
function initializers(onnx) {
  const tensors = [];
  for (const graph of fields(onnx, 0, onnx.length)) {
    if (graph.id !== 7) continue;
    for (const item of fields(onnx, graph.start, graph.end)) {
      if (item.id !== 5) continue;
      const tensor = { dims: [] };
      for (const f of fields(onnx, item.start, item.end)) {
        if (f.id === 1) { assert.ok(f.value !== undefined, "packed dims"); tensor.dims.push(f.value); }
        if (f.id === 2) tensor.type = f.value;
        if (f.id === 9) Object.assign(tensor, { start: f.start, end: f.end });
      }
      assert.ok(tensor.end >= tensor.start, "tensor without raw data");
      tensors.push(tensor);
    }
  }
  return tensors;
}

// Core ML's weight file: a 64-byte header with the blob count, then blobs, each
// with a 64-byte header holding a marker, a type, a size and a data offset.
function blobs(weights) {
  const found = [], count = weights.readUInt32LE(0);
  for (let pos = 64; found.length < count;) {
    assert.equal(weights.readUInt32LE(pos), 0xdeadbeef, "blob marker");
    assert.equal(weights.readUInt32LE(pos + 4), 1, "16-bit float blob");
    const bytes = Number(weights.readBigUInt64LE(pos + 8)), start = Number(weights.readBigUInt64LE(pos + 16));
    found.push({ start, count: bytes / 2 });
    pos = Math.ceil((start + bytes) / 64) * 64;
  }
  return found;
}

export function packClarity(onnx, weights) {
  const stored = blobs(weights), tensors = [], graph = [];
  let end = 0;
  const same = (tensor, source, rows, cols) => {
    const bytes = new Uint8Array(tensor.end - tensor.start);
    widen(weights, source, rows, cols, bytes, 0);
    return Buffer.compare(bytes, onnx.subarray(tensor.start, tensor.end)) === 0;
  };
  for (const tensor of initializers(onnx)) {
    const count = (tensor.end - tensor.start) / 4, [a, b] = tensor.dims;
    let match;
    if (tensor.type === 1) for (const blob of stored) {
      if (blob.count !== count) continue;
      if (same(tensor, blob.start, count, 1)) match = [blob.start, count];
      // Core ML stores a linear layer's weights as the transpose of ONNX MatMul's.
      else if (tensor.dims.length === 2 && same(tensor, blob.start, b, a)) match = [blob.start, b, a];
      if (match) break;
    }
    if (!match) {
      assert.ok(tensor.end - tensor.start <= LARGEST_CONSTANT, "a large tensor is missing from weight.bin");
      continue;
    }
    graph.push(onnx.subarray(end, tensor.start));
    tensors.push([tensor.start - end, ...match]);
    end = tensor.end;
  }
  graph.push(onnx.subarray(end));
  return {
    bytes: onnx.length,
    sha256: sha256(onnx),
    tensors,
    graph: gzipSync(Buffer.concat(graph), { level: 9 }).toString("base64"),
  };
}

// One tensor per line keeps the file readable in a diff.
export const format = ({ bytes, sha256, tensors, graph }) => `{
  "bytes": ${bytes},
  "sha256": "${sha256}",
  "tensors": [
${tensors.map(t => "    " + JSON.stringify(t)).join(",\n")}
  ],
  "graph": "${graph}"
}
`;

if (isMain(import.meta)) {
  const [onnxFile, weightFile] = process.argv.slice(2);
  if (!onnxFile || !weightFile) {
    console.error("Usage: node scripts/pack-clarity.mjs <clarity.onnx> <weight.bin>");
    process.exit(1);
  }
  const [onnx, weights] = await Promise.all([readFile(onnxFile), readFile(weightFile)]);
  const [pinned] = Object.values(Object.values(origin)[0].files);
  assert.equal(sha256(weights), pinned.sha256, "weight.bin does not match clarity-origin.json");
  const packed = packClarity(onnx, weights);
  assert.ok(onnx.equals(await rebuildClarity(weights, packed)), "the rebuilt file differs");
  const text = format(packed);
  await writeFile(OUT, text);
  console.log(`Wrote ${OUT}: ${text.length} bytes, ${packed.tensors.length} weight tensors, ONNX ${packed.sha256}`);
}
