// The Background Remover's pinned model stores 8-bit weights and runs them
// through ConvInteger, which has no WebGPU kernel. Rewrite those bytes on the
// device into the same network with ordinary float convolutions. Nothing else
// is downloaded, and the weights are the ones the CPU path uses.
//
// Each ConvInteger > Cast > Mul > Add chain becomes one Conv. Its weights are
// (q - zero point) * scale. `half` writes 16-bit floats, for a GPU with
// shader-f16, and casts at the input and output so both stay 32-bit.
//
// Returns the new model and its weights as separate files for the runtime,
// which sends those straight to the GPU. Inside the model they would pass
// through the runtime's WASM memory, which never shrinks again.
//
// Serialized into the worker: no imports or outside variables. An unexpected
// model throws, and the caller uses the CPU path.
export function floatCutout(model, half) {
  const unexpected = () => Object.assign(Error("Unexpected model format"), { code: "decode_failed" });
  // The last three are ONNX tensor types.
  const INPUT = "pixel_values", OUTPUT = "alphas", FLOAT = 1, BYTE = 2, HALF = 10;

  // ---- Protobuf, only what this file uses. ----
  const text = b => String.fromCharCode(...b);
  function reader(b) {
    let at = 0;
    return {
      more: () => at < b.length,
      at: () => at,
      skip(n) { if ((at += n) > b.length) throw unexpected(); return at; },
      varint() {
        let value = 0, scale = 1, byte;
        do {
          if (at >= b.length) throw unexpected();
          byte = b[at++];
          value += (byte & 127) * scale;
          scale *= 128;
        } while (byte > 127);
        return value;
      },
    };
  }
  function fields(b) {
    const out = [], r = reader(b);
    while (r.more()) {
      const start = r.at(), tag = r.varint(), field = { id: tag >>> 3 };
      switch (tag & 7) {
        case 0: field.n = r.varint(); break;
        case 1: r.skip(8); break;
        case 2: { const size = r.varint(), from = r.at(); field.body = b.subarray(from, r.skip(size)); break; }
        case 5: r.skip(4); break;
        default: throw unexpected();
      }
      field.raw = b.subarray(start, r.at());
      out.push(field);
    }
    return out;
  }
  // A repeated number, packed or not.
  function numbers(f) {
    if (!f.body) return [f.n];
    const out = [], r = reader(f.body);
    while (r.more()) out.push(r.varint());
    return out;
  }
  function varints(values) {
    const out = [];
    for (let v of values) {
      for (; v > 127; v = Math.floor(v / 128)) out.push((v % 128) | 128);
      out.push(v);
    }
    return Uint8Array.from(out);
  }
  const size = parts => parts.reduce((n, p) => n + p.length, 0);
  const field = (id, parts) => [varints([id * 8 + 2, size(parts)]), ...parts];
  const string = (id, s) => field(id, [Uint8Array.from(s, c => c.charCodeAt(0))]);
  const number = (id, n) => varints([id * 8, n]);
  function join(parts) {
    const out = new Uint8Array(size(parts));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  const node = (op, inputs, outputs, attributes = []) => field(1, [
    ...inputs.flatMap(i => string(1, i)), ...outputs.flatMap(o => string(2, o)), ...string(4, op), ...attributes]);
  const cast = (from, to, type) => node("Cast", [from], [to], field(5, [...string(1, "to"), number(3, type), number(20, 2)]));
  const files = [], entry = (key, value) => field(13, [...string(1, key), ...string(2, String(value))]);
  const tensor = (name, dims, { buffer }) => {
    const data = new Uint8Array(buffer), head = [...field(1, [varints(dims)]), number(2, half ? HALF : FLOAT), ...string(8, name)];
    if (data.length < 4096) return field(5, [...head, ...field(9, [data])]);
    files.push({ path: name, data });
    return field(5, [...head, ...entry("location", name), ...entry("offset", 0), ...entry("length", data.length), number(14, 1)]);
  };

  // Round to the nearest 16-bit float, ties to even. Too large a value stays finite.
  const f32 = new Float32Array(1), bits = new Uint32Array(f32.buffer);
  function toHalf(value) {
    f32[0] = value;
    const x = bits[0], sign = (x >>> 16) & 0x8000, exponent = ((x >>> 23) & 255) - 112, fraction = x & 0x7fffff;
    if (exponent < -10) return sign;
    const shift = exponent > 0 ? 13 : 14 - exponent;
    const whole = exponent > 0 ? (exponent << 23) | fraction : fraction | 0x800000;
    const rest = whole % 2 ** shift, tie = 2 ** (shift - 1);
    let h = Math.floor(whole / 2 ** shift);
    if (rest > tie || (rest === tie && h & 1)) h++;
    return sign | Math.min(h, 0x7bff);
  }
  const floats = values => half ? Uint16Array.from(values, toHalf) : Float32Array.from(values);

  // ---- The graph. ----
  const top = fields(model), graph = fields(top.find(f => f.id === 7)?.body ?? (() => { throw unexpected(); })());
  const tensors = new Map(), nodes = [];
  for (const f of graph) {
    if (f.id === 5) {
      const t = { dims: [], raw: f.raw };
      for (const p of fields(f.body)) {
        if (p.id === 1) t.dims.push(...numbers(p));
        else if (p.id === 2) t.type = p.n;
        else if (p.id === 8) t.name = text(p.body);
        // raw_data or float_data, then int32_data, which also holds single bytes.
        else if (p.id === 9 || p.id === 4) t.data = p.body;
        else if (p.id === 5) t.data = Uint8Array.from(numbers(p));
      }
      tensors.set(t.name, t);
    } else if (f.id === 1) {
      const n = { inputs: [], outputs: [], rest: [], raw: f.raw };
      for (const p of fields(f.body)) {
        if (p.id === 1) n.inputs.push(text(p.body));
        else if (p.id === 2) n.outputs.push(text(p.body));
        else if (p.id === 4) n.op = text(p.body);
        else n.rest.push(p.raw);
      }
      nodes.push(n);
    }
  }
  // A constant of this type.
  const constant = (name, type) => {
    const t = tensors.get(name);
    if (!t?.data || t.type !== type) throw unexpected();
    return t;
  };
  const values = name => {
    const { data } = constant(name, FLOAT);
    if (data.length % 4) throw unexpected();
    return new Float32Array(data.slice().buffer);
  };
  const maker = new Map(), users = new Map();
  for (const n of nodes) {
    for (const o of n.outputs) maker.set(o, n);
    for (const i of n.inputs) users.set(i, [...(users.get(i) ?? []), n]);
  }
  // The only node that reads this one's output, which must be an `op`.
  const then = (n, op) => {
    const next = users.get(n.outputs[0]) ?? [];
    if (next.length !== 1 || next[0].op !== op) throw unexpected();
    return next[0];
  };

  // The node that makes this node's other input, which must be an `op`.
  const other = (n, input, op) => {
    const from = maker.get(n.inputs.find(i => i !== input));
    if (n.inputs.length !== 2 || from?.op !== op) throw unexpected();
    return from;
  };

  const weights = new Map(), dropped = new Set();
  for (const n of nodes) {
    if (n.op !== "ConvInteger") continue;
    const real = then(n, "Cast"), scaled = then(real, "Mul"), sum = then(scaled, "Add");
    // The input was quantized just before, to bytes with a scale and a zero point.
    const source = maker.get(n.inputs[0]), [bytes, inputScale, inputZero] = source?.outputs ?? [];
    if (source?.op !== "DynamicQuantizeLinear" || n.inputs[0] !== bytes || n.inputs[2] !== inputZero) throw unexpected();
    // A bias reaches the Add through a Reshape. The scale is input scale * weight scale.
    const bias = other(sum, scaled.outputs[0], "Reshape").inputs[0], scales = other(scaled, real.outputs[0], "Mul").inputs;
    if (scales.length !== 2 || !scales.includes(inputScale)) throw unexpected();
    const quantized = constant(n.inputs[1], BYTE), zero = constant(n.inputs[3], BYTE).data, step = values(scales.find(i => i !== inputScale));
    if (zero.length !== 1 || step.length !== 1) throw unexpected();
    const name = n.inputs[1] + "_float";
    if (!weights.has(name)) {
      const table = floats(Array.from({ length: 256 }, (_, q) => (q - zero[0]) * step[0]));
      const data = new table.constructor(quantized.data.length), from = quantized.data;
      for (let i = 0; i < data.length; i++) data[i] = table[from[i]];
      weights.set(name, tensor(name, quantized.dims, data));
    }
    if (!weights.has(bias)) weights.set(bias, tensor(bias, constant(bias, FLOAT).dims, floats(values(bias))));
    // Take the chain's place, reading the input it had before quantizing.
    Object.assign(n, { op: "Conv", inputs: [source.inputs[0], name, bias], outputs: sum.outputs, changed: true });
    for (const old of [real, scaled, sum]) dropped.add(old);
  }
  if (!weights.size) throw unexpected();

  // Drop the quantizing steps nothing reads any more.
  let live = nodes.filter(n => !dropped.has(n));
  for (let count = -1; count !== live.length;) {
    count = live.length;
    const read = new Set([OUTPUT, ...live.flatMap(n => n.inputs)]);
    live = live.filter(n => n.outputs.some(o => read.has(o)));
  }
  if (half) {
    const rename = (names, name) => names.map(n => n === name ? name + "_half" : n);
    for (const n of live) {
      if (!n.inputs.includes(INPUT) && !n.outputs.includes(OUTPUT)) continue;
      Object.assign(n, { inputs: rename(n.inputs, INPUT), outputs: rename(n.outputs, OUTPUT), changed: true });
    }
  }
  const read = new Set(live.flatMap(n => n.inputs));
  const body = [
    ...(half ? cast(INPUT, INPUT + "_half", HALF) : []),
    ...live.flatMap(n => n.changed ? node(n.op, n.inputs, n.outputs, n.rest) : [n.raw]),
    ...(half ? cast(OUTPUT + "_half", OUTPUT, FLOAT) : []),
    ...[...weights.values()].flat(),
    ...[...tensors].filter(([name]) => read.has(name) && !weights.has(name)).map(([, t]) => t.raw),
    // Keep the rest except recorded types (13), which described the old graph.
    ...graph.filter(f => ![1, 5, 13].includes(f.id)).map(f => f.raw),
  ];
  return { model: join(top.flatMap(f => f.id === 7 ? field(7, body) : [f.raw])), files };
}
