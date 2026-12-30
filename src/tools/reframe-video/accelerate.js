// Runs the two heavy models, D-FINE and LR-ASD's reader, on a computer's graphics
// card, inside the ONNX Runtime that runs the other models on the processor. Any
// doubt about the card moves the work to the processor for the rest of the job, and
// the same input is run again there, so the answer does not change.
//
// The other models stay on the processor. LeanScene, YuNet and LR-ASD's scorer are
// no faster on a card in a whole job, and Silero gives wrong numbers there without
// an error.
const KINDS = ["validation", "out-of-memory", "internal"];
// A card that is lost fails its run within milliseconds. A run takes well under a
// second, but the first one also compiles, which can be slow on a small computer.
const SETTLE_MS = 3000, RUN_MS = 20_000, START_MS = 60_000, FIND_MS = 1500;
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|\bwarp\b|basic render|software/i;

const coded = (message, code, more) => Object.assign(new Error(message), { code, ...more });

// ---- Whether to try ----

/** A graphics card imitated by the processor is far slower than the processor itself. */
export function softwareGpu(adapter) {
  const info = adapter?.info ?? adapter?.adapterInfo;
  return !!(adapter?.isFallbackAdapter || info?.isFallbackAdapter)
    || SOFTWARE.test([info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(" "))
    // Windows' own stand-in may give nothing but its maker. Microsoft makes no real card.
    || /^microsoft$/i.test(info?.vendor ?? "");
}

// Whether WebAssembly here can wait for the card by itself (JSPI). The build we host
// needs that and the newer exceptions. The same check as canPause() in cutout-gpu.js.
export const canPause = () => "Suspending" in WebAssembly && typeof WebAssembly.promising === "function" && WebAssembly.validate(new Uint8Array(
  [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 10, 1, 8, 1, 1, 105, 31, 64, 0, 11, 11]));

// Asked in the worker, and only after the page has said yes. The page knows more: a
// worker cannot see maxTouchPoints, so an iPad there looks like a Mac. Its browsers
// do not call themselves Chrome/, though, so it is refused here as well.
export async function findCard(n = globalThis.navigator, { pause = canPause, wait = FIND_MS } = {}) {
  let timer;
  try {
    const agent = String(n?.userAgent ?? "");
    if (!/Chrome\/\d/.test(agent) || /Android|iPhone|iPad|iPod|Mobile|Linux|X11|CrOS/.test(agent + " " + (n.platform ?? ""))) return false;
    if (n.deviceMemory < 8 || !n.gpu || !pause()) return false;
    const none = new Promise(resolve => { timer = setTimeout(resolve, wait, null); });
    const adapter = await Promise.race([n.gpu.requestAdapter(), none]);
    return !!adapter && !softwareGpu(adapter);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---- The self-check ----

// Some drivers answer with wrong numbers and no error. So each model first runs a
// drawn input whose answer is stored here, worked out on the processor. A healthy
// card is off by 0.00001. Of 578 single faults tried, the smallest was off by 0.003.
// Compare the largest difference, not the mean, which hides some of them. Work the
// numbers out again if a model or its input size changes. This also compiles the shaders.
const MOST_OFF = 0.002;
const MODELS = {
  dfine: {
    // A fixed size makes it a third faster, and it needs a third less memory.
    dims: { batch_size: 1, height: 640, width: 640 },
    input() {
      const side = 640, area = side * side, data = new Float32Array(3 * area);
      for (let y = 0, i = 0; y < side; y++) for (let x = 0; x < side; x++, i++) for (let c = 0; c < 3; c++) data[c * area + i] = (((x * x + y * y * (c + 2)) >> 5) & 255) / 255;
      return { pixel_values: [data, [1, 3, side, side]] };
    },
    // Rows may come in another order, so take what does not depend on it: the
    // highest score of each class, and the mean box.
    read({ logits, pred_boxes }) {
      const rows = pred_boxes.data.length / 4, out = new Array(84).fill(0).fill(-Infinity, 0, 80);
      for (let q = 0; q < rows; q++) {
        for (let k = 0; k < 80; k++) out[k] = Math.max(out[k], logits.data[80 * q + k]);
        for (let k = 0; k < 4; k++) out[80 + k] += pred_boxes.data[4 * q + k] / rows;
      }
      return out;
    },
    expected: [
      -2.212, -3.645, -3.105, -4.723, -1.732, -3.461, -2.152, -3.359, -1.504, -2.875, -3.88, -3.477, -4.713, -2.311,
      -1.461, -3.724, -4.223, -3.667, -4.065, -4.449, -2.674, -3.588, -4.185, -2.266, -4.662, 0.7, -3.405, -3.188,
      -3.44, -2.872, -3.424, -4.123, -3.34, -1.818, -2.724, -4.942, -2.92, -2.115, -3.212, -3.125, -3.918, -2.716,
      -3.77, -2.37, -2.088, -2.227, -2.277, -3.284, -4.805, -2.752, -3.809, -3.094, -4.749, -3.204, -4.241, -2.013,
      -1.46, -3.552, -1.362, -1.536, -2.822, -1.307, -1.689, -2.963, -2.773, -3.421, -3.301, -4.043, -3.885, -3.613,
      -3.936, -1.783, -2.888, -2.813, -2.489, -1.437, -2.015, -3.833, -2.82, -1.923, 0.28, 0.275, 0.436, 0.292,
    ],
  },
  front: {
    input() {
      const n = 12, side = 112, faces = new Float32Array(n * side * side), mfcc = Float32Array.from({ length: n * 52 }, (_, i) => (i * 37 % 101) / 10 - 5);
      for (let t = 0, i = 0; t < n; t++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++, i++) faces[i] = ((x * x + y * y * (t + 2)) >> 5) & 255;
      return { mfcc: [mfcc, [1, n * 4, 13]], faces: [faces, [1, n, side, side]] };
    },
    read: ({ audio, video }) => [audio.data, video.data].flatMap(d => Array.from({ length: 48 }, (_, i) => d[(i + 1) * 397 % d.length])),
    expected: [
      0, 0, 0, 1.385, 0, 0, 0, 0, 0.571, 0, 0.523, 0.132, 0, 0, 0.721, 1.014, 2.286, 0, 0.494, 0.383, 0, 0, 0, 0, 0.036,
      1.286, 0, 0.717, 0.643, 2.6, 0, 0.318, 0.454, 0.038, 0.256, 0, 3.753, 0.361, 1.283, 0.221, 0.824, 0, 0, 0, 0.001,
      0.828, 0, 0, 0.098, 0, 0.456, 0.798, 0.537, 0.279, 0, 0.642, 0, 0.659, 0.432, 0, 1.148, 0.241, 0.253, 1.081, 0.435,
      0.365, 0.252, 1.679, 0.477, 0.735, 0, 0.161, 0.86, 1.101, 1.175, 1.282, 0.466, 0.02, 0.873, 0, 0.693, 0.11, 0.389,
      0.057, 0.576, 0.312, 0.783, 1.181, 0.397, 0.951, 0.098, 0.029, 1.403, 0, 0.655, 0.054,
    ],
  },
};
/** What a healthy card answers to the self-check. For tests. */
export const expectedOf = model => MODELS[model].expected;

// ---- Running ----

const free = tensors => { for (const tensor of Object.values(tensors ?? {})) tensor.dispose?.(); };

// Calls back after `ms` of time this worker was awake. A laptop that slept leaves one
// long gap between two ticks, and that is no reason to give up on its card.
function afterAwake(ms, call) {
  const tick = Math.min(1000, ms);
  let left = ms, last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    left -= Math.min(now - last, 2 * tick);
    last = now;
    if (left <= 0) { clearInterval(timer); call(); }
  }, tick);
  return () => clearInterval(timer);
}

// One card for one job. `on` turns false for good at the first doubt.
// runtimeFor(model) is `ort` as the detectors use it. note(model, error) hears why a
// model left the card. The error's code is one of ERROR_CODES in telemetry/vocab.js.
// An error with `fatal` means this runtime hangs if it is touched again: only a new
// worker, or another copy of the runtime, can go on.
export function createCard(ort, note = () => {}, { settle = SETTLE_MS, run: runMs = RUN_MS, start: startMs = START_MS } = {}) {
  let on = true, open = 0, stuck = null, lost = null, hurry = null, watched = null, queue = Promise.resolve();
  // Two calls at once on the card can stop the whole runtime.
  const alone = work => {
    const mine = queue.then(() => { if (stuck) throw stuck; return work(); });
    queue = mine.catch(() => {});
    return mine;
  };
  // One listener for the whole job. One for each run would pile up on a promise that
  // normally never settles, and keep every answer with it.
  function watch(device) {
    if (watched === device) return;
    watched = device;
    device.lost.then(() => {
      if (watched !== device) return;
      lost = coded("GPU device lost", "webgpu_device_lost");
      hurry?.();
    });
  }
  // Settles as `work` does. A lost card makes a run fail by itself, so wait for that:
  // using the runtime while a run is still unwinding hangs it.
  const settled = (work, ms) => new Promise((resolve, reject) => {
    const giveUp = () => { hurry = null; reject(coded("The GPU stopped answering", "webgpu_device_lost", { fatal: true })); };
    let stop = afterAwake(ms, giveUp);
    hurry = () => { stop(); stop = afterAwake(settle, giveUp); };
    if (lost) hurry();
    const done = next => value => { stop(); hurry = null; next(value); };
    work.then(done(resolve), done(reject));
  });
  async function onCard(session, feeds, ms) {
    const device = await ort.env.webgpu.device;
    if (softwareGpu(device)) throw coded("Software GPU", "webgpu_no_adapter");
    watch(device);
    await null; // A card that is already lost says so first.
    if (lost) throw lost;
    for (const kind of KINDS) device.pushErrorScope(kind);
    const out = await settled(session.run(feeds), ms);
    let timer;
    try {
      // The runtime can miss a card's error and answer with zeros.
      const late = new Promise(resolve => { timer = setTimeout(resolve, settle, [true]); });
      const errors = await Promise.race([Promise.all(KINDS.map(() => device.popErrorScope())), late]);
      if (lost) throw lost;
      if (errors.some(Boolean)) throw coded("The GPU reported an error", errors[1] ? "webgpu_oom" : "webgpu_validation");
    } catch (error) {
      free(out);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return out;
  }
  async function check(session, { input, read, expected }) {
    const feeds = Object.fromEntries(Object.entries(input()).map(([name, [data, dims]]) => [name, new ort.Tensor("float32", data, dims)]));
    let out;
    try {
      const got = read(out = await onCard(session, feeds, startMs));
      // Written so that "not a number" fails too.
      if (got.length !== expected.length || !got.every((value, i) => Math.abs(value - expected[i]) < MOST_OFF)) throw coded("The GPU gave a wrong result", "webgpu_validation");
    } finally {
      free(feeds);
      free(out);
    }
  }
  return {
    get on() { return on; },
    runtimeFor(name) {
      const model = MODELS[name];
      // `options` are the processor's. The bytes are kept for the day the card fails.
      const create = (bytes, options) => alone(async () => {
        let card = null, cpu = null;
        const onCpu = async () => cpu ??= await ort.InferenceSession.create(bytes, options);
        async function leave(error) {
          on = false;
          const known = /^webgpu_/.test(error?.code ?? "") ? error : Object.assign(coded(String(error?.message ?? error), lost ? "webgpu_device_lost" : "webgpu_validation"), { name: error?.name ?? "Error" });
          note(name, known);
          if (known.fatal) throw stuck = known;
          await letGo();
        }
        async function letGo() {
          if (!card) return;
          const old = card;
          card = null;
          // The runtime ends the device with the last session on it, and starts
          // another for the next one. That is not a loss.
          if (!--open) watched = null;
          try { await old.release(); } catch {}
        }
        if (on) try {
          card = await settled(ort.InferenceSession.create(bytes, { ...options, executionProviders: ["webgpu"], ...(model.dims && { freeDimensionOverrides: model.dims }) }), startMs);
          open++;
          await check(card, model);
        } catch (error) { await leave(error); }
        if (!card) await onCpu();
        return {
          run: feeds => alone(async () => {
            if (card && !on) await letGo(); // Another model found the fault.
            if (card) try { return await onCard(card, feeds, runMs); } catch (error) { await leave(error); }
            return (await onCpu()).run(feeds);
          }),
          release: () => alone(async () => {
            await letGo();
            await cpu?.release();
            cpu = null;
          }),
        };
      });
      return { Tensor: ort.Tensor, InferenceSession: { create } };
    },
  };
}
