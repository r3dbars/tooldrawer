import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const read = (file) =>
  readFileSync(new URL("../public/flux/" + file, import.meta.url), "utf8");
test("each tensor slice is inside a pinned file and all bytes have a block hash", () => {
  const { files } = JSON.parse(read("manifest.json"));
  assert.equal(
    Object.values(files).reduce((sum, file) => sum + file.bytes, 0),
    15975635268,
  );
  for (const file of Object.values(files)) {
    assert.equal(file.parts.length, Math.ceil(file.bytes / 4194304));
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
  for (const [, , name, at, length] of Object.values(
    JSON.parse(read("shapes.json")),
  )) {
    assert.ok(at > 0 && length > 0 && at + length <= files[name].bytes);
  }
});

test("verified browser bytes are reused, damaged bytes repaired, bad downloads rejected", async () => {
  const input = Uint8Array.of(3, 7, 1);
  let stored = input.slice(),
    requests = 0,
    bad = false,
    closed = 0;
  const chunkHash = Buffer.from(
    await webcrypto.subtle.digest("SHA-256", input),
  ).toString("base64");
  const file = {
    getFile: () => ({ size: stored.length }),
    createSyncAccessHandle: () => ({
      getSize: () => stored.length,
      read: (view) => {
        view.set(stored);
        return stored.length;
      },
      write: (bytes) => {
        stored = bytes.slice();
        return stored.length;
      },
      close: () => closed++,
      flush() {},
    }),
  };
  const context = vm.createContext({
    crypto: webcrypto,
    btoa,
    performance,
    Uint8Array,
    postMessage() {},
    self: { location: { origin: "https://example.com" } },
    navigator: {
      gpu: {
        requestAdapter: () => ({
          limits: {
            maxBufferSize: 2 ** 30,
            maxStorageBufferBindingSize: 2 ** 30,
          },
        }),
      },
      storage: {
        getDirectory: () => ({
          getDirectoryHandle: () => ({ getFileHandle: () => file }),
        }),
        estimate: () => ({ usage: 0, quota: 100 }),
      },
    },
    fetch: async (url) => {
      if (url.endsWith("manifest.json"))
        return {
          json: () => ({
            revision: "test",
            files: { item: { bytes: 3, parts: [chunkHash] } },
          }),
        };
      assert.equal(url, "https://example.com/flux/files/item?part=0");
      requests++;
      return { ok: true, arrayBuffer: () => (bad ? new Uint8Array(3) : input) };
    },
  });
  vm.runInContext(read("engine.js"), context);
  let requested;
  context.generate = (_input, _files, _adapter, side, limit) => { requested = [side.width, side.height, limit]; };
  await assert.rejects(context.prepare({ action: "generate", size: 1024 }), /Choose 512/);
  assert.equal(requests, 0);
  await context.prepare({ action: "generate" });
  assert.equal(requests, 0);
  assert.deepEqual(requested, [512, 512, 805306368]);
  context.navigator.gpu.requestAdapter = () => ({
    limits: {maxBufferSize: 2**31, maxStorageBufferBindingSize: 2**31},
  });
  await context.prepare({ action: "generate", size: 1024 });
  assert.deepEqual(requested, [1024, 1024, 24 * 4608 * 4608 * 4]);
  assert.equal(requests, 0);
  stored[0] = 0;
  await context.prepare({ action: "generate", allowDownload: true });
  assert.equal(requests, 1);
  assert.deepEqual(stored, input);
  stored[0] = 0;
  bad = true;
  await assert.rejects(context.prepare({ action: "generate", allowDownload: true }), /verification/);
  assert.equal(stored[0], 0);
  assert.equal(closed, 4);
});
