import { test } from "node:test";
import assert from "node:assert/strict";
import manifest from "../public/flux/manifest.json" with { type: "json" };
import { cpuPolicyReason } from "../src/telemetry/capabilities.js";
import { models } from "../src/tools/model-manifest.js";
import { BLOCK_BYTES, manifestWireBytes } from "../src/tools/delivery-policy.js";
import { localModel } from "../src/tools/local-model.js";
import { checkFluxPreview, fluxPreviewModel, fluxPreviewPart } from "../src/tools/flux-preview.js";

const flux = fluxPreviewModel(manifest);
const { storageBytes, revision } = flux;

test("the preview preserves OPFS keys and addresses all pinned parts, including offsets above 4 GiB", () => {
  assert.equal(flux.execution, "device");
  assert.equal(flux.cost, "free");
  assert.equal(flux.cacheKey, "klein-" + manifest.revision);
  assert.equal(storageBytes, 15975635268);
  assert.equal(flux.wireBytes, storageBytes);
  assert.equal(flux.requiresPermission, true);
  let total = 0;
  for (const [name, pin] of Object.entries(manifest.files)) {
    assert.equal(flux.files[name].sha256, pin.sha256);
    let end = 0;
    for (const [index, hash] of pin.parts.entries()) {
      const part = fluxPreviewPart(flux, name, index);
      assert.equal(part.path, "/flux/files/" + name + "?part=" + index);
      assert.equal(part.at, end);
      assert.equal(part.bytes, Math.min(BLOCK_BYTES, pin.bytes - end));
      assert.equal(part.sha256Base64, hash);
      end += part.bytes;
    }
    assert.equal(end, pin.bytes);
    total += end;
  }
  assert.equal(total, storageBytes);
});

test("existing delivery locks use original pins and only count gzip for mirrored files", () => {
  const key = "Kokoro-82M-v1.0-ONNX";
  const entry = models[key];
  const mirrored = localModel(entry, { mirrored: true });
  const raw = localModel({ ...entry, mirror: false }, { mirrored: true });
  assert.equal(raw.storageBytes, raw.wireBytes);
  assert.equal(mirrored.storageBytes, raw.storageBytes);
  assert.equal(mirrored.wireBytes, manifestWireBytes({ [key]: entry }, { mirrored: true }));
  assert.ok(mirrored.wireBytes < raw.wireBytes);
  const file = "onnx/model.onnx";
  assert.equal(mirrored.files[file].sha256, entry.files[file].sha256);
  assert.notEqual(mirrored.files[file].sha256, entry.files[file].compact.decoded);
  assert.equal(mirrored.files[file].compact, undefined);
});

test("reject malformed pins, unsafe paths and invalid indices before forming a request", () => {
  const name = "tokenizer/tokenizer.json";
  const pin = manifest.files[name];
  const entry = (changes, path = name) => ({ revision, files: { [path]: { ...pin, ...changes } } });
  for (const bad of [
    { ...entry(), revision: "main" }, { revision, files: {} },
    entry({ bytes: -1 }), entry({ bytes: Number.MAX_SAFE_INTEGER + 1 }),
    entry({ sha256: "bad" }), entry({ parts: [] }), entry({ parts: Array(pin.parts.length) }),
    entry({ parts: pin.parts.map(() => "A".repeat(43) + "!") }),
    entry({ gzip: pin.bytes }), entry({}, "../file"), entry({}, "a?part=5"), entry({}, "%2e%2e/file"),
  ]) assert.throws(() => fluxPreviewModel(bad), /Invalid local model/);
  for (const index of [-1, 0.1, "0", pin.parts.length])
    assert.throws(() => fluxPreviewPart(flux, name, index), TypeError);
  assert.throws(() => fluxPreviewPart(flux, "constructor", 0), TypeError);
  const input = entry({ parts: [...pin.parts] });
  const model = localModel(input);
  input.files[name].parts[0] = "";
  assert.equal(model.files[name].parts[0], pin.parts[0]);
});

function facts(limit = 2 ** 31) {
  const unused = () => assert.fail("preflight must not perform I/O");
  return {
    pageGpuAllowed: true,
    worker: {
      navigator: { storage: { getDirectory: unused }, locks: { request: unused } },
      crypto: { subtle: { digest: unused } },
      FileSystemFileHandle: { prototype: { createSyncAccessHandle: unused } },
      OffscreenCanvas: { prototype: { convertToBlob: unused } },
    },
    adapter: {
      limits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
      requestDevice: unused,
    },
    estimate: { usage: 0, quota: storageBytes },
  };
}

