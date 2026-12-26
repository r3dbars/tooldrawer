import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { largePlan, largeKernels } from "../prototypes/flux-large/kernels.mjs";
import { buildLargeWorker } from "../prototypes/flux-large/worker.mjs";

const read = (name) =>
  readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const engine = read("engine.js");
const meta = JSON.parse(read("shapes.json"));
const limits = {
  maxBufferSize: 768 * 1024 ** 2,
  maxStorageBufferBindingSize: 768 * 1024 ** 2,
  maxComputeWorkgroupsPerDimension: 65535,
};

test("plan rejects unsupported geometry and missing limits before inference", () => {
  assert.equal(largePlan({}, limits).width, 512);
  assert.equal(largePlan({ size: 2048 }, limits).gridHeight, 128);
  for (const args of [
    { width: 768 },
    { size: 4096 },
    { width: 1024, height: 1023 },
    { width: 576.1, height: 1024 },
    { size: "1024" },
  ])
    assert.throws(() => largePlan(args, limits), /geometry/);
  for (const name of Object.keys(limits))
    assert.throws(() => largePlan({}, { ...limits, [name]: 0 }), /limits/);
  assert.throws(() => buildLargeWorker(engine), /attention/);
  assert.throws(
    () => buildLargeWorker("wrong engine", "function att(){}"),
    /worker/,
  );
});

// Run the actual worker control flow on size-only handles. Reject copies,
// dispatches and readbacks after release. No files, devices or tensors needed.
async function simulate(
  width,
  height,
  attention = `function att(q,k,v,n,h,dim=128,causal=false) {
  checkAttention(q,k,v,n,h,dim,causal);
  return buf(q.size);
}`,
) {
  let peak = 0,
    live = 0,
    largest = 0,
    groups = 0,
    calls = 0,
    result;
  const check = (buffer) => assert.ok(buffer && !buffer.destroyed);
  const device = {
    limits,
    lost: new Promise(() => {}),
    queue: { submit() {}, writeBuffer: check, onSubmittedWorkDone() {} },
    createBuffer({ size }) {
      assert.ok(size > 0 && size <= limits.maxBufferSize);
      live += size;
      peak = Math.max(peak, live);
      largest = Math.max(largest, size);
      return {
        size,
        destroy() {
          check(this);
          this.destroyed = true;
          live -= size;
        },
        mapAsync() {
          check(this);
        },
        unmap() {},
        getMappedRange() {
          check(this);
          return new ArrayBuffer(size);
        },
      };
    },
    createCommandEncoder() {
      return {
        finish() {},
        copyBufferToBuffer(a, from, b, to, bytes) {
          check(a);
          check(b);
          assert.ok(
            from >= 0 &&
              to >= 0 &&
              bytes > 0 &&
              from + bytes <= a.size &&
              to + bytes <= b.size,
          );
        },
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            end() {},
            dispatchWorkgroups(...dims) {
              groups = Math.max(groups, ...dims);
              assert.ok(
                dims.every((n) => Number.isInteger(n) && n > 0 && n <= 65535),
              );
            },
          };
        },
      };
    },
    createShaderModule({ code }) {
      assert.doesNotMatch(code, /undefined|NaN|Infinity|\d+\.\d+u\b/);
    },
    createComputePipeline() {
      return { getBindGroupLayout() {} };
    },
    createBindGroup({ entries }) {
      entries.forEach((e) => check(e.resource.buffer));
    },
    destroy() {},
  };
  const fakeFile = {
    slice(from, to) {
      return { arrayBuffer: () => ({ byteLength: to - from }) };
    },
    text: () =>
      JSON.stringify({
        model: {
          merges: [],
          vocab: { u: 1, s: 2, e: 3, r: 4, Ċ: 5, a: 6, i: 7, t: 8, n: 9 },
        },
        added_tokens: ["<think>", "</think>"].map((content, id) => ({
          content,
          id,
        })),
      }),
  };
  const context = vm.createContext({
    self: { location: { origin: "https://example.com" } },
    postMessage(value) {
      if (value.blob) result = value;
    },
    crypto: { getRandomValues: (x) => x },
    TextEncoder,
    fetch: () => ({ json: () => meta }),
    checkAttention(q, k, v, n, h, dim, causal) {
      calls++;
      check(q);
      check(k);
      check(v);
      assert.equal(
        n,
        causal
          ? 512
          : h === 1
            ? (width * height) / 64
            : 512 + (width * height) / 256,
      );
      assert.equal(q.size, 4 * n * h * dim);
      assert.equal(k.size, 4 * n * (causal ? 8 : h) * dim);
      assert.equal(v.size, k.size);
    },
    OffscreenCanvas: class {
      constructor(w, h) {
        assert.equal(w, width);
        assert.equal(h, height);
      }
      getContext() {
        return {
          createImageData: (w, h) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData() {},
        };
      }
      convertToBlob() {
        return true;
      }
    },
  });
  vm.runInContext(buildLargeWorker(engine, attention), context);
  await context.generate(
    "",
    new Proxy({}, { get: () => fakeFile }),
    { requestDevice: () => device },
    largePlan({ width, height }, limits),
  );
  assert.equal(calls, 27 + 4 * 25 + 1);
  assert.equal(result.width, width);
  assert.equal(result.height, height);
  // Only RGB remains live at device teardown.
  assert.equal(live, 12 * width * height);
  return { peak, largest, groups };
}

