import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { compactWorker } from "../../scripts/flux-compact-worker.mjs";
import { encodePng, sha256Hex } from "../../scripts/fixtures/encoders.mjs";
import { fluxCompact } from "../../src/tools/flux-compact.js";
import { checkExport, checkSample, directWorker, render, target } from "./run.mjs";

test("physical mode requires explicit opt-in, audit and an independent port", () => {
  const path = fileURLToPath(new URL("run.mjs", import.meta.url));
  for (const args of [[], ["--inspect", "--physical"], ["--physical"], ["--unknown"], ["--help"],
    ["--size", "1024"], ["--inspect", "--size", "768"]]) {
    const run = spawnSync(process.execPath, [path, ...args], { encoding: "utf8",
      env: { ...process.env, QA_PORT: "61758", TOOLDRAWER_DIAGNOSTICS: "audit" } });
    assert.equal(run.status, args[0] === "--help" ? 0 : 2);
    assert.match(run.stdout + run.stderr, /Private direct Q4/);
  }
});

test("only exact physical 16, 24 and 32 GiB Apple Silicon inventory matches", () => {
  const host = { platform: "darwin", virtual: "0", model: "Mac14,2", cpu: "Apple M2", ramBytes: 16 * 2 ** 30 };
  for (const gib of [8, 15.99, 16, 18, 24, 31.99, 32, 36, 128])
    assert.equal(target({ ...host, ramBytes: gib * 2 ** 30 }), gib === 16 || gib === 24 || gib === 32);
  for (const change of [{ virtual: "1" }, { virtual: undefined }, { model: "VirtualMac2,1" },
    { platform: "linux" }, { cpu: "Intel" }, { ramBytes: undefined, deviceMemory: 16 }])
    assert.equal(target({ ...host, ...change }), false);
});

test("pressure, new swap, missing counters and long gaps stop a trial", () => {
  const first = { at: 20, pressure: 1, swapMiB: 12, swapouts: 800, compressorBytes: 5000000 };
  const check = extra => checkSample([first, { ...first, at: 1020, ...extra }]);
  check({ swapMiB: 11 });
  for (const extra of [{ pressure: 2 }, { swapouts: 801 }, { swapMiB: 12.01 },
    { compressorBytes: undefined }, { at: 2521 }, { at: NaN }, { at: 20 }]) assert.throws(() => check(extra));
});

const limits = { maxBufferSize: 805306368, maxStorageBufferBindingSize: 805306368,
  maxComputeWorkgroupSizeX: 128, maxComputeWorkgroupSizeY: 16, maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupStorageSize: 16384, maxComputeWorkgroupsPerDimension: 65535, maxStorageBuffersPerShaderStage: 8 };
const steps = [1, 2, 3, 4].map(i => "Drawing · Step " + i + " of 4");

