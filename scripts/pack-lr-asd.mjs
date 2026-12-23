#!/usr/bin/env node
// Write src/tools/reframe-video/lr-asd-graph.json: everything in the speaker
// model's two ONNX files except their weights, plus where each weight sits in
// the publisher's weight file. lr-asd.js rebuilds the ONNX files from the two.
//
//   node scripts/pack-lr-asd.mjs <front.onnx> <back.onnx> <finetuning_TalkSet.model>
//
// All inputs stay out of Git. The weight file is pinned in origins.json
// (scripts/add-model.mjs writes that). The ONNX files are the publisher's
// network written out one operation at a time, with every weight unchanged.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { isMain } from "./args.mjs";
import origins from "../src/tools/reframe-video/origins.json" with { type: "json" };
import { rebuildGraph } from "../src/tools/reframe-video/lr-asd.js";

const OUT = fileURLToPath(new URL("../src/tools/reframe-video/lr-asd-graph.json", import.meta.url));
// Shapes, axes and scalar constants stay in the graph. Anything larger that is
// missing from the weight file would be a weight, and weights never go in Git.
export const LARGEST_CONSTANT = 64;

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

// Every constant in the file, in file order. ModelProto.graph is field 7. In
// GraphProto, node is 1 and initializer is 5. NodeProto.attribute is 5. In a
// TensorProto, data_type is 2 and raw_data is 9.
export function constants(onnx) {
  const found = [];
  for (const graph of fields(onnx, 0, onnx.length)) {
    if (graph.id !== 7) continue;
    for (const item of fields(onnx, graph.start, graph.end)) {
      if (item.id === 1) {
        for (const f of fields(onnx, item.start, item.end)) if (f.id === 5) found.push({ start: f.start, end: f.end });
      }
      if (item.id !== 5) continue;
      const tensor = {};
      for (const f of fields(onnx, item.start, item.end)) {
        if (f.id === 2) tensor.type = f.value;
        if (f.id === 9) Object.assign(tensor, { start: f.start, end: f.end });
      }
      assert.ok(tensor.end >= tensor.start, "tensor without raw data");
      found.push(tensor);
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// Where one tensor's bytes sit in the weight file. ONNX orders a GRU's three
// gates differently, and joins its two biases, so those match in 3 or 6 pieces.
function find(bytes, weights) {
  for (const count of [1, 3, 6]) {
    if (bytes.length % count) continue;
    const size = bytes.length / count;
    const from = Array.from({ length: count }, (_, i) => weights.indexOf(bytes.subarray(i * size, (i + 1) * size)));
    if (from.every(at => at >= 0)) return from.map(at => [at, size]);
  }
}

export function packGraph(onnx, weights) {
  const runs = [], graph = [];
  let end = 0;
  for (const constant of constants(onnx)) {
    const bytes = onnx.subarray(constant.start, constant.end);
    if (bytes.length <= LARGEST_CONSTANT && constant.type !== 1) continue;
    const pieces = constant.type === 1 && find(bytes, weights);
    if (!pieces) {
      assert.ok(bytes.length <= LARGEST_CONSTANT, "a large tensor is missing from the weight file");
      continue;
    }
    let at = constant.start;
    for (const [from, size] of pieces) {
      graph.push(onnx.subarray(end, at));
      runs.push([at - end, from, size]);
      end = at += size;
    }
  }
  graph.push(onnx.subarray(end));
  return {
    bytes: onnx.length,
    sha256: sha256(onnx),
    runs,
    graph: gzipSync(Buffer.concat(graph), { level: 9 }).toString("base64"),
  };
}

// One run per line keeps the file readable in a diff.
export const format = graphs => `{
${Object.entries(graphs).map(([name, { bytes, sha256, runs, graph }]) => `  "${name}": {
    "bytes": ${bytes},
    "sha256": "${sha256}",
    "runs": [
${runs.map(run => "      " + JSON.stringify(run)).join(",\n")}
    ],
    "graph": "${graph}"
  }`).join(",\n")}
}
`;

if (isMain(import.meta)) {
  const inputs = process.argv.slice(2);
  if (inputs.length !== 3) {
    console.error("Usage: node scripts/pack-lr-asd.mjs <front.onnx> <back.onnx> <finetuning_TalkSet.model>");
    process.exit(1);
  }
  const [front, back, weights] = await Promise.all(inputs.map(file => readFile(file)));
  const [pinned] = Object.values(origins["lr-asd-talkset"].files);
  assert.equal(sha256(weights), pinned.sha256, "the weight file does not match origins.json");
  const graphs = { front: packGraph(front, weights), back: packGraph(back, weights) };
  for (const [name, onnx] of Object.entries({ front, back })) {
    assert.ok(onnx.equals(await rebuildGraph(weights, graphs[name])), `the rebuilt ${name} file differs`);
  }
  const text = format(graphs);
  await writeFile(OUT, text);
  for (const [name, { runs, bytes, sha256 }] of Object.entries(graphs)) console.log(`${name}: ${bytes} bytes, ${runs.length} runs, ONNX ${sha256}`);
  console.log(`Wrote ${OUT}: ${text.length} bytes`);
}