test("full worker schedule without attention scratch, shader execution or model bytes", async (t) => {
  for (const [w, h] of [
    [512, 512],
    [1024, 1024],
    [1536, 1536],
    [2048, 2048],
    [576, 1024],
    [1024, 576],
    [768, 1024],
    [1024, 768],
  ]) {
    const usage = await simulate(w, h);
    t.diagnostic(`${w}x${h} ${JSON.stringify(usage)}`);
    assert.ok(usage.peak <= 12 * 1024 ** 3);
    assert.equal(usage.largest, meta["model.embed_tokens.weight"][4]);
  }
});

test("worker stops unsafe allocations and oversized dispatches", async () => {
  await assert.rejects(
    simulate(512, 512, "function att(){return buf(805306372);}"),
    /binding limit/,
  );
  await assert.rejects(
    simulate(512, 512, "function att(){for(let i=0;i<17;i++)buf(805306368);}"),
    /live buffer/,
  );
  await assert.rejects(
    simulate(512, 512, 'function att(){dispatch([], "", 65536);}'),
    /workgroup limit/,
  );
});

// Use real Float32 data and byte ranges. The reference applies a 3x3
// asymmetric filter to the complete field. The strip version gathers from
// multiple real buffers, including both sides of every internal boundary.
test("halo copies preserve native samples at all seams and outer edges", () => {
  const w = 7,
    rows = 4,
    h = rows * 3;
  const input = Float32Array.from({ length: h * w }, (_, i) => i * i - 19);
  const parts = [0, 1, 2].map((i) =>
    input.slice(i * rows * w, (i + 1) * rows * w),
  );
  const { gather } = largeKernels({
    buf: (bytes) => new Float32Array(bytes / 4),
    copy(a, from, b, to, bytes) {
      b.set(a.subarray(from / 4, (from + bytes) / 4), to / 4);
    },
  });
  for (const scale of [1, 2]) {
    const width = w * scale;
    function convolve(pixel, y, x) {
      let sum = 0;
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++) {
          if (x + j >= 0 && x + j < width)
            sum += (5 + 3 * i + j) * pixel(y + i, x + j);
        }
      return sum;
    }
    for (let y = 0; y < h * scale; y += rows) {
      const strip = gather(parts, w, rows, 1, y / scale, rows / scale);
      const dense = (py, px) =>
        input[Math.floor(py / scale) * w + Math.floor(px / scale)] ?? 0;
      const local = (py, px) =>
        strip[(Math.floor(py / scale) + 1) * w + Math.floor(px / scale)];
      for (let j = 0; j < rows; j++)
        for (let x = 0; x < width; x++)
          assert.equal(convolve(local, j, x), convolve(dense, y + j, x));
    }
  }
});

