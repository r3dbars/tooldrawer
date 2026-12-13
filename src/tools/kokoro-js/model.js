// A reader for the pinned Kokoro Q8 graph only. The caller must verify the
// model's SHA-256 first. This is not a loader for user-supplied ONNX files.
const utf8 = new TextDecoder();
const text = (bytes) => utf8.decode(bytes);
function fields(bytes, packed = false) {
  const out = {};
  let i = 0;
  function int() {
    let n = 0,
      shift = 0,
      byte;
    do {
      byte = bytes[i++];
      if (shift < 32) n |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    return n;
  }
  if (packed) {
    const list = [];
    while (i < bytes.length) list.push(int());
    return list;
  }
  while (i < bytes.length) {
    const tag = int(),
      wire = tag & 7;
    const list = (out[tag >>> 3] ??= []);
    if (wire === 0) list.push(int());
    else if (wire === 2) {
      const size = int();
      list.push(bytes.subarray(i, (i += size)));
    } else if (wire === 5) {
      list.push(new DataView(bytes.buffer, bytes.byteOffset + i, 4).getFloat32(0, true));
      i += 4;
    } else throw Error("Unexpected Kokoro graph field");
  }
  return out;
}

function weight(t) {
  const s = t[1] || [],
    kind = t[2][0],
    raw = t[9]?.[0];
  if (!raw) {
    const values = t[4] || t[5] || t[7];
    const packed = values[0] instanceof Uint8Array;
    if (packed && kind === 1) {
      const v = values[0];
      return { s, d: new Float32Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.length)) };
    }
    return { s, d: Float32Array.from(packed ? fields(values[0], true) : values) };
  }
  if (kind === 2) return { s, d: raw };
  if (kind === 3) return { s, d: new Int8Array(raw.buffer, raw.byteOffset, raw.length) };
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
  if (kind === 1) return { s, d: new Float32Array(buf) };
  if (kind === 6) return { s, d: new Int32Array(buf) };
  if (kind === 7) return { s, d: Float32Array.from(new BigInt64Array(buf), Number) };
  throw Error("Unknown weight type");
}

export function parseModel(bytes) {
  const graph = fields(fields(bytes)[7][0]);
  const initial = new Map(),
    last = new Map();
  for (const entry of graph[5]) {
    const t = fields(entry);
    initial.set(text(t[8][0]), weight(t));
  }
  const nodes = graph[1].map((entry, index) => {
    const node = fields(entry);
    const op = text(node[4][0]),
      attrs = {};
    for (const field of node[5] || []) {
      const a = fields(field);
      attrs[text(a[1][0])] =
        a[2]?.[0] ?? a[3]?.[0] ?? a[8] ?? (a[4] ? text(a[4][0]) : weight(fields(a[5][0])).d[0]);
    }
    const inputs = node[1].map(text);
    for (const name of inputs) last.set(name, index);
    return { op, attrs, inputs, outputs: node[2].map(text) };
  });
  return { initial, nodes, last };
}