for (const size of [512, 1024]) {
  const required = size === 512 ? 805306368 : 1073741824;
  const capable = { ...limits, maxBufferSize: required, maxStorageBufferBindingSize: required };

  test(size + " compact worker checks Q4 files and Apple adapter before dispatch, then reuses one session", async () => {
    const raw = Buffer.from("{}"), pin = sha256Hex(raw);
    assert.throws(() => compactWorker(fluxCompact.q4, raw), /pin/);
    const source = directWorker(compactWorker(fluxCompact.q4, raw, pin));
    assert.doesNotMatch(source, /\bfetch\(|importScripts\(/);
    assert.throws(() => directWorker(""), /layout/);
    for (const mode of ["invalid", "fallback", "unknown", "software", "vendor", "small", "low", "ok"]) {
      const messages = [];
      let checks = 0, requests = 0, draws = 0;
      const context = { self: {}, Blob, setTimeout: () => 1, clearTimeout() {}, postMessage: m => messages.push(m),
        navigator: { deviceMemory: mode === "low" ? 4 : 8, locks: { request: (_k, _o, fn) => fn({}) },
          gpu: { requestAdapter() {
            requests++;
            return { info: { vendor: mode === "vendor" ? "unknown" : "apple",
              isFallbackAdapter: mode === "unknown" ? undefined : mode === "fallback",
              description: mode === "software" ? "SwiftShader" : "" },
            limits: mode === "small" ? { ...capable, maxBufferSize: required - 1 } : capable };
          } } } };
      runInNewContext(source + `
        generate = async (prompt, files, adapter, grid, limit) => {
          fixtureDraw(prompt, !!resident, limit);
          resident ??= { limit };
        };
      `, context);
      context.fixtureDraw = (prompt, reused, limit) => {
        assert.equal(prompt, draws ? "two" : "one");
        assert.equal(reused, !!draws);
        if (!draws) assert.equal(limit, required);
        draws++;
      };
      context.verifyPackage = async ({ files, manifest }, actualPin, _shapes, _original, bits) => {
        assert.equal(files.token, true);
        assert.equal(await manifest.text(), "{}");
        assert.equal(actualPin, pin);
        assert.equal(bits, 4);
        checks++;
        if (mode === "invalid") throw Error();
        return files;
      };
      for (const prompt of mode === "ok" ? ["one", "two"] : ["one"])
        await context.self.onmessage({ data: { action: "generate", width: size, height: size, retain: true,
          allowDownload: false, prompt, files: { token: true } } });
      assert.equal(checks, mode === "low" ? 0 : 1);
      assert.equal(requests, ["low", "invalid"].includes(mode) ? 0 : 1);
      assert.equal(draws, mode === "ok" ? 2 : 0);
      assert.equal(!!messages.at(-1).error, mode !== "ok");
    }
  });

  test(size + " synthetic file exports pass only with verified preview, model, steps and actual reuse", async () => {
    const anchor = {}, img = { decode: async () => {} };
    const pixels = Buffer.alloc(size * size * 4, 255);
    const page = { window: {}, document: { querySelector: s => s === "img" ? img : s === "input"
      ? { files: [{ name: "text.bin" }] } : anchor }, performance, URL, Blob, fetch, crypto };
    let count = 0, bytes;
    page.Worker = class {
      postMessage(job) {
        assert.equal(job.allowDownload, false);
        assert.deepEqual([job.width, job.height], [size, size]);
        assert.equal(job.files["text.bin"].name, "text.bin");
        assert.equal(job.prompt, count ? "second" : "first");
        if (!count) this.onmessage({ data: { adapter: { vendor: "apple", ...capable } } });
        for (const status of steps) this.onmessage({ data: { status } });
        pixels[0] = count++;
        bytes = encodePng(size, size, pixels);
        this.onmessage({ data: { blob: new Blob([bytes], { type: "image/png" }), width: size, height: size,
          reused: count === 2, resident: true, model: "q4" } });
      }
    };
    const dispatch = runInNewContext("(" + render + ")", page);
    const first = await dispatch({ size, source: "fixture", prompt: "first" });
    const saved = checkExport(first, bytes, size);
    const other = size === 512 ? 1024 : 512;
    const otherPixels = Buffer.alloc(other * other * 4, 255);
    otherPixels[0] = 0;
    const wrong = encodePng(other, other, otherPixels);
    assert.throws(() => checkExport({ ...first, previewHash: sha256Hex(wrong) }, wrong, size),
      { code: "ERR_ASSERTION", operator: "deepStrictEqual" });
    assert.equal(img.src, anchor.href);
    for (const bad of [{ steps: steps.slice(1) }, { adapters: [] }, { model: "q8" }, { resident: false },
      { previewHash: "wrong" }, { reused: true }, { ms: 0 }]) assert.throws(() => checkExport({ ...first, ...bad }, bytes, size));
    assert.throws(() => checkExport({ ...first, reused: true, adapters: [] }, bytes, size, saved), /stale/);
    const next = await dispatch({ size, source: null, prompt: "second" });
    assert.notEqual(checkExport(next, bytes, size, saved).hash, saved.hash);
    assert.throws(() => checkExport(next, bytes.subarray(0, -1), size, saved));
    URL.revokeObjectURL(img.src);
  });
}
