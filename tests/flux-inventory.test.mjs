import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../public/flux/manifest.json" with { type: "json" };
import { inspectFlux } from "../src/tools/flux-inventory.js";
import { listLocalModels } from "../src/tools/local-model-inventory.js";

const pins = Object.values(manifest.files);
const total = pins.reduce((sum, pin) => sum + pin.bytes, 0);
const missing = () => { throw new DOMException("", "NotFoundError"); };

function fixture() {
  const calls = [], sizes = new Map();
  const dir = {
    getFileHandle(name, options) {
      calls.push([name, options]);
      if (!sizes.has(name)) missing();
      return { getFile: () => ({ size: sizes.get(name) }) };
    },
  };
  const root = {
    getDirectoryHandle(name, options) {
      calls.push([name, options]);
      return dir;
    },
  };
  const options = {
    storage: null, fluxBeta: true, inspectFlux: () => inspectFlux(options),
    opfs: { getDirectory: () => root },
    locks: { request(name, config, run) { calls.push([name, config]); return run({}); } },
  };
  const read = async () => (await listLocalModels(options)).find(row => row.id === "generate-image");
  return { calls, sizes, root, options, read };
}

test("only a host's explicit beta opt-in inspects FLUX, without fetching or creating anything", async t => {
  const { calls, options, read } = fixture();
  const fetchMock = t.mock.method(globalThis, "fetch", () => { throw Error("Offline"); });
  for (const flag of [undefined, false, "true", 1]) {
    options.fluxBeta = flag;
    assert.equal(await read(), undefined);
  }
  assert.deepEqual(calls, []);
  options.fluxBeta = true;
  assert.equal((await read()).state, "missing");
  assert.deepEqual(calls, [
    ["td-klein", { ifAvailable: true }], ["klein-" + manifest.revision, undefined],
    ...pins.map(pin => [pin.sha256, undefined]),
  ]);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("FLUX counts only pinned bytes, clamps oversize files and leaves verification to the engine", async () => {
  const { sizes, read } = fixture();
  sizes.set("a".repeat(64), 128);
  sizes.set("verified-" + pins[0].sha256, 44);
  sizes.set(pins[0].sha256, pins[0].bytes + 1);
  sizes.set(pins[1].sha256, 9);
  const partial = await read();
  assert.equal(partial.state, "partial");
  assert.equal(partial.stored, pins[0].bytes + 9);
  for (const pin of pins) sizes.set(pin.sha256, pin.bytes);
  assert.deepEqual(await read(), {
    id: "generate-image", label: "FLUX.2 [klein] 4B", state: "unchecked", stored: total, total,
    usedBy: ["Image Generator"], model: "FLUX.2 [klein] 4B", countedBytes: total, sharedBytes: 0, sizeUnknown: false,
  });
});

test("a missing revision differs from blocked OPFS or a busy engine", async () => {
  const { options, root, read } = fixture();
  root.getDirectoryHandle = missing;
  assert.equal((await read()).state, "missing");
  options.opfs = null;
  assert.equal((await read()).state, "unknown");
  let opened = false;
  options.opfs = { getDirectory() { opened = true; return root; } };
  options.locks.request = (_name, _config, run) => run(null);
  assert.equal((await read()).state, "unknown");
  assert.equal(opened, false);
});
