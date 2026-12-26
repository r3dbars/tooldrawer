import test from "node:test";
import assert from "node:assert/strict";
import { fixture, simulate } from "./bench.mjs";
import { transfer, PartialWindow } from "./transfer.mjs";

function setup() {
  const data = fixture(7, 17);
  const output = new Uint8Array(data.source.length);
  const writes = [];
  const write = (at, bytes) => {
    writes.push(at / data.block);
    output.set(bytes, at);
    return bytes.length;
  };
  return { ...data, write, writes, output, width: 2, read: (a, b) => data.source.slice(a, b) };
}

test("out-of-order completion retains the slot until ordered verified writes", async () => {
  const d = setup(), calls = [];
  const gate = Promise.withResolvers();
  const done = transfer({ ...d, async read(a, b) {
    calls.push(a / d.block);
    if (!a) await gate.promise;
    return d.read(a, b);
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [0, 2]);
  assert.deepEqual(d.writes, []);
  gate.resolve();
  await done;
  assert.deepEqual(d.writes, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(d.output, d.source);
});

test("repair skips verified gaps and preserves short tail", async () => {
  const d = setup(), calls = [];
  d.output.set(d.source);
  const missing = [1, 2, 5, 6];
  for (const i of missing) d.output.fill(0, i * d.block, (i + 1) * d.block);
  await transfer({ ...d, missing, read(a, b) {
    calls.push([a, b]);
    return d.read(a, b);
  } });
  assert.deepEqual(calls, [[d.block, 3 * d.block], [5 * d.block, d.pin.bytes]]);
  assert.deepEqual(d.writes, missing);
  assert.deepEqual(d.output, d.source);
});

test("retry only partial multi-block windows, never loop", async () => {
  const d = setup(), calls = [];
  await transfer({ ...d, lanes: 1, read(a, b) {
    calls.push([a, b]);
    if (calls.length === 1) throw new PartialWindow();
    return d.read(a, b);
  } });
  assert.deepEqual(calls.slice(0, 3), [[0, 8192], [0, 4096], [4096, 8192]]);
  assert.deepEqual(d.output, d.source);
  let attempts = 0;
  await assert.rejects(transfer({ ...d, lanes: 1, read() {
    attempts++;
    throw new PartialWindow();
  } }), PartialWindow);
  assert.equal(attempts, 2);
});

test("reject corruption, wrong size, policy failure and short writes", async () => {
  for (const failure of ["hash", "size", "policy", "write"]) {
    const d = setup();
    let attempts = 0;
    await assert.rejects(transfer({ ...d, lanes: 1, read(a, b) {
      attempts++;
      if (failure === "policy") throw Error("policy");
      const bytes = d.read(a, b);
      if (failure === "hash") bytes[0] ^= 1;
      return failure === "size" ? bytes.slice(1) : bytes;
    }, write: failure === "write" ? () => 0 : d.write }), /verification|size|policy|Short write/);
    assert.equal(attempts, 1);
    assert.deepEqual(d.writes, []);
  }
});

test("later policy failure cancels a stalled earlier request", async () => {
  const d = setup();
  let cancelled = false;
  await assert.rejects(transfer({ ...d, read(a, b, signal) {
    if (a) throw Error("policy");
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => {
      cancelled = true;
      reject(signal.reason);
    }));
  } }), /policy/);
  assert.ok(cancelled);
  assert.deepEqual(d.writes, []);
});

test("abort before reads and between writes", async () => {
  const d = setup(), stop = new AbortController();
  await assert.rejects(transfer({ ...d, signal: stop.signal, write(a, bytes) {
    stop.abort();
    return d.write(a, bytes);
  } }), { name: "AbortError" });
  assert.deepEqual(d.writes, [0]);
  let calls = 0;
  await assert.rejects(transfer({ ...d, signal: stop.signal, read() { calls++; } }), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("invalid plans never start transport", async () => {
  let calls = 0;
  for (const plan of [{ lanes: 5 }, { width: 9 }, { width: 0 }, { missing: [1, 1] }, { missing: [7] }])
    await assert.rejects(transfer({ ...setup(), ...plan, read() { calls++; } }), /Invalid/);
  assert.equal(calls, 0);
});

test("simulated link accounts for payload and drains all outstanding requests", async () => {
  for (const lanes of [1, 2, 4]) {
    for (const scenario of ["clean", "abort", "retry"]) {
      const run = await simulate(lanes, 16 / lanes, scenario);
      assert.equal(run.peak, lanes);
      if (scenario === "abort") {
        assert.equal(run.ms, 750);
        assert.equal(run.cancelled, lanes);
        assert.ok(run.savedMiB < run.sentMiB);
      } else {
        assert.equal(run.savedMiB, 512);
        assert.equal(run.sentMiB, 512 + (scenario === "retry" ? 32 / lanes : 0));
      }
    }
  }
});
