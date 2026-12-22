// Kokoro's quantized graph runs its 87 convolutions with ConvInteger, which
// onnxruntime's CPU build runs several times slower than a float Conv. Rewrite
// each one to a Conv over the same weights:
//
//   before  DynamicQuantizeLinear > ConvInteger > Add (rounded bias) > Cast > Mul
//   after   DequantizeLinear (weights) > Conv (with the original float bias)
//
// Only graph nodes change. The weights keep their verified bytes, and
// onnxruntime turns them into floats while it loads the model.

const NODE = 1, INPUT = 1, OUTPUT = 2, OP_TYPE = 4, GRAPH = 7;

function* fields(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0, scale = 1, byte;
    do {
      byte = bytes[at++];
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte > 127);
    return value;
  };
  while (at < bytes.length) {
    const start = at, tag = varint(), wire = tag & 7;
    if (wire !== 0 && wire !== 2) throw new Error("Unexpected model format");
    const size = varint();
    const body = wire === 2 ? bytes.subarray(at, (at += size)) : null;
    if (at > bytes.length) throw new Error("Unexpected model format");
    yield { id: tag >>> 3, body, raw: bytes.subarray(start, at) };
  }
}

function field(id, body) {
  const head = [(id << 3) | 2];
  let size = body.length;
  for (; size > 127; size = Math.floor(size / 128)) head.push((size % 128) | 128);
  return Buffer.concat([Buffer.from([...head, size]), body]);
}

function readNode({ body, raw }) {
  const node = { raw, inputs: [], outputs: [], op: "", rest: [] };
  for (const part of fields(body)) {
    if (part.id === INPUT) node.inputs.push(part.body.toString());
    else if (part.id === OUTPUT) node.outputs.push(part.body.toString());
    else if (part.id === OP_TYPE) node.op = part.body.toString();
    else node.rest.push(part.raw);
  }
  return node;
}

function writeNode(op, inputs, outputs, rest = []) {
  const text = (id, value) => field(id, Buffer.from(value));
  const raw = field(NODE, Buffer.concat([
    ...inputs.map((name) => text(INPUT, name)), ...outputs.map((name) => text(OUTPUT, name)), text(OP_TYPE, op), ...rest,
  ]));
  return { raw, inputs, outputs, op };
}

// Takes and returns a whole ONNX file. Any graph other than Kokoro's fails here
// or at the caller's hash check.
export function floatConvolutions(model) {
  const top = [...fields(model)];
  const graph = [...fields(top.find((part) => part.id === GRAPH).body)];
  let nodes = graph.filter((part) => part.id === NODE).map(readNode);

  const made = new Map(nodes.flatMap((node) => node.outputs.map((name) => [name, node])));
  const readers = new Map();
  for (const node of nodes) for (const name of node.inputs) readers.set(name, [...(readers.get(name) ?? []), node]);
  const next = (node, op) => {
    const uses = readers.get(node.outputs[0]) ?? [];
    if (uses.length !== 1 || (op && uses[0].op !== op)) throw new Error("Unexpected Kokoro graph");
    return uses[0];
  };

  nodes = nodes.flatMap((node) => {
    if (node.op !== "ConvInteger") return [node];
    const [quantized, weights, , zeroPoint] = node.inputs;
    let after = next(node), bias = [];
    if (after.op === "Add") {
      // Reshape(Cast(Floor(Div(bias, scale))))
      let source = made.get(after.inputs[1]);
      while (source.op !== "Div") source = made.get(source.inputs[0]);
      bias = [source.inputs[0]];
      after = next(after, "Cast");
    }
    const scaled = next(after, "Mul");
    const weightScale = made.get(scaled.inputs[1]).inputs[1];
    const floats = `${weights}_float`;
    return [
      writeNode("DequantizeLinear", [weights, weightScale, zeroPoint], [floats]),
      writeNode("Conv", [made.get(quantized).inputs[0], floats, ...bias], scaled.outputs, node.rest),
    ].map((written) => Object.assign(written, { replaces: scaled }));
  });
  const replaced = new Set(nodes.map((node) => node.replaces));
  nodes = nodes.filter((node) => !replaced.has(node));

  // Drop the quantizing steps nothing reads any more.
  const results = new Set(graph.filter((part) => part.id === 12).map((part) => [...fields(part.body)][0].body.toString()));
  for (let before = 0; before !== nodes.length; ) {
    before = nodes.length;
    const read = new Set([...results, ...nodes.flatMap((node) => node.inputs)]);
    nodes = nodes.filter((node) => node.outputs.some((name) => read.has(name)));
  }

  const rewritten = Buffer.concat([...nodes, ...graph.filter((part) => part.id !== NODE)].map((part) => part.raw));
  return Buffer.concat(top.map((part) => (part.id === GRAPH ? field(GRAPH, rewritten) : part.raw)));
}