// Store two sampled columns per row in the stand-in, preserving full strides.
// Distinct values for attention, V and the MLP catch swaps and off-by-one
// offsets on both sides of the chunk boundary, including the short tail.
test("single and double streams preserve token and BF16 weight row ordering", async () => {
  const D = 3072,
    rows = 4101;
  function tensor(width, values) {
    return { size: width * values.length * 4, values };
  }
  const input = tensor(
    D,
    Array.from({ length: rows }, (_, i) => i + 1),
  );
  const kernels = largeKernels({
    buf: (size) => ({ size, values: [] }),
    cut(x, at, count) {
      return tensor(D, x.values.slice(at / D, (at + count) / D));
    },
    mm(x, name, n, conv, first, count) {
      assert.equal(x.values.length, n);
      if (name === "output") return tensor(D, x.values);
      assert.ok(n <= 2048 || count === D);
      if (count === D)
        return tensor(
          D,
          x.values.map((v) => v + first),
        );
      assert.equal(count, 6 * D);
      return tensor(
        count,
        x.values.map((v) => [v + first, v + first + 3 * D]),
      );
    },
    swiglu(x, k) {
      assert.equal(k, 3 * D);
      return tensor(
        k,
        x.values.map(([a, b]) => (a * b) / (1 + Math.exp(-a))),
      );
    },
    join(a, b) {
      return tensor(
        4 * D,
        a.values.map((v, i) => v + b.values[i]),
      );
    },
    copy(a, from, b, to, bytes) {
      assert.equal(from, 0);
      assert.equal(bytes, a.size);
      assert.equal(to, b.values.length * D * 4);
      b.values.push(...a.values);
    },
    flush() {},
  });
  for (const j of [0, 1, 2])
    assert.deepEqual(
      kernels.qkv(input, "qkv", rows, j).values,
      input.values.map((v) => v + j * D),
    );
  for (const single of [false, true]) {
    const att = single
      ? tensor(
          D,
          input.values.map((v) => -v),
        )
      : null;
    const out = await kernels.project(input, "in", "output", att, []);
    assert.deepEqual(
      out.values,
      input.values.map((v) => {
        const gate = v + (single ? 3 * D : 0);
        return (
          (gate * (gate + 3 * D)) / (1 + Math.exp(-gate)) - (single ? v : 0)
        );
      }),
    );
  }
});

test("stripe reductions share one full-field statistic for each of 32 groups", () => {
  const c = 128,
    pixels = 256;
  const dense = Float32Array.from(
    { length: pixels * c },
    (_, i) => (i % 47) - 24 + (i >= (pixels * c) / 2 ? 100 : 0),
  );
  function buf(bytes) {
    return Object.assign(new Float32Array(bytes / 4), { size: bytes });
  }
  // Simulate the two dispatch types on small exact-integer data. The second
  // stripe has a different mean so independent normalization would fail.
  const { moments } = largeKernels({
    buf,
    dispatch([src, dst], body, groups) {
      assert.equal(groups, 32);
      if (dst.length === 32 * 128 * 2) {
        for (let i = 0; i < src.length; i++) {
          const group = Math.floor((i % c) / 4);
          const lane = (Math.floor(i / c) * 4 + (i % 4)) % 128;
          const j = 2 * (group * 128 + lane);
          dst[j] += src[i];
          dst[j + 1] += src[i] ** 2;
        }
      } else {
        for (let j = 0; j < src.length; j++)
          dst[Math.floor(j / 256) * 2 + (j % 2)] += src[j];
      }
    },
  });
  const stripe = dense.byteLength / 2;
  const parts = [buf(stripe), buf(stripe)];
  parts.forEach((p, i) =>
    p.set(dense.subarray(i * p.length, (i + 1) * p.length)),
  );
  const sums = moments(parts, c);
  const expected = new Float32Array(64);
  dense.forEach((v, i) => {
    const group = Math.floor((i % c) / 4);
    expected[group * 2] += v;
    expected[group * 2 + 1] += v * v;
  });
  assert.deepEqual([...sums], [...expected]);
  assert.throws(() => moments([buf(stripe - 4)], c), /alignment/);
});
