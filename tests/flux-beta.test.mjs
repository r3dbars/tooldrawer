import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildFingerprint, fluxBetaAssets, fluxBetaEnabled, writeStaticOutput } from "../scripts/build-cache.mjs";

const beta = { TOOLDRAWER_FLUX_BETA: "1" };
const files = [
  "flux/engine.js", "flux/delivery.js", "flux/device.js", "flux/kernels.js", "flux/edit.js",
  "flux/manifest.json", "flux/shapes.json", "art/tools/generate-image.svg", "art/flat/generate-image.svg",
];

test("only an explicit beta packages the generator and a normal rebuild removes it", t => {
  const root = mkdtempSync(join(tmpdir(), "flux-build-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const publicDir = join(root, "public");
  const key = env => buildFingerprint("0123456789ab", root, { env });
  for (const env of [{}, { TOOLDRAWER_FLUX_BETA: "true" }, { ...beta, TOOLDRAWER_FLUX_DEV: "1" }]) {
    assert.equal(fluxBetaEnabled(env), false);
    assert.deepEqual(fluxBetaAssets(root, env), {});
  }
  const preview = { TOOLDRAWER_FLUX_DEV: "1" };
  const compact = { ...preview, TOOLDRAWER_FLUX_COMPACT: "1" };
  assert.equal(new Set([{}, beta, preview, compact].map(key)).size, 4, "a private build cannot reuse another mode's output");
  for (const name of [...files, "flux/unlisted.js", "flux/files/weights"]) {
    mkdirSync(dirname(join(publicDir, name)), { recursive: true });
    writeFileSync(join(publicDir, name), name);
  }
  const publish = (env, chunks = {}) => {
    const output = writeStaticOutput({
      publicDir, design: {}, chunks, generatedChunkRe: /^chunk-/, versioned: fluxBetaAssets(root, env), deferPrune: true,
    });
    output.prune();
    return output.staticAssets;
  };
  const assets = publish(beta, { "/chunk-generator.js": "preview" });
  assert.deepEqual(Object.keys(assets).sort(), files.map(name => "/" + name).sort());
  for (const name of files) {
    const asset = assets["/" + name];
    assert.equal(readFileSync(join(publicDir, asset.file), "utf8"), name);
    const before = key(beta);
    writeFileSync(join(publicDir, name), "changed");
    assert.notEqual(key(beta), before);
  }
  rmSync(join(publicDir, "flux/delivery.js"));
  assert.throws(() => fluxBetaAssets(root, beta), /delivery\.js/);
  assert.ok(existsSync(join(publicDir, "chunk-generator.js")));
  publish({}, { "/chunk-public.js": "ordinary" });
  assert.ok(existsSync(join(publicDir, "chunk-public.js")));
  assert.ok(!existsSync(join(publicDir, "chunk-generator.js")));
  for (const { file } of Object.values(assets)) {
    assert.equal(existsSync(join(publicDir, file)), false);
    assert.equal(existsSync(join(publicDir, file + ".br")), false);
  }
});

test("the beta site lazy-loads Image Generator without changing the normal starting list", async t => {
  globalThis.__SITE_BUILD__ = true;
  globalThis.__FLUX_BETA__ = true;
  t.after(() => {
    delete globalThis.__SITE_BUILD__;
    delete globalThis.__FLUX_BETA__;
  });
  const { startingTools, toolById } = await import("../src/tools/registry.js");
  const { loadTool } = await import("../src/tools/registry-mounts-lazy.js");
  assert.equal(startingTools.some(tool => tool.id === "generate-image"), false);
  const tool = toolById("generate-image");
  assert.equal(tool.path, "/generate-image");
  await loadTool(tool.id);
  assert.equal(tool.mount, (await import("../src/tools/generate-image.js")).createImageTool);
});