test("cold, partial and full caches distinguish quota, consent and verification", () => {
  const cold = facts();
  assert.equal(checkFluxPreview(flux, cold).status, "confirm_download");
  assert.equal(checkFluxPreview(flux, { ...cold, approvedRevision: "another" }).allowDownload, false);
  const partial = { ...cold, storedBytes: storageBytes - 7, approvedRevision: revision };
  const exact = checkFluxPreview(flux, { ...partial, estimate: { usage: 8, quota: 15 } });
  assert.equal(exact.status, "verify");
  assert.equal(exact.additionalBytes, 7);
  assert.equal(exact.allowDownload, true);
  assert.equal(checkFluxPreview(flux, { ...partial, estimate: { usage: 9, quota: 15 } }).reason, "quota");
  for (const estimate of [null, {}, { usage: 0, quota: NaN }])
    assert.equal(checkFluxPreview(flux, { ...partial, estimate }).reason, "quota_unknown");
  for (const storedBytes of [NaN, -1, storageBytes + 1])
    assert.equal(checkFluxPreview(flux, { ...partial, storedBytes }).reason, "cache_size");
  const full = checkFluxPreview(flux, { ...cold, storedBytes: storageBytes, estimate: null });
  assert.equal(full.status, "verify");
  assert.equal(full.additionalBytes, 0);
  assert.equal(full.allowDownload, false);
});

test("the requested native resolution must fit both limits, no automatic downgrade", () => {
  for (const [size, limit] of [[512, 805306368], [1024, 2038431744]]) {
    const { requiredLimits } = checkFluxPreview(flux, facts(limit), size);
    assert.deepEqual(requiredLimits, { maxStorageBufferBindingSize: limit, maxBufferSize: limit });
    for (const key of Object.keys(requiredLimits)) {
      const input = facts();
      input.adapter.limits[key] = limit - 1;
      input.approvedRevision = revision;
      const result = checkFluxPreview(flux, input, size);
      assert.equal(result.status, "blocked");
      assert.equal(result.reason, "gpu_limit");
      assert.equal(result.allowDownload, false);
      assert.equal(result.suggestedSize, size === 1024 ? 512 : undefined);
    }
  }
  assert.equal(checkFluxPreview(flux, facts(1), 1024).suggestedSize, undefined);
  assert.equal(checkFluxPreview(flux, facts(), 768).reason, "size");
});

test("page policy excludes phones, desktop-mode iPads, low memory and data saver", () => {
  for (const nav of [
    { userAgent: "iPhone" }, { platform: "MacIntel", maxTouchPoints: 5 },
    { deviceMemory: 4 }, { connection: { saveData: true } },
  ]) {
    const input = { ...facts(), pageGpuAllowed: !cpuPolicyReason(nav), approvedRevision: revision };
    assert.equal(checkFluxPreview(flux, input).reason, "device_policy");
  }
});

test("unavailable worker features, page policy and software GPUs fail closed", () => {
  for (const [reason, change] of [
    ["png", f => delete f.worker.OffscreenCanvas],
    ["device_policy", f => delete f.pageGpuAllowed],
    ["web_crypto", f => delete f.worker.crypto],
    ["opfs", f => delete f.worker.navigator.storage],
    ["opfs", f => delete f.worker.FileSystemFileHandle],
    ["web_locks", f => delete f.worker.navigator.locks],
    ["hardware_gpu", f => delete f.adapter],
    ["hardware_gpu", f => delete f.adapter.requestDevice],
    ["hardware_gpu", f => { f.adapter.info = { isFallbackAdapter: true }; }],
    ["hardware_gpu", f => { f.adapter.isFallbackAdapter = true; }],
    ["hardware_gpu", f => { f.adapter.info = { description: "SwiftShader" }; }],
    ["gpu_limit", f => delete f.adapter.limits],
  ]) {
    const input = facts();
    change(input);
    assert.deepEqual(checkFluxPreview(flux, input), { status: "blocked", reason, allowDownload: false });
  }
});
