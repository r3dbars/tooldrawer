// The package's Image Upscaler save is checked against the backend that finished it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishedBackend, recordBackend, watchSessions } from "../scripts/parity/backend.mjs";
import { inspectPhotos, photosPass, referenceFor } from "../scripts/parity/photos.mjs";
import { sharp } from "../scripts/parity/media.mjs";
import { PARITY_CASES } from "../scripts/parity/cases.mjs";
import reference from "../scripts/parity/upscale-reference.json" with { type: "json" };
import ort from "../packages/tooldrawer/src/core/ort.mjs";
import { enlargeDetail } from "../packages/tooldrawer/src/tools/upscale.mjs";
import { CHECK } from "../packages/tooldrawer/src/core/upscale-fast.mjs";

const ran = (route, change) => ({ route, created: true, runs: 2, failed: false, ...change });

test("each surface has its own exact picture, and the package one for each measured backend", () => {
  const { webgpu, cpu, coreml } = reference.package.backends;
  assert.notEqual(webgpu, cpu);
  assert.equal(coreml, null, "Core ML has not been measured");
  for (const surface of ["cli", "local-mcp"]) {
    assert.equal(referenceFor(surface, "webgpu").sha256, webgpu);
    assert.equal(referenceFor(surface, "cpu").sha256, cpu);
    assert.match(referenceFor(surface, "coreml").unverified, /no measured reference for coreml/);
    assert.match(referenceFor(surface, "toString").unverified, /no measured reference/);
    for (const none of [undefined, null]) assert.match(referenceFor(surface, none).unverified, /not recorded/);
    for (const other of ["coreml", "toString", undefined, null]) assert.equal(referenceFor(surface, other).sha256, null);
  }
  assert.equal(referenceFor("web").sha256, reference.web.sha256);
  assert.equal(referenceFor("directory").sha256, reference.panel.sha256);
});

test("the finished backend is the last session asked for, and only if it answered", () => {
  assert.equal(finishedBackend([ran("webgpu")]), "webgpu");
  const refused = { created: false, runs: 0, failed: true };
  assert.equal(finishedBackend([ran("webgpu", refused), ran("coreml", refused), ran("cpu", { runs: 1 })]), "cpu");
  assert.equal(finishedBackend([ran("webgpu", { failed: true }), ran("coreml")]), "coreml");
  for (const sessions of [undefined, null, {}, [], [ran("webgpu", { failed: true })], [ran("cpu", { runs: 0 })],
    [ran("cpu", { created: false })], [ran(null)], [ran("webgpu"), ran("cpu", { runs: 0 })]])
    assert.equal(finishedBackend(sessions), undefined, JSON.stringify(sessions));
});

// The package's real route code with a stand-in model. `wrong` routes answer the first check badly.
async function route({ routes = ["webgpu", "coreml"], wrong = [], refuse = [] }) {
  const { InferenceSession } = ort, real = InferenceSession.create;
  let sessions;
  InferenceSession.create = async (model, { executionProviders: [provider] }) => {
    const name = provider.name ?? provider;
    if (refuse.includes(name)) throw Error("no such device");
    return {
      inputNames: ["in"], outputNames: ["out"], release: async () => {},
      async run({ in: { data: input, dims: [, , h, w] } }) {
        const data = new Float32Array(input.length * 16), wide = 4 * w;
        for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * h; y++) for (let x = 0; x < wide; x++)
          data[(c * 4 * h + y) * wide + x] = input[(c * h + (y >> 2)) * w + (x >> 2)];
        // The start-up check reads 64 places of a 128 px pattern.
        if (w === 128 && !wrong.includes(name)) CHECK.forEach((level, i) => {
          const k = i + 1;
          data[(k % 3) * wide * wide + (k * 811 % wide) * wide + k * 397 % wide] = level / 255;
        });
        return { out: { data, dispose() {} } };
      },
    };
  };
  const stop = watchSessions(InferenceSession, list => { sessions = JSON.parse(JSON.stringify(list)); });
  try {
    const source = { width: 16, height: 16, rgb: new Uint8ClampedArray(16 * 16 * 4).fill(120) };
    assert.equal((await enlargeDetail(source, new Uint8Array(1), { routes })).length, 16 * 16 * 48);
  } finally { stop(); InferenceSession.create = real; }
  return { sessions, backend: finishedBackend(sessions) };
}

test("a route that opens but answers wrongly hands over, and the CPU is what gets recorded", async () => {
  assert.equal((await route({})).backend, "webgpu");
  assert.equal((await route({ refuse: ["webgpu"] })).backend, "coreml");
  const wrong = await route({ wrong: ["webgpu"], refuse: ["coreml"] });
  assert.deepEqual(wrong.sessions.map(s => [s.route, s.created, s.runs > 0]), [["webgpu", true, true], ["coreml", false, false], ["cpu", true, true]]);
  assert.equal(wrong.backend, "cpu");
  assert.equal((await route({ routes: [] })).backend, "cpu");
});

test("a save passes only with the picture of the backend that finished it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "parity-backend-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = { ...PARITY_CASES.upscale, surfaces: ["cli"] };
  const bytes = await sharp({ create: { width: 960, height: 720, channels: 4, background: "white" } }).png().toBuffer();
  const check = async sessions => {
    rmSync(join(dir, "cli.backend.json"), { force: true });
    if (sessions) writeFileSync(join(dir, "cli.backend.json"), JSON.stringify(sessions));
    const photos = await inspectPhotos(c, { cli: { type: "png", bytes } }, dir, {});
    return { ...photos.outputs.cli, pass: photosPass({ ...c, photos }) };
  };
  // Pretend this white picture is what the CPU route is meant to save.
  const { backends } = reference.package, kept = { ...backends };
  t.after(() => Object.assign(backends, kept));
  backends.cpu = (await check([ran("cpu")])).sha256;
  const good = await check([ran("cpu")]);
  assert.deepEqual([good.backend, good.pixelMatch, good.pass], ["cpu", true, true]);
  const swapped = await check([ran("webgpu")]);
  assert.deepEqual([swapped.backend, swapped.pixelMatch, swapped.unverified, swapped.pass], ["webgpu", false, undefined, false]);
  const untested = await check([ran("coreml")]);
  assert.deepEqual([untested.backend, untested.pixelMatch, untested.pass], ["coreml", false, false]);
  assert.match(untested.unverified, /coreml/);
  const silent = await check();
  assert.deepEqual([silent.backend, silent.pixelMatch, silent.pass], [null, false, false]);
});

test("the recorder is preloaded and changes nothing the package ships", () => {
  const env = recordBackend({ NODE_OPTIONS: "--no-warnings" }, "/out/cli.backend.json");
  assert.match(env.NODE_OPTIONS, /^--no-warnings --import=file:.*\/scripts\/parity\/backend\.mjs$/);
  assert.equal(env.PARITY_BACKEND, "/out/cli.backend.json");
  for (const file of ["tools/upscale.mjs", "core/upscale-fast.mjs", "mcp-server.mjs"])
    assert.doesNotMatch(readFileSync(new URL("../packages/tooldrawer/src/" + file, import.meta.url), "utf8"), /PARITY_BACKEND/);
});
