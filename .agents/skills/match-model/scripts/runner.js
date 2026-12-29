// Runs one converted model over saved cases on the processor (wasm) or the graphics card
// (webgpu). The same code runs in a real Chrome page and in Node, so both see one runtime.
// It only runs and reports. score.mjs decides what the numbers mean.
const VIEWS = {
  float32: Float32Array, float16: globalThis.Float16Array ?? Uint16Array, int64: BigInt64Array, int32: Int32Array,
  uint8: Uint8Array, int8: Int8Array, bool: Uint8Array,
};

export function viewOf(dtype, buffer) {
  const View = VIEWS[dtype];
  if (!View) throw Error("Unsupported tensor type " + dtype);
  return new View(buffer);
}

const words = error => String(error?.message ?? error).slice(0, 2000);

/** Every GPU error raised while `work` runs. The runtime itself can miss one and answer with zeros. */
async function watched(device, work) {
  const kinds = ["validation", "out-of-memory", "internal"];
  for (const kind of kinds) device?.pushErrorScope(kind);
  let value, failed;
  try { value = await work(); } catch (error) { failed = error; }
  const errors = [];
  for (const _ of kinds) {
    const error = await device?.popErrorScope().catch(() => null);
    if (error) errors.push(words(error));
  }
  if (failed) throw failed;
  if (errors.length) throw Error("GPU error during a run: " + errors.join("; "));
  return value;
}

/**
 * model: the ONNX bytes. cases: [{ name, inputs: { name: { dtype, dims, buffer } } }].
 * Runs every case twice, so a result that changes by itself shows.
 */
export async function runBackend(ort, { model, cases, backend, repeats = 2 }) {
  const report = { backend, runs: [], wholeOnCard: null };
  const create = extra => ort.InferenceSession.create(model.slice(), { executionProviders: [backend], ...extra });
  let session;
  const start = performance.now();
  try {
    if (backend === "webgpu") {
      // Ask the runtime whether the card can do all of it, instead of guessing from a list.
      try {
        session = await create({ extra: { session: { disable_cpu_ep_fallback: "1" } } });
        report.wholeOnCard = true;
      } catch (error) {
        report.wholeOnCard = false;
        report.leftBehind = words(error);
      }
    }
    session ??= await create();
    report.loadMs = Math.round(performance.now() - start);
    const device = backend === "webgpu" ? await ort.env.webgpu.device : null;
    if (backend === "webgpu" && !device) throw Error("no graphics card: the runtime has no GPU device");
    const info = device?.adapterInfo;
    if (info) report.card = [info.vendor, info.architecture, info.description].filter(Boolean).join(", ");
    for (const { name, inputs } of cases) for (let turn = 0; turn < repeats; turn++) {
      const feeds = {};
      for (const key of session.inputNames) {
        const t = inputs[key];
        if (!t) throw Error("The cases have no input named " + key);
        feeds[key] = new ort.Tensor(t.dtype, viewOf(t.dtype, t.buffer.slice(0)), t.dims);
      }
      const began = performance.now();
      const answers = await watched(device, () => session.run(feeds));
      const ms = performance.now() - began, outputs = {};
      for (const [key, t] of Object.entries(answers)) {
        const data = t.data;
        outputs[key] = { dtype: t.type, dims: [...t.dims], buffer: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
        t.dispose?.();
      }
      for (const t of Object.values(feeds)) t.dispose?.();
      report.runs.push({ case: name, turn, ms, outputs });
    }
  } catch (error) {
    report.error = words(error);
  } finally {
    await session?.release?.().catch(() => {});
  }
  return report;
}
